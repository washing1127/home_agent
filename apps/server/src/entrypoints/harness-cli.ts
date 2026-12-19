import { readFile, stat } from 'node:fs/promises';
import { assembleHarnessTurn, parseHarnessProfile, snapshotHarnessProfile, type HarnessProfile, type ModelTurnRequest } from '@home-health/application';
import { ACTION_PAYLOAD_SCHEMAS, type ActionType, type JsonValue } from '@home-health/contracts';
import { HealthContextInputSchema } from '../../../../packages/application/src/tools/health-context';

/** Offline only: no secrets, authentication, database or Provider access. */
export async function loadHarnessProfileFile(path: string, registeredTools: readonly string[] = []): Promise<HarnessProfile> {
  const file = await stat(path);
  if (!file.isFile() || file.size > 128 * 1024) throw new Error('HARNESS_FILE_INVALID');
  return parseHarnessProfile(JSON.parse(await readFile(path, 'utf8')) as unknown, registeredTools);
}

function mealFixture(): ModelTurnRequest {
  return {
    protocol: 'home-health-agent/model-turn/v1', purpose: 'decide_next_step', identity: { operatorMemberRef: 'member-1' },
    messages: [{ role: 'user', text: '请记录虚构午餐：一碗粥。', evidenceRef: 'evidence-1', trust: 'untrusted_data' }],
    members: [{ memberRef: 'member-1', label: '虚构成员甲' }, { memberRef: 'member-2', label: '虚构成员乙' }],
    pendingConfirmations: [], availableTools: [{name:'health_context.search',version:1,inputSchema:JSON.parse(JSON.stringify(HealthContextInputSchema)) as JsonValue}],
    availableActions: (Object.entries(ACTION_PAYLOAD_SCHEMAS) as [ActionType, unknown][]).filter(([name]) => !name.startsWith('reminder.')).map(([name, payloadSchema]) => ({ name, version: 1, payloadSchema: JSON.parse(JSON.stringify(payloadSchema)) as JsonValue })),
    priorReceipts: [{ receiptRef: 'receipt-fictional-meal', proposalKey: 'meal', action: 'health_event.record', status: 'succeeded', result: { summary: '虚构午餐：一碗粥。' } }],
    previousRunReceipts: [], toolResults: [],
  };
}

export async function runHarnessCli(argv: readonly string[], write: (value: string) => void = value => process.stdout.write(`${value}\n`)): Promise<number> {
  try {
    const [command, path, ...flags] = argv;
    if (!path || !['validate', 'preview'].includes(command ?? '')) throw new Error('HARNESS_ARGUMENTS_INVALID');
    const profile = await loadHarnessProfileFile(path,['health_context.search']), snapshot = snapshotHarnessProfile(profile);
    if (command === 'validate') {
      if (flags.length) throw new Error('HARNESS_ARGUMENTS_INVALID');
      write(JSON.stringify({ schemaVersion: 1, profileVersion: snapshot.profileVersion, sha256: snapshot.sha256, status: 'valid' })); return 0;
    }
    if (flags[0] !== '--fixture' || flags[1] !== 'meal' || (flags.length !== 2 && (flags.length !== 4 || flags[2] !== '--phase' || !['decision', 'finalResponse'].includes(flags[3] ?? '')))) throw new Error('HARNESS_ARGUMENTS_INVALID');
    const phase = flags[3] === 'finalResponse' ? 'finalResponse' : 'decision';
    const fixture=mealFixture();fixture.availableTools=fixture.availableTools.filter(tool=>profile.tools.decision.includes(tool.name));
    const {messages, dialogue, ...report} = assembleHarnessTurn(profile, phase, fixture);
    write(JSON.stringify({ schemaVersion: 1, fixture: 'meal', profileVersion: snapshot.profileVersion, sha256: snapshot.sha256, ...report, messages: dialogue ? [messages[0], ...dialogue] : messages }, null, 2)); return 0;
  } catch {
    // Never echo parser errors: invalid JSON may contain secrets or family text.
    write(JSON.stringify({ schemaVersion: 1, errorCode: 'HARNESS_CONFIG_OR_ARGUMENTS_INVALID' })); return 2;
  }
}
