import { createHash } from 'node:crypto';
import { commandSpecs, type AdminCommandSpec } from './registry';

export type AdminActor = Readonly<{ householdId: string; memberId: string; role: 'admin' | 'member'; osAccount: string }>;
export type ChangePreview = Readonly<{ targetId: string; current: string; next: string; reversible: boolean; relatedMemberIds?: readonly string[] }>;
export type AdminResult = Readonly<Record<string, unknown>>;
export interface AdminApplicationServices {
  read(command: string, input: Readonly<Record<string, string>>): Promise<AdminResult>;
  preview(command: string, input: Readonly<Record<string, string>>): Promise<ChangePreview>;
  execute(command: string, input: Readonly<Record<string, string>>, context: Readonly<{ actor: AdminActor; operationKey: string; reason: string }>): Promise<AdminResult>;
  auditFailure?(command:string,targetId:string,reason:string,result:string,osAccount:string):Promise<void>;
  auditSuccess?(command:string,targetId:string,reason:string,operationKey:string,osAccount:string):Promise<void>;
}
type LedgerEntry = Readonly<{ fingerprint: string; result: CliResult }>;
export interface OperationLedger { get(key: string): Promise<LedgerEntry | undefined>; put(key: string, entry: LedgerEntry): Promise<void> }
export class InMemoryOperationLedger implements OperationLedger {
  readonly #entries = new Map<string, LedgerEntry>();
  async get(key: string) { return this.#entries.get(key); }
  async put(key: string, entry: LedgerEntry) { this.#entries.set(key, entry); }
}
export type CliResult = Readonly<{ exitCode: 0 | 2 | 3 | 4 | 5 | 6; value?: AdminResult; errorCode?: string; replayed?: boolean }>;

function parse(argv: readonly string[]): { command: string; flags: Record<string, string>; json: boolean } {
  const [command = '', ...rest] = argv; const flags: Record<string, string> = {}; let json = false;
  for (let index = 0; index < rest.length; index += 1) {
    const key = rest[index]!; if (key === '--json') { json = true; continue; }
    if (key === '--with-sources') { flags['with-sources'] = 'true'; continue; }
    if (!key.startsWith('--') || !rest[index + 1] || rest[index + 1]!.startsWith('--')) throw new Error('INVALID_ARGUMENTS');
    flags[key.slice(2)] = rest[++index]!;
  }
  return { command, flags, json };
}
function fingerprint(command: string, flags: Record<string, string>): string {
  return createHash('sha256').update(JSON.stringify([command, Object.entries(flags).sort(([a], [b]) => a.localeCompare(b))])).digest('hex');
}
function failure(exitCode: CliResult['exitCode'], errorCode: string): CliResult { return { exitCode, errorCode }; }
function renderPreview(preview: ChangePreview, reason: string): string { return [`Target: ${preview.targetId}`, `Change: ${preview.current} -> ${preview.next}`, `Reversible: ${preview.reversible ? 'yes' : 'no'}`, `Reason: ${reason}`].join('\n'); }
const sensitiveOutputKey = /(?:invitation|invite|cookie|api.?key|secret|token|credential|attachment.?path|file.?path|health|body|content|text)/i;
const safeUsageCounterKey = /^(?:inputTokens|outputTokens|cachedInputTokens)$/;
export function safeAdminOutput(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(safeAdminOutput);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sensitiveOutputKey.test(key)&&!safeUsageCounterKey.test(key) ? '[REDACTED]' : safeAdminOutput(item)]));
}
function oneTimeInvitationOutput(value: AdminResult): AdminResult {
  const safe = safeAdminOutput(value) as AdminResult;
  return typeof value.invitationToken === 'string' ? { ...safe, invitationToken: value.invitationToken } : safe;
}
function withoutInvitationToken(value: AdminResult): AdminResult {
  const summary = { ...value };
  delete summary.invitationToken;
  return summary;
}
function print(write: (value: string) => void, value: AdminResult): void { write(JSON.stringify(value)); }
function auditTarget(flags:Readonly<Record<string,string>>,fallback:string){return flags.member??flags.invitation??flags.device??flags.memory??flags.task??flags.reminder??fallback;}

export function createAdminCli(input: Readonly<{ actor: AdminActor; services: AdminApplicationServices; ledger: OperationLedger; write?: (value: string) => void }>) {
  const write = input.write ?? (() => undefined);
  return { async run(argv: readonly string[], confirm: (prompt: string) => Promise<string> = async () => ''): Promise<CliResult> {
    if (input.actor.role !== 'admin') return failure(4, 'ADMIN_REQUIRED');
    let parsed: ReturnType<typeof parse>; try { parsed = parse(argv); } catch { return failure(2, 'INVALID_ARGUMENTS'); }
    const confirmedTarget = parsed.flags['confirm-target'];
    delete parsed.flags['confirm-target'];
    const spec: AdminCommandSpec | undefined = commandSpecs.get(parsed.command); if (!spec) return failure(2, 'UNKNOWN_COMMAND');
    if (spec.risk !== 'read' && !parsed.flags.reason?.trim()) return failure(2, 'REASON_REQUIRED');
    for (const required of spec.required) if (!parsed.flags[required]) return failure(2, `MISSING_${required.toUpperCase().replaceAll('-', '_')}`);
    if (spec.risk === 'read') { const value = safeAdminOutput(await input.services.read(parsed.command, parsed.flags)) as AdminResult; print(write, value); return { exitCode: 0, value }; }
    const reason = parsed.flags.reason?.trim() ?? ''; if (!reason) return failure(2, 'REASON_REQUIRED');
    const operationKey = parsed.flags['operation-key']?.trim() ?? ''; if (!operationKey) return failure(2, 'OPERATION_KEY_REQUIRED');
    const hash = fingerprint(parsed.command, parsed.flags), previous = await input.ledger.get(operationKey);
    if (previous) {if(previous.fingerprint===hash)return{...previous.result,replayed:true};await input.services.auditFailure?.(parsed.command,auditTarget(parsed.flags,input.actor.memberId),reason,'operation_key_conflict',input.actor.osAccount);return failure(3,'OPERATION_KEY_CONFLICT');}
    let preview:ChangePreview;try{preview=await input.services.preview(parsed.command,parsed.flags);}catch{await input.services.auditFailure?.(parsed.command,auditTarget(parsed.flags,input.actor.memberId),reason,'target_not_found',input.actor.osAccount);return failure(3,'TARGET_NOT_FOUND');}write(renderPreview(preview, reason));
    if (spec.risk === 'high') { const expected = `CONFIRM ${preview.targetId}`; if (confirmedTarget !== preview.targetId && await confirm(`Type ${expected}`) !== expected){await input.services.auditFailure?.(parsed.command,preview.targetId,reason,'confirmation_rejected',input.actor.osAccount);return failure(4, 'CONFIRMATION_MISMATCH');} }
    try {
      const value = await input.services.execute(parsed.command, parsed.flags, { actor: input.actor, operationKey, reason });
      const deliveredValue = parsed.command === 'invitations:create' ? oneTimeInvitationOutput(value) : safeAdminOutput(value) as AdminResult;
      const replayValue = parsed.command === 'invitations:create' ? withoutInvitationToken(deliveredValue) : deliveredValue;
      const result: CliResult = { exitCode: 0, value: deliveredValue };
      await input.services.auditSuccess?.(parsed.command, String(deliveredValue.targetId ?? preview.targetId), reason, operationKey, input.actor.osAccount);
      await input.ledger.put(operationKey, { fingerprint: hash, result: { exitCode: 0, value: replayValue } });
      print(write, deliveredValue);
      return result;
    } catch(error) {const code=error instanceof Error?error.message:'';await input.services.auditFailure?.(parsed.command,preview.targetId,reason,code==='TARGET_STATE_CONFLICT'?'conflict':'failed',input.actor.osAccount);return code.includes('CONFLICT')?failure(3,code):failure(5,'INFRASTRUCTURE_FAILURE'); }
  } };
}
