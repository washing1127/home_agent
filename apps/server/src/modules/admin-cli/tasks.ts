import type { AdminCommandSpec } from './registry';
export const taskCommands = [
  { name: 'tasks:list-failed', risk: 'read', required: [] }, { name: 'tasks:show', risk: 'read', required: ['task'] },
  { name: 'tasks:retry', risk: 'modify', required: ['task', 'reason', 'operation-key'] }, { name: 'tasks:cancel', risk: 'high', required: ['task', 'reason', 'operation-key'] },
] as const satisfies readonly AdminCommandSpec[];
