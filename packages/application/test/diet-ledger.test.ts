import {expect,test} from 'vitest';
import type {ModelTurnRequest} from '../src/agent/types';
import {dietReview,renderDietLedger} from '../src/nutrition/ledger';
import {buildNutritionSummary} from '../src/nutrition/summary';
import type {DailyDietContext} from '../src/health-insights/daily-diet-context';

const members=[{memberRef:'self',label:'小草'},{memberRef:'second',label:'小木'}];
function review(text:string,previous='今天早餐一碗燕麦'){
 const request:ModelTurnRequest={
  protocol:'home-health-agent/model-turn/v1',purpose:'decide_next_step',identity:{operatorMemberRef:'self'},
  members,pendingConfirmations:[],availableTools:[],availableActions:[],priorReceipts:[],toolResults:[],
  timeContext:{messageCreatedAt:'2026-09-12T16:05:00Z',localDate:'2026-09-13',timezone:'Asia/Shanghai'},
  currentMessageRef:'current',memberScope:{status:'unresolved',targetMemberRefs:[],requestedTerms:[text]},
  messages:[{role:'user',text:previous,evidenceRef:'first',trust:'untrusted_data',createdAt:'2026-09-12T15:58:00Z'},
   {role:'user',text,evidenceRef:'current',trust:'untrusted_data'}],
 };
 return dietReview(request,text);
}
test('跨午夜追问以原消息当地日期为准，明确说今天则使用新日期',()=>{
 expect(review('上面的总数怎么算的？')).toMatchObject({dates:['2026-09-12']});
 expect(review('所以今天总共多少了？')).toMatchObject({dates:['2026-09-13']});
 expect(review('怎么这么多？','小木今天早餐一碗燕麦')).toBe('clarify');
 expect(review('小树今天早餐多少热量？')).toBe('clarify');
 expect(review('2026-02-31 早餐多少大卡？')).toBe('clarify');
});
test.each(['今天早餐又吃了一个小饼，多少千卡？','今天午饭一碗米粉，热量多少？','早餐应该吃多少热量？','把今天体重改成六十公斤','今天还能吃多少？'])('保留原有的报餐、咨询和其他健康操作 %s',text=>{
 expect(review(text)).toBeUndefined();
});
test('整餐旧档不能倒推单项热量，缺估值的记录不能算零',()=>{
 const context:DailyDietContext={coverageNotes:[],groups:[{memberRef:'self',date:'2026-09-12',timezone:'Asia/Shanghai',complete:true,coverageNotes:[],
  items:[{eventRef:'old',details:{meal:'早餐',items:[{name:'燕麦'},{name:'莓果'}]},intakeStatus:'reported',isCurrent:false},
   {eventRef:'missing',details:{meal:'午餐',food:'米粉'},intakeStatus:'reported',isCurrent:false}]}]};
 const summary=buildNutritionSummary(context,[{eventRef:'old',energyKcal:320,proteinGrams:null,fatGrams:null,carbohydrateGrams:null,assumptions:'历史整餐粗估'}],[]);
 const reply=renderDietLedger(context,summary,members,[],true);
 expect(reply).toContain('只保存了整餐估值');
 expect(reply).toContain('米粉，热量待估');
 expect(reply).toContain('已估部分合计约 320 千卡');
 expect(reply).not.toMatch(/莓果，\d+ 千卡/u);
});
