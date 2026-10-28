import { summarizeExercise } from '../src/health-insights/exercise-summary';
import {expect,test} from 'vitest';
import {groundFinalReply} from '../src/agent/reply-renderer';
import {proposal} from './support/agent';
import type {JsonValue} from '../../contracts/src/common';
const render=(details:JsonValue)=>groundFinalReply('模型回复',[{receiptRef:'r',proposalKey:'training',action:'health_event.record',status:'succeeded'}],[{...proposal(),proposalKey:'training',payload:{...proposal().payload,eventKind:'exercise',details}}],[]);
test('exercise sets preserve load and repetitions without body-weight terminology',()=>{
 const text=render({type:'strength_training',muscleGroup:'legs',exercises:[{name:'虚构深蹲',sets:[{weight:30,reps:8,unit:'kg'},{weight:40,reps:6,unit:'kg'}]},{name:'虚构硬拉',weight:45,reps:9,sets:3,unit:'kg'},{name:'提踵',sets:[{reps:12},{reps:13}]}]});
 expect(text).not.toContain('体重');expect(text).not.toContain('strength_training');expect(text).not.toContain('legs');
 expect(text).toContain('30公斤 × 8次');expect(text).toContain('40公斤 × 6次');expect(text).toContain('45公斤 × 9次 × 3组');expect(text).toContain('12次、13次');
});
test('missing units and unfamiliar training details remain explicit',()=>{
 const text=render({name:'划船',weight:25,reps:8,tempo:'3-1-1',equipment:'未知器械'});
 expect(text).toContain('25（单位未说明）');expect(text).toContain('节奏：3-1-1');expect(text).toContain('器械：未知器械');expect(text).not.toContain('25公斤');
});
test('body measurement terminology remains unchanged',()=>{
 const text=groundFinalReply('',[{receiptRef:'r',proposalKey:'body',action:'health_event.record',status:'succeeded'}],[{...proposal(),proposalKey:'body',payload:{...proposal().payload,eventKind:'measurement',details:{weight:72,unit:'kg'}}}],[]);
 expect(text).toContain('体重');
});

test('array repetitions and unfamiliar fields retain their meaning',()=>{
 const text=render({exercises:[{name:'提踵',reps:[11,14],customResistance:'蓝色弹力带'}]});
 expect(text).toContain('11次、14次');expect(text).toContain('customResistance：蓝色弹力带');
});

test('quantity objects retain explicit load units and extra quantity evidence',()=>{
 const text=render({exerciseType:'strength_training',bodyPart:'legs',exercises:[{name:'推举',weight:{value:17.5,unit:'kg',source:'器械标注'},reps:7,sets:2}]});
 expect(text).toContain('训练类型：力量训练');expect(text).toContain('17.5公斤 × 7次 × 2组');expect(text).toContain('source：器械标注');expect(text).not.toContain('value：');
});

test('alternate training collections retain semantic load and repetitions without raw field names',()=>{
 const text=summarizeExercise({exerciseType:'strength_training',items:[{name:'虚构推举',loadKg:22,setReps:[6,5],sets:2},{name:'虚构划船',loadKg:33,sets:3,repsPerSet:9},{name:'虚构提踵',loadType:'bodyweight',reps:[16,14]}]});
 expect(text).toContain('22公斤');expect(text).toContain('6次');expect(text).toContain('33公斤 × 9次 × 3组');expect(text).toContain('自重');
 expect(text).not.toMatch(/items|loadKg|setReps|repsPerSet|loadType|exerciseType|strength_training/);
});

test('corrected training uses the target event kind from the trusted receipt',()=>{
 const text=groundFinalReply('',[{receiptRef:'r',proposalKey:'correct',action:'health_event.correct',status:'succeeded',result:{summary:'操作已完成。',eventKind:'exercise'}}],[{proposalKey:'correct',action:'health_event.correct',actionVersion:1,sourceRefs:['s'],payload:{target:{targetRef:'event-1'},correctionReason:'修正负重',replace:{details:{name:'虚构划船',weight:34,unit:'kg',reps:8,sets:3}}}}],[]);
 expect(text).toContain('34公斤 × 8次 × 3组');expect(text).not.toContain('体重');
});
test('legacy corrections without target kind do not assume body weight',()=>{
 const text=groundFinalReply('',[{receiptRef:'r',proposalKey:'correct',action:'health_event.correct',status:'succeeded'}],[{proposalKey:'correct',action:'health_event.correct',actionVersion:1,sourceRefs:['s'],payload:{target:{targetRef:'event-1'},correctionReason:'修正重量',replace:{details:{weight:34,unit:'kg'}}}}],[]);
 expect(text).toContain('重量');expect(text).not.toContain('体重');
});
