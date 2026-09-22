import { createDatabase } from '@home-health/infrastructure';
import { createReliableMessageIngress } from '@home-health/application';

const databaseUrl=process.env.TEST_DATABASE_URL,identityText=process.env.IDENTITY;
if(!databaseUrl||!identityText)throw new Error('Missing TEST_DATABASE_URL or IDENTITY');
const identity=JSON.parse(identityText) as {householdId:string;operatorMemberId:string;sessionId:string};
const database=createDatabase(databaseUrl);
await createReliableMessageIngress(database.messageStore).submit(identity,{schemaVersion:1,clientMessageKey:'process-crash-message',text:'虚构消息提交后崩溃'});
process.stdout.write(JSON.stringify({event:'message_committed'})+'\n');
setInterval(()=>{},60_000);
