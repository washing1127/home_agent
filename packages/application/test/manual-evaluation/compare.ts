import { conversationMessages, matchesMessage } from './evaluate';
import { createHash } from 'node:crypto';
import { DeepSeekModelProvider } from '../../../infrastructure/src/providers/cloud/index';
import { ContextAssembler } from '../../src/agent/context-assembler';
import { defaultHarnessProfile, snapshotHarnessProfile } from '../../src/agent/harness-profile';
import { allowedToolsForPhase } from '../../src/agent/tool-phase-policy';
import { runContext } from '../support/agent';
import { evaluationEngine } from '../support/evaluation-engine';
import { fictionalScenario } from './protocol-replay';

// Fixed fictional inputs only. Never execute a proposal or a tool from the result.
const probes = {
  'second-turn-blank': [/睡|缺觉|熬夜/u, /每周|一周|每星期|一星期|每七天/u],
  'topic-clarification': [/土豆|马铃薯/u, /蒸/u, /烤/u],
  'plan-not-event': [/引体/u, /划船/u],
  'protein-target': [/蛋白/u, /100|一百/u, /85|八十五/u],
  'scope-expansion': [/蒸/u, /烤/u],
};
type Scenario = keyof typeof probes;
const schedule: Scenario[] = ['second-turn-blank','topic-clarification','plan-not-event',
  'protein-target','scope-expansion','second-turn-blank'];
export type Transport = (body: string, signal: AbortSignal) => Promise<Response>;
type Arm = 'original' | 'retry' | 'assistant_json';
type Experiment = Exclude<Arm,'original'> | 'verify';
type Observation = {
  pair:number; id:Scenario; arm:Arm; result:string; tokens:number|null;
  model:string|null; context:string; instruction:string; missingSignals:number|null;
};
const digest = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export async function compare(send:Transport, review?:(pair:number, arm:Arm, text:string)=>void, experiment:Experiment='retry') {
  const profile = defaultHarnessProfile(['health_context.search']);
  const rows: Observation[] = [];
  const paired = {bothReplied:0, neitherReplied:0, candidateOnly:0, originalOnly:0};
  const limits = {requests:experiment === 'verify' ? schedule.length : 12, tokens:150000};
  let calls = 0, tokens = 0;
  let stopped = 'complete';
  outer: for (const [i,id] of schedule.entries()) {
    const {store,tools,retrieval} = await fictionalScenario(id);
    const run = runContext();
    run.memberRefs.clear(); run.evidenceRefs.clear(); run.allowedTools.clear(); run.allowedActions.clear();
    run.progress.harness = snapshotHarnessProfile(profile);
    const request = await new ContextAssembler(store,tools,retrieval).assemble(run);
    request.availableTools = allowedToolsForPhase(profile,'decision',request.availableTools);
    request.remainingToolCalls = profile.tools.maxCalls;
    for (const t of request.availableTools) run.allowedTools.add(t.name+'/v'+t.version);
    const arms:Arm[] = experiment === 'verify' ? ['original'] : i%2 ? [experiment,'original'] : ['original',experiment];
    let first:Observation|undefined;
    for (const arm of arms) {
      if (calls >= limits.requests || tokens >= limits.tokens) { stopped = 'budget'; break outer; }
      const row:Observation = {pair:i+1,id,arm,result:'not_sent',tokens:null,model:null,
        context:'',instruction:'',missingSignals:null};
      const provider = new DeepSeekModelProvider({
        instanceName:'comparison',model:'deepseek-chat',apiKey:{reveal:()=> 'transport-only'},
        fetch:async (_url,init) => {
          let body = String(init?.body);
          const {messages,...other} = JSON.parse(body);
          row.context = digest([other,messages.slice(1)]);
          row.instruction = digest(messages[0]);
          const expected = request.messages;
          const dialogue = conversationMessages(messages);
          const aligned = dialogue.length === expected.length && expected.every((m,i) =>
            matchesMessage(m,dialogue[i]));
          if (row.result !== 'not_sent' || !aligned ||
              (first && (row.context !== first.context || (row.instruction === first.instruction) !== (experiment === 'assistant_json')))) {
            stopped = 'invalid_pair'; throw new Error('INVALID_PAIR');
          }
          // Change only the representation of existing assistant prose. Never
          // synthesize receipt IDs, actions or previous model decisions.
          if (experiment === 'assistant_json' && arm === 'original') {
            const wire = JSON.parse(body);
            for (const message of wire.messages) {
              if (message.role === 'assistant') message.content = JSON.parse(message.content).message.text;
            }
            body = JSON.stringify(wire);
          }
          row.result = 'transport';
          calls++;
          const signal = AbortSignal.timeout(50000);
          const response = await send(body,init?.signal ? AbortSignal.any([signal,init.signal]) : signal);
          if (!response.ok) { stopped = 'http_'+response.status; return response; }
          const data = await response.clone().json();
          const usage = data?.usage?.total_tokens;
          if (Number.isSafeInteger(usage) && usage > 0) {
            row.tokens = usage; tokens += usage;
          } else stopped = 'unknown_usage';
          row.model = typeof data?.model === 'string' ? data.model : null;
          if (!row.model || (rows.length && row.model !== rows[0]!.model)) stopped = 'unmatched_model';
          row.result = 'received';
          return response;
        },
      });
      const engine = await evaluationEngine(provider);
      run.deadlineAt = new Date(Date.now()+55000);
      let reply:string|undefined;
      try {
        const output = await engine.invoke(run,arm==='retry'?{...request,formatRetry:'blank'}:request,1);
        row.result = output.kind;
        if (output.kind === 'final_response') {
          if (request.dietSkill && !output.dietWriteStatus) row.result = 'missing_diet_status';
          else if (output.dietWriteStatus === 'recorded') row.result = 'unsupported_write';
          else {
            reply = output.message.text;
            row.missingSignals = probes[id].filter(pattern=>!pattern.test(output.message.text)).length;
          }
        }
      } catch (error) {
        if (stopped === 'complete' && row.result !== 'received') stopped = 'transport';
        row.result = error instanceof Error && 'code' in error ? String(error.code) : 'failed';
      }
      if (reply) review?.(i+1,arm,reply);
      rows.push(row);
      if (stopped !== 'complete') break outer;
      if (first) {
        const original = (arm === 'original' ? row : first).result === 'final_response';
        const candidate = (arm === experiment ? row : first).result === 'final_response';
        if (original && candidate) paired.bothReplied++;
        else if (original) paired.originalOnly++;
        else if (candidate) paired.candidateOnly++;
        else paired.neitherReplied++;
      }
      first = row;
    }
  }
  const summary = (arm:Arm) => {
    const group = rows.filter(row=>row.arm===arm);
    return {attempts:group.length, replies:group.filter(r=>r.result==='final_response').length,
      blanks:group.filter(r=>r.result==='provider_blank_response').length,
      flagged:group.filter(r=>r.missingSignals).length};
  };
  const decision = stopped !== 'complete' ? 'incomplete'
    : experiment === 'verify' ? 'unpaired'
    : paired.originalOnly ? 'regression'
    : paired.candidateOnly ? 'review' : 'no_gain';
  const candidate = experiment === 'verify' ? null : summary(experiment);
  const nextExperiment = stopped === 'complete' && experiment === 'retry' && candidate?.blanks &&
    summary('original').blanks ? 'assistant_json' : null;
  return {experiment,stopped,calls,tokens,limits,paired,decision,nextExperiment,
    original:summary('original'),candidate,rows};
}
