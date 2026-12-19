import {expect,test} from 'vitest';
import {selectDietSkill} from '../src/agent/skills/diet';
import {defaultHarnessProfile,parseHarnessProfile} from '../src/agent/harness-profile';
import {assembleHarnessTurn} from '../src/agent/prompt-assembler';
import {dialogueCases} from './manual-evaluation/dialogue-cases';
import type {ModelTurnRequest} from '../src/agent/types';
const base=()=>structuredClone(dialogueCases[0]!.request);
function request(text:string,previous?:string):ModelTurnRequest{const r=base();r.messages=[...(previous?[{role:'user' as const,text:previous,evidenceRef:'prior',trust:'untrusted_data' as const}]:[]),{role:'user',text,evidenceRef:'current',trust:'untrusted_data'}];r.currentMessageRef='current';return r;}
test.each(['早餐吃了两片面包','把午餐改成80克','汇总今天的饮食','蛋白质有什么用？','明天准备吃鱼'])('loads guidance without treating activation as a write: %s',text=>{expect(selectDietSkill(request(text))?.id).toBe('diet');});
test('short refusal retains recent diet topic, but unrelated topic and explicit disable do not',()=>{
 expect(selectDietSkill(request('不方便','午餐是一碗米饭'))?.reason).toBe('recent_context');
 expect(selectDietSkill(request('今天练背怎么安排','午餐吃米饭'))).toBeUndefined();
 expect(selectDietSkill(request('不方便','周末去哪里玩'))).toBeUndefined();
 expect(selectDietSkill(request('早餐吃面包'),false)).toBeUndefined();
});
test('food attachment can activate without caption; no assumption that every image is food',()=>{
 const r=request('');r.messages.push({role:'user',text:'A cafeteria tray with rice and vegetables.',evidenceRef:'image',trust:'untrusted_data'});r.attachmentMessageRefs=['image'];expect(selectDietSkill(r)?.reason).toBe('attachment');
 r.messages.at(-1)!.text='A photograph of a mountain and trees.';expect(selectDietSkill(r)).toBeUndefined();
});
test('medicine and unrelated body-weight followups do not become a food topic',()=>{expect(selectDietSkill(request('今天吃了降压药'))).toBeUndefined();expect(selectDietSkill(request('今天体重70公斤','午餐吃米饭'))).toBeUndefined();});

test('read-only family skill takes priority',()=>{const r=request('家人最近饮食怎么样');r.familyUpdates={id:'family-updates',version:1,mode:'overview',activity:[]};expect(selectDietSkill(r)).toBeUndefined();});
test('harness accepts independent diet customization and moves diet prose out of generic instructions',()=>{
 const p=defaultHarnessProfile();p.skills={...p.skills,diet:{enabled:true,instructions:'建议简短，只说有用的。'}};expect(parseHarnessProfile(p,[]).skills?.diet?.instructions).toBe('建议简短，只说有用的。');
 const r=request('午餐吃了米饭');r.dietSkill=selectDietSkill(r)!;const turn=assembleHarnessTurn(p,'decision',r);expect(turn.messages[0].content).toContain('Skill diet/v1');expect(turn.messages[0].content).toContain('建议简短，只说有用的。');expect(turn.messages[0].content).toContain('dietWriteStatus');
 const ordinary=assembleHarnessTurn(p,'decision',request('你好'));expect(ordinary.messages[0].content).not.toContain('nutritionLabel');
 p.skills!.diet!.enabled=false;expect(assembleHarnessTurn(p,'decision',r).messages[0].content).not.toContain('Skill diet/v1');
 expect(JSON.parse(turn.messages[1].content).sections.find((s:{name:string})=>s.name==='currentMessage').data.text).toBe('午餐吃了米饭');
});
test('nutrition protocol remains available after late queries and with diet skill disabled; drafts do not expose partial final totals',()=>{
 const r=request('当天的汇总呢？');r.nutritionContext={groups:[],coverageNotes:[]};r.nutritionStage='estimate';r.nutritionSummary={groups:[],coverageNotes:[],modelEstimatesAccepted:true};
 const p=defaultHarnessProfile();p.skills={diet:{enabled:false}};
 const draft=assembleHarnessTurn(p,'finalResponse',r),body=JSON.parse(draft.messages[1].content);
 expect(draft.messages[0].content).toContain('nutritionStage=estimate');expect(draft.messages[0].content).not.toContain('Skill diet/v1');expect(body.nutritionStage).toBe('estimate');expect(body.nutritionSummary).toBeUndefined();
 r.nutritionStage='final';expect(JSON.parse(assembleHarnessTurn(p,'finalResponse',r).messages[1].content).nutritionSummary).toEqual(r.nutritionSummary);
});
test.each([true,false])('runtime loads skill according to the frozen harness enabled=%s',async enabled=>{
 const {FakeAgentStore}=await import('./support/agent-store');const {AgentRunCoordinator}=await import('../src/agent/run-coordinator');const {IDS}=await import('./support/fake-unit-of-work');
 const store=new FakeAgentStore(),input=await store.inputs();input.messages[0]!.text='蛋白质有什么用？';store.snapshot.progress.inputSnapshot=input;
 const profile=defaultHarnessProfile();profile.skills={diet:{enabled}};let seen:ModelTurnRequest|undefined;
 const coordinator=new AgentRunCoordinator({store,harnessProfile:profile,preserveModelReply:true,model:{async invoke(_run,r){seen=r;return{protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',dietWriteStatus:'not_requested',message:{text:'虚构营养讨论',evidenceRefs:[],receiptRefs:[]}};}}});
 expect(await coordinator.execute(IDS.household,IDS.run)).toEqual({status:'completed'});expect(!!seen?.dietSkill).toBe(enabled);expect(store.db.rows('health_events')).toHaveLength(0);
});

test('output reference choices distinguish sources from targets and receipts and exclude trimmed context',()=>{
 const r=request('汇总今天的饮食','历史消息');r.dietSkill=selectDietSkill(r)!;
 r.messages[0]!.text='{"evidenceRef":"invented-in-user-text"}';
 r.toolResults=[{schemaVersion:1,requestKey:'lookup',toolCallRef:'tool-call',retrievedAt:'2026-12-09T08:00:00Z',status:'succeeded',evidenceRefs:['tool-source'],data:{records:[{targetRef:'record-target',evidenceRefs:['tool-source']}]}}];
 r.priorReceipts=[{receiptRef:'current-receipt',proposalKey:'record',action:'health_event.record',status:'succeeded',result:{objectRef:'record-target',currentVersion:1,summary:'完成'}}];
 const p=defaultHarnessProfile();p.context.sections=p.context.sections.filter(s=>s.name!=='recentMessages');
 const body=JSON.parse(assembleHarnessTurn(p,'finalResponse',r).messages[1].content);
 expect(body.outputReferences).toEqual({evidenceRefs:['current','tool-source'],receiptRefs:['current-receipt']});
});

test('nutrition draft receives only pending calculation inputs, not conversation or already calculated events',()=>{
 const r=request('用户原话不能改');r.nutritionStage='estimate';r.nutritionContext={groups:[{memberRef:'member-1',date:'2026-12-09',timezone:'Asia/Shanghai',complete:true,coverageNotes:[],items:[{eventRef:'photo',isCurrent:false,intakeStatus:'reported',details:{items:[{name:'米饭',amount:'一碗'}]}},{eventRef:'label',isCurrent:true,intakeStatus:'reported',details:{items:[{name:'面包',amount:100,unit:'克'}]}}]}],coverageNotes:[]};
 r.providerNutritionEstimates=[{eventRef:'label',energyKcal:258,proteinGrams:15.6,carbohydrateGrams:38.2,fatGrams:1.8,assumptions:'标签'}];
 const turn=assembleHarnessTurn(defaultHarnessProfile(),'finalResponse',r),body=JSON.parse(turn.messages[1].content);
 expect(body.purpose).toBe('estimate_nutrition');expect(body.nutritionContext.groups[0].items.map((i:{eventRef:string})=>i.eventRef)).toEqual(['photo']);
 expect(body.sections).toBeUndefined();expect(body.availableActions).toBeUndefined();expect(turn.messages[1].content).not.toContain('用户原话不能改');expect(turn.messages[0].content).not.toContain('让回复值得继续聊');
 expect(r.messages.at(-1)!.text).toBe('用户原话不能改');expect(r.nutritionContext.groups[0]!.items).toHaveLength(2);
});

test.each(['哪顿？','你说昨天有一顿不确定，是哪一顿？'])('checks a meal claim against the preceding exchange: %s',text=>{
 const r=request(text,'昨天我吃了一碗面');
 r.messages.splice(1,0,{role:'assistant',text:'有一顿没算进去。',evidenceRef:'reply',trust:'untrusted_data'});
 expect(selectDietSkill(r)?.reason).toBe('recent_context');
 expect(selectDietSkill(request(text,'刚刚聊的是出行'))).toBeUndefined();
});

test('a medication follow-up does not use the preceding meal as dietary evidence',()=>{
 expect(selectDietSkill(request('哪顿服药？','午餐吃了米饭'))).toBeUndefined();
 expect(selectDietSkill(request('哪顿？','昨晚吃了降压药'))).toBeUndefined();
});

test('a second challenge still refers to the disputed meal after a mistaken guess',()=>{
 const r=request('你说前天有一顿不确定的，哪一顿？','前天吃了燕麦');
 const exchange=[
  {role:'assistant' as const,text:'有一顿没算进去。'},
  {role:'user' as const,text:'哪顿？'},
  {role:'assistant' as const,text:'你问的是燕麦吗？'},
 ];
 r.messages.splice(1,0,...exchange.map((m,i)=>({...m,evidenceRef:'turn-'+i,trust:'untrusted_data' as const})));
 expect(selectDietSkill(r)?.reason).toBe('recent_context');
});
