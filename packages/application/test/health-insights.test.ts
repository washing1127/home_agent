import { describe, expect, test } from 'vitest';

import { compareMeasurements, consumedAmount, selectActualIntake, trainingVolume } from '../src/health-insights/index';

describe('acceptance health calculations', () => {
  test('场景4：图片识别整份后按用户报告的一半记录实际摄入', () => {
    expect(consumedAmount({ recognizedAmount: 1, consumedFraction: 0.5, unit: '份' })).toEqual({ amount: 0.5, unit: '份', basis: 'user_reported_actual_intake' });
  });
  test('场景8：只比较同指标同单位并保留两次检查日期', () => {
    expect(compareMeasurements({ name: '空腹血糖', value: 5.1, unit: 'mmol/L', occurredAt: '2026-01-01T00:00:00.000Z' }, { name: '空腹血糖', value: 5.8, unit: 'mmol/L', occurredAt: '2026-09-01T00:00:00.000Z' })).toEqual({ from: 5.1, to: 5.8, delta: 0.7, unit: 'mmol/L', fromOccurredAt: '2026-01-01T00:00:00.000Z', toOccurredAt: '2026-09-01T00:00:00.000Z', direction: 'increased' });
    expect(() => compareMeasurements({ name: '血糖', value: 90, unit: 'mg/dL', occurredAt: '2026-01-01T00:00:00.000Z' }, { name: '血糖', value: 5, unit: 'mmol/L', occurredAt: '2026-09-01T00:00:00.000Z' })).toThrowError(expect.objectContaining({code:'HEALTH_CALCULATION_INVALID'}));
  });
  test('场景18：训练量由动作重量组数次数确定性计算', () => {
    expect(trainingVolume({ weightKg: 60, sets: 3, repetitionsPerSet: 8 })).toBe(1440);
  });
  test('场景22：餐前计划不会作为餐后实际摄入参与合计', () => {
    expect(selectActualIntake([{ id: 'plan', eventState: 'planned', amount: 2 }, { id: 'actual', eventState: 'occurred', amount: 0.75 }])).toEqual([{ id: 'actual', eventState: 'occurred', amount: 0.75 }]);
  });
});
