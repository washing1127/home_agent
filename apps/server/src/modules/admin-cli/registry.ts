import { memberCommands } from './members';
import { invitationCommands } from './invitations';
import { deviceCommands } from './devices';
import { memoryCommands } from './memories';
import { taskCommands } from './tasks';
import { reminderCommands } from './reminders';
import { usageCommands } from './usage';

export type AdminCommandSpec = Readonly<{ name: string; risk: 'read' | 'modify' | 'high'; required: readonly string[] }>;
export const commandSpecs: ReadonlyMap<string, AdminCommandSpec> = new Map([...memberCommands, ...invitationCommands, ...deviceCommands, ...memoryCommands, ...taskCommands, ...reminderCommands, ...usageCommands].map(spec => [spec.name, spec]));
