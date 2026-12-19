import { AgentToolRegistry } from '../../src/tools/registry';
import { createHealthContextTool } from '../../src/tools/health-context';
import { RetrievalService } from '../../src/retrieval/service';
import { DefaultRetrievalStrategy } from '../../src/retrieval/strategy';
import { ContextBudgetStrategy } from '../../src/retrieval/budget';
import { DeepSeekModelProvider } from '../../../infrastructure/src/providers/cloud/index';
import { AgentRunCoordinator } from '../../src/agent/run-coordinator';
import { defaultHarnessProfile, type HarnessProfile } from '../../src/agent/harness-profile';
import { evaluationEngine } from '../support/evaluation-engine';
import { FakeAgentStore } from '../support/agent-store';
import { IDS } from '../support/fake-unit-of-work';
import { dialogueCases } from './dialogue-cases';

export const validReply = JSON.stringify({
  protocol: 'home-health-agent/model-turn/v1', schemaVersion: 1, kind: 'final_response',
  message: { text: '这仍然是假设。', evidenceRefs: [], receiptRefs: [] },
});

export async function fictionalScenario(id: string) {
  const store = new FakeAgentStore();
  const snapshot = await store.inputs();
  const example = dialogueCases.find(item => item.id === id)!.request;
  snapshot.messages = example.messages.map(({role,text,createdAt}, index) => ({
    role, text, ...(createdAt ? {createdAt} : {}), id: index === example.messages.length-1 ? IDS.message : 'old-'+index,
    sourceId: 'source-'+index,
  }));
  store.inputs = async () => snapshot;
  const tools = new AgentToolRegistry();
  const empty = async () => ({items:[], hasMore:false});
  const retrieval = new RetrievalService({search:empty, expand:empty}, new DefaultRetrievalStrategy(),
    new ContextBudgetStrategy({maxCandidates:50, maxDetails:20, maxBytes:1024000, maxTokens:256000}));
  tools.register(createHealthContextTool({retrieval, listMembers:async () => snapshot.members}));
  return {store, tools, retrieval};
}

// Only the transport is scripted. Retry, validation and publication use the normal run path.
export async function replayProtocol(outputs: readonly string[], profile: HarnessProfile = defaultHarnessProfile(), scenario = 'second-turn-blank') {
  const {store, tools, retrieval} = await fictionalScenario(scenario);
  const attempts: {system: string; data: string; dialogue: string; published: number}[] = [];
  const provider = new DeepSeekModelProvider({
    instanceName: 'fake', model: 'deepseek-chat', apiKey: {reveal: () => 'offline'},
    fetch: async (_url, init) => {
      const {messages} = JSON.parse(String(init?.body)) as {messages: {role:string;content:string}[]};
      const content = outputs[attempts.length];
      attempts.push({published:store.publishedResponses.length, dialogue:JSON.stringify(messages.slice(2)), system: messages[0]!.content, data: JSON.stringify(messages.slice(1))});
      return new Response(JSON.stringify({choices: [{message: {content}}]}));
    },
  });
  const model = await evaluationEngine(provider);
  const errors: string[] = [];
  const publications: number[] = [];
  let status: string = 'not_run';
  for (let i = 0; i < outputs.length; i++) {
    const agent = new AgentRunCoordinator({store, model, tools, retrieval, preserveModelReply:true, harnessProfile:profile});
    const result = await agent.execute(IDS.household, IDS.run);
    status = result.status;
    publications.push(store.publishedResponses.length);
    if (result.status !== 'failed_retryable') break;
    errors.push(store.snapshot.progress.attemptErrors?.at(-1)?.code ?? 'unclassified');
  }
  return {
    calls: attempts.length, errors, publications, events: store.db.rows('health_events').length,
    status,
    publicationsBeforeCall: attempts.map(item => item.published),
    sameDialogue: attempts.length > 1 && attempts.every(item => item.dialogue === attempts[0]!.dialogue),
    dietRepair: attempts.some(item => item.system.includes('上次漏了 dietWriteStatus')),
    sameContext: attempts.length > 1 && attempts.every(item => item.data === attempts[0]!.data),
    changedInstruction: attempts.length > 1 && attempts[0]!.system !== attempts[1]!.system,
  };
}
