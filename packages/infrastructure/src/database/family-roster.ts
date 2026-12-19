import type { Transaction } from 'kysely';
import type { DatabaseSchema } from './schema';
import { familyRelationships } from '../../../application/src/agent/family-relationships';

export async function readFamilyRoster(tx: Transaction<DatabaseSchema>, home: string, actor: string) {
  const roster = await tx.selectFrom('members')
    .select(['id', 'display_name as name', 'preferred_name as label', 'sex', 'birth_date as birthDate'])
    .where('household_id', '=', home).where('status', '=', 'active').orderBy('id').execute();
  const links = await tx.selectFrom('member_relationships')
    .select(['subject_id as subjectId', 'relative_id as relativeId', 'kind'])
    .where('household_id', '=', home).execute();
  const names = await tx.selectFrom('member_aliases')
    .select(['speaker_id as speakerId', 'target_id as targetId', 'alias'])
    .where('household_id', '=', home).where('speaker_id', '=', actor).orderBy('alias').execute();
  for (const person of roster) {
    if (person.name !== person.label) names.push({ speakerId: actor, targetId: person.id, alias: person.name });
  }
  return familyRelationships(roster, links, names, actor);
}
