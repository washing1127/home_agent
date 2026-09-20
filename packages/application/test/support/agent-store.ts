import { SafeError } from '../../../contracts/src/errors';
import type { AgentRunStore, InputSnapshot, FinalResponse, RunIdentity, RunProgress, RunSnapshot, RunStatus } from '../../src/agent/types';
import { assertRunTransition, isTerminal } from '../../src/agent/run-coordinator';
import { ACTOR, fixture, IDS, newId, NOW } from './fake-unit-of-work';

export class FakeAgentStore implements AgentRunStore {
  readonly db = fixture();
  snapshot: RunSnapshot = { ...ACTOR, actor: ACTOR, runId: IDS.run, conversationId: IDS.conversation, triggerMessageId: IDS.message, processingVersion: '1', status: 'queued', progress: { receipts: [] } };
  version = '1';
  responses: FinalResponse[] = [];
  publishedResponses: FinalResponse[] = [];
  history: RunStatus[] = [];
  checkpoints = 0;
  onCheck?: (store: FakeAgentStore) => void;
  async load() { return structuredClone(this.snapshot); }
  async assertCurrent(run: RunIdentity) {
    this.checkpoints++; this.onCheck?.(this);
    if (run.processingVersion !== this.version || this.snapshot.status === 'superseded') throw new SafeError({ code: 'RUN_SUPERSEDED', category: 'cancelled', retryable: false, userMessage: '已由新消息取代。' });
  }
  async transition(run: RunIdentity, status: RunStatus) {
    if (!isTerminal(status)) await this.assertCurrent(run);
    assertRunTransition(this.snapshot.status, status);
    if (this.snapshot.status !== status) this.history.push(status);
    this.snapshot.status = status; return status;
  }
  async inputs(): Promise<InputSnapshot> { return { messages: [{ id: IDS.message, sourceId: IDS.source, text: '虚构健康记录', role: 'user' as const }], members: [{ id: IDS.actor, label: '自己' }, { id: IDS.child, label: '孩子' }], confirmations: [] }; }
  async saveProgress(run: RunIdentity, progress: RunProgress) { await this.assertCurrent(run); this.snapshot.progress = structuredClone(progress); }
  async publishValidatedReply(run: RunIdentity, response: FinalResponse) { await this.assertCurrent(run); this.publishedResponses.push(structuredClone(response)); return { streamId: newId(), messageId: newId() }; }
  async saveResponse(run: RunIdentity, response: FinalResponse, progress: RunProgress, status: 'completed' | 'completed_needs_confirmation') {
    await this.assertCurrent(run); this.responses.push(response); this.snapshot.progress = structuredClone(progress); await this.transition(run, status); return newId();
  }
  services(run: RunIdentity) {
    return { newId, now: () => NOW, unitOfWork: async <T>(work: Parameters<typeof this.db.run<T>>[0]): Promise<T> => this.db.run(async repositories => { await this.assertCurrent(run); const value = await work(repositories); await this.assertCurrent(run); return value; }) };
  }
}
