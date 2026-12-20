import { fingerprint } from '../../../application/src/ports/context';
import { type Kysely, sql, type Transaction } from 'kysely';
import { v7 } from 'uuid';
import { FamilyViewSchema, parseOrThrow, SafeError, type FamilyAvatar, type FamilyRequest, type FamilyView } from '../../../contracts/src';
import { familyRelationships } from '../../../application/src/agent/family-relationships';
import { createUiPreferencesHttpStore } from './ui-preferences-store';
import type { StoredAvatar } from '../storage/avatar-storage';
import { changeFamily, lockFamily, readFamily } from './family-admin';
import { addCredential, createMember, enableLogin, setMemberStatus } from './member-accounts';
import type { DatabaseSchema, JsonValue } from './schema';

type Tx = Transaction<DatabaseSchema>;
type Actor = { householdId: string; operatorMemberId: string };
type Action = FamilyRequest['action'];
type Relation = FamilyView['relationships'][number];
type Upload = FamilyAvatar & { sha256: string; store: () => Promise<StoredAvatar> };
type Credential = (username: string) => Promise<{ username: string; 'password-hash': string }>;
const invalid = (userMessage: string) => new SafeError({ code: 'VALIDATION_ERROR', category: 'validation', userMessage, retryable: false });
const forbidden = () => new SafeError({ code: 'FORBIDDEN', category: 'permission', userMessage: '无权操作该家庭或成员。', retryable: false });
const stale = () => new SafeError({ code: 'STATE_CONFLICT', category: 'conflict', userMessage: '家庭资料已变更，请刷新后重试。', retryable: false });

function translate(error: unknown): never {
  if (error instanceof SafeError) throw error;
  if (error instanceof Error) {
    switch (error.message) {
      case 'ADMIN_REQUIRED': throw forbidden();
      case 'FAMILY_DATE_CONFLICT': throw invalid('家长的出生日期应早于孩子。');
      case 'FAMILY_LINK_CONFLICT': throw invalid('与已有亲属关系冲突，请检查双方和关系方向。');
      case 'ALIAS_LIMIT_CONFLICT': throw invalid('每人最多设置 32 条个人称呼。');
      case 'FAMILY_INPUT_CONFLICT': throw invalid('请检查称呼、出生日期和关系双方。');
      case 'TARGET_STATE_CONFLICT': throw invalid('请检查成员状态和关系双方。');
      case 'MANAGED_CREDENTIAL_FORBIDDEN': throw invalid('托管成员不能设置用户名。');
      case 'CREDENTIAL_REQUIRED': throw invalid('请输入用户名。');
    }
    if ('code' in error && error.code === '23505' && 'constraint' in error &&
      error.constraint === 'member_credentials_normalized_username_key') throw invalid('用户名已被使用，请换一个。');
  }
  throw error;
}

async function snapshot(tx: Tx, actor: Actor): Promise<FamilyView> {
  const { householdId: home, operatorMemberId: operatorId } = actor;
  const { members: profiles, relationships, aliases } = await readFamily(tx, home);
  const accounts = await tx.selectFrom('members as m')
    .leftJoin('member_credentials as c', j => j.onRef('c.household_id', '=', 'm.household_id').onRef('c.member_id', '=', 'm.id'))
    .leftJoin('member_avatar_settings as s', j => j.onRef('s.household_id', '=', 'm.household_id').onRef('s.member_id', '=', 'm.id'))
    .leftJoin('avatar_assets as a', j => j.onRef('a.household_id', '=', 'm.household_id').onRef('a.id', '=', 's.avatar_asset_id').on('a.status', '=', 'active'))
    .select(['m.id', 'm.member_kind as kind', 'm.role', 'c.normalized_username as username', 'a.id as avatarId'])
    .where('m.household_id', '=', home).execute();
  const byId = new Map(accounts.map(a => [a.id, a]));
  const members = profiles.map(profile => {
    const { kind, role, username, avatarId } = byId.get(profile.id)!;
    return { ...profile, kind, role, username, avatarUrl: avatarId ? '/api/v1/avatar-assets/' + avatarId + '/content' : null };
  });
  const active = members.filter(m => m.status === 'active').map(m => ({ ...m, label: m.preferredName }));
  const direct = new Set(relationships.flatMap(r => [r.subjectId + r.relativeId, r.relativeId + r.subjectId]));
  const derived = active.flatMap(({ id: relativeId }) =>
    familyRelationships(active, relationships, [], relativeId).flatMap(({ id: subjectId, relationship: label }) =>
      label && !direct.has(subjectId + relativeId) ? [{ subjectId, relativeId, label }] : []));
  // A successful edit followed by its inverse must still invalidate an older form.
  const revision = await tx.selectFrom('idempotency_records').where('household_id', '=', home)
    .where('scope', '=', 'family-http').select(eb => eb.fn.countAll<string>().as('count')).executeTakeFirstOrThrow();
  const version = fingerprint([members, relationships, aliases, revision.count]);
  return parseOrThrow(FamilyViewSchema, { schemaVersion: 1, operatorId, members, relationships, aliases, derived, version });
}

function requireMember(view: FamilyView, id: string) {
  const member = view.members.find(m => m.id === id);
  if (!member) throw forbidden();
  return member;
}

async function applyAction(tx: Tx, home: string, view: FamilyView, action: Action, credential: Credential) {
  const check = (r: Relation) => {
    requireMember(view, r.subjectId);
    requireMember(view, r.relativeId);
    return { member: r.subjectId, relative: r.relativeId, kind: r.kind };
  };
  const owner = 'memberId' in action ? requireMember(view, action.memberId) : undefined;
  if ('displayName' in action && (!action.displayName.trim() || /[\p{Cc}]/u.test(action.displayName))) throw invalid('请输入有效的姓名。');
  switch (action.type) {
    case 'create': {
      if (action.kind === 'managed' && action.username !== undefined) throw invalid('托管成员不能设置用户名。');
      const login = action.kind === 'login_capable' ? await credential(action.username ?? '') : {};
      return createMember(tx, home, { name: action.displayName.trim(), kind: action.kind, ...login });
    }
    case 'status':
      if (action.memberId === view.operatorId && action.status === 'inactive') throw forbidden();
      await setMemberStatus(tx, home, view.operatorId, action.memberId, action.status);
      return action.memberId;
    case 'enable_login':
      if (owner?.kind !== 'managed' || owner.status !== 'active') throw invalid('仅能给启用中的托管成员开通登录。');
      await enableLogin(tx, home, action.memberId, await credential(action.username));
      return action.memberId;
    case 'profile': {
      const member = action.memberId, displayName = action.displayName.trim();
      if (action.preferredName === '-') throw invalid('请清空称呼以恢复姓名。');
      if (action.username !== undefined && action.username !== owner?.username) {
        if (owner?.kind !== 'login_capable') throw invalid('请先开通登录。');
        if (!owner.username) await addCredential(tx, home, member, await credential(action.username));
        else await tx.updateTable('member_credentials').set({ normalized_username: action.username,
          auth_epoch: sql`auth_epoch + 1`, updated_at: new Date() })
          .where('household_id', '=', home).where('member_id', '=', member).executeTakeFirstOrThrow();
      }
      await tx.updateTable('members').set({ display_name: displayName })
        .where('household_id', '=', home).where('id', '=', member).execute();
      await changeFamily(tx, home, 'members:profile', {
        member, 'preferred-name': action.preferredName === displayName ? '-' : action.preferredName ?? '-',
        sex: action.sex ?? '-', 'birth-date': action.birthDate ?? '-',
      });
      return member;
    }
    case 'add_alias': case 'remove_alias':
      requireMember(view, action.speakerId);
      requireMember(view, action.targetId);
      await changeFamily(tx, home, action.type === 'add_alias' ? 'members:add-alias' : 'members:remove-alias',
        { member: action.speakerId, target: action.targetId, alias: action.alias });
      return action.speakerId;
    case 'replace_relation': case 'add_relation': case 'remove_relation': {
      const flags = check(action.relation);
      if (action.type === 'replace_relation') {
        const removed = await changeFamily(tx, home, 'members:remove-relation', check(action.previous));
        if (!removed.changed) throw stale();
      }
      const result = await changeFamily(tx, home, action.type === 'remove_relation' ? 'members:remove-relation' : 'members:add-relation', flags);
      if (action.type === 'replace_relation' && !result.changed) throw invalid('新关系已经存在。');
      return flags.member;
    }
  }
}

async function applyAvatar(tx: Tx, actor: Actor, view: FamilyView, upload: Upload) {
  const { householdId: home, operatorMemberId: operator } = actor;
  const member = requireMember(view, upload.memberId);
  const stored = await upload.store();
  const asset = await createUiPreferencesHttpStore(tx).createAsset(actor, 'member', stored);
  if (asset.status !== 'active') throw stale();
  await tx.insertInto('member_avatar_settings').values({
    id: v7(), household_id: home, member_id: member.id, avatar_asset_id: asset.id, version: 2, updated_by_member_id: operator,
  }).onConflict(oc => oc.columns(['household_id', 'member_id']).doUpdateSet({
    avatar_asset_id: asset.id, updated_by_member_id: operator, version: sql`member_avatar_settings.version + 1`, updated_at: new Date(),
  })).execute();
  if (member.kind === 'login_capable') {
    await tx.insertInto('member_ui_preferences').values({
      id: v7(), household_id: home, member_id: member.id, assistant_avatar_asset_id: null, font_scale: 'system', version: 2,
    }).onConflict(oc => oc.columns(['household_id', 'member_id']).doUpdateSet({
      version: sql`member_ui_preferences.version + 1`, updated_at: new Date(),
    })).execute();
  }
  return member.id;
}

function auditMetadata(key: string, request: FamilyRequest | Upload): JsonValue {
  const metadata: Record<string, JsonValue> = { operationKey: key };
  if (!('action' in request)) return metadata;
  const action = request.action;
  if (action.type === 'status') metadata.status = action.status;
  if (action.type === 'create') metadata.kind = action.kind;
  if ('targetId' in action) metadata.relatedMemberId = action.targetId;
  if ('relation' in action) {
    metadata.relatedMemberId = action.relation.relativeId;
    metadata.kind = action.relation.kind;
  }
  if (action.type === 'replace_relation') metadata.previous = { ...action.previous };
  return metadata;
}

export function createFamilyHttpStore(db: Kysely<DatabaseSchema>) {
  async function run(actor: Actor, request?: (FamilyRequest & { credential: Credential }) | Upload) {
    const { householdId: home, operatorMemberId: operator } = actor;
    try {
      return await db.transaction().execute(async tx => {
        await lockFamily(tx, home, operator);
        if (!request) return snapshot(tx, actor);
        const key = request.clientActionKey;
        const type = 'action' in request ? request.action.type : 'avatar';
        const input = 'action' in request ? request.action : { type, memberId: request.memberId, sha256: request.sha256 };
        const requestHash = fingerprint([operator, input]);
        const previous = await tx.selectFrom('idempotency_records').select('request_fingerprint')
          .where('household_id', '=', home).where('scope', '=', 'family-http').where('idempotency_key', '=', key).executeTakeFirst();
        if (previous) {
          if (previous.request_fingerprint !== requestHash) throw new SafeError({
            code: 'IDEMPOTENCY_CONFLICT', category: 'conflict', retryable: false, userMessage: '该操作编号已被使用，请刷新后重试。',
          });
          return snapshot(tx, actor);
        }
        if ('store' in request) {
          // Self-service avatar changes lock the same member before testing their preference version.
          const owner = await tx.selectFrom('members').select('id').where('household_id', '=', home)
            .where('id', '=', request.memberId).forNoKeyUpdate().executeTakeFirst();
          if (!owner) throw forbidden();
        }
        const view = await snapshot(tx, actor);
        if (view.version !== request.expectedVersion) throw stale();
        const target = 'action' in request ? await applyAction(tx, home, view, request.action, request.credential)
          : await applyAvatar(tx, actor, view, request);
        await tx.insertInto('audit_events').values({
          id: v7(), household_id: home, operator_member_id: operator, system_subject: null, operation_type: 'family.' + type,
          target_type: 'members', target_id: target, reason: '家庭管理员操作', source_item_id: null, run_id: null,
          before_version_id: null, after_version_id: null, metadata_json: auditMetadata(key, request),
        }).execute();
        await tx.insertInto('idempotency_records').values({
          id: v7(), household_id: home, scope: 'family-http', idempotency_key: key, request_fingerprint: requestHash,
          status: 'succeeded', business_record_type: 'family.' + type, business_record_id: target,
          response_summary_json: { schemaVersion: 1, targetId: target }, expires_at: null, expiry_policy: 'retain_permanently',
        }).execute();
        return snapshot(tx, actor);
      });
    } catch (error) { translate(error); }
  }
  return {
    get: (actor: Actor) => run(actor),
    execute: (actor: Actor, request: FamilyRequest, credential: Credential) => run(actor, { ...request, credential }),
    avatar: (actor: Actor, upload: Upload) => run(actor, upload),
  };
}

export type FamilyHttpStore = ReturnType<typeof createFamilyHttpStore>;
