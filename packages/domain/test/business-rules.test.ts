import { describe, expect, it } from 'vitest';
import { assertCompositeMembers, requiresConfirmation } from '../src';

describe('关键健康事实确认规则', () => {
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
