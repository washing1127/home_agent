import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { sql } from 'kysely';
import { expect, test } from 'vitest';
import { createKysely } from '../../../../packages/infrastructure/src/database/client';
import { validateTestDatabaseUrl } from '@home-health/test-support';

const ids = { household: '00000000-0000-7000-8000-000000000001', member: '00000000-0000-7000-8000-000000000002', conversation: '00000000-0000-7000-8000-000000000003', message: '00000000-0000-7000-8000-000000000004', run: '00000000-0000-7000-8000-000000000005', assistant: '00000000-0000-7000-8000-000000000006' };

test.each(['clean', 'upgrade'] as const)('all migrations support %s schema and preserve old complete replies while introducing monotonic public versions', async mode => {
  const database = createKysely(validateTestDatabaseUrl(process.env.TEST_DATABASE_URL ?? ''));
  const rollback = new Error('rollback temporary migration schema');
  try {
    await expect(database.transaction().execute(async tx => {
      const schema = `phase10_${mode}_migration`;
      await sql`CREATE SCHEMA ${sql.id(schema)}`.execute(tx);
      await sql`SELECT set_config('search_path', ${`${schema},public`}, true)`.execute(tx);
      const directory = new URL('../../../../db/migrations/', import.meta.url);
      const files = (await readdir(directory)).filter(file => /^\d{4}_.*\.ts$/.test(file)).sort();
      for (const file of files) {
        const migration = await import(fileURLToPath(new URL(file, directory))) as { up: (db: typeof tx) => Promise<void> };
        await migration.up(tx);
        if (mode === 'upgrade' && file.startsWith('0018_')) {
          await sql`INSERT INTO households(id,name,status) VALUES(${ids.household},'虚构迁移家庭','active')`.execute(tx);
          await sql`INSERT INTO members(id,household_id,member_kind,role,display_name,preferred_name,status) VALUES(${ids.member},${ids.household},'login_capable','member','虚构成员','虚构成员','active')`.execute(tx);
          await sql`INSERT INTO conversations(id,household_id,owner_member_id,processing_version,next_sequence) VALUES(${ids.conversation},${ids.household},${ids.member},7,3)`.execute(tx);
          await sql`INSERT INTO messages(id,household_id,conversation_id,sequence_no,role,operator_member_id,content_type,original_text) VALUES(${ids.message},${ids.household},${ids.conversation},1,'user',${ids.member},'text','虚构原始消息')`.execute(tx);
          await sql`INSERT INTO messages(id,household_id,conversation_id,sequence_no,role,content_type,original_text,assistant_status) VALUES(${ids.assistant},${ids.household},${ids.conversation},2,'assistant','text','升级前完整回复','complete')`.execute(tx);
          await sql`INSERT INTO agent_runs(id,household_id,conversation_id,trigger_message_id,processing_version,status) VALUES(${ids.run},${ids.household},${ids.conversation},${ids.message},7,'completed')`.execute(tx);
        }
      }
      const fields = await sql<{ table_name: string; column_default: string | null; is_nullable: string }>`SELECT table_name,column_default,is_nullable FROM information_schema.columns WHERE table_schema=${schema} AND column_name='public_version' ORDER BY table_name`.execute(tx);
      expect(fields.rows).toEqual(['agent_runs', 'attachments', 'confirmation_requests', 'reminder_instances'].map(table_name => ({ table_name, column_default: '1', is_nullable: 'NO' })));
      if (mode === 'upgrade') {
        expect((await tx.selectFrom('messages').select(['original_text', 'assistant_status', 'assistant_visible']).where('id', '=', ids.assistant).executeTakeFirst())).toEqual({ original_text: '升级前完整回复', assistant_status: 'complete', assistant_visible: false });
        expect((await tx.selectFrom('agent_runs').select(['public_version', 'processing_version']).where('id', '=', ids.run).executeTakeFirst())).toEqual({ public_version: '7', processing_version: '7' });
        await tx.updateTable('agent_runs').set({ status: 'superseded' }).where('id', '=', ids.run).execute();
        expect((await tx.selectFrom('agent_runs').select(['public_version', 'processing_version']).where('id', '=', ids.run).executeTakeFirst())).toEqual({ public_version: '8', processing_version: '7' });
      }
      throw rollback;
    })).rejects.toBe(rollback);
  } finally { await database.destroy(); }
});
