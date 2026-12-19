import type { AdminCommandSpec } from './registry';
export const memberCommands = [
  { name: 'members:family', risk: 'read', required: [] },
  { name: 'members:profile', risk: 'modify', required: ['member', 'reason', 'operation-key'] },
  { name: 'members:add-relation', risk: 'modify', required: ['member', 'relative', 'kind', 'reason', 'operation-key'] },
  { name: 'members:remove-relation', risk: 'modify', required: ['member', 'relative', 'kind', 'reason', 'operation-key'] },
  { name: 'members:add-alias', risk: 'modify', required: ['member', 'target', 'alias', 'reason', 'operation-key'] },
  { name: 'members:remove-alias', risk: 'modify', required: ['member', 'target', 'alias', 'reason', 'operation-key'] },
  { name: 'members:bootstrap-admin', risk: 'high', required: ['name','username','password-hash'] },
  { name: 'members:list', risk: 'read', required: [] }, { name: 'members:show', risk: 'read', required: ['member'] },
  { name: 'members:create', risk: 'modify', required: ['name', 'kind', 'reason', 'operation-key'] },
  { name: 'members:reset-password', risk: 'high', required: ['member','username','password-hash','reason','operation-key'] },
  { name: 'members:enable-login', risk: 'high', required: ['member','username','password-hash','reason','operation-key'] },
  { name: 'members:deactivate', risk: 'high', required: ['member','reason','operation-key'] },
  { name: 'members:activate', risk: 'high', required: ['member','reason','operation-key'] },
] as const satisfies readonly AdminCommandSpec[];
