import { ACTION_PAYLOAD_SCHEMAS, type ActionType } from '../../../contracts/src/actions';
import { createConfirmationService } from '../confirmations/service';
import { createHealthEventService } from '../health-events/service';
import { createMemoryService } from '../memories/service';
import { createReminderService } from '../reminders/service';
import type { BusinessCommand, ServiceDependencies } from '../ports/context';
import type { ActorContext } from '../../../domain/src';
import type { ExecutionReceipt } from '../../../contracts/src/actions';

export type ActionRegistration = {
  name: ActionType;
  version: 1;
  payloadSchema: (typeof ACTION_PAYLOAD_SCHEMAS)[ActionType];
  confirmationPolicy: 'service_decides';
  atomicity: 'independent' | 'composite';
  idempotencyScope: 'run_action';
  execute(actor: ActorContext, command: BusinessCommand): Promise<ExecutionReceipt>;
};
/** Only existing application services can write. Later-stage reminder delivery actions stay unexposed. */
export function createActionRegistry(dependencies: ServiceDependencies): ReadonlyMap<ActionType, ActionRegistration> {
  const event = createHealthEventService(dependencies), memory = createMemoryService(dependencies), confirmation = createConfirmationService(dependencies), reminder = createReminderService(dependencies);
  const entries = new Map<ActionType, ActionRegistration>();
  for (const name of Object.keys(ACTION_PAYLOAD_SCHEMAS) as ActionType[]) {
    if (name === 'reminder.complete' || name === 'reminder.snooze') continue;
    const service = name.startsWith('health_event.') ? event : name === 'confirmation.resolve' ? confirmation : name.startsWith('reminder.') ? reminder : memory;
    entries.set(name, { name, version: 1, payloadSchema: ACTION_PAYLOAD_SCHEMAS[name], confirmationPolicy: 'service_decides', atomicity: name === 'health_event.composite_record' ? 'composite' : 'independent', idempotencyScope: 'run_action', execute: service.execute });
  }
  return entries;
}
