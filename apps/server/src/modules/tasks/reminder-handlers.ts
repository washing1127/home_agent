import { parseOrThrow } from '@home-health/contracts';
import { ReminderFireTaskPayloadSchema, ReminderMaterializeTaskPayloadSchema, type ReminderScheduler, type TaskExecutionContext, type TaskOutcome, type TaskRegistry } from '@home-health/application';

const policy={executionTimeoutSeconds:30,maxAttempts:5,retryDelaysSeconds:[5,30,120,600],progressMinIntervalSeconds:1};
export function registerReminderTaskHandlers(registry:TaskRegistry,scheduler:ReminderScheduler){
 registry.register({taskName:'reminder.materialize/v1',queueName:'reminder',payloadSchema:ReminderMaterializeTaskPayloadSchema,policy,handler:{async execute(raw:unknown,context:TaskExecutionContext):Promise<TaskOutcome>{const payload=parseOrThrow(ReminderMaterializeTaskPayloadSchema,raw);await context.assertCurrent();return{status:'succeeded',value:await scheduler.materialize({now:new Date(payload.requestedAt),...(context.householdId?{householdId:context.householdId}:{})})};}}});
 registry.register({taskName:'reminder.fire/v1',queueName:'reminder',payloadSchema:ReminderFireTaskPayloadSchema,policy,handler:{async execute(raw:unknown,context:TaskExecutionContext):Promise<TaskOutcome>{if(!context.householdId)throw new Error('Reminder fire requires trusted household');const payload=parseOrThrow(ReminderFireTaskPayloadSchema,raw);await context.assertCurrent();return{status:'succeeded',value:await scheduler.fire(context.householdId,payload.reminderInstanceId,new Date())};}}});
}
