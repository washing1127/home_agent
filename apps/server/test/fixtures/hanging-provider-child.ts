import { createDatabase,newDatabaseId } from '@home-health/infrastructure';
import type { TaskEnvelope } from '@home-health/application';

const connectionString=process.env.TEST_DATABASE_URL,envelopeText=process.env.TASK_ENVELOPE;
if(!connectionString||!envelopeText)throw new Error('Synthetic crash fixture requires TEST_DATABASE_URL and TASK_ENVELOPE.');
const envelope=JSON.parse(envelopeText) as TaskEnvelope,database=createDatabase(connectionString),workerId=`crash-fixture-${process.pid}`,claim=await database.taskRuntime.claim(envelope,workerId,new Date(Date.now()+500));
if(claim.status!=='claimed')throw new Error(`Could not claim fixture task: ${claim.status}`);
const runId=envelope.payload&&typeof envelope.payload==='object'&&'runId'in envelope.payload?String(envelope.payload.runId):undefined;
await database.providerCallAudit.begin({callId:newDatabaseId(),householdId:envelope.householdId,...(runId?{runId}:{}),taskRecordId:envelope.taskRecordId,providerType:'model',instanceName:'synthetic-hanging-provider',providerConfigId:'synthetic-config',serviceName:'never-return',purpose:'fault_drill',attemptNo:1,startedAt:new Date()});
process.stdout.write(JSON.stringify({event:'provider_started'})+'\n');
setInterval(()=>{},60_000);
