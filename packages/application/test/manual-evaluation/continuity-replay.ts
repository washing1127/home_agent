import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { DeepSeekModelProvider } from '../../../infrastructure/src/providers/cloud/index';
import { AgentRunCoordinator } from '../../src/agent/run-coordinator';
import { defaultHarnessProfile } from '../../src/agent/harness-profile';
import type { ConversationSummarizer, ConversationSummary } from '../../src/agent/conversation-summary';
import type { InputSnapshot, ModelEngine } from '../../src/agent/types';
import { fingerprint } from '../../src/ports/context';
import { FakeAgentStore } from '../support/agent-store';
import { evaluationEngine } from '../support/evaluation-engine';
import { IDS } from '../support/fake-unit-of-work';
import { continuityCases } from './continuity-cases';
import { conversationMessages, matchesMessage } from './evaluate';
import { fictionalScenario, validReply } from './protocol-replay';

type Message = InputSnapshot['messages'][number];
type Line = Pick<Message,'id'|'role'|'text'>;
type Failure = 'history' | 'summary' | 'action' | 'tool' | 'protocol' | 'blank' | 'publication' | 'write' | 'run';

export function matchesSummary(history:Line[], recentCount:number, data:unknown, prefix:Line[], current?:Pick<ConversationSummary,'text'|'incomplete'>) {
  return prefix.length + recentCount >= history.length &&
    (!prefix.length || (!!current && prefix.at(-1)?.role === 'assistant')) &&
    prefix.every(({id,role,text},i) => history[i]?.id === id && history[i]?.role === role && history[i]?.text === text) &&
    isDeepStrictEqual(data,current ? [{text:current.text,incomplete:current.incomplete}] : []);
}

export async function replayContinuity(options: {limit?:number; outputs?:readonly string[]} = {}) {
  const limit = options.limit ?? continuityCases.length;
  if (!Number.isInteger(limit) || limit < 1 || limit > continuityCases.length) throw new RangeError('INVALID_TURN_LIMIT');
  const {tools,retrieval} = await fictionalScenario('second-turn-blank');
  const harnessProfile = defaultHarnessProfile(['health_context.search']);
  const history: Message[] = [];
  let previous: ConversationSummary | undefined;
  let current: ConversationSummary | undefined;
  let prefix: Line[] = [];
  let turn = 0;
  let failure: Failure | undefined;
  // Mark checkpoints and the rolling boundary only. No semantic score is implied.
  const marker: ConversationSummarizer = {
    async summarize(input) {
      if (!input.messages.length || !isDeepStrictEqual(input.previousSummary,previous)) {
        failure = 'summary';
        return {status:'unavailable'};
      }
      prefix = input.messages;
      const ids = prefix.map(m => m.id);
      const anchor = ids.at(-1)!;
      current = {version:1, fingerprint:fingerprint(input), incomplete:true, sourceMessageIds:ids,
        coveredThroughMessageId:anchor, text:'虚构摘要占位 '+anchor};
      return {status:'generated', summary:structuredClone(current)};
    },
  };
  const report = {
    mode:'offline', semanticPasses:null, realCalls:0, completed:0, calls:0, historyChecks:0,
    summaryMarkers:0, summaryChecks:0, writes:0, failure:null as null | {turn:number; reason:Failure},
  };
  const provider = new DeepSeekModelProvider({
    instanceName:'fake', model:'deepseek-chat', apiKey:{reveal:()=> 'offline'},
    fetch: async (_url,init) => {
      const wire = JSON.parse(String(init?.body)).messages as {role:string;content:string}[];
      const dialogue = conversationMessages(wire);
      const expected = history.slice(-dialogue.length);
      if (dialogue.length < (turn === 1 ? 1 : 3) || expected.length !== dialogue.length ||
          !expected.every((m,i) => matchesMessage(m,dialogue[i]))) failure = 'history';
      if (turn > 1 && !failure) report.historyChecks++;
      const background = JSON.parse(wire[1]!.content) as {sections:{name:string;data:unknown}[]};
      const summary = background.sections.find(section => section.name === 'conversationSummary')?.data;
      if (!matchesSummary(history,dialogue.length,summary,prefix,current)) failure ??= 'summary';
      else if (current) report.summaryChecks++;
      const callIndex = report.calls++;
      const content = options.outputs?.[callIndex] ?? JSON.stringify({
        ...JSON.parse(validReply), dietWriteStatus:'not_requested',
        message:{text:'虚构回复 '+turn, evidenceRefs:[], receiptRefs:[]},
      });
      return Response.json({choices:[{message:{content}}]});
    },
  });
  const engine = await evaluationEngine(provider);
  const model: ModelEngine = {
    async invoke(...args) {
      const output = await engine.invoke(...args);
      if (output.kind === 'action_proposals') failure = 'action';
      if (output.kind === 'tool_requests') failure = 'tool';
      if (failure) throw new Error('STOP_REPLAY');
      return output;
    },
  };
  for (const {text} of continuityCases.slice(0,limit)) {
    turn++;
    current = previous;
    prefix = [];
    const store = new FakeAgentStore();
    const snapshot = await store.inputs();
    const id = 'user-'+turn;
    store.snapshot.triggerMessageId = id;
    history.push({id, role:'user', text, sourceId:id});
    snapshot.messages = history.slice();
    if (previous) snapshot.previousConversationSummary = previous;
    store.inputs = async () => snapshot;
    const agent = new AgentRunCoordinator({store,model,tools,retrieval,harnessProfile,
      preserveModelReply:true,conversationSummarizer:marker});
    const result = await agent.execute(IDS.household,IDS.run);
    report.writes += store.db.rows('health_events').length;
    const published = store.publishedResponses[0];
    if (report.writes) failure = 'write';
    if (result.status !== 'completed') {
      const code = store.snapshot.progress.attemptErrors?.at(-1)?.code;
      failure ??= code === 'provider_blank_response' ? 'blank' : code?.startsWith('provider_invalid_') ? 'protocol' : 'run';
    }
    if (failure || !published || store.publishedResponses.length !== 1) {
      report.failure = {turn, reason:failure ?? 'publication'};
      break;
    }
    const summary = store.snapshot.progress.conversationSummary;
    if (!isDeepStrictEqual(summary,current)) {
      report.failure = {turn,reason:'summary'};
      break;
    }
    if (prefix.length) {
      history.splice(0,prefix.length);
      previous = summary;
      report.summaryMarkers++;
    }
    history.push({id:'assistant-'+turn, role:'assistant', text:published.message.text, sourceId:'assistant-'+turn});
    report.completed++;
  }
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await replayContinuity();
  console.log(JSON.stringify(report));
  if (report.failure) process.exitCode = 1;
}
