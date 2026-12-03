import { afterAll,beforeAll,beforeEach,expect,test } from 'vitest';
import { createDatabase,newDatabaseId,type Database } from '@home-health/infrastructure';
import { closeTestDatabase,createFictionalHousehold,createTestDatabase,migrateTestDatabase,resetTestDatabase,type TestDatabaseContext } from '@home-health/test-support';
import { buildServer,hashPassword } from '../../src';
let context:TestDatabaseContext,database:Database;
beforeAll(async()=>{context=await createTestDatabase();await migrateTestDatabase(context);database=createDatabase(process.env.TEST_DATABASE_URL!);});
beforeEach(async()=>resetTestDatabase(context));afterAll(async()=>{await database.close();await resetTestDatabase(context);await closeTestDatabase(context);});
async function fixture(username='alice'){const {household,operator,subject}=await createFictionalHousehold(database);await database.auth.createCredential({id:newDatabaseId(),householdId:household.id,memberId:operator.id,normalizedUsername:username,passwordHash:await hashPassword('fictional-password'),now:new Date()});return{household,operator,subject};}
const server=()=>buildServer({authStore:database.auth,rotationSecret:'fictional-rotation-secret-at-least-32-bytes',allowedOrigins:['https://health.invalid'],sessionTtlSeconds:7776000,rotationWindowSeconds:604800,rotationOverlapSeconds:300,previewRateLimitPerMinute:30,redeemRateLimitPerMinute:10,loginRateLimitPerMinute:10,environment:'test'});


test('username-only login preserves independent sessions, rejects unknown/disabled accounts and ignores old password lockouts',async()=>{
 const {operator}=await fixture();const app=server();
 await context.query("UPDATE member_credentials SET failed_attempts=5,locked_until=now()+interval '15 minutes' WHERE member_id=$1",[operator.id]);
 const enter=(username:string)=>app.inject({method:'POST',url:'/api/v1/auth/login',headers:{origin:'https://health.invalid'},payload:{schemaVersion:1,username}});
 const one=await enter(' ALICE ');expect(one.statusCode).toBe(200);
 const two=await enter('alice');expect(two.statusCode).toBe(200);
 expect(one.headers['set-cookie']).toContain('HttpOnly; Secure; SameSite=Lax');
 const cookie=(r:typeof one)=>String(r.headers['set-cookie']).split(';')[0]!;
 const read=(c:string)=>app.inject({method:'GET',url:'/api/v1/session',headers:{cookie:c}});
 for(let i=0;i<2;i++)expect((await app.inject({method:'POST',url:'/api/v1/auth/logout',headers:{origin:'https://health.invalid',cookie:cookie(one)}})).statusCode).toBe(204);
 expect((await read(cookie(one))).statusCode).toBe(401);expect((await read(cookie(two))).statusCode).toBe(200);
 expect((await enter('missing')).statusCode).toBe(401);
 expect((await app.inject({method:'POST',url:'/api/v1/auth/login',headers:{origin:'https://evil.invalid'},payload:{schemaVersion:1,username:'alice'}})).statusCode).toBe(403);
 await context.query("UPDATE members SET status='inactive' WHERE id=$1",[operator.id]);
 expect((await enter('alice')).statusCode).toBe(401);expect((await read(cookie(two))).statusCode).toBe(401);
 await app.close();
},20000);

test('username chooses server identity and cannot override another member through request fields',async()=>{
 const {household}=await fixture();
 const other=await database.repositories.members.create(household.id,{memberKind:'login_capable',role:'member',displayName:'虚构乙',preferredName:'虚构乙',status:'active'});
 await database.auth.createCredential({id:newDatabaseId(),householdId:household.id,memberId:other.id,normalizedUsername:'bob',passwordHash:'unused-legacy-hash',now:new Date()});
 const app=server();
 const enter=(username:string,extra={})=>app.inject({method:'POST',url:'/api/v1/auth/login',headers:{origin:'https://health.invalid'},payload:{schemaVersion:1,username,...extra}});
 expect((await enter('alice',{operatorMemberId:other.id})).statusCode).toBe(400);
 const alice=await enter('alice'),bob=await enter('bob');expect(alice.statusCode).toBe(200);expect(bob.statusCode).toBe(200);
 expect(bob.json().data.memberName).toBe('虚构乙');expect(alice.json().data.memberName).not.toBe('虚构乙');
 expect((await context.query('SELECT id FROM conversations')).rows).toHaveLength(2);
 await app.close();
},20000);
