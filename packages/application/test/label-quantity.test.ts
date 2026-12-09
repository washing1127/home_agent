import {expect,test} from 'vitest';
import {readLabelNutrition} from '../src/nutrition/label-nutrition';
const label={basis:'per100g',energyKj:1078,proteinGrams:15.6,fatGrams:1.8,carbohydrateGrams:38.2};
test.each([{amount:'100克'},{amount:'0.1kg'},{amount:'100',unit:'g'},{amount:{value:'100克'}}])('explicit quantity representations use the same label scaling: %j',portion=>{
 const result=readLabelNutrition({...portion,nutritionLabel:label});expect(result?.basisValid).toBe(true);expect(result?.values.energyKcal).toBeCloseTo(1078/4.184);expect(result?.values.proteinGrams).toBe(15.6);
});
test.each([{amount:'大约100克'},{amount:'80–100克'},{amount:'100克',unit:'毫升'},{amount:'100克',unit:'kg'},{amount:'一碗'},{amount:'-100克'},{amount:'100克或200克'}])('ambiguous or contradictory quantity does not become a precise label result: %j',portion=>{
 const result=readLabelNutrition({...portion,nutritionLabel:label});expect(result?.basisValid).toBe(false);expect(result?.values.energyKcal).toBeNull();
});
