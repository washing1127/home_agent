import { expect, test } from 'vitest';
import { parseHarnessProfile, renderHarnessPrompt } from '../src/agent/harness-profile';

const valid = () => ({
  schemaVersion: 1,
  profileVersion: 'family-default-1',
  prompts: { decision: '请根据本轮请求选择下一步。', finalResponse: '请说明本轮操作结果。' },
  context: { sections: [
    { name: 'currentMessage', maxTokens: 2048 },
    { name: 'members', maxTokens: 1024 },
    { name: 'currentReceipts', maxTokens: 2048 },
  ] },
  tools: { decision: ['nutrition.search'], maxCalls: 4 },
  limits: { maxInputTokens: 32768, maxTurns: 12 },
});

test('accepts a bounded versioned profile with registered tools', () => {
  expect(parseHarnessProfile(valid(), ['nutrition.search']).profileVersion).toBe('family-default-1');
});

test('renders only named placeholders while retaining JSON protocol names', () => {
  const profile = parseHarnessProfile({ ...valid(), prompts: { decision: '阶段：{{phase}}；协议：{{protocol}}', finalResponse: '请说明本轮结果。' } }, ['nutrition.search']);
  expect(renderHarnessPrompt(profile, 'decision')).toBe('阶段：decision；协议：home-health-agent/model-turn/v1');
  expect(() => parseHarnessProfile({ ...valid(), prompts: { ...valid().prompts, decision: '{{process.env.SECRET}}' } }, ['nutrition.search'])).toThrow();
});

test.each([
  ['unknown field', () => ({ ...valid(), secret: 'do-not-accept' })],
  ['duplicate section', () => ({ ...valid(), context: { sections: [...valid().context.sections, { name: 'members', maxTokens: 1024 }] } })],
  ['missing current message', () => ({ ...valid(), context: { sections: valid().context.sections.filter(section => section.name !== 'currentMessage') } })],
  ['unknown tool', () => ({ ...valid(), tools: { decision: ['unknown.search'], maxCalls: 4 } })],
  ['excessive budget', () => ({ ...valid(), limits: { maxInputTokens: 100_000_000, maxTurns: 12 } })],
])('rejects %s', (_name, change) => {
  expect(() => parseHarnessProfile(change(), ['nutrition.search'])).toThrow();
});
