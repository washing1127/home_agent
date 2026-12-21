import { expect, test, vi } from 'vitest';
import { parseOrThrow, type JsonValue } from '../../contracts/src/common';
import { ModelNutritionEstimatesSchema, type NutritionEstimate } from '../../contracts/src/nutrition';
import type { DailyDietContext } from '../src/health-insights/daily-diet-context';
import { remainingNutritionContext, validateNutritionArchive } from '../src/nutrition/archive';
import { combineFoodEstimates, splitFoodContext } from '../src/nutrition/food-parts';
import { readLabelNutrition } from '../src/nutrition/label-nutrition';
import { estimateProviderNutrition } from '../src/nutrition/provider-estimates';
import { buildNutritionSummary } from '../src/nutrition/summary';
import { runContext } from './support/agent';

const meal = (items: JsonValue[]): DailyDietContext => ({
  coverageNotes: [], groups: [{
    memberRef: 'member-1', timezone: 'Asia/Shanghai', date: '2026-01-03', complete: true, coverageNotes: [],
    items: [{ eventRef: 'diet-a', isCurrent: true, intakeStatus: 'reported', details: { items } }],
  }],
});
const liquid = { name: '虚构豆乳', amount: '一盒200ml', nutritionLabel: {
  basis: 'per100ml', energyKj: 209.2, proteinGrams: 3, carbohydrateGrams: 5, fatGrams: 2,
} };
const bread = { name: '虚构面包', quantity: 40, unit: '克' };
const nutrients = { energyKcal: 120, proteinGrams: 4, fatGrams: 2, carbohydrateGrams: 21.5, assumptions: '虚构参考值' };
const estimate = (eventRef: string): NutritionEstimate => ({ ...nutrients, eventRef });

test.each(['一盒200ml', '1瓶（200毫升）', '一袋 0.2L'])('whole package %s uses label units and kJ', amount => {
  const label = readLabelNutrition({ ...liquid, amount });
  expect(label?.basisValid).toBe(true);
  expect(label?.values.energyKcal).toBeCloseTo(100);
  expect(label?.values.proteinGrams).toBe(6);
});

test.each(['两盒200ml', '半盒200ml', '一盒约200ml', '一袋200克', '一盒200ml喝了一半'])('does not guess consumption for %s', amount => {
  expect(readLabelNutrition({ ...liquid, amount })?.basisValid).toBe(false);
});

test('mixes label, catalog and model food results, never a model-authored meal total', async () => {
  const context = meal([liquid, bread, { name: '虚构水果', amount: '一小碗' }]);
  const split = splitFoodContext(context);
  const refs = split.groups[0]!.items.map(item => item.eventRef);
  expect(new Set(refs).size).toBe(3);
  expect(splitFoodContext(context)).toEqual(split);
  const lookup = vi.fn(async ({ foodName }: { foodName: string }) => foodName === bread.name ? nutrients : undefined);
  const known = await estimateProviderNutrition(runContext(), split, lookup);
  expect(lookup).toHaveBeenCalledTimes(2);
  const result = combineFoodEstimates(context, known, [estimate('diet-a'), ...refs.map(estimate)]);
  expect(result.providerEstimates).toEqual([]);
  expect(result.modelEstimates[0]).toMatchObject({
    eventRef: 'diet-a', energyKcal: 340, foodItems: [
      { name: liquid.name, source: 'label', amount: liquid.amount, energyKcal: 100 },
      { name: bread.name, source: 'provider', amount: '40克', energyKcal: 120 },
      { source: 'model', amount: '一小碗', energyKcal: 120 },
    ],
  });
  expect(validateNutritionArchive(context, result)).toEqual(result);
  expect(remainingNutritionContext(context, result).groups).toHaveLength(0);
  expect(() => parseOrThrow(ModelNutritionEstimatesSchema, result.modelEstimates)).toThrow();
  const daily = buildNutritionSummary(context, result.modelEstimates, []).groups[0]!.daily!;
  expect(daily).toMatchObject({ partial: false, itemCount: 1, nutrients: { energyKcal: { value: 340 } } });
});

test('a failed model or an unusable label cannot erase known amounts or claim full coverage', () => {
  const context = meal([liquid, bread, { ...liquid, amount: '半杯' }]);
  const split = splitFoodContext(context);
  const result = combineFoodEstimates(context, [], [estimate(split.groups[0]!.items[2]!.eventRef)]);
  expect(result.providerEstimates[0]?.foodItems?.map(food => food.energyKcal)).toEqual([100,null,null]);
  const daily = buildNutritionSummary(context, [], result.providerEstimates).groups[0]!.daily;
  expect(daily).toMatchObject({ partial: true, incompleteEventRefs: ['diet-a'], nutrients: { energyKcal: { value: 100 } } });
  expect(combineFoodEstimates(meal([bread]), [], []).modelEstimates).toEqual([]);
});

test('old totals stay intact; a single new food keeps its event reference', () => {
  const old = { modelEstimates: [estimate('diet-a')], providerEstimates: [] };
  const context = meal([liquid,bread]);
  expect(validateNutritionArchive(context, old)).toEqual(old);
  expect(remainingNutritionContext(context, old).groups).toEqual([]);
  const one = meal([bread]);
  expect(splitFoodContext(one)).toEqual(one);
  expect(combineFoodEstimates(one, [], old.modelEstimates).modelEstimates[0]?.foodItems).toHaveLength(1);
});

test('split food lookups share the request budget and keep their original positions', async () => {
  const context = meal([liquid, ...Array.from({length: 6}, (_, i) => ({ ...bread, name: '虚构面包' + i }))]);
  const split = splitFoodContext(context);
  let active = 0, peak = 0;
  const lookup = vi.fn(async ({ foodName }: { foodName: string }) => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return { ...nutrients, energyKcal: Number(foodName.slice(-1)) };
  });
  const known = await estimateProviderNutrition(runContext(), split, lookup, { maxCalls: 5 });
  expect(lookup).toHaveBeenCalledTimes(5);
  expect(peak).toBe(4);
  const combined = combineFoodEstimates(context, known, []);
  expect(combined.providerEstimates[0]?.foodItems?.map(item => item.energyKcal)).toEqual([100,0,1,2,3,4,null]);
});
