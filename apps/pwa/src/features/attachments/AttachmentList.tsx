import { FilePreview } from './FilePreview';
import type { AttachmentModel, PwaUiActions } from '../chat/types';

export interface AttachmentListProps {
  readonly attachments: readonly AttachmentModel[];
  readonly actions?: Pick<PwaUiActions, 'onRetryAttachment' | 'onRemoveAttachment'> | undefined;
}

export function AttachmentList({ attachments, actions }: AttachmentListProps) {
  if (attachments.length === 0) return null;

  return <ul className="attachment-list" aria-label="待发送的附件">
    {attachments.map((attachment) => <li key={attachment.id} className={`attachment attachment--${attachment.state}`}>
      <FilePreview attachment={attachment} />
      {attachment.state === 'uploading' ? <span aria-live="polite">正在上传</span> : null}
      {attachment.state === 'stored' ? <span>已准备好</span> : null}
      {attachment.state === 'failed' && <span role="alert">{attachment.error ?? '附件上传失败，请重试或重新选择文件。'}</span>}
      <div className="inline-actions">
        {attachment.state === 'failed' && attachment.file && <button type="button" aria-label={'重试'+attachment.fileName} onClick={() => actions?.onRetryAttachment?.(attachment.id)}>重试</button>}
        <button type="button" className="link-button" aria-label={'移除'+attachment.fileName} onClick={() => actions?.onRemoveAttachment?.(attachment.id)}>移除</button>
      </div>
    </li>)}
  </ul>;
}
