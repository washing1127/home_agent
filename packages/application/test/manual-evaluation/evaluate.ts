import { isDeepStrictEqual } from 'node:util';
import { decisionReminders } from '../../src/agent/turn-reminders';
import { assembleHarnessTurn } from '../../src/agent/prompt-assembler';
import { parseHarnessProfile, snapshotHarnessProfile, type HarnessProfile } from '../../src/agent/harness-profile';
import { dialogueCases, type DialogueCase } from './dialogue-cases';
import { replayProtocol, validReply } from './protocol-replay';

// Ignore only the fixed system cue immediately before the last user turn.
// Preserve any unexpected extra roles so alignment checks fail.
export function conversationMessages(messages: readonly {role:string;content:string}[]) {
  return messages.slice(2).filter((message,index,all) =>
    index !== all.length - 2 || message.role !== 'system' ||
    !Object.values(decisionReminders).some(value => message.content === value));
}

export function matchesMessage(expected:{role:string;text:string}, wire?:{role:string;content:string}) {
  if (!wire || wire.role !== expected.role) return false;
  if (expected.role === 'user') return wire.content === expected.text;
  try {
    return isDeepStrictEqual(JSON.parse(wire.content), {
      protocol:'home-health-agent/model-turn/v1', schemaVersion:1, kind:'final_response',
      message:{text:expected.text,evidenceRefs:[],receiptRefs:[]},
    });
  } catch { return false; }
}

export function preview(item: DialogueCase, profile: HarnessProfile) {
  const turn = assembleHarnessTurn(profile, item.phase, item.request);
  return { messages: turn.dialogue ? [turn.messages[0], ...turn.dialogue] : [...turn.messages],
    estimatedInputTokens: turn.estimatedInputTokens };
}

type Issue = 'assembly' | 'current' | 'history' | 'duplicate' | 'references' | 'member' | 'time' | 'receipts' | 'budget';

// The small curated cases require their complete conversation. Do not apply this
// rule to arbitrary long chats, where summarizing older turns is intentional.
export function inspect(item: DialogueCase, profile: HarnessProfile) {
  const issues: Issue[] = [];
  const {request, id} = item;
  try {
    const {messages, estimatedInputTokens} = preview(item, profile);
    const background = messages[1]!.content;
    const body = JSON.parse(background) as {
      outputReferences: {evidenceRefs:string[]; receiptRefs:string[]};
      identity: unknown; memberScope: unknown; timeContext: unknown;
    };
    const current = request.messages.find(m => m.evidenceRef === request.currentMessageRef)!;
    const history = request.messages.filter(m => m !== current && !m.parentMessageRef);
    if (messages.at(-1)?.role !== 'user' || messages.at(-1)?.content !== current.text) issues.push('current');
    const actual = conversationMessages(messages).slice(0,-1);
    if (actual.length !== history.length || history.some((m,i) =>
      !matchesMessage(m,actual[i]))) issues.push('history');
    if (request.messages.some(m => !m.parentMessageRef && m.text &&
      (background.includes(JSON.stringify(m.text)) || messages[0]!.content.includes(m.text)))) issues.push('duplicate');
    const refs = request.messages.filter(m => m.role === 'user').map(m => m.evidenceRef);
    const choices = body.outputReferences;
    const sameSet = (a:string[], b:string[]) => a.length === b.length && a.every(ref => b.includes(ref));
    if (!sameSet(refs, choices.evidenceRefs)) issues.push('references');
    if (!sameSet(request.priorReceipts.map(r => r.receiptRef), choices.receiptRefs)) issues.push('receipts');
    if (!isDeepStrictEqual(body.identity,request.identity) ||
        !isDeepStrictEqual(body.memberScope,request.memberScope)) issues.push('member');
    if (!isDeepStrictEqual(body.timeContext,request.timeContext)) issues.push('time');
    if (estimatedInputTokens > profile.limits.maxInputTokens) issues.push('budget');
    return {id, issues, bytes: Buffer.byteLength(JSON.stringify(messages))};
  } catch {
    issues.push('assembly');
    return {id, issues, bytes: 0};
  }
}

function evaluate(profile: HarnessProfile, cases: DialogueCase[]) {
  const results = cases.map(item => inspect(item,profile));
  return {
    profileHash: snapshotHarnessProfile(profile).sha256,
    historyBudget: profile.context.sections.find(section => section.name === 'recentMessages')?.maxTokens ?? 0,
    cases: results.length, bytes: results.reduce((n,row) => n + row.bytes,0),
    failures: results.filter(row => row.issues.length),
  };
}

// Never relax the total budget or take space from another section.
export function iterate(profile: HarnessProfile) {
  const reserved = new Set(['reverse-question','unsupported-family-claim','weight-reaction']);
  const training = dialogueCases.filter(item => !reserved.has(item.id));
  const holdout = dialogueCases.filter(item => reserved.has(item.id));
  const baseline = evaluate(profile,training);
  const trials: ReturnType<typeof evaluate>[] = [];
  let proposal: HarnessProfile | undefined;
  const room = profile.limits.maxInputTokens - profile.context.sections.reduce((n,s) => n+s.maxTokens,0);
  const ceiling = Math.min(16384, baseline.historyBudget + room);
  if (baseline.historyBudget && baseline.failures.some(f => f.issues.includes('history'))) {
    for (const limit of [512,1024,2048,4096,8192,16384]) {
      if (limit <= baseline.historyBudget) continue;
      const candidate = structuredClone(profile);
      const section = candidate.context.sections.find(s => s.name === 'recentMessages')!;
      section.maxTokens = Math.min(limit,ceiling);
      if (section.maxTokens <= baseline.historyBudget) break;
      const checked = parseHarnessProfile(candidate,profile.tools.decision);
      const result = evaluate(checked,training);
      trials.push(result);
      if (!result.failures.length) { proposal = checked; break; }
      if (limit >= ceiling) break;
    }
  }
  const validation = evaluate(proposal ?? profile, holdout);
  const accepted = proposal && validation.failures.length === 0;
  return {
    baseline, trials, validation,
    decision: accepted ? 'recommend' : baseline.failures.length || validation.failures.length ? 'blocked' : 'keep',
    patch: accepted ? {section:'recentMessages', maxTokens:validation.historyBudget} : null,
  };
}

export async function evaluateOffline(profile: HarnessProfile) {
  const context = iterate(profile);
  const tested = structuredClone(profile);
  if (context.patch) tested.context.sections.find(s => s.name === 'recentMessages')!.maxTokens = context.patch.maxTokens;
  const recovered = await replayProtocol([' \n ', validReply],tested);
  const persistent = await replayProtocol([' ', '\t'],tested);
  const badJson = await replayProtocol(['{bad',validReply],tested);
  const withStatus = JSON.stringify({...JSON.parse(validReply),dietWriteStatus:'not_requested'});
  const missingDiet = tested.skills?.diet?.enabled === false ? null : await replayProtocol([validReply,withStatus],tested,'topic-clarification');
  const dietChecks = missingDiet === null || (missingDiet.calls === 2 && missingDiet.dietRepair && missingDiet.sameDialogue &&
    missingDiet.status === 'completed' && missingDiet.events === 0 &&
    missingDiet.publicationsBeforeCall[1] === 0 && missingDiet.publications.at(-1) === 1);
  const checks = dietChecks && [recovered,persistent,badJson].every(r =>
    r.calls === 2 && r.sameContext && r.events === 0 && r.publications[0] === 0) &&
    recovered.changedInstruction && recovered.errors[0] === 'provider_blank_response' &&
    persistent.changedInstruction && persistent.errors.join(',') === 'provider_blank_response,provider_blank_response' &&
    persistent.status === 'failed_retryable' && persistent.publications[1] === 0 &&
    badJson.changedInstruction && badJson.errors[0] === 'provider_invalid_json' &&
    [recovered,badJson].every(r => r.status === 'completed' && r.publications[1] === 1);
  return {mode:'offline', realTurns:null, context: checks ? context : {...context,decision:'blocked',patch:null}, protocol:{checks,recovered,persistent,badJson,missingDiet},
    passed:checks && context.decision === 'keep'};
}
