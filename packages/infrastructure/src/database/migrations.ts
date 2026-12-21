import type { Kysely } from 'kysely';
import type { DatabaseSchema } from './schema';
import { Migrator } from 'kysely/migration';
import * as m0001 from '../../../../db/migrations/0001_extensions';
import * as m0002 from '../../../../db/migrations/0002_identity';
import * as m0003 from '../../../../db/migrations/0003_conversations';
import * as m0004 from '../../../../db/migrations/0004_agent';
import * as m0005 from '../../../../db/migrations/0005_health_events';
import * as m0006 from '../../../../db/migrations/0006_examinations';
import * as m0007 from '../../../../db/migrations/0007_memory';
import * as m0008 from '../../../../db/migrations/0008_reminders';
import * as m0009 from '../../../../db/migrations/0009_summaries';
import * as m0010 from '../../../../db/migrations/0010_tasks_audit';
import * as m0011 from '../../../../db/migrations/0011_sources';
import * as m0012 from '../../../../db/migrations/0012_constraints_indexes';
import * as m0013 from '../../../../db/migrations/0013_summary_revision_integrity';
import * as m0014 from '../../../../db/migrations/0014_run_status_and_push_device_integrity';
import * as m0015 from '../../../../db/migrations/0015_task_runtime';
import * as m0016 from '../../../../db/migrations/0016_task_publication_claim';
import * as m0017 from '../../../../db/migrations/0017_attachment_processing';
import * as m0018 from '../../../../db/migrations/0018_processing_plans_and_summary_models';
import * as m0019 from '../../../../db/migrations/0019_member_event_stream';
import * as m0020 from '../../../../db/migrations/0020_reply_visibility';
import * as m0021 from '../../../../db/migrations/0021_connection_scoped_member_events';
import * as m0022 from '../../../../db/migrations/0022_reply_streams';
import * as m0023 from '../../../../db/migrations/0023_public_entity_versions';
import * as m0024 from '../../../../db/migrations/0024_reminder_scheduling';
import * as m0025 from '../../../../db/migrations/0025_push_delivery';
import * as m0026 from '../../../../db/migrations/0026_tts_cache';
import * as m0027 from '../../../../db/migrations/0027_username_password_auth';
import * as m0028 from '../../../../db/migrations/0028_pwa_ui_preferences';
import * as m0029 from '../../../../db/migrations/0029_avatar_asset_uploader_identity';
import * as m0030 from '../../../../db/migrations/0030_diet_nutrition_snapshots';
import * as m0031 from '../../../../db/migrations/0031_food_catalog_cache';
import * as m0032 from '../../../../db/migrations/0032_member_relationships';
import * as m0033 from '../../../../db/migrations/0033_scale_sessions';
import * as m0034 from '../../../../db/migrations/0034_message_favorites';
export async function migrateDatabase(database: Kysely<DatabaseSchema>): Promise<void> {
  const migrator = new Migrator({ db: database, provider: { async getMigrations() { return {
    '0001_extensions': m0001,
    '0002_identity': m0002,
    '0003_conversations': m0003,
    '0004_agent': m0004,
    '0005_health_events': m0005,
    '0006_examinations': m0006,
    '0007_memory': m0007,
    '0008_reminders': m0008,
    '0009_summaries': m0009,
    '0010_tasks_audit': m0010,
    '0011_sources': m0011,
    '0012_constraints_indexes': m0012,
    '0013_summary_revision_integrity': m0013,
    '0014_run_status_and_push_device_integrity': m0014,
    '0015_task_runtime': m0015,
    '0016_task_publication_claim': m0016,
    '0017_attachment_processing': m0017,
    '0018_processing_plans_and_summary_models': m0018,
    '0019_member_event_stream': m0019,
    '0020_reply_visibility': m0020,
    '0021_connection_scoped_member_events': m0021,
    '0022_reply_streams': m0022,
    '0023_public_entity_versions': m0023,
    '0024_reminder_scheduling': m0024,
    '0025_push_delivery': m0025,
    '0026_tts_cache': m0026,
    '0027_username_password_auth': m0027,
    '0028_pwa_ui_preferences': m0028,
    '0029_avatar_asset_uploader_identity': m0029,
    '0030_diet_nutrition_snapshots': m0030,
    '0031_food_catalog_cache': m0031,
    '0032_member_relationships': m0032,
    '0033_scale_sessions': m0033,
    '0034_message_favorites': m0034,
  }; } } });
  const result = await migrator.migrateToLatest();
  if (result.error) throw result.error;
}
