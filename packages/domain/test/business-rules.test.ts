import { describe, expect, it } from 'vitest';
import { assertCompositeMembers, requiresConfirmation } from '../src';

describe('关键健康事实确认规则', () => {
  it.each([
    { metric: 'weight', value: 62, unit: 'kg' },
    { fieldType: 'height', value: 170, unit: 'cm' },
    { measurement: 'temperature', value: 38.5, unit: 'C' },
    { metric: 'blood_pressure', systolic: 120, diastolic: 80, unit: 'mmHg' },
    { metric: 'blood_glucose', value: 5.6, unit: 'mmol/L' },
    { fieldType: 'measurement', metric: 'weight', value: 70, unit: 'kg' },
  ])('明确的常规测量可直接记录：$metric $fieldType $measurement', content => {
    expect(requiresConfirmation({ kind: 'measurement', content, statementKind: 'family_report' })).toBe(false);
  });

  it('明确体重仅在自报来源清楚时免确认，critical 永远覆盖免确认规则', () => {
    const content = { fieldType: 'weight', value: 62, unit: 'kg' };
    expect(requiresConfirmation({ kind: 'health_fact', content, sensitivity: 'ordinary', statementKind:'self_report' })).toBe(false);
    expect(requiresConfirmation({ kind: 'health_fact', content, sensitivity: 'ordinary' })).toBe(true);
    expect(requiresConfirmation({ kind: 'health_fact', content, sensitivity: 'critical', statementKind:'self_report' })).toBe(true);
    expect(requiresConfirmation({ kind: 'measurement', content: { ...content, sensitivity: 'critical' }, statementKind:'self_report' })).toBe(true);
  });

  it.each([
    { metric: 'weight', value: 62 }, { value: 62, unit: 'kg' },
    { metric: 'weight', value: 62, unit: 'cm' }, { metric: 'weight', value: -1, unit: 'kg' },
    { metric: 'weight', value: 1000, unit: 'kg' }, { metric: 'weight', value: '62', unit: 'kg' },
    { metric: 'unknown_metric', value: 62, unit: 'kg' },
    { metric: 'weight', fieldType: 'height', value: 62, unit: 'kg' },
    { metric: 'blood_pressure', systolic: 120, unit: 'mmHg' },
    { metric: 'blood_pressure', systolic: 70, diastolic: 90, unit: 'mmHg' },
    { metric: 'blood_glucose', value: 5.6, unit: 'mg' },
    { metric: 'temperature', value: 100, unit: 'C' },
    { metric: 'weight', value: 62, unit: 'kg', extra: { medicationName: '虚构药品' } },
    { metric: 'weight', value: 62, unit: 'kg', diagnosis: '虚构诊断' },
    { fieldType: 'examination_result', metric: 'weight', value: 62, unit: 'kg' },
  ])('类型、单位、数值不明或带临床关键事实时仍须确认', content => {
    expect(requiresConfirmation({ kind: 'measurement', content })).toBe(true);
  });

  it.each(['document_extract', 'external_data'])('从%s提取的测量继续确认', statementKind => {
    expect(requiresConfirmation({ kind: 'measurement', content: { metric: 'weight', value: 62, unit: 'kg' }, statementKind })).toBe(true);
  });

  it.each(['medical', 'diagnosis', 'examination_result', 'unknown_fact'])('明确测量不能解除外层%s分类的确认要求', kind => {
    expect(requiresConfirmation({kind,content:{metric:'weight',value:62,unit:'kg'}})).toBe(true);
  });

  it('普通饮食陈述可以直接生效', () => {
    expect(requiresConfirmation({ kind: 'health_fact', content: { fieldType: 'diet', text: '午餐吃了半碗米饭' }, sensitivity: 'ordinary' })).toBe(false);
  });

  it.each([
    { fieldType: 'measurement', value: 38.5 },
    { fieldType: 'medical', text: '虚构医嘱' },
    { fieldType: 'medication', drugName: '虚构药品' },
    { fieldType: 'dosage', value: 2, unit: '片' },
    { fieldType: 'allergy', substance: '花生' },
    { fieldType: 'examination_result', value: 5.8, unit: 'mmol/L' },
  ])('模型将关键字段标为 ordinary 仍须确认：$fieldType', (content) => {
    expect(requiresConfirmation({ kind: 'health_fact', content, sensitivity: 'ordinary' })).toBe(true);
  });

  it('明确的 critical 候选始终等待确认', () => {
    expect(requiresConfirmation({ kind: 'health_fact', content: { text: '需要确认的事实' }, sensitivity: 'critical' })).toBe(true);
  });
});

describe('共同事件成员归属', () => {
  it('个人明细可以覆盖相关成员的子集', () => {
    expect(() => assertCompositeMembers(['parent', 'child'], ['child'])).not.toThrow();
  });

  it('个人明细不能引入共同事件之外的成员', () => {
    assertCompositeMembers(['parent', 'child'], ['child']);
    expect(() => assertCompositeMembers(['parent', 'child'], ['outsider'])).toThrow();
  });

  it('拒绝重复个人明细，防止同一成员被重复写入', () => {
    assertCompositeMembers(['parent', 'child'], ['child']);
    expect(() => assertCompositeMembers(['parent', 'child'], ['child', 'child'])).toThrow();
  });
});

describe('健康事实分类不默认放行未知JSON', () => {
  it.each([
    { fieldType: 'medication_name', value: '虚构药名' },
    { fieldType: 'blood_pressure', systolic: 120 },
    { medication_name: '虚构药名' },
    { blood_pressure: { systolic: 120 } },
    { fieldType: 'unknown_future_fact', value: 1 },
    { text: '未分类健康描述' },
  ])('未知或关键健康事实等待确认：$fieldType', (content) => {
    expect(requiresConfirmation({ kind: 'health_fact', content, sensitivity: 'ordinary' })).toBe(true);
  });
});

describe('训练负重按运动语境分类', () => {
  it.each([
    { exercises: [{ name: '虚构划船', sets: [{ weight: 32, unit: 'kg', reps: 8 }] }] },
    { exercise: '虚构推举', weight: 18, unit: 'kg', sets: 3, reps: 9 },
    { name: '虚构负重行走', weight: { value: 12, unit: 'kg' }, durationMinutes: 5 },
  ])('明确的自报训练负重不作为体重待确认', content => {
    expect(requiresConfirmation({ kind: 'exercise', content, statementKind: 'self_report' })).toBe(false);
    expect(requiresConfirmation({ kind: 'exercise', content, statementKind: 'family_report' })).toBe(false);
  });

  it.each([
    { metric: 'weight', value: 65, unit: 'kg' },
    { bodyWeight: 65, unit: 'kg' },
    { name: '虚构划船', weight: 30, unit: 'kg', diagnosis: '虚构诊断' },
    { name: '虚构划船', weight: 30, unit: 'kg', extra: { medicationName: '虚构药名' } },
    { name: '虚构划船', weight: 30, unit: 'kg', sensitivity: 'critical' },
    { name: '虚构划船', weight: 30, unit: 'kg', metric: 'unknown_future_fact' },
    { name: '虚构划船', weight: -30, unit: 'kg' },
    { name: '虚构划船', weight: 30, unit: 'unknown' },
    { weight: 30, unit: 'kg' },
  ])('运动外层不能豁免身体指标、医疗事实或含混负重', content => {
    expect(requiresConfirmation({ kind: 'exercise', content, statementKind: 'self_report' })).toBe(true);
  });

  it.each(['document_extract', 'external_data', undefined])('非本人或家人直接陈述的负重继续确认：%s', statementKind => {
    expect(requiresConfirmation({ kind: 'exercise', content: { name: '虚构划船', weight: 30, unit: 'kg', reps: 8 }, ...(statementKind ? { statementKind } : {}) })).toBe(true);
  });
});
