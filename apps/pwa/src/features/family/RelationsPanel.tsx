import { useState } from 'react';
import { memberLabel, type FamilyAction, type FamilyPanelProps, type FamilySnapshot, type Relation } from './model';

function description(family: FamilySnapshot, link: Relation, preview = false) {
  const a = memberLabel(family, link.subjectId);
  const b = memberLabel(family, link.relativeId);
  if (link.kind === 'spouse') return a + '和' + b + '互为配偶';
  const parent = family.members.find(m => m.id === link.subjectId)?.sex;
  const child = family.members.find(m => m.id === link.relativeId)?.sex;
  const forward = a + '是' + b + '的' + (parent === 'male' ? '爸爸' : parent === 'female' ? '妈妈' : '家长');
  if (!preview) return forward;
  return forward + '。' + b + '是' + a + '的' + (child === 'male' ? '儿子' : child === 'female' ? '女儿' : '孩子');
}

function activePair(family: FamilySnapshot, link: Relation) {
  return [link.subjectId, link.relativeId].every(id => family.members.some(m => m.id === id && m.status === 'active'));
}

function RelationList({family, screen, go}: FamilyPanelProps) {
  const memberId = screen.memberId;
  const includesMember = (link: Pick<Relation, 'subjectId' | 'relativeId'>) =>
    !memberId || link.subjectId === memberId || link.relativeId === memberId;
  const registered = family.relationships.map((link, index) => ({link, index})).filter(row => includesMember(row.link));
  const derived = family.derived.filter(includesMember);
  const canAdd = family.members.filter(m => m.status === 'active').length >= 2;
  return <>
    {memberId && <strong>{memberLabel(family, memberId)}的家庭关系</strong>}
    <div className="family-toolbar">
      <span>已登记 · {registered.length} 条</span>
      <button type="button" className="family-link" aria-label="添加关系" disabled={!canAdd}
        onClick={() => go({tab:'relations', mode:'add', title:'添加关系', ...(memberId ? {memberId} : {})})}>＋ 添加关系</button>
    </div>
    {!canAdd && <p className="family-note">至少需要两位已启用的成员才能添加关系。</p>}
    <div className="family-group">
      {!registered.length && <div className="family-row">还没有登记关系</div>}
      {registered.map(({link, index}) => {
        const label = description(family, link);
        if (!activePair(family, link)) return <div className="family-row" key={index}>
          <span className="family-grow">{label}<span className="family-muted">成员已停用，重新启用后可修改。</span></span>
        </div>;
        return <button key={index} type="button" className="family-row"
          onClick={() => go({tab:'relations', mode:'edit', title:'编辑关系', index})}>
          <span className="family-grow">{label}</span><span className="family-chev" aria-hidden="true"/>
        </button>;
      })}
    </div>
    <div className="family-toolbar">自动推算</div>
    <p className="family-muted">兄弟姐妹、祖孙等关系会随亲子关系和成员资料更新，无需手动登记。</p>
    {derived.length > 0 && <div className="family-group">
      {derived.map(({subjectId,relativeId,label}) => <div className="family-row" key={subjectId + relativeId + label}>
        {memberLabel(family,subjectId)}是{memberLabel(family,relativeId)}的{label}
      </div>)}
    </div>}
  </>;
}

function sameRelation(a: Relation, b: Relation) {
  return a.kind === b.kind && ((a.subjectId === b.subjectId && a.relativeId === b.relativeId)
    || (a.kind === 'spouse' && a.subjectId === b.relativeId && a.relativeId === b.subjectId));
}

// Complex family graph conflicts are checked by the server when saving.
function conflict(family: FamilySnapshot, link: Relation, previous: Relation | undefined) {
  const { subjectId, relativeId, kind } = link;
  if (!subjectId || !relativeId) return '';
  if (subjectId === relativeId) return '请选择两位不同的家人。';
  if (!activePair(family, link)) return '请重新选择两位已启用的家人。';
  if (kind === 'parent') {
    const parentDate = family.members.find(m => m.id === subjectId)?.birthDate;
    const childDate = family.members.find(m => m.id === relativeId)?.birthDate;
    if (parentDate && childDate && parentDate >= childDate) return '家长的出生日期应早于孩子，请核对双方和生日。';
  }
  const others = family.relationships.filter(row => row !== previous);
  if (others.some(row => sameRelation(row, link))) return '这条关系已登记，无需重复添加。';
  const involved = (id: string) => id === subjectId || id === relativeId;
  if (others.some(row => involved(row.subjectId) && involved(row.relativeId))) {
    return '这两位家人已有其他关系，请先核对已登记的关系。';
  }
  if (kind === 'spouse' && others.some(row => row.kind === 'spouse' && (involved(row.subjectId) || involved(row.relativeId)))) {
    return '其中一位家人已登记配偶，请先核对原来的关系。';
  }
  return '';
}

function RelationForm({family, screen, busy, offline, save, back}: FamilyPanelProps) {
  const previous = screen.mode === 'edit' && screen.index !== undefined ? family.relationships[screen.index] : undefined;
  const [kind, setKind] = useState<Relation['kind']>(previous?.kind ?? 'parent');
  const [subjectId, setSubject] = useState(previous?.subjectId ?? screen.memberId ?? '');
  const [relativeId, setRelative] = useState(previous?.relativeId ?? '');
  const [removing, setRemoving] = useState(false);
  if (screen.mode === 'edit' && (!previous || !activePair(family, previous))) {
    return <p role="alert">关系已变化或成员已停用，请返回列表核对。</p>;
  }
  const relation = {subjectId,relativeId,kind};
  const error = conflict(family, relation, previous);
  const complete = !!subjectId && !!relativeId;
  const disabled = busy || offline || !complete || !!error || (!!previous && sameRelation(previous, relation));
  async function submit(action: FamilyAction) {
    if (busy || offline || (action.type !== 'remove_relation' && disabled)) return;
    if (await save(action)) back();
  }

  if (removing && previous) return <>
    <p className="family-note">确定解除「{description(family, previous)}」这条关系吗？</p>
    <p>相关的亲属称谓会随之更新。两位成员和过去的记录都会保留。</p>
    <button className="family-secondary family-danger" type="button" disabled={busy || offline}
      onClick={() => void submit({type:'remove_relation', relation:previous})}>确认解除</button>
    <button className="family-secondary" type="button" disabled={busy} onClick={() => setRemoving(false)}>保留关系</button>
  </>;

  const picker = (label: string, value: string, change: (id: string) => void) =>
    <label className="family-field">{label}
      <select required disabled={busy} value={value} onChange={e => change(e.target.value)}>
        <option value="">选择家人</option>
        {family.members.filter(m => m.status === 'active').map(m =>
          <option key={m.id} value={m.id}>{memberLabel(family, m.id)}</option>)}
      </select>
    </label>;
  return <form className="family-form" onSubmit={e => {
    e.preventDefault();
    void submit(previous ? {type:'replace_relation', previous, relation} : {type:'add_relation', relation});
  }}>
    <label className="family-field">关系
      <select value={kind} disabled={busy} onChange={e => setKind(e.target.value === 'spouse' ? 'spouse' : 'parent')}>
        <option value="parent">亲子</option><option value="spouse">配偶</option>
      </select>
    </label>
    {picker(kind === 'parent' ? '家长' : '一方', subjectId, setSubject)}
    {picker(kind === 'parent' ? '孩子' : '另一方', relativeId, setRelative)}
    {kind === 'parent' && (subjectId || relativeId) && <button type="button" className="family-link" disabled={busy}
      onClick={() => { setSubject(relativeId); setRelative(subjectId); }}>交换双方</button>}
    {error ? <p role="alert">{error}</p> : complete && <p className="family-note" role="status">{description(family, relation, true)}。</p>}
    <span className="family-muted">{kind === 'parent' ? '只需登记一次，双方都能用亲属称呼。' : '登记配偶后，和孩子的亲子关系仍需单独添加。'}</span>
    <button className="family-primary" type="submit" disabled={disabled}>
      {busy ? '正在保存…' : previous ? '保存修改' : '保存关系'}
    </button>
    {previous && <button className="family-secondary family-danger" type="button" disabled={busy || offline}
      onClick={() => setRemoving(true)}>解除这条关系</button>}
  </form>;
}

export function RelationsPanel(props: FamilyPanelProps) {
  return props.screen.mode === 'edit' || props.screen.mode === 'add'
    ? <RelationForm {...props}/> : <RelationList {...props}/>;
}
