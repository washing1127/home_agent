import { parseOrThrow } from '@home-health/contracts';
import type { PushDeliveryService } from '../../../../../packages/application/src/notifications/push-delivery';
import { PushTaskPayloadSchema, type TaskExecutionContext, type TaskOutcome } from '@home-health/application';

export type PushTaskPayload={reminderInstanceId:string;generation:number};

/** Shared implementation for notification.push/v1 and notification.reconcile_unknown/v1. */
export function createPushTaskHandler(service:PushDeliveryService){return{async execute(raw:unknown,context:TaskExecutionContext):Promise<TaskOutcome>{const payload=parseOrThrow(PushTaskPayloadSchema,raw);if(!context.householdId||!context.lease)throw new Error('Push task requires trusted household and lease');await context.assertCurrent();await service.deliver({householdId:context.householdId,reminderInstanceId:payload.reminderInstanceId,generation:payload.generation,taskRecordId:context.lease.taskRecordId,signal:context.signal,deadline:context.deadline});await context.assertCurrent();return{status:'succeeded',value:{reminderInstanceId:payload.reminderInstanceId,generation:payload.generation}};}};}
