import { registerAttachmentTaskHandlers, type AttachmentProcessor } from '@home-health/application';
import type { TaskRegistry } from '@home-health/application';
/** Registration adapter only. Worker queue wiring remains a separate Task 4 concern. */
export function registerServerAttachmentHandlers(registry:TaskRegistry,processor:AttachmentProcessor){registerAttachmentTaskHandlers(registry,processor);}
