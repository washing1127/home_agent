import { expect, test, vi } from 'vitest';
import { MODEL_TURN_PROTOCOL } from '../../contracts/src/model-turn';
import { proposal } from './support/agent';
import { continuityCases } from './manual-evaluation/continuity-cases';
import { matchesSummary, replayContinuity } from './manual-evaluation/continuity-replay';
import { validReply } from './manual-evaluation/protocol-replay';

test('summary and recent turns may overlap but must cover history in order', () => {
  const history = Array.from({length:7}, (_,i) => ({
    id:String(i), role:i%2 ? 'assistant' as const : 'user' as const, text:'虚构消息'+i,
  }));
  const marker = {text:'虚构摘要占位 3', incomplete:true};
  const prefix = history.slice(0,4);
  expect(matchesSummary(history,3,[marker],prefix,marker)).toBe(true);
  expect(matchesSummary(history,5,[marker],prefix,marker)).toBe(true);
  expect(matchesSummary(history,1,[marker],prefix,marker)).toBe(false);
  expect(matchesSummary(history,3,[marker],[...prefix.slice(2),...prefix.slice(0,2)],marker)).toBe(false);
  expect(matchesSummary(history,5,[marker],prefix.slice(2),marker)).toBe(false);
  expect(matchesSummary(history,3,[],prefix)).toBe(false);
  expect(matchesSummary(history,3,[{...marker,text:'旧摘要'}],prefix,marker)).toBe(false);
});

test('fixed questions exercise consecutive turns, history and in-memory summary boundaries without network calls', async () => {
  const network = vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('NETWORK_DISABLED'));
  try {
    const result = await replayContinuity();
    expect(network).not.toHaveBeenCalled();
    expect(result).toMatchObject({mode:'offline', completed:100, calls:100, historyChecks:99,
      writes:0, realCalls:0, semanticPasses:null, failure:null});
    expect(result.summaryMarkers).toBeGreaterThan(1);
    expect(result.summaryChecks).toBeGreaterThanOrEqual(result.summaryMarkers);
    for(const item of continuityCases) {
      expect(JSON.stringify(result)).not.toContain(item.text);
      expect(JSON.stringify(result)).not.toContain(item.expectation);
    }
  } finally { network.mockRestore(); }
},60_000);

test('custom fixture reply stays in the next request but never enters the report',async()=>{
  const sentinel='虚构标记"\\n"自行车';
  const reply=JSON.stringify({...JSON.parse(validReply),message:{text:sentinel,evidenceRefs:[],receiptRefs:[]}});
  const result=await replayContinuity({limit:3,outputs:[reply,validReply,'   ']});
  expect(result).toMatchObject({completed:2, historyChecks:2, calls:3, failure:{turn:3,reason:'blank'}});
  expect(JSON.stringify(result)).not.toContain(sentinel);
});

test('unexpected action or tool stops before dispatch and the next question is not sent',async()=>{
  const base={protocol:MODEL_TURN_PROTOCOL,schemaVersion:1};
  const action={...base,kind:'action_proposals',proposals:[{...proposal(),sourceRefs:['evidence-1'],
    payload:{...proposal().payload,relatedMemberRefs:['member-2']}}]};
  const tool={...base,kind:'tool_requests',requests:[{
    requestKey:'lookup',tool:'health_context.search',toolVersion:1,arguments:{},reasonCode:'missing_context',
  }]};
  for(const [reason,output] of [['action',action],['tool',tool],['protocol','untrusted-invalid-response']] as const) {
    const result=await replayContinuity({limit:5,outputs:[JSON.stringify(output)]});
    expect(result).toMatchObject({completed:0,calls:1,failure:{turn:1,reason},writes:0});
    expect(JSON.stringify(result)).not.toContain('untrusted-invalid-response');
  }
});

test('request count cannot exceed the fixed prompt set',async()=>{
  await expect(replayContinuity({limit:101})).rejects.toThrow('INVALID_TURN_LIMIT');
});
