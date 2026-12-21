import type { ModelTurnOutput } from '../../../contracts/src/model-turn';
import type { ModelTurnRequest } from './types';

export function needsFamilyClarification(request: ModelTurnRequest) {
  const scope = request.memberScope;
  if (!scope?.kinship || scope.status === 'resolved') return false;
  // A hypothetical discussion can mention a relative without needing their health records.
  // The assembler still withholds retrieval, tools and actions for every unresolved title.
  const text = request.messages.find(m => m.evidenceRef === request.currentMessageRef)?.text ?? '';
  const personal = /记录|记一下|记下|保存|更正|修改|删除|撤回|查询|查查|查一下|近况|最近.{0,12}(?:怎样|怎么样|如何)|头疼|头痛|发烧|发热|(?:今天|昨晚|昨天|刚才).{0,8}(?:睡|吃|喝|跑)|体重|体温|血压|长高|身高|报告|病历|用药|过敏史/u.test(text);
  const discussion = /如果|假设|假如|要是|比如|怎么安排|怎么分|怎么解释|讲明白|想|打算|建议|准备|计划|适合|通常|一般|应该|能不能|可以吗/u.test(text);
  return personal || (scope.status === 'ambiguous' && !discussion);
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Only trust the tool's typed envelope. A duplicate display name cannot prove ownership.
function owners(request: ModelTurnRequest, target: string): string[] {
  if (request.dietEdit?.targetRef === target) return [request.dietEdit.memberRef];
  const record = request.retrievedContext?.find(row => row.targetRef === target);
  if (record) return record.memberRefs;
  for (const result of request.toolResults) {
    if (result.status !== 'succeeded' || !object(result.data) ||
        result.data.source !== 'household_health_records' || !Array.isArray(result.data.records)) continue;
    for (const row of result.data.records) {
      if (!object(row) || row.targetRef !== target || !Array.isArray(row.members)) continue;
      const refs: string[] = [];
      for (const label of row.members) {
        const matches = request.members.filter(m => m.label === label);
        if (matches.length !== 1) return [];
        refs.push(matches[0]!.memberRef);
      }
      return refs;
    }
  }
  return [];
}

/** Check the entire batch before any tool or business service can run. */
export function familyScopeConflict(request: ModelTurnRequest, output: ModelTurnOutput): boolean {
  const scope = request.memberScope;
  if (!scope?.kinship || output.kind === 'final_response') return false;
  const allowed = new Set(scope.targetMemberRefs);
  const accepts = (refs: unknown) => Array.isArray(refs) && refs.length > 0 && refs.every(ref => allowed.has(ref));
  if (output.kind === 'tool_requests') {
    return output.requests.some(tool => tool.tool === 'health_context.search' &&
      (!object(tool.arguments) || !accepts(tool.arguments.relatedMemberRefs)));
  }
  return output.proposals.some(({payload}) => {
    if ('target' in payload && !accepts(owners(request, payload.target.targetRef))) return true;
    if ('replace' in payload && payload.replace.relatedMemberRefs && !accepts(payload.replace.relatedMemberRefs)) return true;
    if ('relatedMemberRefs' in payload) return !accepts(payload.relatedMemberRefs);
    if ('commonEvent' in payload) return !accepts(payload.commonEvent.relatedMemberRefs);
    if ('applicableMemberRefs' in payload && payload.applicableMemberRefs) return !accepts(payload.applicableMemberRefs);
    if ('confirmationRef' in payload) {
      const original = request.pendingConfirmations.find(p => p.confirmationRef === payload.confirmationRef)?.payload;
      if (!object(original) || !accepts(original.relatedMemberRefs)) return true;
      if (payload.decision === 'modify') {
        return !object(payload.modifiedPayload) || !accepts(payload.modifiedPayload.relatedMemberRefs);
      }
    }
    return false;
  });
}
