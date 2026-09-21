import type { AdminCommandSpec } from './registry';
export const reminderCommands = [
  { name: 'reminders:inspect', risk: 'read', required: ['reminder'] }, { name: 'reminders:list-overdue', risk: 'read', required: [] },
] as const satisfies readonly AdminCommandSpec[];
