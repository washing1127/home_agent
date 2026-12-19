import type {NutritionEstimate} from '../../../contracts/src/nutrition';
import type {DailyDietContext} from '../health-insights/daily-diet-context';
import {foodPortions} from './provider-estimates';

/** Check only fresh drafts. A missing, estimated or non-mass portion gives no upper bound. */
export function withinReportedMass(context:DailyDietContext, drafts:NutritionEstimate[]):NutritionEstimate[] {
  const items = new Map(context.groups.flatMap(group => group.items.map(item => [item.eventRef,item] as const)));
  return drafts.filter(draft => {
    const item = items.get(draft.eventRef);
    if (!item) return false;
    const portions = foodPortions(item.details);
    if (!portions.length) return true;
    let grams = 0;
    for (const portion of portions) {
      if (portion.estimated) return true;
      if (['g','克'].includes(portion.unit)) grams += portion.amount;
      else if (['kg','千克','公斤'].includes(portion.unit)) grams += 1000 * portion.amount;
      else return true;
    }
    const nutrients = [draft.proteinGrams,draft.fatGrams,draft.carbohydrateGrams]
      .filter((value): value is number => value !== null);
    // Allow each independently rounded whole-gram figure half a gram in the sum.
    return nutrients.every(value => value <= grams + 1e-6) &&
      nutrients.reduce((sum,value) => sum + value,0) <= grams + nutrients.length * 0.5 + 1e-6;
  });
}
