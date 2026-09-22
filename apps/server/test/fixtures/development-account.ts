import { newDatabaseId, type Database } from '@home-health/infrastructure';
import { hashPassword } from '../../src/modules/auth/password';

export async function createDevelopmentAccount(database:Database,environment:string){
  if(environment!=='development'&&environment!=='test')throw new Error('DEV_ACCOUNT_FORBIDDEN');
  const household=await database.households.create({name:'虚构开发家庭',defaultTimezone:'Asia/Shanghai',status:'active'});
  const member=await database.repositories.members.create(household.id,{displayName:'开发测试成员',preferredName:'开发成员',memberKind:'login_capable',role:'admin',status:'active'});
  await database.auth.createCredential({id:newDatabaseId(),householdId:household.id,memberId:member.id,normalizedUsername:'dev',passwordHash:await hashPassword('dev'),now:new Date()});
  return{household,member};
}
