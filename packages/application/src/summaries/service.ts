import { SafeError } from '@home-health/contracts';
import type { SummaryExecution, SummaryTaskService } from './tasks';
import { SummaryStrategy } from './strategy';
import type { ResolvedTopic, SummaryDependency, SummaryReferences } from './types';

type RebuildTarget = Readonly<{ title: string; body: string }>;
type ModelMessage = Readonly<{ messageRef: string; text: string; sourceRefs: readonly string[]; part: number; totalParts: number }>;

export type SummaryBatchContext = Readonly<{
  batchId: string;
  messages: readonly { id: string; text: string; sourceIds: readonly string[] }[];
  members: readonly { id: string; label: string }[];
  dependencies: readonly SummaryDependency[];
  dependencySourceIds?: ReadonlyMap<string, readonly string[]>;
  suppressedSourceIds: ReadonlySet<string>;
  rebuildTarget?: RebuildTarget;
}>;

export interface SummaryApplicationStore {
  closeBatch(input: Parameters<SummaryTaskService['closeBatch']>[1] & { householdId: string; lease?: SummaryExecution['lease'] }): Promise<{ id: string }>;
  loadBatchContext(householdId: string, batchId: string, targetSummaryId?: string): Promise<SummaryBatchContext>;
  commitTopics(input: { householdId: string; batchId: string; modelVersion: string; topics: readonly ResolvedTopic[]; rebuildOfSummaryId?: string; lease?: SummaryExecution['lease']; attempt?: number }): Promise<readonly string[]>;
  reopenForRebuild(householdId: string, summaryId: string, lease?: SummaryExecution['lease']): Promise<{ batchId: string; existingSummaryIds?: readonly string[] }>;
}

export interface SummaryModel {
  readonly version: string;
  generate(input: Readonly<{
    schemaVersion: 1;
    messages: readonly ModelMessage[];
    members: readonly { memberRef: string; label: string }[];
    dependencies: readonly { dependencyRef: string; kind: string; revision?: number }[];
    rebuildTarget?: RebuildTarget;
  }>, context: Readonly<{ householdId: string; taskRecordId: string; signal: AbortSignal; deadline: Date; attempt: number; requestOrdinal: number }>): Promise<unknown>;
}

const encoder = new TextEncoder();
const requestLimitBytes = 65_536;
const scopeMismatch = () => new SafeError({ code: 'SUMMARY_REBUILD_SCOPE_MISMATCH', category: 'validation', retryable: false, userMessage: '摘要重建结果超出目标范围。' });

export class SummaryApplicationService implements SummaryTaskService {
  constructor(private readonly store: SummaryApplicationStore, private readonly model: SummaryModel, private readonly strategy = new SummaryStrategy()) {}

  closeBatch(householdId: string, input: Parameters<SummaryTaskService['closeBatch']>[1], execution?: SummaryExecution) { return this.store.closeBatch({ ...input, householdId, ...(execution ? { lease: execution.lease } : {}) }); }
  async buildTopics(householdId: string, batchId: string, execution?: SummaryExecution) { return this.build(householdId, batchId, execution); }

  private async build(householdId: string, batchId: string, execution?: SummaryExecution, rebuildOfSummaryId?: string) {
    const context = await this.store.loadBatchContext(householdId, batchId, rebuildOfSummaryId);
    if (rebuildOfSummaryId && !context.rebuildTarget) throw new Error('Missing trusted rebuild target');
    const messages = new Map<string, string>(), members = new Map<string, string>(), sources = new Map<string, string>(), dependencies = new Map<string, SummaryDependency>(), sourcesByMessageRef = new Map<string, string[]>();
    const split = (text: string) => {
      const parts: string[] = [];
      let current = '', size = 0;
      for (const character of text) {
        const bytes = encoder.encode(character).byteLength;
        if (current && size + bytes > 8_000) { parts.push(current); current = ''; size = 0; }
        current += character; size += bytes;
      }
      if (current || !parts.length) parts.push(current);
      return parts;
    };
    const modelMessages = context.messages.flatMap((message, index) => {
      const sourceRefs = message.sourceIds.map(sourceId => {
        let entry = [...sources].find(([, id]) => id === sourceId)?.[0];
        if (!entry) { entry = `evidence-${sources.size + 1}`; sources.set(entry, sourceId); }
        return entry;
      });
      const parts = split(message.text);
      return parts.map((text, partIndex) => {
        const messageRef = `message-${index + 1}-part-${partIndex + 1}`;
        messages.set(messageRef, message.id); sourcesByMessageRef.set(messageRef, sourceRefs);
        return { messageRef, text, sourceRefs, part: partIndex + 1, totalParts: parts.length };
      });
    });
    const modelMembers = context.members.map((member, index) => { const memberRef = `member-${index + 1}`; members.set(memberRef, member.id); return { memberRef, label: member.label }; });
    const modelDependencies = context.dependencies.map((dependency, index) => { const dependencyRef = `fact-${index + 1}`; dependencies.set(dependencyRef, dependency); return { dependencyRef, kind: dependency.kind, ...(dependency.revision ? { revision: dependency.revision } : {}) }; });
    const dependenciesBySourceRef = new Map<string, string[]>();
    for (const [sourceRef, sourceId] of sources) {
      const ids = context.dependencySourceIds?.get(sourceId) ?? [];
      dependenciesBySourceRef.set(sourceRef, ids.flatMap(id => { const ref = [...dependencies].find(([, dependency]) => dependency.id === id)?.[0]; return ref ? [ref] : []; }));
    }
    const refs: SummaryReferences = { messages, members, sources, dependencies, sourcesByMessageRef, dependenciesBySourceRef, suppressedSourceIds: context.suppressedSourceIds };
    const request = (messagesForTurn: readonly ModelMessage[]) => {
      const sourceRefs = new Set(messagesForTurn.flatMap(message => message.sourceRefs));
      const dependencyRefs = new Set([...sourceRefs].flatMap(ref => dependenciesBySourceRef.get(ref) ?? []));
      return { schemaVersion: 1 as const, messages: messagesForTurn, members: modelMembers, dependencies: modelDependencies.filter(item => dependencyRefs.has(item.dependencyRef)), ...(context.rebuildTarget ? { rebuildTarget: context.rebuildTarget } : {}) };
    };
    const requestBytes = (messagesForTurn: readonly ModelMessage[]) => encoder.encode(JSON.stringify(request(messagesForTurn))).byteLength;
    const chunks: ModelMessage[][] = [];
    let current: ModelMessage[] = [];
    for (const message of modelMessages) {
      const proposed = [...current, message];
      if (current.length && (current.length >= 50 || requestBytes(proposed) > requestLimitBytes)) { chunks.push(current); current = []; }
      if (requestBytes([message]) > requestLimitBytes) throw new SafeError({ code: 'SUMMARY_MODEL_INPUT_TOO_LARGE', category: 'validation', retryable: false, userMessage: '摘要输入超出安全限制。' });
      current.push(message);
    }
    if (current.length) chunks.push(current);
    const topics: ResolvedTopic[] = [];
    for (const [chunkIndex, messagesForTurn] of chunks.entries()) {
      execution?.signal.throwIfAborted();
      await execution?.assertCurrent();
      const fallbackSignal = new AbortController().signal;
      const resolved = this.strategy.resolve(await this.model.generate(request(messagesForTurn), execution ? { householdId, taskRecordId: execution.lease.taskRecordId, signal: execution.signal, deadline: execution.deadline, attempt: execution.attempt, requestOrdinal: chunkIndex + 1 } : { householdId, taskRecordId: '00000000-0000-0000-0000-000000000000', signal: fallbackSignal, deadline: new Date(8_640_000_000_000_000), attempt: 1, requestOrdinal: chunkIndex + 1 }), refs);
      if (context.rebuildTarget && (resolved.length > 1 || resolved.some(topic => topic.title !== context.rebuildTarget?.title))) throw scopeMismatch();
      topics.push(...resolved);
    }
    const committedTopics = context.rebuildTarget && topics.length > 1 ? [{
      title: context.rebuildTarget.title,
      body: (() => { const body = topics.map(topic => topic.body).join('\n'); return body.length <= 16_000 ? body : `${body.slice(0, 7_998)}\n…\n${body.slice(-7_998)}`; })(),
      index: {
        _coverage: { complete: true, segmentCount: topics.length, bodyPreviewTruncated: topics.map(topic => topic.body).join('\n').length > 16_000 },
        _segments: topics.map((topic, ordinal) => ({
          ordinal: ordinal + 1,
          body: topic.body,
          index: topic.index,
          messageIds: topic.messageIds,
          memberIds: topic.memberIds,
          sourceIds: topic.sourceIds,
          dependencies: topic.dependencies,
        })),
      } as unknown as ResolvedTopic['index'],
      messageIds: [...new Set(topics.flatMap(topic => topic.messageIds))],
      memberIds: [...new Set(topics.flatMap(topic => topic.memberIds))],
      sourceIds: [...new Set(topics.flatMap(topic => topic.sourceIds))],
      dependencies: [...new Map(topics.flatMap(topic => topic.dependencies).map(dependency => [`${dependency.kind}:${dependency.id}:${dependency.revision ?? ''}`, dependency])).values()],
    }] : topics;
    if (context.rebuildTarget && committedTopics.some(topic => encoder.encode(JSON.stringify(topic.index)).byteLength > 1_048_576)) {
      throw new SafeError({ code: 'SUMMARY_SEGMENT_STORAGE_TOO_LARGE', category: 'validation', retryable: false, userMessage: '摘要分片超出完整保存限制。' });
    }
    execution?.signal.throwIfAborted();
    await execution?.assertCurrent();
    return this.store.commitTopics({ householdId, batchId, modelVersion: this.model.version, topics: committedTopics, ...(rebuildOfSummaryId ? { rebuildOfSummaryId } : {}), ...(execution ? { lease: execution.lease, attempt: execution.attempt } : {}) });
  }

  async rebuild(householdId: string, summaryId: string, execution?: SummaryExecution) {
    const state = await this.store.reopenForRebuild(householdId, summaryId, execution?.lease);
    return state.existingSummaryIds ?? this.build(householdId, state.batchId, execution, summaryId);
  }
}
