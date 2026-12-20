import type { Kysely, Transaction } from 'kysely';
import { validate as isUuid } from 'uuid';
import { assertFamilyLinks } from '../../../application/src/agent/family-relationships';
import type { DatabaseSchema } from './schema';

type Flags = Readonly<Record<string, string>>;
type DB = Kysely<DatabaseSchema>;
type Tx = Transaction<DatabaseSchema>;

export const familyMutations = new Set([
  'members:profile', 'members:add-relation', 'members:remove-relation',
  'members:add-alias', 'members:remove-alias',
]);

function requireValid(ok: unknown, code = 'FAMILY_INPUT_CONFLICT'): asserts ok {
  if (!ok) throw new Error(code);
}

function memberId(value?: string): string {
  requireValid(value && isUuid(value));
  return value.toLowerCase();
}

function validateFlags(flags: Flags, fields: string[]) {
  const allowed = new Set(['member', 'reason', 'operation-key', ...fields]);
  requireValid(Object.keys(flags).every(name => allowed.has(name)));
}

export function nickname(value: string): string {
  const normalized = value.normalize('NFKC').trim();
  requireValid(/^[\p{L}\p{N}·_-]{1,24}$/u.test(normalized) && /\p{L}/u.test(normalized));
  requireValid(!/^(我|我自己|本人|自己|我们|你|你们|他|她|他们|她们|大家|全家|全家人|其他人|其他成员|家里人|所有成员)$/u.test(normalized));
  return normalized;
}

export function profilePatch(flags: Flags, displayName: string, creating = false) {
  if (!creating) validateFlags(flags, ['preferred-name', 'sex', 'birth-date']);
  const patch: { preferred_name?: string; sex?: 'male' | 'female' | null; birth_date?: string | null } = {};
  const name = flags['preferred-name'], sex = flags.sex, date = flags['birth-date'];
  if (name !== undefined) patch.preferred_name = name === '-' ? displayName : nickname(name);
  if (sex !== undefined) {
    requireValid(sex === 'male' || sex === 'female' || sex === '-');
    patch.sex = sex === '-' ? null : sex;
  }
  if (date !== undefined) {
    if (date !== '-') {
      const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format();
      requireValid(/^\d{4}-\d{2}-\d{2}$/u.test(date) && !date.startsWith('0000') && date <= today);
      const parsed = new Date(date);
      requireValid(Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10) === date);
    }
    patch.birth_date = date === '-' ? null : date;
  }
  requireValid(creating || Object.keys(patch).length > 0);
  return patch;
}

function links(db: DB, home: string) {
  return db.selectFrom('member_relationships').where('household_id', '=', home)
    .select(['subject_id as subjectId', 'relative_id as relativeId', 'kind']).orderBy('subject_id').orderBy('relative_id');
}

export async function readFamily(db: DB, home: string) {
  const members = await db.selectFrom('members').where('household_id', '=', home)
    .select(['id', 'display_name as displayName', 'preferred_name as preferredName', 'sex', 'birth_date as birthDate', 'status']).orderBy('id').execute();
  const relationships = await links(db,home).execute();
  const aliases = await db.selectFrom('member_aliases').where('household_id', '=', home)
    .select(['speaker_id as speakerId', 'target_id as targetId', 'alias']).orderBy('speaker_id').orderBy('target_id').orderBy('alias').execute();
  return { schemaVersion: 1, members, relationships, aliases };
}

// One lock per home serializes graph validation, concurrent retries and alias limits.
export async function lockFamily(tx: Tx, home: string, operator: string) {
  // Serialize edits without blocking the foreign key checks made by a concurrent login.
  const household = await tx.selectFrom('households').select('id').where('id', '=', home)
    .where('status', '=', 'active').forNoKeyUpdate().executeTakeFirst();
  requireValid(household, 'ADMIN_REQUIRED');
  const admin = await tx.selectFrom('members').select('id').where('household_id', '=', home).where('id', '=', operator)
    .where('status', '=', 'active').where('role', '=', 'admin').forNoKeyUpdate().executeTakeFirst();
  requireValid(admin, 'ADMIN_REQUIRED');
}

export async function changeFamily(tx: Tx, home: string, command: string, flags: Flags) {
  const member = memberId(flags.member);
  const members = await tx.selectFrom('members').select(['id', 'status', 'birth_date', 'display_name'])
    .where('household_id', '=', home).orderBy('id').forUpdate().execute();
  const roster = new Map(members.map(row => [row.id, row]));
  const subject = roster.get(member);
  requireValid(subject?.status === 'active', 'TARGET_STATE_CONFLICT');
  const add = command.startsWith('members:add-');

  if (command.endsWith('-alias')) {
    validateFlags(flags, ['target', 'alias']);
    const target = memberId(flags.target);
    requireValid(member !== target && roster.get(target)?.status === 'active', 'TARGET_STATE_CONFLICT');
    const alias = nickname(flags.alias ?? '');
    const aliases = await tx.selectFrom('member_aliases').select(['target_id', 'alias'])
      .where('household_id', '=', home).where('speaker_id', '=', member).execute();
    const exists = aliases.some(row => row.target_id === target && row.alias === alias);
    if (add && !exists) {
      requireValid(aliases.length < 32, 'ALIAS_LIMIT_CONFLICT');
      await tx.insertInto('member_aliases').values({ household_id: home, speaker_id: member, target_id: target, alias }).execute();
    } else if (!add && exists) {
      await tx.deleteFrom('member_aliases').where('household_id', '=', home).where('speaker_id', '=', member)
        .where('target_id', '=', target).where('alias', '=', alias).execute();
    }
    return { relatedMemberId: target, changed: exists !== add };
  }

  const current = await links(tx,home).execute();
  const checkDates = (parent: string, child: string) => {
    const a = roster.get(parent)?.birth_date, b = roster.get(child)?.birth_date;
    requireValid(!a || !b || a < b, 'FAMILY_DATE_CONFLICT');
  };
  if (command === 'members:profile') {
    const patch = profilePatch(flags, subject.display_name);
    if (patch.birth_date !== undefined) {
      subject.birth_date = patch.birth_date;
      for (const link of current) if (link.kind === 'parent') checkDates(link.subjectId, link.relativeId);
    }
    await tx.updateTable('members').set({ ...patch, updated_at: new Date() })
      .where('household_id', '=', home).where('id', '=', member).execute();
    return { fields: Object.keys(patch) };
  }

  validateFlags(flags, ['relative', 'kind']);
  const relative = memberId(flags.relative), kind = flags.kind;
  requireValid(kind === 'parent' || kind === 'spouse');
  requireValid(member !== relative && roster.get(relative)?.status === 'active', 'TARGET_STATE_CONFLICT');
  const reverse = kind === 'spouse' && relative < member;
  const subjectId = reverse ? relative : member, relativeId = reverse ? member : relative;
  const exists = current.some(link => link.kind === kind && link.subjectId === subjectId && link.relativeId === relativeId);
  if (add && !exists) {
    if (kind === 'parent') checkDates(subjectId, relativeId);
    try { assertFamilyLinks([...current, { subjectId, relativeId, kind }]); }
    catch { throw new Error('FAMILY_LINK_CONFLICT'); }
    await tx.insertInto('member_relationships').values({ household_id: home, subject_id: subjectId, relative_id: relativeId, kind }).execute();
  } else if (!add && exists) {
    await tx.deleteFrom('member_relationships').where('household_id', '=', home).where('subject_id', '=', subjectId)
      .where('relative_id', '=', relativeId).where('kind', '=', kind).execute();
  }
  return { relatedMemberId: relative, kind, changed: exists !== add };
}
