import { Type, type Static } from '@sinclair/typebox';
import { InstantSchema, JsonValueRef, SafeIdentifierSchema, StrictObject, parseOrThrow, type JsonValue } from '../../../contracts/src/common';
import { protocolError } from '../agent/references';
import type { RetrievalService } from '../retrieval/service';
import type { AgentTool, ToolReferenceBindings } from './registry';
import { fingerprint } from '../ports/context';

const Category = Type.Union(['sleep', 'measurement', 'diet', 'exercise', 'symptom', 'daily_health', 'medical', 'examination', 'plan'].map(value => Type.Literal(value)));
const AbsoluteTime = Type.String({ maxLength: 35, pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,9})?(?:Z|[+-](?:0\\d|1\\d|2[0-3]):[0-5]\\d)$' });
export const HealthContextInputSchema = { ...StrictObject({
  relatedMemberRefs: Type.Array(SafeIdentifierSchema, { minItems: 1, maxItems: 32, uniqueItems: true }),
  query: Type.String({ maxLength: 200, description: '简短查询词；仅按日期或类别查找时用空字符串。' }),
  from: Type.Optional({ ...AbsoluteTime, description: '含此时刻的绝对时间；相对日期按当前消息时间和家庭时区换算。' }),
  to: Type.Optional({ ...AbsoluteTime, description: '不含此时刻的绝对时间。查一天时使用下一天的当地零点。' }),
  categories: Type.Optional(Type.Array(Category, { minItems: 1, maxItems: 9, uniqueItems: true })),
}), description: '按成员、时间、类别补查已生效健康记录和记忆；只读，不读取其他人的原始聊天。' };
const Text = Type.String({ maxLength: 4_000 });
const RecordSchema = StrictObject({
  kind: Type.Union(['health_event', 'memory', 'family_knowledge', 'summary', 'examination_item'].map(value => Type.Literal(value))),
  status: Type.Literal('effective'), members: Type.Array(Type.String({ maxLength: 256 }), { maxItems: 32 }),
  text: Text, category: Type.Optional(Type.String({ maxLength: 128 })),
  occurredAt: Type.Optional(InstantSchema), localDate: Type.Optional(Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })),
  timePrecision: Type.Optional(Type.String({ maxLength: 64 })), timezone: Type.Optional(Type.String({ maxLength: 128 })),
  eventState: Type.Optional(Type.Union(['planned', 'ongoing', 'occurred', 'cancelled'].map(value => Type.Literal(value)))),
  details: Type.Optional(JsonValueRef), memberDetails: Type.Optional(Type.Array(JsonValueRef, { maxItems: 64 })),
  sourceCount: Type.Integer({ minimum: 1, maximum: 128 }),
  targetRef: SafeIdentifierSchema, currentVersion: Type.Integer({minimum:1}),
  evidenceRefs: Type.Array(SafeIdentifierSchema,{minItems:1,maxItems:128,uniqueItems:true}),
});
type HealthRecord = Static<typeof RecordSchema>;
const OutputSchema = StrictObject({
  source: Type.Literal('household_health_records'), trust: Type.Literal('untrusted_data'),
  records: Type.Array(RecordSchema, { maxItems: 20 }),
  coverage: StrictObject({
    candidateCount: Type.Integer({ minimum: 0 }), expandedCount: Type.Integer({ minimum: 0 }), includedCount: Type.Integer({ minimum: 0 }),
    truncated: Type.Boolean(), truncationReasons: Type.Array(Type.String({ maxLength: 128 }), { maxItems: 32 }),
  }),
});

function localDate(instant?: string, timezone?: string): string | undefined {
  if (!instant || !timezone) return undefined;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(instant));
    return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)!.value).join('-');
  } catch { return undefined; }
}

function utcInstant(value: string): string {
  // Validate the stated calendar components before converting the explicit timezone offset.
  parseOrThrow(InstantSchema, value.replace(/(?:Z|[+-]\d{2}:\d{2})$/, 'Z'));
  return new Date(value).toISOString();
}

export function createHealthContextTool(dependencies: { retrieval: RetrievalService; listMembers(householdId: string): Promise<readonly { id: string; label: string }[]> }): AgentTool {
  return {
    name: 'health_context.search', version: 1, referenceBindingScope: 'household_health_records', sideEffect: 'read_only', inputSchema: HealthContextInputSchema, outputSchema: OutputSchema,
    async execute(raw, context) {
      // ToolExecutor has resolved these references; the second check enforces household membership.
      const input = parseOrThrow(HealthContextInputSchema, raw);
      const from = input.from ? utcInstant(input.from) : undefined;
      const to = input.to ? utcInstant(input.to) : undefined;
      if (from && to && from >= to) throw protocolError('HEALTH_CONTEXT_DATE_RANGE_INVALID');
      const members = new Map((await dependencies.listMembers(context.householdId)).map(member => [member.id, member.label]));
      if (input.relatedMemberRefs.some(id => !members.has(id))) throw protocolError('MEMBER_REFERENCE_INVALID');
      const result = await dependencies.retrieval.retrieve({ householdId: context.householdId, targetMemberIds: input.relatedMemberRefs, queryText: input.query, partitions: ['effective'], includeHouseholdEvents: true, ...(from ? { from } : {}), ...(to ? { to } : {}), ...(input.categories ? { categories: input.categories } : {}) });
      const referenceBindings:ToolReferenceBindings={householdId:context.householdId,targets:{},evidence:{}};
      const records: HealthRecord[] = [], reasons = new Set(result.truncationReasons);
      const coverage = () => ({ ...result.coverage, includedCount: records.length, truncated: result.truncated || reasons.size > 0, truncationReasons: [...reasons] });
      const body = () => ({ source: 'household_health_records' as const, trust: 'untrusted_data' as const, records, coverage: coverage() });
      for (const item of result.items) {
        const candidate = item.candidate;
        // The SQL path uses an exclusive upper bound; enforce it here as well for all repositories.
        if ((from || to) && (!candidate.occurredAt || (from && candidate.occurredAt < from) || (to && candidate.occurredAt >= to))) { reasons.add('date_scope_excluded'); continue; }
        const day = localDate(candidate.occurredAt, candidate.timezone);
        const targetRef=`tool-health-object-${fingerprint({householdId:context.householdId,kind:candidate.kind,id:candidate.id}).slice(0,24)}`;
        const sources=[...new Set(item.evidenceSourceIds)];
        const evidenceRefs=sources.map(sourceId=>`tool-health-evidence-${fingerprint({householdId:context.householdId,sourceId}).slice(0,24)}`);
        const memberDetails = item.memberDetails?.map(value => {
          if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
          const { memberId, ...rest } = value;
          return { ...rest, ...(typeof memberId === 'string' && members.has(memberId) ? { member: members.get(memberId)! } : {}) };
        });
        const record: HealthRecord = {
          targetRef,currentVersion:candidate.currentVersion,evidenceRefs,
          kind: candidate.kind, status: 'effective', members: candidate.memberIds.flatMap(id => members.has(id) ? [members.get(id)!] : []), text: item.text,
          ...(candidate.category ? { category: candidate.category } : {}), ...(candidate.occurredAt ? { occurredAt: candidate.occurredAt } : {}), ...(day ? { localDate: day } : {}),
          ...(candidate.timePrecision ? { timePrecision: candidate.timePrecision } : {}), ...(candidate.timezone ? { timezone: candidate.timezone } : {}),
          ...(candidate.eventState ? { eventState: candidate.eventState } : {}), ...(item.structuredData !== undefined ? { details: item.structuredData } : {}), ...(memberDetails ? { memberDetails } : {}), sourceCount: item.evidenceSourceIds.length,
        };
        if (records.length >= 20) { reasons.add('tool_output_budget'); break; }
        records.push(record);
        // Leave room for the final coverage reason and count changes; retain complete records only.
        if (Buffer.byteLength(JSON.stringify(body()), 'utf8') > 5_500) { records.pop(); reasons.add('tool_output_budget'); break; }
        referenceBindings.targets[targetRef]=candidate.id;
        evidenceRefs.forEach((ref,index)=>{referenceBindings.evidence[ref]=sources[index]!;});
      }
      return { data: parseOrThrow(OutputSchema, body()) as JsonValue, evidenceRefs: Object.keys(referenceBindings.evidence), referenceBindings };
    },
  };
}
