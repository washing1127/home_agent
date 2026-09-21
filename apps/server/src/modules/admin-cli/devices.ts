import type { AdminCommandSpec } from './registry';
export const deviceCommands = [
  { name: 'devices:list', risk: 'read', required: ['member'] },
  { name: 'devices:revoke', risk: 'high', required: ['device', 'reason', 'operation-key'] },
] as const satisfies readonly AdminCommandSpec[];
