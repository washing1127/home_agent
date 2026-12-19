import {expect,test} from 'vitest';
import {withinReportedMass} from '../src/nutrition/reported-mass';
import type {DailyDietContext} from '../src/health-insights/daily-diet-context';

test('mass checks use all reported foods and skip unweighed or estimated portions',()=>{
  const portions=[
    [{name:'豆粉',amount:'0.02kg'},{name:'豆粉',amount:'15克'}],
    [{name:'豆粉',amount:'0.02kg'},{name:'豆粉',amount:'14克'}],
    [{name:'豆粉',amount:'20克'},{name:'酸奶',amount:'100ml'}],
    [{name:'豆粉',amount:'一勺',estimatedGrams:20}],
    [{name:'豆粉',amount:'20克'},{name:'酸奶'}]
  ];
  const context:DailyDietContext={coverageNotes:[],groups:[{
    date:null,memberRef:'member-1',timezone:'Asia/Shanghai',complete:false,coverageNotes:[],
    items:portions.map((items,i)=>({eventRef:'food-'+i,isCurrent:true,details:{items},intakeStatus:'reported'}))
  }]};
  const drafts=portions.map((_,i)=>({eventRef:'food-'+i,energyKcal:null,proteinGrams:null,fatGrams:null,carbohydrateGrams:35,assumptions:'虚构估值'}));
  const combined={...drafts[0]!,carbohydrateGrams:20,fatGrams:10,proteinGrams:12};
  expect(withinReportedMass(context,[combined])).toEqual([]);
  const rounded={...combined,proteinGrams:6};
  expect(withinReportedMass(context,[rounded])).toEqual([rounded]);
  expect(withinReportedMass(context,drafts).map(item=>item.eventRef)).toEqual(['food-0','food-2','food-3','food-4']);
});
