import { type Executor, mutableRepository } from './base';
export function createConversationsRepositories(database: Executor) {
  return {
    conversations: mutableRepository(database, 'conversations', ["nextSequence", "processingVersion", "lastMessageAt"]),
    messages: mutableRepository(database, 'messages', ["assistantStatus"]),
    attachmentBlobs: mutableRepository(database, 'attachment_blobs', ["storageStatus"]),
    attachments: mutableRepository(database, 'attachments', ["messageId", "uploadStatus", "errorCategory", "audioDurationMs", "imageWidth", "imageHeight", "pdfPageCount"]),
    attachmentDerivatives: mutableRepository(database, 'attachment_derivatives', ["status", "supersededAt", "errorCategory"]),
  };
}
