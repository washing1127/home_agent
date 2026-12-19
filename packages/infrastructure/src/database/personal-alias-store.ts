import type { Transaction } from 'kysely';
import { v7 } from 'uuid';
import { personalAlias, type AliasResult } from '../../../application/src/agent/personal-alias';
import type { RunIdentity } from '../../../application/src/agent/types';
import { nickname, changeFamily } from './family-admin';
import { readFamilyRoster } from './family-roster';
import type { DatabaseSchema } from './schema';

/** Re-read the original text and speaker under the same run lock used by message ingress. */
export async function changePersonalAlias(tx: Transaction<DatabaseSchema>, run: RunIdentity,
  speaker: string, message: string): Promise<AliasResult> {
  const home = run.householdId;
  const source = await tx.selectFrom('messages').select('original_text')
    .where('household_id','=',home).where('conversation_id','=',run.conversationId)
    .where('id','=',message).where('operator_member_id','=',speaker)
    .where('role','=','user').where('content_type','=','text').executeTakeFirst();
  const instruction = personalAlias(source?.original_text ?? '');
  if (!instruction || instruction.mode === 'help' || instruction.mode === 'preview') return 'invalid';
  const add = instruction.mode === 'add';
  const operation = add ? 'personal_alias.add' : 'personal_alias.remove';
  // A retried task must never re-create an alias that has since been revoked.
  const prior = await tx.selectFrom('audit_events').select('id').where('household_id','=',home)
    .where('run_id','=',run.runId).where('operation_type','=',operation).executeTakeFirst();
  if (prior) return add ? 'saved' : 'removed';
  await tx.selectFrom('households').select('id').where('id','=',home).where('status','=','active').forUpdate().executeTakeFirstOrThrow();
  const matches = await tx.selectFrom('members').select('id').where('household_id','=',home)
    .where('status','=','active').where(eb => eb.or([
      eb('display_name','=',instruction.name),eb('preferred_name','=',instruction.name),
    ])).execute();
  if (matches.length !== 1 || matches[0]!.id === speaker) return 'invalid';
  const target = matches[0]!.id;
  let alias: string;
  try { alias = nickname(instruction.alias); } catch { return 'invalid'; }
  if (add) {
    const roster = await readFamilyRoster(tx, home, speaker);
    if (roster.some(m => m.id !== target && (m.label === alias || m.aliases?.includes(alias)))) return 'conflict';
  }
  try {
    const result = await changeFamily(tx,home,add ? 'members:add-alias' : 'members:remove-alias',
      {member:speaker,target,alias});
    if (!add && 'changed' in result && !result.changed) return 'absent';
  } catch (error) {
    if (error instanceof Error && error.message === 'ALIAS_LIMIT_CONFLICT') return 'limit';
    throw error;
  }
  await tx.insertInto('audit_events').values({
    id:v7(),household_id:home,operator_member_id:speaker,system_subject:null,operation_type:operation,
    target_type:'members',target_id:target,reason:null,source_item_id:null,run_id:run.runId,
    before_version_id:null,after_version_id:null,metadata_json:{messageId:message},
  }).execute();
  return add ? 'saved' : 'removed';
}
