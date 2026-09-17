import type { JsonValue } from '../../../contracts/src/common';
/** Extend these reviewed classifications deliberately; unknown health facts stay pending. */
export const ORDINARY_FACT_FIELDS: ReadonlySet<string> = new Set(['diet', 'sleep', 'exercise', 'symptom', 'daily_health', 'plan', 'preference']);
export const CRITICAL_FACT_FIELDS: ReadonlySet<string> = new Set(['medication', 'medication_name', 'drug_name', 'dose', 'dosage', 'allergy', 'allergies', 'examination_result', 'lab_result', 'measurement', 'medical', 'blood_pressure', 'blood_glucose', 'temperature', 'height', 'weight', 'diagnosis']);
const normalize = (value: string) => value.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`).replaceAll('-', '_');
const discriminators = new Set(['field_type', 'kind', 'event_kind', 'schema']);
function inspectContent(content: JsonValue): { critical: boolean; unknownType: boolean; ordinary: boolean } {
  if (content === null || typeof content !== 'object') return { critical: false, unknownType: false, ordinary: false };
  let critical = false, unknownType = false, ordinary = false;
  for (const [key, value] of Object.entries(content)) {
    const field = normalize(key);
    if (CRITICAL_FACT_FIELDS.has(field)) critical = true;
    if (discriminators.has(field)) {
      const kind = typeof value === 'string' ? normalize(value) : '';
      if (CRITICAL_FACT_FIELDS.has(kind)) critical = true;
      else if (ORDINARY_FACT_FIELDS.has(kind)) ordinary = true;
      else unknownType = true;
    }
    const nested = inspectContent(value);
    critical ||= nested.critical;
    unknownType ||= nested.unknownType;
  }
  return { critical, unknownType, ordinary };
}
export function requiresConfirmation(input: { kind: string; content: JsonValue; sensitivity?: string }): boolean {
  const kind = normalize(input.kind), classification = inspectContent(input.content);
  if (input.sensitivity === 'critical' || CRITICAL_FACT_FIELDS.has(kind) || classification.critical || classification.unknownType) return true;
  if (kind === 'health_fact' || kind === 'profile') return !classification.ordinary;
  return !ORDINARY_FACT_FIELDS.has(kind) && kind !== 'family_knowledge';
}
/** Evidence must be a direct command in the current user's original message. */
export function hasExplicitSharingIntent(text: string): boolean {
  return /^(?:请|帮我|请帮我)?(?:记录到家庭|全家都记住|加入家庭公共知识|记入家庭公共知识)[：:，,\s]/u.test(text.trim());
}
