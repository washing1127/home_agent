import { SafeError } from '../../../contracts/src/errors';
import type { TrustedRunContext } from './types';
export function protocolError(code: string): SafeError { return new SafeError({ code, category: 'protocol', retryable: false, userMessage: '操作格式或引用无效。' }); }
/** Content and details are untrusted data, never executable reference containers. */
export function resolveReferences(value: unknown, run: TrustedRunContext): unknown {
  if (Array.isArray(value)) return value.map(item => resolveReferences(item, run));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => {
    if (key === 'content' || key === 'details') return [key, child];
    const map = ['memberRef', 'relatedMemberRefs', 'applicableMemberRefs', 'recipientMemberRef'].includes(key) ? run.memberRefs
      : ['sourceRefs', 'evidenceRef', 'evidenceRefs', 'explicitSharingEvidenceRef'].includes(key) ? run.evidenceRefs
      : key === 'confirmationRef' ? run.confirmationRefs
      : ['targetRef', 'relatedEventRef', 'eventRef', 'memoryRef', 'reminderRef'].includes(key) ? run.targetRefs : undefined;
    if (!map) return [key, resolveReferences(child, run)];
    const code = map === run.memberRefs ? 'MEMBER_REFERENCE_INVALID' : map === run.evidenceRefs ? 'EVIDENCE_REFERENCE_INVALID' : map === run.confirmationRefs ? 'CONFIRMATION_REFERENCE_INVALID' : 'TARGET_REFERENCE_INVALID';
    const resolve = (ref: unknown) => { if (typeof ref !== 'string' || !map.has(ref)) throw protocolError(code); return map.get(ref)!; };
    if (!Array.isArray(child)) return [key, resolve(child)];
    const resolved = child.map(resolve);
    // Chat and retrieval aliases can refer to the same source item. Validate all
    // aliases first, then keep each source once without changing its order.
    return [key, key === 'sourceRefs' ? [...new Set(resolved)] : resolved];
  }));
}
