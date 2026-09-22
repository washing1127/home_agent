import { newDatabaseId, type Database } from '@home-health/infrastructure';
import { createHash,createHmac,randomBytes } from 'node:crypto';
/** Deliberately fictional and isolated fixtures. IDs come from the application's UUIDv7 generator. */
export const fixtureId = newDatabaseId;
export async function createFictionalHousehold(database: Database) {
  const household = await database.households.create({ name: '虚构测试家庭', defaultTimezone: 'Asia/Shanghai', status: 'active' });
  const operator = await database.repositories.members.create(household.id, { displayName: '测试记录者', preferredName: '记录者', memberKind: 'login_capable', role: 'member', status: 'active' });
  const subject = await database.repositories.members.create(household.id, { displayName: '测试受管理成员', preferredName: '相关成员', memberKind: 'managed', role: 'member', status: 'active' });
  return { household, operator, subject };
}
export async function createTestSession(database:Database,householdId:string,memberId:string,label='虚构设备'){
  const device=await database.repositories.devices.create(householdId,{memberId,displayName:label,status:'active'}),sessionId=newDatabaseId(),secret=randomBytes(32).toString('base64url'),credential=`${sessionId}.${secret}`;
  await database.repositories.deviceSessions.create(householdId,{deviceId:device.id,memberId,credentialHash:createHash('sha256').update(secret).digest('hex'),expiresAt:new Date('2099-01-01'),revokedAt:null,revokedByMemberId:null,clientVersion:null,securityMetadataJson:{}},sessionId);
  return{device,sessionId,credential,cookie:`hh_session=${credential}`,csrf:createHmac('sha256',credential).update(`csrf:${sessionId}`).digest('base64url')};
}
