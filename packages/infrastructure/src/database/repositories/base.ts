import { sql, type Kysely, type Insertable, type Selectable } from 'kysely';
import { v7 } from 'uuid';
import type { DatabaseSchema } from '../schema';
import { tableMetadata } from '../metadata';

type Camel<Key extends string> = Key extends `${infer Start}_${infer End}` ? `${Start}${Capitalize<Camel<End>>}` : Key;
type Domain<Shape> = { [Key in keyof Shape as Key extends string ? Camel<Key> : never]: Shape[Key] };
type Table = keyof DatabaseSchema;
export type RecordOf<Name extends Table> = Domain<Selectable<DatabaseSchema[Name]>>;
export type NewRecordOf<Name extends Table> = Domain<Omit<Insertable<DatabaseSchema[Name]>, 'id' | 'household_id' | 'created_at' | 'updated_at'>>;
export type Page<Record> = { items: Record[]; nextCursor: string | null };
export type PageOptions = { after?: string; limit?: number };
export type Executor = Kysely<DatabaseSchema>;
type Descriptor = { type: string; nullable: boolean; default: boolean; values?: readonly string[] };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function assertUuid(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !uuid.test(value)) throw new Error('Invalid persistence identifier');
}
function snake(value: string): string { return value.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`); }
function camel(value: string): string { return value.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()); }
function isJson(value: unknown, ancestors = new Set<object>()): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || ancestors.has(value)) return false;
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return false;
  ancestors.add(value);
  const valid = Object.values(value).every((child: unknown) => isJson(child, ancestors));
  ancestors.delete(value);
  return valid;
}
function validate(value: unknown, descriptor: Descriptor): void {
  if (value === null && descriptor.nullable) return;
  if (descriptor.values && !descriptor.values.includes(value as string)) throw new Error('Invalid persistence enum');
  switch (descriptor.type) {
    case 'uuid': assertUuid(value); return;
    case 'text': if (typeof value === 'string' && !value.includes('\0')) return; break;
    case 'integer': if (typeof value === 'number' && Number.isSafeInteger(value) && value >= -2147483648 && value <= 2147483647) return; break;
    case 'bigint': if (typeof value === 'string' && /^-?\d+$/.test(value) && BigInt(value) >= -9223372036854775808n && BigInt(value) <= 9223372036854775807n) return; break;
    case 'numeric': if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value)) return; break;
    case 'boolean': if (typeof value === 'boolean') return; break;
    case 'timestamptz': if (value instanceof Date && !Number.isNaN(value.getTime())) return; break;
    case 'text[]': if (Array.isArray(value) && value.every((item: unknown) => typeof item === 'string')) return; break;
    case 'jsonb': if (value !== undefined && isJson(value)) return; break;
  }
  throw new Error('Invalid persistence column value');
}
function descriptors(table: Table): Record<string, Descriptor> { return tableMetadata[table]; }
function inputRow(table: Table, input: unknown, partial = false): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('Invalid persistence input');
  const meta = descriptors(table);
  const row: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    const column = snake(key);
    if (key !== camel(column) || ['id', 'household_id', 'created_at', 'updated_at'].includes(column) || !Object.hasOwn(meta, column)) throw new Error('Unknown or server-owned persistence field');
    validate(value, meta[column]!);
    row[column] = value;
  }
  if (!partial) for (const [column, descriptor] of Object.entries(meta)) {
    if (!['id', 'household_id', 'created_at', 'updated_at'].includes(column) && !descriptor.nullable && !descriptor.default && !Object.hasOwn(row, column)) throw new Error('Missing persistence field');
  }
  return row;
}
export function domainRecord<Name extends Table>(table: Name, row: Record<string, unknown>): RecordOf<Name> {
  const result: Record<string, unknown> = {};
  for (const [column, descriptor] of Object.entries(descriptors(table))) {
    validate(row[column], descriptor);
    result[camel(column)] = row[column];
  }
  return result as RecordOf<Name>;
}
function parameter(table: Table, column: string, value: unknown) {
  return descriptors(table)[column]!.type === 'jsonb' && value !== null ? sql`${JSON.stringify(value)}::jsonb` : sql`${value}`;
}
export async function insert<Name extends Table>(db: Executor, table: Name, householdId: string | null, input: NewRecordOf<Name>, recordId = v7()): Promise<RecordOf<Name>> {
  const row = inputRow(table, input);
  assertUuid(recordId);
  if (recordId[14] !== '7') throw new Error('New records require UUIDv7');
  row.id = recordId;
  if (table !== 'households') { assertUuid(householdId); row.household_id = householdId; }
  const columns = Object.keys(row);
  const { rows } = await sql<Record<string, unknown>>`INSERT INTO ${sql.table(table)} (${sql.join(columns.map((column) => sql.ref(column)))}) VALUES (${sql.join(columns.map((column) => parameter(table, column, row[column])))}) RETURNING *`.execute(db);
  return domainRecord(table, rows[0]!);
}
export function appendRepository<Name extends Exclude<Table, 'households'>>(db: Executor, table: Name) {
  return {
    create: (householdId: string, input: NewRecordOf<Name>, recordId?: string) => insert(db, table, householdId, input, recordId),
    async findByIdIncludingHistory(householdId: string, id: string): Promise<RecordOf<Name> | undefined> {
      assertUuid(householdId); assertUuid(id);
      const { rows } = await sql<Record<string, unknown>>`SELECT * FROM ${sql.table(table)} WHERE household_id = ${householdId} AND id = ${id}`.execute(db);
      return rows[0] ? domainRecord(table, rows[0]) : undefined;
    },
    async lockByIdIncludingHistory(householdId: string, id: string): Promise<RecordOf<Name> | undefined> {
      assertUuid(householdId); assertUuid(id);
      if (!db.isTransaction) throw new Error('Row locking requires a unit of work transaction');
      const { rows } = await sql<Record<string, unknown>>`SELECT * FROM ${sql.table(table)} WHERE household_id = ${householdId} AND id = ${id} FOR UPDATE`.execute(db);
      return rows[0] ? domainRecord(table, rows[0]) : undefined;
    },
    async listIncludingHistory(householdId: string, options: PageOptions = {}): Promise<Page<RecordOf<Name>>> {
      assertUuid(householdId);
      const limit = options.limit ?? 50;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid page size');
      if (options.after !== undefined) assertUuid(options.after);
      const cursor = options.after ? sql`AND id > ${options.after}` : sql``;
      const { rows } = await sql<Record<string, unknown>>`SELECT * FROM ${sql.table(table)} WHERE household_id = ${householdId} ${cursor} ORDER BY id LIMIT ${limit + 1}`.execute(db);
      const items = rows.slice(0, limit).map((row) => domainRecord(table, row));
      return { items, nextCursor: rows.length > limit ? String(rows[limit - 1]!.id) : null };
    },
  };
}
/** Only explicitly mutable columns are admitted; no SQL or table names leave this layer. */
export function mutableRepository<Name extends Exclude<Table, 'households'>>(db: Executor, table: Name, allowedColumns: readonly (keyof NewRecordOf<Name> & string)[]) {
  return {
    ...appendRepository(db, table),
    async update(householdId: string, id: string, changes: Partial<NewRecordOf<Name>>): Promise<RecordOf<Name> | undefined> {
      assertUuid(householdId); assertUuid(id);
      if (Object.keys(changes).some((key) => !allowedColumns.includes(key as keyof NewRecordOf<Name> & string))) throw new Error('Immutable persistence field');
      const row = inputRow(table, changes, true);
      if (Object.keys(row).length === 0) throw new Error('Empty persistence update');
      if ('updated_at' in descriptors(table)) row.updated_at = new Date();
      const assignments = Object.entries(row).map(([column, value]) => sql`${sql.ref(column)} = ${parameter(table, column, value)}`);
      const { rows } = await sql<Record<string, unknown>>`UPDATE ${sql.table(table)} SET ${sql.join(assignments)} WHERE household_id = ${householdId} AND id = ${id} RETURNING *`.execute(db);
      return rows[0] ? domainRecord(table, rows[0]) : undefined;
    },
  };
}
