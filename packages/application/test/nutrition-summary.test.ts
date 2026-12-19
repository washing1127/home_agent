import {expect,test} from 'vitest';
import {buildDailyDietContext,type DailyDietRecord,type DailyDietContext,type DailyDietGroup} from '../src/health-insights/daily-diet-context';
import type {NutritionEstimate} from '../../contracts/src/nutrition';
import {buildNutritionSummary} from '../src/nutrition/summary';
const item=(eventRef:string,isCurrent=false)=>({eventRef,isCurrent,intakeStatus:'reported' as const,details:{items:[{name:'虚构食品',amount:100,unit:'克'}]}});
const group=(overrides:Partial<DailyDietGroup>={}):DailyDietGroup=>({memberRef:'member-a',date:'2026-12-08',timezone:'Asia/Shanghai',complete:true,coverageNotes:[],items:[item('breakfast'),item('snack',true)],...overrides});
const context=(groups:DailyDietGroup[]=[group()]):DailyDietContext=>({groups,coverageNotes:[]});
const estimate=(eventRef:string,energyKcal=200):NutritionEstimate=>({eventRef,energyKcal,proteinGrams:20,carbohydrateGrams:30,fatGrams:4,assumptions:'虚构食物估算'});

test('sums current meal separately from daily values and preserves source assumptions',()=>{
 const result=buildNutritionSummary(context(),[estimate('breakfast',300),estimate('snack',999)],[{...estimate('snack',257.7),assumptions:'用户标签，1078kJ / 4.184'}]);
 expect(result.modelEstimatesAccepted).toBe(true);
 const value=result.groups[0]!;
 expect(value.current.nutrients.energyKcal).toEqual({value:257.7,countedCount:1,missingCount:0});
 expect(value.daily?.nutrients.energyKcal).toEqual({value:557.7,countedCount:2,missingCount:0});
 expect(value.daily?.partial).toBe(false);
 expect(value.estimates.find(x=>x.eventRef==='snack')).toMatchObject({source:'authoritative',assumptions:'用户标签，1078kJ / 4.184'});
});

test('null authoritative fields stay unknown, while an explicit zero stays known',()=>{
 const result=buildNutritionSummary(context([group({items:[item('snack',true)]})]),[estimate('snack')],[{...estimate('snack',0),fatGrams:null}]);
 const daily=result.groups[0]!.daily!;
 expect(daily.nutrients.energyKcal).toEqual({value:0,countedCount:1,missingCount:0});
 expect(daily.nutrients.fatGrams).toEqual({value:null,countedCount:0,missingCount:1});
 expect(daily.partial).toBe(true);
});

test('a missing meal does not erase known totals and is counted as missing',()=>{
 const value=buildNutritionSummary(context(),[estimate('snack')],[]).groups[0]!.daily!;
 expect(value.itemCount).toBe(2);
 expect(value.partial).toBe(true);
 expect(value.nutrients.energyKcal).toEqual({value:200,countedCount:1,missingCount:1});
});

test('dates and members remain separate and unknown date has no daily total',()=>{
 const groups=[group({items:[item('a',true)]}),group({memberRef:'member-b',items:[item('b',true)]}),group({date:'2026-12-07',items:[item('c',true)]}),group({date:null,items:[item('d',true)]})];
 const result=buildNutritionSummary(context(groups),['a','b','c','d'].map((ref,index)=>estimate(ref,100*(index+1))),[]);
 expect(result.groups.map(x=>x.daily?.nutrients.energyKcal.value??null)).toEqual([100,200,300,null]);
 expect(result.groups[3]!.current.nutrients.energyKcal.value).toBe(400);
});

test('unknown personal intake is never counted, even if a model invents values',()=>{
 const c=context([group({items:[item('breakfast'),{...item('shared',true),intakeStatus:'unknown'}]})]);
 const result=buildNutritionSummary(c,[estimate('shared')],[estimate('breakfast',300)]);
 expect(result.modelEstimatesAccepted).toBe(false);
 expect(result.groups[0]!.daily?.unknownIntakeCount).toBe(1);
 expect(result.groups[0]!.daily?.nutrients.energyKcal).toEqual({value:300,countedCount:1,missingCount:1});
});

test.each(['foreign','duplicate','negative','malformed'])('invalid model batch %s preserves independent authoritative results',kind=>{
 const values=kind==='foreign'?[estimate('foreign')]:kind==='duplicate'?[estimate('snack'),estimate('snack')]:kind==='negative'?[estimate('snack',-1)]:{nutrition:'bad'};
 const result=buildNutritionSummary(context(),values,[estimate('snack',257.7)]);
 expect(result.modelEstimatesAccepted).toBe(false);
 expect(result.groups[0]!.current.nutrients.energyKcal.value).toBe(257.7);
});

test('untrusted context or authoritative references fail instead of silently crossing scope',()=>{
 expect(()=>buildNutritionSummary({...context(),extra:'bad'} as DailyDietContext,[],[])).toThrow();
 expect(()=>buildNutritionSummary(context(),[],[estimate('foreign')])).toThrow();
 expect(()=>buildNutritionSummary(context(),[],[estimate('snack'),estimate('snack')])).toThrow();
 expect(()=>buildNutritionSummary(context([group(),group({memberRef:'member-b'})]),[],[])).toThrow();
 expect(()=>buildNutritionSummary(context([group(),group({items:[item('other')]})]),[],[])).toThrow();
});

test('coverage limitations remain visible and repeated calculation is deterministic without mutation',()=>{
 const c=context([group({complete:false,coverageNotes:['只覆盖当前可读取记录']})]);
 const model=[estimate('breakfast'),estimate('snack')];
 const original=structuredClone({c,model});
 const one=buildNutritionSummary(c,model,[]),two=buildNutritionSummary(c,model,[]);
 expect(one).toEqual(two);
 expect({c,model}).toEqual(original);
 expect(one.groups[0]!.daily?.partial).toBe(true);
 expect(one.groups[0]!.coverageNotes).toEqual(['只覆盖当前可读取记录']);
});

const record=(eventId:string,overrides:Partial<DailyDietRecord>={}):DailyDietRecord=>({eventId,householdId:'home',memberId:'alice',memberCount:1,eventKind:'diet',eventState:'occurred',confirmationStatus:'effective',superseded:false,occurredAt:null,originalTimeExpression:'某天午餐',sourceMessageCreatedAt:'2026-12-08T01:00:00Z',timezone:'Asia/Shanghai',details:{food:'虚构粥',amount:'一碗'},personalDetails:null,personalStatus:null,currentVersion:1,...overrides});
test('actual daily context may contain multiple undated meals for one member',()=>{
 const rows=[record('photo-one'),record('photo-two')];
 const c=buildDailyDietContext({householdId:'home',currentEventIds:rows.map(row=>row.eventId),memberRefs:{'member-a':'alice'}},rows,[]);
 expect(c.groups).toHaveLength(2);
 const values=c.groups.flatMap(group=>group.items.map(item=>estimate(item.eventRef)));
 const summary=buildNutritionSummary(c,values,[]);
 expect(summary.groups.map(group=>group.daily)).toEqual([null,null]);
 expect(summary.groups.map(group=>group.current.nutrients.energyKcal.value)).toEqual([200,200]);
});

test('actual timezone scopes retain separate totals even when records appear in both projections',()=>{
 const rows=[record('shanghai',{occurredAt:'2026-12-08T10:00:00Z',originalTimeExpression:'午餐'}),record('new-york',{occurredAt:'2026-12-08T11:00:00Z',originalTimeExpression:'早餐',timezone:'America/New_York'})];
 const c=buildDailyDietContext({householdId:'home',currentEventIds:rows.map(row=>row.eventId),memberRefs:{'member-a':'alice'}},rows,[]);
 expect(c.groups).toHaveLength(2);
 const refs=[...new Set(c.groups.flatMap(group=>group.items.map(item=>item.eventRef)))];
 const summary=buildNutritionSummary(c,refs.map(ref=>estimate(ref)),[]);
 expect(summary.groups.map(group=>group.timezone)).toEqual(['Asia/Shanghai','America/New_York']);
 expect(summary.groups.map(group=>group.daily?.nutrients.energyKcal.value)).toEqual([400,400]);
});

test('maximum supported context totals remain finite and oversized contexts are rejected',()=>{
 const items=Array.from({length:128},(_,i)=>item(`event-${i}`,true));
 const values=items.map(item=>({...estimate(item.eventRef,20_000),proteinGrams:2000,carbohydrateGrams:5000,fatGrams:2000}));
 const summary=buildNutritionSummary(context([group({items})]),values,[]);
 expect(summary.groups[0]!.daily?.nutrients.energyKcal.value).toBe(2_560_000);
 expect(summary.groups[0]!.daily?.nutrients.carbohydrateGrams.value).toBe(640_000);
 expect(()=>buildNutritionSummary(context([group({items}),group({date:'2026-12-07',items:[item('overflow')]})]),values,[])).toThrow();
});

test('distinguishes an undated history gap from known items missing a nutrient',()=>{
 const incomplete=context([group({complete:false,coverageNotes:['另有日期不明的记录']})]);
 const full=buildNutritionSummary(incomplete,[estimate('snack'),estimate('breakfast')],[]);
 expect(full.groups[0]!.daily?.partial).toBe(true);
 expect(full.groups[0]!.daily?.incompleteEventRefs).toEqual([]);
 const partial=buildNutritionSummary(incomplete,[{...estimate('snack'),fatGrams:null}],[]);
 expect(partial.groups[0]!.daily?.incompleteEventRefs).toEqual(['breakfast','snack']);
 expect(partial.groups[0]!.current.incompleteEventRefs).toEqual(['snack']);
});
