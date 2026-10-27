import {expect,test} from 'vitest';
import {summarizeDietDetails,summarizeDietDetailsResult} from '../src/nutrition/food-summary';
test('array food names never inherit a total meal portion as each individual portion',()=>{
 expect(summarizeDietDetails({meal:'午餐',foods:['包子','粥'],amount:3,unit:'个'})).toBe('午餐，包子，粥');
 expect(summarizeDietDetails({food:'包子',amount:3,unit:'个'})).toBe('包子3个');
});
test('known field values display without keys, unrelated notes or invented foods',()=>{
 expect(summarizeDietDetails({meal:'早餐',foods:[{名称:'包子',份量:'三个'},{foodName:'粥',quantity:{value:1,unit:'碗'}}],notes:'不要展示的内部备注'})).toBe('早餐，包子三个，粥1碗');
 expect(summarizeDietDetails({meal:'午餐',description:'无法确定的食物'})).toBe('午餐');
 expect(summarizeDietDetails({foods:[{name:'饭',grams:100},{name:'水',amount:0,unit:'杯'}]})).toBe('饭100克，水0杯');
});

test('canonical meal labels are displayed in Chinese',()=>{
 expect(summarizeDietDetails({meal:'breakfast',foods:[{name:'虚构包子',amount:3,unit:'个'}]})).toBe('早餐，虚构包子3个');
});

test('serving counts are shown and unhandled actual-intake qualifiers cannot replace the full receipt',()=>{
 expect(summarizeDietDetailsResult({food:'包子',servings:3,unit:'个'})).toEqual({text:'包子3个',complete:true});
 for(const key of ['consumedFraction','actualAmount','actualIntake','consumedGrams']){
  const result=summarizeDietDetailsResult({food:'包子',amount:3,unit:'个',[key]:0.5});
  expect(result.complete).toBe(false);expect(result.text).not.toContain('包子3个');
 }
});

test('nested and Chinese actual intake qualifiers remain unresolved',()=>{
 for(const value of [{food:'包子',amount:{value:3,unit:'个',consumedFraction:0.5}},{food:'包子',amount:3,unit:'个',实际摄入:'一半'}]){expect(summarizeDietDetailsResult(value).complete).toBe(false);}
});

test('meal list aliases and Chinese field names preserve every food and portion',()=>{
 for(const key of ['items','foods','食物']){
  expect(summarizeDietDetailsResult({meal:'午餐',[key]:[{food:'虚构米饭',amount:2,unit:'碗'},{名称:'虚构配菜',份量:80,单位:'克'}]})).toEqual({text:'午餐，虚构米饭2碗，虚构配菜80克',complete:true});
 }
});
