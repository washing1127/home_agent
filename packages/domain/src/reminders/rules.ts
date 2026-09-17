import { reject } from '../members/rules';
export function reminderTransition(status: string, action: 'reminder.modify' | 'reminder.pause' | 'reminder.resume' | 'reminder.cancel'): 'active' | 'paused' | 'cancelled' {
  if (action === 'reminder.pause' && status === 'active') return 'paused';
  if (action === 'reminder.resume' && status === 'paused') return 'active';
  if (action === 'reminder.cancel' && (status === 'active' || status === 'paused' || status === 'pending_confirmation')) return 'cancelled';
  if (action === 'reminder.modify' && (status === 'active' || status === 'paused')) return status;
  return reject('INVALID_REMINDER_TRANSITION');
}
