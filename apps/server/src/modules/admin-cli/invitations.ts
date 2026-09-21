import type { AdminCommandSpec } from './registry';
export const invitationCommands = [
  { name: 'invitations:create', risk: 'modify', required: ['member', 'expires-in', 'reason', 'operation-key'] },
  { name: 'invitations:revoke', risk: 'high', required: ['invitation', 'reason', 'operation-key'] },
] as const satisfies readonly AdminCommandSpec[];
