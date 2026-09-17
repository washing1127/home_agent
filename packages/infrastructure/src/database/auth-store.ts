import { sql, type Kysely } from 'kysely';
import type { DatabaseSchema } from './schema';
import { domainRecord, insert } from './repositories/base';

export type RedeemIdentityInput = {
  tokenHash: string; credentialHash: string; deviceLabel: string;
  expiresAt: Date; deviceId: string; sessionId: string; now: Date;
};

export function createAuthStore(db: Kysely<DatabaseSchema>) {
  return {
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
