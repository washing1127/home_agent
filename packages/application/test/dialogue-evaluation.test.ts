import { expect, test } from 'vitest';
import { defaultHarnessProfile } from '../src/agent/harness-profile';
import { dialogueCases } from './manual-evaluation/dialogue-cases';
import { evaluateOffline, iterate, preview } from './manual-evaluation/evaluate';
import { replayProtocol, validReply } from './manual-evaluation/protocol-replay';

function tinyHistory() {
  const profile = defaultHarnessProfile();
  profile.context.sections.find(s => s.name === 'recentMessages')!.maxTokens = 16;
  return profile;
}

test('default offline gate checks production requests and retries without publishing private test content',async () => {
  const report = await evaluateOffline(defaultHarnessProfile(['health_context.search']));
  expect(report).toMatchObject({passed:true, realTurns:null, context:{decision:'keep', patch:null},
    protocol:{checks:true, persistent:{status:'failed_retryable',publications:[0,0]},
      recovered:{changedInstruction:true,sameContext:true,publications:[0,1]}}});
  for (const item of dialogueCases) {
    expect(JSON.stringify(report)).not.toContain(item.request.messages.at(-1)!.text);
  }
});

test('bounded search restores missing history and independently checks held out cases',async () => {
  const profile = tinyHistory(), original = structuredClone(profile);
  const report = await evaluateOffline(profile);
  expect(report.context.baseline.failures.some(f => f.issues.includes('history'))).toBe(true);
  expect(report.context.decision).toBe('recommend');
  expect(report.context.validation.failures).toEqual([]);
  expect(report.context.trials.length).toBeLessThanOrEqual(6);
  expect(report.context.validation.cases).toBeGreaterThan(0);
  expect(report.context.validation.cases + report.context.baseline.cases).toBe(dialogueCases.length);
  expect(profile).toEqual(original);
  expect(report.passed).toBe(false);
  profile.context.sections.find(s => s.name === 'recentMessages')!.maxTokens = report.context.patch!.maxTokens;
  expect(iterate(profile).decision).toBe('keep');
});

test('no available budget or disabled history blocks changes',() => {
  const profile = tinyHistory();
  profile.limits.maxInputTokens = profile.context.sections.reduce((n,s)=>n+s.maxTokens,0);
  expect(iterate(profile)).toMatchObject({decision:'blocked',trials:[],patch:null});
  profile.context.sections = profile.context.sections.filter(s=>s.name !== 'recentMessages');
  expect(iterate(profile)).toMatchObject({decision:'blocked',trials:[],patch:null});
});

test('schema errors stay separate from blank responses',async () => {
  const result = await replayProtocol(['{}',validReply]);
  expect(result).toMatchObject({errors:['provider_invalid_schema'], changedInstruction:false,
    sameContext:true, publications:[0,1], events:0});
});

test('the exported conversation ends with the original question and has no duplicate history',() => {
  const item = dialogueCases.find(c=>c.id==='reverse-question')!;
  const {messages} = preview(item,defaultHarnessProfile());
  expect(messages.slice(2).map(({role,content})=>({
    role, text:role==='assistant' ? JSON.parse(content).message.text : content,
  }))).toEqual(item.request.messages.map(({role,text})=>({role,text})));
  for (const m of item.request.messages) expect(messages[1]!.content).not.toContain(m.text);
});

test('a regression in the reserved set vetoes a passing candidate',() => {
  const profile = tinyHistory();
  const reserved = dialogueCases.find(item=>item.id==='reverse-question')!;
  profile.prompts.decision += reserved.request.messages.at(-1)!.text;
  const result = iterate(profile);
  expect(result.trials.at(-1)?.failures).toEqual([]);
  expect(result.validation.failures).toContainEqual(expect.objectContaining({id:reserved.id,issues:['duplicate']}));
  expect(result.decision).toBe('blocked');
  expect(result.patch).toBeNull();
});
