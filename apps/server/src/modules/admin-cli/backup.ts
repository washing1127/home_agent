export const backupCommands = [
  { name: 'backup:run', risk: 'modify' as const, required: ['reason', 'operation-key'] },
  { name: 'backup:list', risk: 'read' as const, required: [] },
  { name: 'backup:verify', risk: 'read' as const, required: ['snapshot'] },
  { name: 'backup:status', risk: 'read' as const, required: [] },
] as const;
