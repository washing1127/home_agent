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
