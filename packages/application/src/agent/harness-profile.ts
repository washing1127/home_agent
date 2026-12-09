import { Type, type Static } from '@sinclair/typebox';
import { parseOrThrow, StrictObject } from '../../../contracts/src/common';
import example from '../../../../config/examples/harness-profile.json';
import { fingerprint } from '../ports/context';

const SectionNameSchema = Type.Union([
  Type.Literal('currentMessage'), Type.Literal('recentMessages'), Type.Literal('members'),
  Type.Literal('pendingConfirmations'), Type.Literal('retrievedContext'),
  Type.Literal('toolResults'), Type.Literal('currentReceipts'), Type.Literal('conversationSummary'),
]);
export const HarnessProfileSchema = StrictObject({
  schemaVersion: Type.Literal(1),
  profileVersion: Type.String({ minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$' }),
  skills: Type.Optional(StrictObject({ diet: Type.Optional(StrictObject({ enabled: Type.Boolean(), instructions: Type.Optional(Type.String({minLength:1,maxLength:8_000})) })), familyUpdates: Type.Optional(StrictObject({ enabled: Type.Boolean(), instructions: Type.Optional(Type.String({minLength:1,maxLength:8_000})) })) })),
  prompts: StrictObject({
    decision: Type.String({ minLength: 1, maxLength: 16_000 }),
    finalResponse: Type.String({ minLength: 1, maxLength: 16_000 }),
  }),
  context: StrictObject({ sections: Type.Array(StrictObject({ name: SectionNameSchema, maxTokens: Type.Integer({ minimum: 1, maximum: 16_384 }) }), { minItems: 3, maxItems: 8 }) }),
  tools: StrictObject({ decision: Type.Array(Type.String({ minLength: 1, maxLength: 128 }), { maxItems: 16, uniqueItems: true }), maxCalls: Type.Integer({ minimum: 0, maximum: 8 }) }),
  limits: StrictObject({ maxInputTokens: Type.Integer({ minimum: 4096, maximum: 65_536 }), maxTurns: Type.Integer({ minimum: 1, maximum: 16 }) }),
});

export type HarnessProfile = Static<typeof HarnessProfileSchema>;
export const HarnessSnapshotSchema = StrictObject({ profile: HarnessProfileSchema, profileVersion: Type.String({ maxLength: 64 }), sha256: Type.String({ pattern: '^[a-f0-9]{64}$' }) });
export type HarnessSnapshot = Static<typeof HarnessSnapshotSchema>;
export function snapshotHarnessProfile(profile: HarnessProfile): HarnessSnapshot {
  return { profile: structuredClone(profile), profileVersion: profile.profileVersion, sha256: fingerprint(profile) };
}
export function restoreHarnessSnapshot(value: unknown, registeredTools: readonly string[]): HarnessSnapshot {
  const snapshot = parseOrThrow(HarnessSnapshotSchema, value);
  if (snapshot.profileVersion !== snapshot.profile.profileVersion || fingerprint(snapshot.profile) !== snapshot.sha256) throw new Error('HARNESS_SNAPSHOT_MISMATCH');
  return { ...snapshot, profile: parseHarnessProfile(snapshot.profile, registeredTools) };
}
export function defaultHarnessProfile(registeredTools: readonly string[] = []): HarnessProfile {
  const profile=parseHarnessProfile(example, registeredTools);
  if(registeredTools.includes('health_context.search'))profile.tools.decision.push('health_context.search');
  return profile;
}
const PLACEHOLDERS = { protocol: 'home-health-agent/model-turn/v1', decision: 'decision', finalResponse: 'finalResponse' } as const;

export function renderHarnessPrompt(profile: HarnessProfile, phase: 'decision' | 'finalResponse'): string {
  return profile.prompts[phase].replace(/{{\s*(\w+)\s*}}/g, (_match, name: string) => name === 'phase' ? PLACEHOLDERS[phase] : name === 'protocol' ? PLACEHOLDERS.protocol : '');
}

export function parseHarnessProfile(value: unknown, registeredTools: readonly string[]): HarnessProfile {
  const profile = parseOrThrow(HarnessProfileSchema, value);
  const names = profile.context.sections.map(section => section.name);
  if (new Set(names).size !== names.length) throw new Error('HARNESS_DUPLICATE_SECTION');
  for (const required of ['currentMessage', 'members', 'currentReceipts']) {
    if (!names.includes(required as typeof names[number])) throw new Error('HARNESS_REQUIRED_SECTION_MISSING');
  }
  if (profile.context.sections.reduce((sum, section) => sum + section.maxTokens, 0) > profile.limits.maxInputTokens) throw new Error('HARNESS_SECTION_BUDGET_EXCEEDED');
  if (profile.tools.decision.some(name => !registeredTools.includes(name))) throw new Error('HARNESS_TOOL_NOT_REGISTERED');
  for (const prompt of Object.values(profile.prompts)) {
    for (const match of prompt.matchAll(/{{([\s\S]*?)}}/g)) {
      if (!['phase', 'protocol'].includes(match[1]?.trim() ?? '')) throw new Error('HARNESS_UNKNOWN_PLACEHOLDER');
    }
    if (/[{}]{2}/.test(prompt.replace(/{{\s*(?:phase|protocol)\s*}}/g, ''))) throw new Error('HARNESS_INVALID_PLACEHOLDER');
  }
  return structuredClone(profile);
}
