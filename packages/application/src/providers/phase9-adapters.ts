import { createHash } from 'node:crypto';
import { Type } from '@sinclair/typebox';
import { SafeError, StrictObject, type ProviderError, type ProviderType } from '@home-health/contracts';
import { AttachmentProviderRequestSchema, AttachmentProviderResultSchema, type AttachmentProviderRequest, type AttachmentProviderResult, type ProviderFileInput } from '../attachment-processing';
import { SummaryCandidateSchema } from '../summaries/strategy';
import type { SummaryModel } from '../summaries/service';
import type { ProviderResult } from './types';
import { ProviderRouter } from './router';

export type Phase9ProviderExecution = Readonly<{
  householdId: string;
  taskRecordId: string;
  attempt: number;
  deadline: Date;
  signal: AbortSignal;
}>;
type SummaryProviderExecution = Phase9ProviderExecution & Readonly<{ requestOrdinal: number }>;
export type RoutedProviderValue<T> = Readonly<{ value: T; providerCallId: string }>;

type RoutedProvider = Readonly<{
  invoke(request: unknown, fileOrContext: unknown, context?: unknown): Promise<ProviderResult<unknown>>;
}>;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  return JSON.stringify(value);
}

const SummaryRequestSchema = StrictObject({
  schemaVersion: Type.Literal(1),
  messages: Type.Array(StrictObject({ messageRef: Type.String(), text: Type.String(), sourceRefs: Type.Array(Type.String()), part: Type.Integer({ minimum: 1 }), totalParts: Type.Integer({ minimum: 1 }) }), { maxItems: 50 }),
  members: Type.Array(StrictObject({ memberRef: Type.String(), label: Type.String() }), { maxItems: 64 }),
  dependencies: Type.Array(StrictObject({ dependencyRef: Type.String(), kind: Type.String(), revision: Type.Optional(Type.Integer({ minimum: 1 })) }), { maxItems: 256 }),
  rebuildTarget: Type.Optional(StrictObject({ title: Type.String(), body: Type.String() })),
});

function failed(error: ProviderError): never {
  throw new SafeError({
    code: error.category === 'result_unknown' ? 'RESULT_UNKNOWN' : `PROVIDER_${error.code.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`,
    category: error.category === 'cancelled' ? 'cancelled' : error.category === 'timeout' ? 'timeout' : 'provider',
    retryable: error.retryable,
    userMessage: error.safeMessage,
    ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
  });
}

function context(snapshotId: string, execution: Phase9ProviderExecution, purpose: string, idempotencyKey: string) {
  return {
    householdId: execution.householdId,
    taskRecordId: execution.taskRecordId,
    configSnapshotId: snapshotId,
    purpose,
    idempotencyKey,
    deadlineAt: execution.deadline.toISOString(),
    signal: execution.signal,
    trace: { requestId: execution.taskRecordId },
  };
}

export class RoutedAttachmentContentProviders {
  constructor(private readonly router: ProviderRouter, private readonly snapshotId: string) {}
  transcribe(input: AttachmentProviderRequest, file: ProviderFileInput, execution: Phase9ProviderExecution) { return this.run('speech_to_text', 'attachment.transcribe', input, file, execution); }
  analyzeImage(input: AttachmentProviderRequest, file: ProviderFileInput, execution: Phase9ProviderExecution) { return this.run('vision', 'attachment.analyze_image', input, file, execution); }
  analyzeDocument(input: AttachmentProviderRequest, file: ProviderFileInput, execution: Phase9ProviderExecution) { return this.run('document', 'attachment.analyze_document', input, file, execution); }
  private async run(providerType: ProviderType, purpose: string, input: AttachmentProviderRequest, file: ProviderFileInput, execution: Phase9ProviderExecution): Promise<RoutedProviderValue<AttachmentProviderResult>> {
    const result = await this.router.execute<AttachmentProviderResult>({
      providerType,
      request: input,
      requestSchema: AttachmentProviderRequestSchema,
      responseSchema: AttachmentProviderResultSchema,
      context: context(this.snapshotId, execution, purpose, `${execution.taskRecordId}:${input.attachmentId}:${input.processingVersion}:${input.partNo}`),
      invoke: async (provider, request, _attempt, _signal, attemptContext) => (provider as RoutedProvider).invoke(request, file, attemptContext) as Promise<ProviderResult<AttachmentProviderResult>>,
    });
    return result.ok ? { value: result.value, providerCallId: result.providerCallId! } : failed(result.error);
  }
}

export class RoutedSummaryModel implements SummaryModel {
  constructor(private readonly router: ProviderRouter, private readonly snapshotId: string, readonly version: string) {}
  async generate(input: Parameters<SummaryModel['generate']>[0], execution: SummaryProviderExecution): Promise<unknown> {
    const result = await this.router.execute({
      providerType: 'model',
      request: input,
      requestSchema: SummaryRequestSchema,
      responseSchema: SummaryCandidateSchema,
      context: context(this.snapshotId, execution, 'summary.generate', `${this.version}:${execution.requestOrdinal}:${createHash('sha256').update(canonical(input)).digest('hex')}`),
      invoke: async (provider, request, _attempt, _signal, attemptContext) => (provider as RoutedProvider).invoke(request, attemptContext) as Promise<ProviderResult<unknown>>,
    });
    return result.ok ? result.value : failed(result.error);
  }
}
