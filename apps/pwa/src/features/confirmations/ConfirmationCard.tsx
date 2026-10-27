import { useRef, useState } from 'react';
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
  const locked=useRef(false);
  const submit=async(action:()=>boolean|void|Promise<boolean|void>,modifying=false)=>{
    if(locked.current)return;
    locked.current=true;setSaving(true);setError(undefined);
    let succeeded=false;
    try{const ok=await action();succeeded=ok!==false;if(succeeded){if(modifying)setEditing(false);}else setError('操作未完成，请重试。');}
    catch{setError('操作未完成，请重试。');}
    finally{if(!succeeded){locked.current=false;setSaving(false);}}
  };
  const save=()=>onModify&&submit(()=>onModify(confirmation.id,{value:fields.value??''}),true);
  return <section className="interaction-card confirmation-card" aria-label="待确认内容">
    <p className="card-kicker">{statusHeading[confirmation.status]}</p>
    <p>{confirmation.summary}</p>
    <p className="card-meta">关于：{confirmation.about}</p>
    <p aria-live="polite">{statusLabel[confirmation.status]}</p>
    {pending&&editing?<form className="confirmation-edit" onSubmit={event=>{event.preventDefault();void save();}}>
      {confirmation.editFields.map(field=><label key={field.key}>{field.label}<span className="confirmation-measurement-input"><input aria-label={field.label} type="number" disabled={saving} min={field.minimum} max={field.maximum} step={field.step} required value={fields[field.key]??''} onChange={event=>setFields(current=>({...current,[field.key]:event.target.value}))}/><span>{field.suffix}</span></span></label>)}
      <div className="card-actions"><button type="submit" disabled={saving}>{saving?'保存中…':'保存修改'}</button><button type="button" disabled={saving} onClick={()=>{setFields(initial);setError(undefined);setEditing(false);}}>取消</button></div>
    </form>:pending ? <div className="card-actions">
      <button type="button" disabled={saving||!onConfirm} onClick={() => {if(onConfirm)void submit(()=>onConfirm(confirmation.id, 'approve'));}}>确认记录</button>
      {confirmation.editFields.length?<button type="button" disabled={saving||!onModify} onClick={() => setEditing(true)}>修改</button>:null}
      <button type="button" disabled={saving||!onConfirm} onClick={() => {if(onConfirm)void submit(()=>onConfirm(confirmation.id, 'reject'));}}>不记录</button>
    </div> : null}
    {error?<p role="alert">{error}</p>:null}
    {saving&&pending?<p role="status">正在提交确认…</p>:null}
  </section>;
}
