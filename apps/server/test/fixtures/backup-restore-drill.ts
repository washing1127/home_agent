import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createDatabase, migrateDatabaseUrl } from '@home-health/infrastructure';
import { closeTestDatabase, createFictionalHousehold, createTestDatabase, resetTestDatabase } from '@home-health/test-support';

const databaseUrl = process.env.TEST_DATABASE_URL;
const attachmentRoot = process.argv[2];
if (!databaseUrl || !attachmentRoot) throw new Error('Usage: backup-restore-drill.ts <attachment-root>');

await migrateDatabaseUrl(databaseUrl);
const testDatabase = await createTestDatabase();
await resetTestDatabase(testDatabase);
await closeTestDatabase(testDatabase);
const database = createDatabase(databaseUrl);
try {
  const bytes = Buffer.from('synthetic-stage-16-attachment\n');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const storageKey = `sha256/${sha256.slice(0, 2)}/${sha256}`;
  await mkdir(join(attachmentRoot, 'sha256', sha256.slice(0, 2)), { recursive: true });
  await writeFile(join(attachmentRoot, storageKey), bytes);
  const { household, operator } = await createFictionalHousehold(database);
  const device = await database.repositories.devices.create(household.id, { memberId: operator.id, displayName: '灾备演练设备', status: 'active' });
  const session = await database.repositories.deviceSessions.create(household.id, { deviceId: device.id, memberId: operator.id, credentialHash: 'synthetic-drill-only', expiresAt: new Date('2099-01-01') });
  const conversation = await database.repositories.conversations.create(household.id, { ownerMemberId: operator.id });
  const message = await database.repositories.messages.create(household.id, { conversationId: conversation.id, sequenceNo: '1', role: 'user', operatorMemberId: operator.id, contentType: 'pdf', originalText: null, submittedViaSessionId: session.id, clientMessageKey: 'backup-drill-message' });
  const blob = await database.repositories.attachmentBlobs.create(household.id, { contentHash: sha256, byteSize: String(bytes.length), detectedMediaType: 'application/pdf', storageBackend: 'local', storageKey, storageStatus: 'available' });
  await database.repositories.attachments.create(household.id, { messageId: message.id, blobId: blob.id, uploadedByMemberId: operator.id, submittedViaSessionId: session.id, clientAttachmentKey: 'backup-drill-attachment', originalFilename: 'synthetic.pdf', clientMediaType: 'application/pdf', uploadStatus: 'uploaded', pdfPageCount: 1 });
  process.stdout.write(`${JSON.stringify({ storageKey, sha256, sizeBytes: bytes.length })}\n`);
} finally {
  await database.close();
}
