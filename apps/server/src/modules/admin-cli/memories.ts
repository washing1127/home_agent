import type { AdminCommandSpec } from './registry';
export const memoryCommands = [
  { name: 'memories:list', risk: 'read', required: ['member'] }, { name: 'memories:show', risk: 'read', required: ['memory'] },
  { name: 'memories:correct', risk: 'high', required: ['memory', 'value-file', 'reason', 'operation-key'] },
  { name: 'memories:retract', risk: 'high', required: ['memory', 'reason', 'operation-key'] },
] as const satisfies readonly AdminCommandSpec[];
