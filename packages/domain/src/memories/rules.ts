import type { JsonValue } from '../../../contracts/src/common';
/** Extend these reviewed classifications deliberately; unknown health facts stay pending. */
export const ORDINARY_FACT_FIELDS: ReadonlySet<string> = new Set(['diet', 'sleep', 'exercise', 'symptom', 'daily_health', 'plan', 'preference']);
export const CRITICAL_FACT_FIELDS: ReadonlySet<string> = new Set(['medication', 'medication_name', 'drug_name', 'dose', 'dosage', 'allergy', 'allergies', 'examination_result', 'lab_result', 'measurement', 'medical', 'blood_pressure', 'blood_glucose', 'temperature', 'height', 'weight', 'body_weight', 'diagnosis']);
const normalize = (value: string) => value.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`).replaceAll('-', '_');
const routineMeasurements = new Set(['weight', 'height', 'temperature', 'blood_pressure', 'blood_glucose']);
const discriminators = new Set(['field_type', 'kind', 'event_kind', 'schema', 'metric', 'measurement']);
/** These bounds detect malformed values, not normal/abnormal medical ranges. */
function clearRoutineMeasurement(content: JsonValue, outerKind?: string): boolean {
  if (content === null || typeof content !== 'object' || Array.isArray(content)) return false;
  const types = new Set<string>();
  if (outerKind && routineMeasurements.has(outerKind)) types.add(outerKind);
  for (const [key, value] of Object.entries(content)) if (discriminators.has(normalize(key))) {
    if (typeof value !== 'string') return false;
    const type = normalize(value);
    if (type === 'measurement') continue;
    if (!routineMeasurements.has(type)) return false;
    types.add(type);
  }
  if (types.size !== 1 || typeof content.unit !== 'string') return false;
  const type = [...types][0]!, unit = content.unit.trim().toLowerCase();
  const between = (value: JsonValue | undefined, min: number, max: number) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
  if (type === 'weight') {
    if (['kg', '公斤', '千克'].includes(unit)) return between(content.value, 0.1, 500);
    if (['g', '克'].includes(unit)) return between(content.value, 100, 500_000);
    if (unit === '斤') return between(content.value, 0.2, 1000);
  }
  if (type === 'height') {
    if (['cm', '厘米'].includes(unit)) return between(content.value, 20, 300);
    if (['m', '米'].includes(unit)) return between(content.value, 0.2, 3);
  }
  if (type === 'temperature') {
    if (['c', '°c', '℃', '摄氏度'].includes(unit)) return between(content.value, 25, 45);
    if (['f', '°f', '℉', '华氏度'].includes(unit)) return between(content.value, 77, 113);
  }
  if (type === 'blood_pressure' && ['mmhg', '毫米汞柱'].includes(unit)) return between(content.systolic, 50, 300) && between(content.diastolic, 20, 200) && Number(content.systolic) > Number(content.diastolic);
  if (type === 'blood_glucose') {
    if (['mmol/l', '毫摩尔/升'].includes(unit)) return between(content.value, 0.5, 40);
    if (['mg/dl', '毫克/分升'].includes(unit)) return between(content.value, 10, 720);
  }
  return false;
}
/** Only a directly reported, recognisable exercise load can use the ambiguous key weight. */
function clearTrainingLoad(content: Record<string, JsonValue>, value: JsonValue): boolean {
  const named = ['name', 'exercise', 'activity'].some(key => typeof content[key] === 'string' && String(content[key]).trim().length > 0);
  const repetitions = ['reps', 'repetitions', 'sets'].some(key => typeof content[key] === 'number' && Number(content[key]) > 0);
  if (!named && !repetitions) return false;
  const quantity = value && typeof value === 'object' && !Array.isArray(value) ? value : { value, unit: content.unit };
  return typeof quantity.value === 'number' && Number.isFinite(quantity.value) && quantity.value >= 0
    && typeof quantity.unit === 'string' && ['kg', '公斤', '千克', 'g', '克', '斤', 'lb', 'lbs', '磅'].includes(quantity.unit.trim().toLowerCase());
}
function inspectContent(content: JsonValue, allowRoutine = false, allowTraining = false): { critical: boolean; unknownType: boolean; ordinary: boolean } {
  if (content === null || typeof content !== 'object') return { critical: false, unknownType: false, ordinary: false };
  const clearMeasurement = allowRoutine && clearRoutineMeasurement(content);
  let critical = false, unknownType = false, ordinary = clearMeasurement;
  for (const [key, value] of Object.entries(content)) {
    const field = normalize(key);
    if (field === 'sensitivity' && value === 'critical') critical = true;
    if (CRITICAL_FACT_FIELDS.has(field) && !(field === 'measurement' && clearMeasurement && typeof value === 'string')
      && !(field === 'weight' && allowTraining && !Array.isArray(content) && clearTrainingLoad(content, value))) critical = true;
    if (discriminators.has(field)) {
      const kind = typeof value === 'string' ? normalize(value) : '';
      if (CRITICAL_FACT_FIELDS.has(kind)) {
        if (!clearMeasurement || (kind !== 'measurement' && !routineMeasurements.has(kind))) critical = true;
      }
      else if (ORDINARY_FACT_FIELDS.has(kind)) ordinary = true;
      else unknownType = true;
    }
    const nested = inspectContent(value, false, allowTraining);
    critical ||= nested.critical;
    unknownType ||= nested.unknownType;
  }
  return { critical, unknownType, ordinary };
}
export function requiresConfirmation(input: { kind: string; content: JsonValue; sensitivity?: string; statementKind?: string }): boolean {
  const kind = normalize(input.kind);
  const routine = (routineMeasurements.has(kind) || ['measurement', 'health_fact', 'profile'].includes(kind)) && clearRoutineMeasurement(input.content, kind);
  const training = kind === 'exercise' && ['self_report', 'family_report'].includes(input.statementKind ?? '');
  const classification = inspectContent(input.content, routine, training);
  if (input.sensitivity === 'critical' || (CRITICAL_FACT_FIELDS.has(kind) && !routine) || classification.critical || classification.unknownType) return true;
  if (routine) return !['self_report', 'family_report'].includes(input.statementKind ?? '');
  if (kind === 'health_fact' || kind === 'profile') return !classification.ordinary;
  return !ORDINARY_FACT_FIELDS.has(kind) && kind !== 'family_knowledge';
}
/** Evidence must be a direct command in the current user's original message. */
export function hasExplicitSharingIntent(text: string): boolean {
  return /^(?:请|帮我|请帮我)?(?:记录到家庭|全家都记住|加入家庭公共知识|记入家庭公共知识)[：:，,\s]/u.test(text.trim());
}
