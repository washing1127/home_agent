import type { Repositories } from '../../../infrastructure/src/database/repositories';
import type { RecordOf } from '../../../infrastructure/src/database/repositories/base';
import { tableMetadata } from '../../../infrastructure/src/database/metadata';
import type { DatabaseSchema } from '../../../infrastructure/src/database/schema';
import type { UnitOfWork } from '../../../infrastructure/src/database/transaction';

type Table = keyof DatabaseSchema;
type Row = Record<string, unknown>;
const camel = (value: string) => value.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
export const NOW = new Date('2026-09-16T02:00:00.000Z');
export const IDS = {
  household: '01994100-0000-7000-8000-000000000001',
  actor: '01994100-0000-7000-8000-000000000002',
  child: '01994100-0000-7000-8000-000000000003',
  other: '01994100-0000-7000-8000-000000000004',
  conversation: '01994100-0000-7000-8000-000000000005',
  message: '01994100-0000-7000-8000-000000000006',
  source: '01994100-0000-7000-8000-000000000007',
  foreignHousehold: '01994100-0000-7000-8000-000000000008',
  foreignMember: '01994100-0000-7000-8000-000000000009',
  otherConversation: '01994100-0000-7000-8000-000000000010',
  run: '01994100-0000-7000-8000-000000000011',
} as const;
export const ACTOR = { householdId: IDS.household, operatorMemberId: IDS.actor, role: 'member' as const, timezone: 'Asia/Shanghai' };

/** Storage-only fake: no domain decisions. Failed transactions discard every staged row. */
export class FakeUnitOfWork {
  private state = new Map<Table, Row[]>();
  private sequence = 100;
  private failure: { table: Table; remaining: number } | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  rows<Name extends Table>(table: Name): RecordOf<Name>[] {
    return structuredClone(this.state.get(table) ?? []) as RecordOf<Name>[];
  }

  seed<Name extends Table>(table: Name, row: Partial<RecordOf<Name>> & { id: string; householdId?: string }): void {
    this.state.set(table, [...(this.state.get(table) ?? []), this.defaults(table, row)]);
  }

  failOnCreate(table: Table, occurrence = 1): void {
    this.failure = { table, remaining: occurrence };
  }

  readonly run: UnitOfWork = async (work) => {
    const transaction = this.queue.then(async () => {
      const staged = structuredClone(this.state);
      const repositories: Record<string, unknown> = {};
      for (const table of Object.keys(tableMetadata) as Table[]) {
        const list = () => staged.get(table) ?? [];
        const find = async (householdId: string, id: string) => structuredClone(list().find((row) => row.householdId === householdId && row.id === id));
        repositories[camel(table)] = {
          create: async (householdId: string, input: Row, recordId?: string) => {
            if (this.failure?.table === table && --this.failure.remaining === 0) {
              this.failure = undefined;
              throw new Error('Injected storage failure');
            }
            const id = recordId ?? `01994100-0000-7000-8000-${String(++this.sequence).padStart(12, '0')}`;
            if (list().some((row) => row.id === id)) throw new Error('Duplicate primary key');
            const row = this.defaults(table, { ...input, id, householdId });
            staged.set(table, [...list(), row]);
            return structuredClone(row);
          },
          findByIdIncludingHistory: find,
          lockByIdIncludingHistory: find,
          listIncludingHistory: async (householdId: string, options: { after?: string; limit?: number } = {}) => {
            const items = list().filter((row) => row.householdId === householdId && (!options.after || String(row.id) > options.after)).sort((a, b) => String(a.id).localeCompare(String(b.id)));
            const limit = options.limit ?? 50;
            return { items: structuredClone(items.slice(0, limit)), nextCursor: items.length > limit ? String(items[limit - 1]!.id) : null };
          },
          update: async (householdId: string, id: string, changes: Row) => {
            const row = list().find((candidate) => candidate.householdId === householdId && candidate.id === id);
            if (!row) return undefined;
            Object.assign(row, structuredClone(changes));
            return structuredClone(row);
          },
        };
      }
      repositories.summaryRebuildTasks = { enqueue: async (householdId: string, summaryId: string) => {
        const list = staged.get('task_records') ?? [];
        if (list.some(row => row.householdId === householdId && row.taskType === 'summary.rebuild' && row.idempotencyKey === `summary-rebuild:${summaryId}`)) return;
        const id = `01994100-0000-7000-8000-${String(++this.sequence).padStart(12, '0')}`;
        staged.set('task_records', [...list, this.defaults('task_records', { id, householdId, taskType: 'summary.rebuild', schemaVersion: 1, payloadJson: { summaryId }, targetType: 'summary', targetId: summaryId, idempotencyKey: `summary-rebuild:${summaryId}`, status: 'pending_publish', attemptCount: 0, scheduledAt: new Date(NOW), leaseVersion: 0 })]);
      } };
      const result = await work(repositories as unknown as Repositories);
      this.state = staged;
      return result;
    });
    this.queue = transaction.catch(() => undefined);
    return transaction;
  };

  private defaults(table: Table, input: Row): Row {
    const row: Row = {};
    for (const [column, descriptor] of Object.entries(tableMetadata[table])) {
      const key = camel(column);
      if (key in input) row[key] = structuredClone(input[key]);
      else if (descriptor.nullable) row[key] = null;
      else if (descriptor.default) {
        if (descriptor.type === 'timestamptz') row[key] = new Date(NOW);
        else if (descriptor.type === 'text[]') row[key] = [];
        else if (descriptor.type === 'jsonb') row[key] = {};
        else if (descriptor.type === 'bigint') row[key] = '1';
        else if (key === 'timezone') row[key] = 'Asia/Shanghai';
        else row[key] = '';
      }
    }
    return { ...row, ...structuredClone(input) };
  }
}

export function fixture() {
  const db = new FakeUnitOfWork();
  for (const [id, memberKind, role] of [[IDS.actor, 'login_capable', 'member'], [IDS.child, 'managed', 'member'], [IDS.other, 'login_capable', 'member']] as const) {
    db.seed('members', { id, householdId: IDS.household, memberKind, role, displayName: '虚构成员', preferredName: '虚构成员', status: 'active' });
  }
  db.seed('members', { id: IDS.foreignMember, householdId: IDS.foreignHousehold, memberKind: 'managed', role: 'member', displayName: '其他测试家庭成员', preferredName: '测试成员', status: 'active' });
  db.seed('conversations', { id: IDS.conversation, householdId: IDS.household, ownerMemberId: IDS.actor });
  db.seed('conversations', { id: IDS.otherConversation, householdId: IDS.household, ownerMemberId: IDS.other });
  db.seed('messages', { id: IDS.message, householdId: IDS.household, conversationId: IDS.conversation, sequenceNo: '1', role: 'user', operatorMemberId: IDS.actor, contentType: 'text', originalText: '虚构健康记录' });
  db.seed('source_items', { id: IDS.source, householdId: IDS.household, sourceKind: 'message', messageId: IDS.message });
  return db;
}

let allocated = 10_000;
export const newId = () => `01994100-0000-7000-8000-${String(++allocated).padStart(12, '0')}`;
