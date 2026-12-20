import { sql, type Transaction } from 'kysely';
import { v7 } from 'uuid';
import type { DatabaseSchema } from './schema';
import { profilePatch } from './family-admin';

type Tx = Transaction<DatabaseSchema>;
type Flags = Readonly<Record<string, string>>;

export async function addCredential(tx: Tx, home: string, member: string, flags: Flags) {
  const username = flags.username, password = flags['password-hash'];
  if (!username || !password) throw new Error('CREDENTIAL_REQUIRED');
  await tx.insertInto('member_credentials').values({
    id: v7(), household_id: home, member_id: member, member_kind: 'login_capable',
    normalized_username: username, password_hash: password, status: 'active',
    failed_attempts: 0, locked_until: null, auth_epoch: '0', password_updated_at: new Date(), updated_at: new Date(),
  }).execute();
}

export async function createMember(tx: Tx, home: string, flags: Flags) {
  const kind = flags.kind;
  if (kind !== 'managed' && kind !== 'login_capable') throw new Error('MEMBER_KIND_CONFLICT');
  if (kind === 'managed' && (flags.username || flags['password-hash'])) throw new Error('MANAGED_CREDENTIAL_FORBIDDEN');
  const id = v7();
  await tx.insertInto('members').values({
    id, household_id: home, member_kind: kind, role: 'member', display_name: flags.name!,
    preferred_name: flags.name!, status: 'active', ...profilePatch(flags, flags.name!, true),
  }).execute();
  if (kind === 'login_capable') await addCredential(tx, home, id, flags);
  return id;
}

export async function enableLogin(tx: Tx, home: string, member: string, flags: Flags) {
  const changed = await tx.updateTable('members').set({ member_kind: 'login_capable', updated_at: new Date() })
    .where('household_id', '=', home).where('id', '=', member).where('member_kind', '=', 'managed').executeTakeFirst();
  if (Number(changed.numUpdatedRows) !== 1) throw new Error('TARGET_STATE_CONFLICT');
  await addCredential(tx, home, member, flags);
}

export async function setMemberStatus(tx: Tx, home: string, operator: string, member: string, status: 'active' | 'inactive') {
  // Invalidate login attempts that read the old credential before deactivation.
  if (status === 'inactive') await tx.updateTable('member_credentials')
    .set({ auth_epoch: sql`auth_epoch + 1`, updated_at: new Date() })
    .where('household_id', '=', home).where('member_id', '=', member).execute();
  const changed = await tx.updateTable('members').set({ status, updated_at: new Date() })
    .where('household_id', '=', home).where('id', '=', member).executeTakeFirst();
  if (Number(changed.numUpdatedRows) !== 1) throw new Error('TARGET_STATE_CONFLICT');
  if (status === 'inactive') await tx.updateTable('device_sessions')
    .set({ revoked_at: new Date(), revoked_by_member_id: operator })
    .where('household_id', '=', home).where('member_id', '=', member).where('revoked_at', 'is', null).execute();
}
