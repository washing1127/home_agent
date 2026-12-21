import { parseOrThrow, type JsonValue } from '../../../contracts/src/common';
import { NutritionEstimateSchema, type FoodEstimate, type NutritionEstimate } from '../../../contracts/src/nutrition';
import type { DietNutritionArchive } from '../agent/types';
import { DAILY_DIET_CONTEXT_LIMITS, type DailyDietContext, type DailyDietItem } from '../health-insights/daily-diet-context';
import { fingerprint } from '../ports/context';
import { dietFoodAmount, dietFoodItems, dietFoodName, dietFoodUnit } from './food-fields';
import { hasUnresolvedIntake } from './intake-qualifiers';
import { readLabelNutrition } from './label-nutrition';
import { NUTRIENT_KEYS, type NutrientKey } from './summary';

type Food = Record<string, JsonValue>;
const object = (value: unknown): value is Food => !!value && typeof value === 'object' && !Array.isArray(value);

function components(item: DailyDietItem) {
  if (item.intakeStatus !== 'reported' || !object(item.details) || hasUnresolvedIntake(item.details)) return [];
  const foods = dietFoodItems(item.details);
  if (foods.length > 16 || !foods.every(object)) return [];
  return foods.map((food,index) => ({
    food,
    // Only the original meal reference can be persisted. Positions distinguish repeated foods.
    ref: foods.length === 1 ? item.eventRef : 'part-' + fingerprint([item.eventRef,index]).slice(0,24),
  }));
}

/** Split only unarchived meals. Do not let missing portions in one food displace a known label in another. */
export function splitFoodContext(context: DailyDietContext): DailyDietContext {
  let remaining = DAILY_DIET_CONTEXT_LIMITS.maxTotalItems;
  const groups = context.groups.map(group => {
    let truncated = false;
    const items = group.items.flatMap(item => {
      const parts = components(item);
      const count = parts.length || 1;
      if (count > remaining) { truncated = true; return []; }
      remaining -= count;
      if (!parts.length) return [{...item, intakeStatus: 'unknown' as const}];
      if (parts.length === 1) return [item];
      return parts.map(({food,ref}) => ({ ...item, eventRef: ref, details: { items: [food] } }));
    });
    return truncated ? { ...group, items, complete: false, coverageNotes: [...group.coverageNotes, '部分餐食超出本轮估算上限。'].slice(0,32) }
      : { ...group, items };
  });
  return { ...context, groups };
}

function displayPortion(food: Food): string | null {
  const raw = dietFoodAmount(food);
  const amount = object(raw) ? dietFoodAmount(raw) : raw;
  const unit = (object(raw) ? dietFoodUnit(raw) : undefined) ?? dietFoodUnit(food);
  if (typeof amount === 'number' || (typeof amount === 'string' && amount.trim())) {
    const text = String(amount).trim();
    const suffix = typeof unit === 'string' && /^\d+(?:\.\d+)?$/u.test(text) ? unit : '';
    return (text + suffix).slice(0,256);
  }
  if (typeof food.amountText === 'string' && food.amountText.trim()) return food.amountText.trim().slice(0,256);
  return typeof food.estimatedGrams === 'number' && food.estimatedGrams > 0 ? '约' + food.estimatedGrams + '克' : null;
}

const rounded = (value: number | null) => value === null ? null : Math.round(value * 10) / 10;

function contribution(food: Food, provider?: NutritionEstimate, model?: NutritionEstimate): FoodEstimate {
  const label = readLabelNutrition(food);
  // Neither a model's source claim nor a catalog match may replace a label (including unknown fields).
  const value = label?.values ?? provider ?? model;
  const name = dietFoodName(food);
  return {
    name: typeof name === 'string' && name.trim() ? name.trim().slice(0,256) : '未命名食物',
    amount: displayPortion(food),
    source: label ? 'label' : provider ? 'provider' : model ? 'model' : 'unknown',
    energyKcal: rounded(value?.energyKcal ?? null),
    proteinGrams: rounded(value?.proteinGrams ?? null),
    carbohydrateGrams: rounded(value?.carbohydrateGrams ?? null),
    fatGrams: rounded(value?.fatGrams ?? null),
    assumptions: value?.assumptions ?? '缺少可用估值，未计入合计。',
  };
}

/** Reassemble by trusted event and food position, never by model-supplied names or totals. */
export function combineFoodEstimates(
  context: DailyDietContext, provider: readonly NutritionEstimate[], model: readonly NutritionEstimate[],
): DietNutritionArchive {
  const providerByRef = new Map(provider.map(value => [value.eventRef, value]));
  const modelByRef = new Map(model.map(value => [value.eventRef, value]));
  const result: DietNutritionArchive = { providerEstimates: [], modelEstimates: [] };
  const seen = new Set<string>();
  for (const group of context.groups) for (const item of group.items) {
    if (seen.has(item.eventRef)) continue;
    seen.add(item.eventRef);
    const foodItems = components(item).map(({food,ref}) => contribution(food,providerByRef.get(ref),modelByRef.get(ref)));
    if (!foodItems.some(food => NUTRIENT_KEYS.some(key => food[key] !== null))) continue;
    const sum = (key: NutrientKey) => {
      const values = foodItems.flatMap(food => food[key] === null ? [] : [food[key]]);
      return values.length ? rounded(values.reduce((total,value) => total + value,0)) : null;
    };
    const estimate = {
      eventRef: item.eventRef, foodItems,
      energyKcal: sum('energyKcal'), proteinGrams: sum('proteinGrams'),
      carbohydrateGrams: sum('carbohydrateGrams'), fatGrams: sum('fatGrams'),
      assumptions: [...new Set(foodItems.map(food => food.assumptions))].join('；').slice(0,500),
    };
    const target = foodItems.some(food => food.source === 'model') ? result.modelEstimates : result.providerEstimates;
    try { target.push(parseOrThrow(NutritionEstimateSchema,estimate)); }
    catch { /* A total outside the meal limits must not remove estimates for other meals. */ }
  }
  return result;
}
