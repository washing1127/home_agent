import { sql,type Kysely } from 'kysely';
export async function up(database:Kysely<unknown>){await sql`
ALTER TABLE attachment_derivatives DROP CONSTRAINT attachment_derivatives_derivative_type_check;
ALTER TABLE attachment_derivatives ADD CONSTRAINT attachment_derivatives_derivative_type_check CHECK (derivative_type IN ('transcription','ocr','document','thumbnail','tts'));
ALTER TABLE attachment_derivatives ADD COLUMN processor_version text;
ALTER TABLE attachment_derivatives ADD COLUMN processing_version integer CHECK (processing_version>0);
ALTER TABLE attachment_derivatives ADD COLUMN fingerprint text;
ALTER TABLE attachment_derivatives ADD COLUMN part_no integer CHECK (part_no>0);
CREATE UNIQUE INDEX attachment_derivatives_current_part_uidx ON attachment_derivatives(household_id,attachment_id,derivative_type,fingerprint,part_no) WHERE attachment_id IS NOT NULL AND fingerprint IS NOT NULL AND part_no IS NOT NULL;
CREATE UNIQUE INDEX source_items_attachment_derivative_uidx ON source_items(household_id,attachment_derivative_id) WHERE attachment_derivative_id IS NOT NULL;
`.execute(database);}
