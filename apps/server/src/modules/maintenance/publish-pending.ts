import type { TaskQueue } from '@home-health/application';
import { queueFor, type createTaskRecoveryStore } from '@home-health/infrastructure';
type Store=ReturnType<typeof createTaskRecoveryStore>;
export async function publishPendingTasks(store:Store,queue:TaskQueue,limit=100){const pending=await store.listPending(limit);let published=0;for(const task of pending){try{const ref=await queue.publish({queueName:queueFor(task.taskType),deduplicationKey:`${task.envelope.householdId}:${task.id}:${task.idempotencyKey}`,envelope:task.envelope,startAfter:task.scheduledAt});if(await store.markQueued(task.id,task.claimId,ref.queueTaskId))published++;}catch(error){await store.releasePublication(task.id,task.claimId);throw error;}}return published;}
