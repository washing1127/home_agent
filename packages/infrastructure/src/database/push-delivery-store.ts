import pg from 'pg';
import { v7 } from 'uuid';

export type PushSubscriptionIdentity={id:string;householdId:string;deviceId:string;endpoint:string;status:'active'|'revoked'|'expired'};
export type PushAttemptRecord={id:string;householdId:string;reminderInstanceId:string;deviceId:string;subscriptionId:string;generation:number;status:'prepared'|'sending'|'accepted'|'failed'|'unknown';providerRequestId:string|null};

export function createPushDeliveryStore(connectionString:string){
 const pool=new pg.Pool({connectionString,max:4,connectionTimeoutMillis:5_000});
 return {
  async close(){await pool.end();},
  async upsertSubscription(input:{householdId:string;sessionId:string;deviceId:string;endpoint:string;p256dh:string;auth:string}){
   const id=v7(),result=await pool.query<{id:string;status:'active'}>(`INSERT INTO push_subscriptions(id,household_id,device_session_id,device_id,endpoint,p256dh,auth_secret,status,revoked_at)
    SELECT $1,$2,$3,$4,$5,$6,$7,'active',NULL WHERE EXISTS(SELECT 1 FROM device_sessions WHERE id=$3 AND household_id=$2 AND device_id=$4 AND revoked_at IS NULL AND expires_at>now())
    ON CONFLICT(household_id,endpoint) DO UPDATE SET device_session_id=EXCLUDED.device_session_id,device_id=EXCLUDED.device_id,p256dh=EXCLUDED.p256dh,auth_secret=EXCLUDED.auth_secret,status='active',revoked_at=NULL
    RETURNING id,status`,[id,input.householdId,input.sessionId,input.deviceId,input.endpoint,input.p256dh,input.auth]);
   return result.rows[0]??null;
  },
  async revokeSubscription(input:{householdId:string;sessionId:string;deviceId:string;subscriptionId:string}){const result=await pool.query(`UPDATE push_subscriptions SET status='revoked',revoked_at=now() WHERE id=$1 AND household_id=$2 AND device_session_id=$3 AND device_id=$4 AND status='active'`,[input.subscriptionId,input.householdId,input.sessionId,input.deviceId]);return(result.rowCount??0)>0;},
  async prepareAttempts(householdId:string,reminderInstanceId:string,generation:number):Promise<PushAttemptRecord[]>{
   const eligible=await pool.query<{household_id:string;reminder_instance_id:string;device_id:string;push_subscription_id:string}>(`SELECT ri.household_id,ri.id reminder_instance_id,ps.device_id,ps.id push_subscription_id FROM reminder_instances ri JOIN reminders r ON r.id=ri.reminder_id AND r.household_id=ri.household_id JOIN device_sessions ds ON ds.member_id=r.recipient_member_id AND ds.household_id=r.household_id JOIN devices d ON d.id=ds.device_id AND d.household_id=ds.household_id JOIN push_subscriptions ps ON ps.device_session_id=ds.id AND ps.device_id=d.id AND ps.household_id=ds.household_id
    WHERE ri.household_id=$1 AND ri.id=$2 AND ri.status='triggered' AND ps.status='active' AND ps.revoked_at IS NULL AND ds.revoked_at IS NULL AND ds.expires_at>now() AND d.status='active'`,[householdId,reminderInstanceId]);
   for(const row of eligible.rows)await pool.query(`INSERT INTO push_attempts(id,household_id,reminder_instance_id,device_id,push_subscription_id,attempt_no,status) VALUES($1,$2,$3,$4,$5,$6,'prepared') ON CONFLICT(reminder_instance_id,push_subscription_id,attempt_no) DO NOTHING`,[v7(),row.household_id,row.reminder_instance_id,row.device_id,row.push_subscription_id,generation]);
   const result=await pool.query<{id:string;household_id:string;reminder_instance_id:string;device_id:string;push_subscription_id:string;attempt_no:number;status:PushAttemptRecord['status'];provider_request_id:string|null}>(`SELECT id,household_id,reminder_instance_id,device_id,push_subscription_id,attempt_no,status,provider_request_id FROM push_attempts WHERE household_id=$1 AND reminder_instance_id=$2 AND attempt_no=$3 ORDER BY id`,[householdId,reminderInstanceId,generation]);
   return result.rows.map(row=>({id:row.id,householdId:row.household_id,reminderInstanceId:row.reminder_instance_id,deviceId:row.device_id,subscriptionId:row.push_subscription_id,generation:row.attempt_no,status:row.status,providerRequestId:row.provider_request_id}));
  },
  async markSending(attemptId:string){const r=await pool.query(`UPDATE push_attempts SET status='sending' WHERE id=$1 AND status='prepared'`,[attemptId]);return(r.rowCount??0)>0;},
  async finish(attemptId:string,status:'accepted'|'failed'|'unknown',input:{providerRequestId?:string;errorCategory?:string}={}){const client=await pool.connect();try{await client.query('BEGIN');const updated=await client.query<{household_id:string;reminder_instance_id:string;attempt_no:number;provider_request_id:string|null}>(`UPDATE push_attempts SET status=$2,provider_request_id=COALESCE($3,provider_request_id),error_category=$4,finished_at=CASE WHEN $2='unknown' THEN NULL ELSE now() END WHERE id=$1 AND status IN ('sending','unknown') RETURNING household_id,reminder_instance_id,attempt_no,provider_request_id`,[attemptId,status,input.providerRequestId??null,input.errorCategory??null]);const row=updated.rows[0];if(status==='unknown'&&row?.provider_request_id){const id=v7(),taskName='notification.reconcile_unknown/v1',payload={reminderInstanceId:row.reminder_instance_id,generation:row.attempt_no},createdAt=new Date(),envelope={protocol:'home-health-agent/task/v1',taskName,schemaVersion:1,taskRecordId:id,householdId:row.household_id,payload,createdAt:createdAt.toISOString(),configSnapshotId:'runtime-v1',trace:{}};await client.query(`INSERT INTO task_records(id,household_id,task_type,schema_version,payload_json,target_type,target_id,idempotency_key,status,scheduled_at) VALUES($1,$2,'notification.reconcile_unknown',1,$3,'reminder_instance',$4,$5,'pending_publish',$6) ON CONFLICT(household_id,task_type,idempotency_key) DO NOTHING`,[id,row.household_id,envelope,row.reminder_instance_id,`reconcile:${attemptId}`,createdAt]);}await client.query('COMMIT');}catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}},
  async expireSubscription(householdId:string,subscriptionId:string){await pool.query(`UPDATE push_subscriptions SET status='expired',revoked_at=now() WHERE household_id=$1 AND id=$2 AND status='active'`,[householdId,subscriptionId]);},
 };
}
export type PushDeliveryStore=ReturnType<typeof createPushDeliveryStore>;
