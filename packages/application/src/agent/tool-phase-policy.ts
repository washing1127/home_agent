import type { HarnessProfile } from './harness-profile';
import type { HarnessPhase } from './prompt-assembler';
import { protocolError } from './references';

export function allowedToolsForPhase<T extends { name: string }>(profile: HarnessProfile, phase: HarnessPhase, registered: readonly T[]): T[] {
  return phase === 'finalResponse' ? [] : registered.filter(tool => profile.tools.decision.includes(tool.name));
}

export function assertToolRequestsAllowed(profile: HarnessProfile, phase: HarnessPhase, registered: readonly { name: string; version: number }[], requests: readonly { tool: string; toolVersion: number }[], alreadyRequested: number): void {
  const allowed = allowedToolsForPhase(profile, phase, registered);
  if (phase !== 'decision' || requests.some(request => !allowed.some(tool => tool.name === request.tool && tool.version === request.toolVersion))) throw protocolError('TOOL_PHASE_NOT_ALLOWED');
  if (!Number.isInteger(alreadyRequested) || alreadyRequested < 0 || alreadyRequested + requests.length > profile.tools.maxCalls) throw protocolError('TOOL_BUDGET_EXCEEDED');
}
