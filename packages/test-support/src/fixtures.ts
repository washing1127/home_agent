import { newDatabaseId, type Database } from '@home-health/infrastructure';
/** Deliberately fictional and isolated fixtures. IDs come from the application's UUIDv7 generator. */
export const fixtureId = newDatabaseId;
export async function createFictionalHousehold(database: Database) {
  const household = await database.households.create({ name: '虚构测试家庭', defaultTimezone: 'Asia/Shanghai', status: 'active' });
  const operator = await database.repositories.members.create(household.id, { displayName: '测试记录者', preferredName: '记录者', memberKind: 'login_capable', role: 'member', status: 'active' });
  const subject = await database.repositories.members.create(household.id, { displayName: '测试受管理成员', preferredName: '相关成员', memberKind: 'managed', role: 'member', status: 'active' });
  return { household, operator, subject };
}
