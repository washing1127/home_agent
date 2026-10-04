import type { ConfirmationCardModel, PwaUiActions } from '../chat/types';

const statusLabel: Record<ConfirmationCardModel['status'], string> = {
  pending: '等待你的确认', approved: '已确认', rejected: '未记录', expired: '已过期', superseded: '已被新内容取代'
};

const statusHeading: Record<ConfirmationCardModel['status'], string> = {
  pending: '请确认，尚未生效', approved: '已确认并生效', rejected: '未记录', expired: '已过期', superseded: '已被新内容取代'
};

export interface ConfirmationCardProps {
  readonly confirmation: ConfirmationCardModel;
  readonly onConfirm?: PwaUiActions['onConfirm'] | undefined;
  readonly onModify?: PwaUiActions['onModifyConfirmation'] | undefined;
}

export function ConfirmationCard({ confirmation, onConfirm, onModify }: ConfirmationCardProps) {
  const pending = confirmation.status === 'pending';
  return <section className="interaction-card confirmation-card" aria-label="待确认内容">
    <p className="card-kicker">{statusHeading[confirmation.status]}</p>
    <p>{confirmation.summary}</p>
    <p className="card-meta">关于：{confirmation.about}</p>
    <p aria-live="polite">{statusLabel[confirmation.status]}</p>
    {pending ? <div className="card-actions">
      <button type="button" disabled={!onConfirm} onClick={() => onConfirm?.(confirmation.id, 'approve')}>确认记录</button>
      <button type="button" disabled={!onModify} onClick={() => onModify?.(confirmation.id, confirmation.modifyDraft)}>修改</button>
      <button type="button" disabled={!onConfirm} onClick={() => onConfirm?.(confirmation.id, 'reject')}>不记录</button>
    </div> : null}
  </section>;
}
