import type { AdminCommandSpec } from './registry';
export const usageCommands = [
  { name: 'system:status', risk: 'read', required: [] }, { name: 'system:version', risk: 'read', required: [] },
  { name: 'providers:status', risk: 'read', required: [] }, { name: 'usage:summary', risk: 'read', required: ['from', 'to'] },
  { name: 'audit:list', risk: 'read', required: [] },
] as const satisfies readonly AdminCommandSpec[];
