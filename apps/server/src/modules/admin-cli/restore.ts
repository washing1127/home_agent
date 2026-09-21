export const restoreCommands = [
  { name: 'restore:plan', risk: 'high' as const, required: ['snapshot', 'target', 'reason', 'operation-key'] },
  { name: 'restore:execute', risk: 'high' as const, required: ['plan-file', 'reason', 'operation-key'] },
  { name: 'restore:verify', risk: 'read' as const, required: ['restored-instance'] },
] as const;
