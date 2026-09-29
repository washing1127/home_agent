import { sql, type Kysely } from 'kysely';
import type { DatabaseSchema } from './schema';
import { domainRecord, insert } from './repositories/base';
import { v7 } from 'uuid';

export type RedeemIdentityInput = {
  tokenHash: string; credentialHash: string; deviceLabel: string;
  expiresAt: Date; deviceId: string; sessionId: string; now: Date;
};

export function createAuthStore(db: Kysely<DatabaseSchema>) {
  return {
    async bootstrapAdmin(input:{name:string;normalizedUsername:string;passwordHash:string;now:Date}){return db.transaction().execute(async trx=>{const existing=await trx.selectFrom('households').select(({fn})=>fn.countAll<string>().as('count')).executeTakeFirstOrThrow();if(Number(existing.count)!==0)throw new Error('BOOTSTRAP_ALREADY_COMPLETED');const householdId=v7(),memberId=v7();await trx.insertInto('households').values({id:householdId,name:input.name,default_timezone:'Asia/Shanghai',status:'active'}).execute();await trx.insertInto('members').values({id:memberId,household_id:householdId,member_kind:'login_capable',role:'admin',display_name:input.name,preferred_name:input.name,status:'active'}).execute();await trx.insertInto('member_credentials').values({id:v7(),household_id:householdId,member_id:memberId,member_kind:'login_capable',normalized_username:input.normalizedUsername,password_hash:input.passwordHash,status:'active',failed_attempts:0,locked_until:null,auth_epoch:'0',password_updated_at:input.now,updated_at:input.now}).execute();return{householdId,memberId};});},
    async assertEnvironmentSafe(environment:string){if(environment==='production'||environment==='staging'){const row=await db.selectFrom('member_credentials').select('id').where('normalized_username','=','dev').executeTakeFirst();if(row)throw new Error('RESERVED_DEV_CREDENTIAL_PRESENT');}},
    async createCredential(input:{id:string;householdId:string;memberId:string;normalizedUsername:string;passwordHash:string;now:Date}) {
      await db.insertInto('member_credentials').values({id:input.id,household_id:input.householdId,member_id:input.memberId,member_kind:'login_capable',normalized_username:input.normalizedUsername,password_hash:input.passwordHash,status:'active',failed_attempts:0,locked_until:null,auth_epoch:'0',password_updated_at:input.now,updated_at:input.now}).execute();
    },
    async credentialSnapshot(normalizedUsername:string) {
      const {rows}=await sql<Record<string,unknown>>`
        SELECT c.*,m.status member_status,m.role,m.preferred_name,h.status household_status,h.default_timezone
        FROM member_credentials c JOIN members m ON m.id=c.member_id AND m.household_id=c.household_id
        JOIN households h ON h.id=c.household_id WHERE c.normalized_username=${normalizedUsername}`.execute(db);
      const row=rows[0];if(!row)return undefined;
      return {id:String(row.id),householdId:String(row.household_id),memberId:String(row.member_id),passwordHash:String(row.password_hash),credentialStatus:String(row.status) as 'active'|'disabled',memberStatus:String(row.member_status) as 'active'|'inactive',householdStatus:String(row.household_status) as 'active'|'suspended',role:String(row.role) as 'admin'|'member',memberName:String(row.preferred_name),timezone:String(row.default_timezone),failedAttempts:Number(row.failed_attempts),lockedUntil:row.locked_until as Date|null,authEpoch:String(row.auth_epoch)};
    },
    async recordLoginFailure(memberId:string,authEpoch:string,now:Date) {
      const {rows}=await sql<Record<string,unknown>>`
        UPDATE member_credentials SET failed_attempts=failed_attempts+1,
          locked_until=CASE WHEN failed_attempts+1>=5 THEN ${new Date(now.getTime()+15*60_000)} ELSE locked_until END,
          updated_at=${now}
        WHERE member_id=${memberId} AND auth_epoch=${authEpoch}::bigint
        RETURNING failed_attempts,locked_until`.execute(db);
      return rows[0]?{failedAttempts:Number(rows[0].failed_attempts),lockedUntil:rows[0].locked_until as Date|null}:undefined;
    },
    async completeLogin(input:{memberId:string;authEpoch:string;deviceId:string;sessionId:string;credentialHash:string;deviceLabel:string;expiresAt:Date;now:Date}) {
      return db.transaction().execute(async trx=>{
        const updated=await trx.updateTable('member_credentials').set({failed_attempts:0,locked_until:null,auth_epoch:sql`auth_epoch + 1`,updated_at:input.now}).where('member_id','=',input.memberId).where('auth_epoch','=',input.authEpoch).where('status','=','active').executeTakeFirst();
        if(Number(updated.numUpdatedRows)!==1)return undefined;
        const member=await trx.selectFrom('members').innerJoin('households','households.id','members.household_id').select(['members.household_id as householdId','members.role','members.preferred_name as memberName','members.status as memberStatus','households.status as householdStatus','households.default_timezone as timezone']).where('members.id','=',input.memberId).executeTakeFirst();
        if(!member||member.memberStatus!=='active'||member.householdStatus!=='active')return undefined;
        await trx.insertInto('conversations').values({id:v7(),household_id:member.householdId,owner_member_id:input.memberId}).onConflict(conflict=>conflict.column('owner_member_id').doNothing()).execute();
        const device=await insert(trx,'devices',member.householdId,{memberId:input.memberId,displayName:input.deviceLabel,status:'active',revokedAt:null,revokedByMemberId:null},input.deviceId);
        const session=await insert(trx,'device_sessions',member.householdId,{deviceId:device.id,memberId:input.memberId,credentialHash:input.credentialHash,expiresAt:input.expiresAt,revokedAt:null,revokedByMemberId:null,clientVersion:null,securityMetadataJson:{}},input.sessionId);
        return {device,session,householdId:member.householdId,memberId:input.memberId,role:member.role,memberName:member.memberName,timezone:member.timezone};
      });
    },
    async revokeSession(sessionId:string,credentialHash:string,now:Date){await db.updateTable('device_sessions').set({revoked_at:now}).where('id','=',sessionId).where('credential_hash','=',credentialHash).where('revoked_at','is',null).execute();},
    async revokeMemberSessions(memberId:string,now:Date){await db.updateTable('device_sessions').set({revoked_at:now}).where('member_id','=',memberId).where('revoked_at','is',null).execute();},
    async resetCredential(input:{memberId:string;normalizedUsername:string;passwordHash:string;now:Date}){return db.transaction().execute(async trx=>{const member=await trx.selectFrom('members').select(['id','household_id as householdId','member_kind as memberKind']).where('id','=',input.memberId).forUpdate().executeTakeFirst();if(!member||member.memberKind!=='login_capable')return false;await trx.insertInto('member_credentials').values({id:input.memberId,household_id:member.householdId,member_id:member.id,member_kind:'login_capable',normalized_username:input.normalizedUsername,password_hash:input.passwordHash,status:'active',failed_attempts:0,locked_until:null,auth_epoch:'1',password_updated_at:input.now,updated_at:input.now}).onConflict(oc=>oc.column('member_id').doUpdateSet({normalized_username:input.normalizedUsername,password_hash:input.passwordHash,status:'active',failed_attempts:0,locked_until:null,auth_epoch:sql`member_credentials.auth_epoch + 1`,password_updated_at:input.now,updated_at:input.now})).execute();await trx.updateTable('device_sessions').set({revoked_at:input.now}).where('member_id','=',member.id).where('revoked_at','is',null).execute();return true;});},
    async preview(tokenHash: string, now: Date) {
      const { rows } = await sql<Record<string, unknown>>`
        SELECT i.*, h.name household_name, h.default_timezone, h.status household_status, m.preferred_name, m.status member_status, m.member_kind
        FROM invitations i JOIN households h ON h.id=i.household_id
        JOIN members m ON m.household_id=i.household_id AND m.id=i.member_id
        WHERE i.token_hash=${tokenHash}`.execute(db);
      const row = rows[0];
      if (!row) return undefined;
      const valid=row.used_at === null && row.revoked_at === null && (row.expires_at as Date) > now && row.household_status==='active' && row.member_status==='active' && row.member_kind==='login_capable';
      return valid?{householdName:String(row.household_name),memberName:String(row.preferred_name),valid:true}:{valid:false};
    },
    async redeem(input: RedeemIdentityInput) {
      return db.transaction().execute(async (trx) => {
        const { rows } = await sql<Record<string, unknown>>`
          SELECT i.* FROM invitations i
          JOIN households h ON h.id=i.household_id AND h.status='active'
          JOIN members m ON m.household_id=i.household_id AND m.id=i.member_id
            AND m.status='active' AND m.member_kind='login_capable'
          WHERE i.token_hash=${input.tokenHash} FOR UPDATE OF i`.execute(trx);
        const row = rows[0];
        if (!row || row.used_at !== null || row.revoked_at !== null || (row.expires_at as Date) <= input.now) return undefined;
        const householdId = String(row.household_id), memberId = String(row.member_id);
        const device = await insert(trx, 'devices', householdId, { memberId, displayName: input.deviceLabel,
          status: 'active', revokedAt: null, revokedByMemberId: null }, input.deviceId);
        const session = await insert(trx, 'device_sessions', householdId, { deviceId: device.id, memberId,
          credentialHash: input.credentialHash, expiresAt: input.expiresAt, revokedAt: null,
          revokedByMemberId: null, clientVersion: null, securityMetadataJson: {} }, input.sessionId);
        await sql`UPDATE invitations SET used_at=${input.now} WHERE id=${String(row.id)}`.execute(trx);
        await insert(trx, 'audit_events', householdId, { operatorMemberId:null, systemSubject:'invitation-redemption',
          operationType:'device_session.created', targetType:'device', targetId:device.id, reason:null,
          sourceItemId:null, runId:null, beforeVersionId:null, afterVersionId:null,
          metadataJson:{sessionId:session.id} });
        const { rows: detailRows } = await sql<Record<string, unknown>>`
          SELECT m.*, h.default_timezone FROM members m JOIN households h ON h.id=m.household_id
          WHERE m.household_id=${householdId} AND m.id=${memberId}`.execute(trx);
        return { device, session, member: domainRecord('members', detailRows[0]!), timezone: String(detailRows[0]!.default_timezone) };
      });
    },
    async findSession(sessionId: string, credentialHash: string, now: Date) {
      const { rows } = await sql<Record<string, unknown>>`
        SELECT s.*, d.status device_status, d.display_name, m.role, m.preferred_name, m.status member_status,
               h.default_timezone, h.status household_status
        FROM device_sessions s JOIN devices d ON d.household_id=s.household_id AND d.id=s.device_id
        JOIN members m ON m.household_id=s.household_id AND m.id=s.member_id
        JOIN households h ON h.id=s.household_id
        WHERE s.id=${sessionId} AND s.credential_hash=${credentialHash}`.execute(db);
      const r=rows[0]; if (!r) return undefined;
      if (r.revoked_at !== null || r.device_status !== 'active' || r.member_status !== 'active' || r.household_status !== 'active' || (r.expires_at as Date) <= now) return undefined;
      const metadata=r.security_metadata_json as {successorSessionId?:string;overlapUntil?:string};
      if(metadata.successorSessionId&&metadata.overlapUntil&&new Date(metadata.overlapUntil)<=now)return undefined;
      return { session: domainRecord('device_sessions', r), householdId:String(r.household_id), memberId:String(r.member_id),
        deviceId:String(r.device_id), role:r.role as 'admin'|'member', memberName:String(r.preferred_name),
        deviceName:String(r.display_name), timezone:String(r.default_timezone) };
    },
    async rotateSession(input:{sessionId:string;credentialHash:string;successorId:string;successorCredentialHash:string;now:Date;expiresAt:Date;overlapUntil:Date}){
      return db.transaction().execute(async trx=>{
        const {rows}=await sql<Record<string,unknown>>`SELECT * FROM device_sessions WHERE id=${input.sessionId} AND credential_hash=${input.credentialHash} FOR UPDATE`.execute(trx);
        const current=rows[0];if(!current||current.revoked_at!==null)return undefined;
        const metadata=current.security_metadata_json as {successorSessionId?:string;overlapUntil?:string};
        let successorId=metadata.successorSessionId;
        if(!successorId){successorId=input.successorId;await insert(trx,'device_sessions',String(current.household_id),{deviceId:String(current.device_id),memberId:String(current.member_id),credentialHash:input.successorCredentialHash,expiresAt:input.expiresAt,revokedAt:null,revokedByMemberId:null,clientVersion:current.client_version as string|null,securityMetadataJson:{}},successorId);await sql`UPDATE device_sessions SET security_metadata_json=${JSON.stringify({successorSessionId:successorId,overlapUntil:input.overlapUntil.toISOString()})}::jsonb WHERE id=${input.sessionId}`.execute(trx);}
        return {successorId,overlapUntil:metadata.overlapUntil?new Date(metadata.overlapUntil):input.overlapUntil};
      });
    },
    async touchLastSeen(sessionId:string,deviceId:string,now:Date,throttleMs:number){const cutoff=new Date(now.getTime()-throttleMs);const result=await sql`UPDATE device_sessions SET last_seen_at=${now} WHERE id=${sessionId} AND last_seen_at<${cutoff} RETURNING id`.execute(db);if(result.rows.length)await sql`UPDATE devices SET last_seen_at=${now} WHERE id=${deviceId} AND last_seen_at<${cutoff}`.execute(db);return result.rows.length>0;},
  };
}
export type AuthStore = ReturnType<typeof createAuthStore>;
