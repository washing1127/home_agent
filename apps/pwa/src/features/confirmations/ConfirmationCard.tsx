import { useState } from 'react';
import type { ConfirmationCardModel, PwaUiActions } from '../chat/types';

const statusLabel: Record<ConfirmationCardModel['status'], string> = {
  pending: '等待你的确认', approved: '已确认', modified: '已修改', rejected: '未记录', expired: '已过期', superseded: '已被新内容取代'
};

const statusHeading: Record<ConfirmationCardModel['status'], string> = {
  pending: '请确认，尚未生效', approved: '已确认并生效', modified: '已修改并生效', rejected: '未记录', expired: '已过期', superseded: '已被新内容取代'
};

export interface ConfirmationCardProps {
  readonly confirmation: ConfirmationCardModel;
  readonly onConfirm?: PwaUiActions['onConfirm'] | undefined;
  readonly onModify?: PwaUiActions['onModifyConfirmation'] | undefined;
}

export function ConfirmationCard({ confirmation, onConfirm, onModify }: ConfirmationCardProps) {
  const pending = confirmation.status === 'pending';
  const initial=Object.fromEntries(confirmation.editFields.map(field=>[field.key,field.value]));
  const [editing,setEditing]=useState(false),[fields,setFields]=useState<Record<string,string>>(initial),[saving,setSaving]=useState(false),[error,setError]=useState<string>();
  const save=async()=>{if(!onModify)return;setSaving(true);setError(undefined);try{const ok=await onModify(confirmation.id,{value:fields.value??'',unit:fields.unit??''});if(ok)setEditing(false);else setError('修改未能保存，请重试。');}catch{setError('修改未能保存，请重试。');}finally{setSaving(false);}};
  return <section className="interaction-card confirmation-card" aria-label="待确认内容">
    <p className="card-kicker">{statusHeading[confirmation.status]}</p>
    <p>{confirmation.summary}</p>
    <p className="card-meta">关于：{confirmation.about}</p>
    <p aria-live="polite">{statusLabel[confirmation.status]}</p>
    {pending&&editing?<form className="confirmation-edit" onSubmit={event=>{event.preventDefault();void save();}}>
      {confirmation.editFields.map(field=><label key={field.key}>{field.label}{field.kind==='unit'&&field.options?<select value={fields[field.key]??''} onChange={event=>setFields(current=>({...current,[field.key]:event.target.value}))}>{field.options.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select>:<input type="number" step="any" required value={fields[field.key]??''} onChange={event=>setFields(current=>({...current,[field.key]:event.target.value}))}/>}</label>)}
      {error?<p role="alert">{error}</p>:null}<div className="card-actions"><button type="submit" disabled={saving}>{saving?'保存中…':'保存修改'}</button><button type="button" disabled={saving} onClick={()=>{setFields(initial);setError(undefined);setEditing(false);}}>取消</button></div>
    </form>:pending ? <div className="card-actions">
      <button type="button" disabled={!onConfirm} onClick={() => onConfirm?.(confirmation.id, 'approve')}>确认记录</button>
      {confirmation.editFields.length?<button type="button" disabled={!onModify} onClick={() => setEditing(true)}>修改</button>:null}
      <button type="button" disabled={!onConfirm} onClick={() => onConfirm?.(confirmation.id, 'reject')}>不记录</button>
    </div> : null}
  </section>;
}
