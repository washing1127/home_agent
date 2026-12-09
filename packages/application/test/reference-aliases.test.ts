import {expect,test} from 'vitest';
import {resolveReferences} from '../src/agent/references';
import {runContext} from './support/agent';

test('来源别名解析后去重，保留首项顺序且不修改其他数组或资料正文',()=>{
 const run=runContext();
 run.evidenceRefs.set('current','source-current');
 run.evidenceRefs.set('history','source-old');
 run.evidenceRefs.set('tool-history','source-old');
 const value={sourceRefs:['current','history','tool-history'],evidenceRefs:['history','tool-history'],details:{sourceRefs:['history','tool-history']}};
 expect(resolveReferences(value,run)).toEqual({sourceRefs:['source-current','source-old'],evidenceRefs:['source-old','source-old'],details:{sourceRefs:['history','tool-history']}});
 expect(value.sourceRefs).toEqual(['current','history','tool-history']);
});

test('来源去重不能掩盖无效引用',()=>{
 const run=runContext();
 run.evidenceRefs.set('history','source-old');
 run.evidenceRefs.set('tool-history','source-old');
 expect(()=>resolveReferences({sourceRefs:['history','tool-history','unknown']},run)).toThrow(expect.objectContaining({code:'EVIDENCE_REFERENCE_INVALID'}));
});
