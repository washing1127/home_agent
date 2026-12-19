import { expect, test } from 'vitest';
import { compare } from './manual-evaluation/compare';
import { validReply } from './manual-evaluation/protocol-replay';

const content = JSON.stringify({...JSON.parse(validReply),dietWriteStatus:'not_requested'});
function response(text:string, tokens:number|null = 100, model = 'test') {
  return Response.json({model, usage:{total_tokens:tokens}, choices:[{message:{content:text}}]});
}

test('paired comparison alternates order, never executes actions and reports no dialogue text',async()=>{
  const bodies:string[] = [];
  const report = await compare(async body=>{
    bodies.push(body);
    return response(bodies.length===1?'   ':content);
  });
  expect(report).toMatchObject({calls:12,tokens:1200,stopped:'complete',
    decision:'review', paired:{retryOnly:1,bothReplied:5},
    original:{attempts:6,replies:5,blanks:1},retry:{attempts:6,replies:6,blanks:0}});
  expect(report.rows.slice(0,4).map(row=>row.arm)).toEqual(['original','retry','retry','original']);
  for (let i=0;i<12;i+=2) {
    const a=JSON.parse(bodies[i]!), b=JSON.parse(bodies[i+1]!);
    expect(a.messages.shift()).not.toEqual(b.messages.shift());
    expect(a).toEqual(b);
  }
  expect(JSON.stringify(report)).not.toMatch(/每周都这样|这仍然是假设|transport-only/);
});

test.each([
  ['unknown_usage',()=>response(content,null),1],
  ['budget',()=>response(content,75000),2],
  ['http_429',()=>new Response(null,{status:429}),1],
  ['transport',()=>{throw new Error('transport failed');},1],
  ['unmatched_model',(i:number)=>response(content,10,String(i)),2],
] as const)('comparison stops on %s without an automatic retry',async(reason,send,count)=>{
  let calls=0;
  const report = await compare(async()=>send(++calls));
  expect(calls).toBe(count);
  expect(report.stopped).toBe(reason);
  expect(report.decision).toBe('incomplete');
});

test('a single lost reply blocks a candidate even when total replies increase',async()=>{
  let calls=0;
  const result = await compare(async()=>response([1,4,6].includes(++calls)?' ':content));
  expect(result.paired).toMatchObject({originalOnly:1,retryOnly:2});
  expect(result.decision).toBe('regression');
});

test('signals are review hints and never count as a semantic pass',async()=>{
  const result = await compare(async()=>response(content));
  expect(result.decision).toBe('no_gain');
  expect(result.original.flagged).toBe(6);
  expect(result.retry.flagged).toBe(6);
});
