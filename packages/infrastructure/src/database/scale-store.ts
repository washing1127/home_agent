import { sql, type Kysely, type Transaction } from 'kysely';
import {
  parseOrThrow, SafeError, ScaleSessionSchema, ScaleSnapshotSchema, type ScaleReportInput, type ScaleSession,
} from '../../../contracts/src';
import type { DatabaseSchema } from './schema';
import { recordScaleWeight } from './scale-record';

type Actor = {householdId:string; operatorMemberId:string; sessionId:string};
type Tx = Transaction<DatabaseSchema>;
type Row = ScaleSession & {operatorId:string; sessionId:string};
const fields = sql`request_id AS "requestId", subject_id AS "subjectId", operator_id AS "operatorId",
  session_id AS "sessionId", status, grams,
  greatest(0,least(60000,ceil(extract(epoch FROM (expires_at-statement_timestamp()))*1000)))::int AS "remainingMs"`;
const active = sql`status IN ('waiting','connected')`;

function view(row: Row): ScaleSession {
  const {requestId, subjectId, grams} = row;
  const remainingMs = row.status==='waiting' || row.status==='connected' ? row.remainingMs : 0;
  const status = !remainingMs && (row.status==='waiting'||row.status==='connected') ? 'expired' : row.status;
  return parseOrThrow(ScaleSessionSchema,{requestId,subjectId,grams,status,remainingMs});
}

function conflict(): never {
  throw new SafeError({code:'STATE_CONFLICT', category:'conflict', retryable:false,
    userMessage:'已有称重请求，请等本次结束后再试。'});
}

// Serialize the single physical scale, including races between cancel, report and the next start.
async function lock(tx:Tx, householdId:string) {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${'scale:'+householdId}, 0))`.execute(tx);
  await sql`UPDATE scale_sessions SET status='expired' WHERE household_id=${householdId}
    AND ${active} AND expires_at<=statement_timestamp()`.execute(tx);
}

// A refreshed credential keeps the login device but gets a new session ID.
// Accept only the direct successor, never a second login by the same member.
function ownedSession(sessionId:string) {
  return sql`(session_id=${sessionId} OR EXISTS (
    SELECT 1 FROM device_sessions original
    WHERE original.id=scale_sessions.session_id
    AND original.security_metadata_json->>'successorSessionId'=${sessionId}
  ))`;
}

async function valid(tx:Tx, actor:Actor, subjectId:string) {
  const {rows:[current]} = await sql<{successor:string|null}>`SELECT s.security_metadata_json->>'successorSessionId' AS successor FROM device_sessions s
    JOIN devices d ON d.id=s.device_id AND d.household_id=s.household_id AND d.member_id=s.member_id
    JOIN households h ON h.id=s.household_id
    JOIN members m ON m.id=s.member_id AND m.household_id=h.id
    JOIN members t ON t.id=${subjectId} AND t.household_id=h.id
    WHERE h.id=${actor.householdId} AND s.id=${actor.sessionId} AND m.id=${actor.operatorMemberId}
      AND h.status='active' AND m.status='active' AND m.member_kind='login_capable' AND t.status='active'
      AND d.status='active' AND s.revoked_at IS NULL AND s.expires_at>statement_timestamp()
    FOR SHARE`.execute(tx);
  if (!current) return false;
  if (!current.successor) return true;
  const {rows}=await sql`SELECT 1 FROM device_sessions s JOIN device_sessions prev
    ON s.device_id=prev.device_id AND s.member_id=prev.member_id AND s.household_id=prev.household_id
    WHERE prev.id=${actor.sessionId} AND s.id=${current.successor} AND s.revoked_at IS NULL
    AND s.expires_at>statement_timestamp() FOR SHARE OF s`.execute(tx);
  return rows.length===1;
}

export function createScaleStore(db:Kysely<DatabaseSchema>) {
  return {
    async snapshot(actor:Actor,online:boolean) {
      const {householdId,operatorMemberId:operatorId,sessionId}=actor;
      const members=await db.selectFrom('members').select(['id','display_name as name'])
        .where('household_id','=',householdId).where('status','=','active').orderBy('id').execute();
      const {rows:[row]}=await sql<Row>`SELECT ${fields} FROM scale_sessions
        WHERE household_id=${householdId} AND operator_id=${operatorId} AND ${ownedSession(sessionId)}
        AND started_at>statement_timestamp()-interval '5 minutes' ORDER BY started_at DESC LIMIT 1`.execute(db);
      const session=row && members.some(m=>m.id===row.subjectId) ? view(row) : null;
      return parseOrThrow(ScaleSnapshotSchema,{operatorId,online,members,session});
    },
    start(actor:Actor, requestId:string, subjectId:string, online:boolean, deadlineMs?:number) {
      const {householdId,operatorMemberId,sessionId}=actor;
      return db.transaction().execute(async tx=>{
        await lock(tx,householdId);
        if (!await valid(tx,actor,subjectId)) throw new SafeError({
          code:'FORBIDDEN',category:'permission',retryable:false,userMessage:'请选择有效的家庭成员。'});
        const {rows:[prior]}=await sql<Row>`SELECT ${fields} FROM scale_sessions
          WHERE household_id=${householdId} AND request_id=${requestId} AND ${ownedSession(sessionId)}`.execute(tx);
        if (prior) {
          if (prior.operatorId!==operatorMemberId || prior.subjectId!==subjectId) conflict();
          return view(prior);
        }
        const deadline = new Date(Math.min(deadlineMs ?? Infinity, Date.now()+60_000));
        if (deadline.getTime()<=Date.now()) throw new SafeError({code:'STATE_CONFLICT',category:'conflict',
          retryable:false,userMessage:'本次称重已超时，请重新开始。'});
        if (!online) throw new SafeError({code:'TEMPORARILY_UNAVAILABLE',category:'internal',
          retryable:true,userMessage:'小智离线，请检查电源和网络后重试。'});
        const {rows:[created]}=await sql<Row>`INSERT INTO scale_sessions
          (request_id,household_id,operator_id,session_id,subject_id,expires_at)
          VALUES (${requestId},${householdId},${operatorMemberId},${sessionId},${subjectId},least(${deadline},statement_timestamp()+interval '60 seconds'))
          ON CONFLICT DO NOTHING RETURNING ${fields}`.execute(tx);
        if (!created) conflict();
        return view(created);
      });
    },
    cancel(actor:Actor,requestId:string) {
      return db.transaction().execute(async tx=>{
        await lock(tx,actor.householdId);
        const {rows:[row]}=await sql<Row>`UPDATE scale_sessions SET status=CASE WHEN ${active}
          THEN 'cancelled' ELSE status END WHERE request_id=${requestId} AND household_id=${actor.householdId}
          AND ${ownedSession(actor.sessionId)} AND operator_id=${actor.operatorMemberId} RETURNING ${fields}`.execute(tx);
        if (!row) throw new SafeError({code:'NOT_FOUND',category:'permission',retryable:false,userMessage:'找不到这次称重。'});
        return view(row);
      });
    },
    async poll(householdId:string) {
      const {rows:[row]}=await sql<Row>`SELECT ${fields} FROM scale_sessions WHERE household_id=${householdId}
        AND ${active} AND expires_at>statement_timestamp()`.execute(db);
      const session=row && view(row);
      return {requestId:session?.requestId??null,remainingMs:session?.remainingMs??0};
    },
    report(householdId:string,input:ScaleReportInput) {
      return db.transaction().execute(async tx=>{
        const {requestId}=input;
        await lock(tx,householdId);
        const {rows:[row]}=await sql<Row>`SELECT ${fields} FROM scale_sessions
          WHERE household_id=${householdId} AND request_id=${requestId} FOR UPDATE`.execute(tx);
        if (!row) return false;
        const session=view(row);
        if (session.status==='completed' && input.status==='completed') {
          if (session.grams!==input.grams) conflict();
          return true;
        }
        if (session.status!=='waiting' && session.status!=='connected') return false;
        const actor={householdId,sessionId:row.sessionId,operatorMemberId:row.operatorId};
        const allowed=await valid(tx,actor,row.subjectId);
        const grams=allowed && input.status==='completed' ? input.grams : null;
        const {rows:[accepted]}=await sql<{measuredAt:Date}>`UPDATE scale_sessions
          SET status=${allowed?input.status:'failed'},grams=${grams}
          WHERE request_id=${requestId} AND expires_at>statement_timestamp()
          RETURNING statement_timestamp() AS "measuredAt"`.execute(tx);
        if (!accepted || !allowed) return false;
        if (grams!==null) await recordScaleWeight(tx,{...actor,subjectId:row.subjectId,requestId,grams,
          measuredAt:accepted.measuredAt});
        return true;
      });
    },
  };
}
export type ScaleStore = ReturnType<typeof createScaleStore>;
