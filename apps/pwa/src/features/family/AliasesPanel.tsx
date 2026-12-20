import { useState } from 'react';
import { FamilyAvatar } from './FamilyAvatar';
import { memberLabel, type Alias, type FamilyMember, type FamilyPanelProps } from './model';

const maxAliases = 32;

function AddAlias({family, screen, save, back, busy, offline}: FamilyPanelProps) {
  const [speakerId, setSpeakerId] = useState(screen.memberId ?? '');
  const [targetId, setTargetId] = useState('');
  const [text, setText] = useState('');
  const active = family.members.filter(m => m.status === 'active');
  const speaker = active.find(m => m.id === speakerId);
  const targets = active.filter(m => m.id !== speakerId);
  const target = targets.find(m => m.id === targetId);
  const alias = text.normalize('NFKC').trim();
  const names = family.aliases.filter(item => item.speakerId === speakerId);
  const duplicate = names.some(item => item.targetId === targetId && item.alias === alias);
  const ambiguous = names.find(item => item.targetId !== targetId && item.alias === alias);
  const valid = /^[\p{L}\p{N}·_-]{1,24}$/u.test(alias) && /\p{L}/u.test(alias);
  const blocked = names.length >= maxAliases || duplicate || !valid || !speaker || !target;
  const option = (m: FamilyMember) => <option key={m.id} value={m.id}>{memberLabel(family,m.id)}</option>;

  return <form className="family-form" onSubmit={event => {
    event.preventDefault();
    if (blocked || busy || offline) return;
    void save({type:'add_alias', speakerId, targetId, alias}).then(saved => {
      if (saved) back();
    });
  }}>
    <label className="family-field">谁在说话
      <select value={speakerId} disabled={busy} onChange={event => {
        setSpeakerId(event.target.value);
        setTargetId('');
      }}>
        <option value="">选择说话人</option>
        {active.map(option)}
      </select>
    </label>
    <label className="family-field">称呼哪位家人
      <select value={targetId} disabled={!speaker || busy} onChange={event => setTargetId(event.target.value)}>
        <option value="">选择家人</option>
        {targets.map(option)}
      </select>
    </label>
    <label className="family-field">怎么叫
      <input value={text} autoComplete="off" placeholder="例如，老大" disabled={busy}
        onChange={event => setText(event.target.value)} />
    </label>
    {names.length >= maxAliases
      ? <p role="alert">这位家人已有 {maxAliases} 个称呼，请先移除一个再添加。</p>
      : alias && !valid
        ? <p role="alert">称呼最多 24 个字，至少包含一个汉字或字母，可以搭配数字、间隔号、下划线或短横线。</p>
        : duplicate
          ? <p role="alert">已经这样称呼这位家人了，无需重复添加。</p>
          : speaker && target && alias && <>
            <p className="family-note" aria-live="polite">{memberLabel(family,speakerId)}说「{alias}」时，指的是{memberLabel(family,targetId)}。</p>
            {ambiguous && <p role="alert">这位家人也叫{memberLabel(family,ambiguous.targetId)}「{alias}」。如果两人用同一个称呼，助理可能会再问指的是谁。</p>}
          </>}
    <button type="submit" className="family-primary" disabled={blocked || busy || offline}>保存称呼</button>
  </form>;
}

function SpeakerAliases({family, busy, offline, go, save, speaker}: FamilyPanelProps & {speaker: FamilyMember}) {
  const [removing, setRemoving] = useState<Alias>();
  const name = memberLabel(family, speaker.id);
  const names = family.aliases.filter(item => item.speakerId === speaker.id);
  const active = speaker.status === 'active';
  const canAdd = active && names.length < maxAliases && family.members.some(m => m.id !== speaker.id && m.status === 'active');

  return <>
    <div className="family-group">
      <div className="family-row">
        <FamilyAvatar member={speaker} />
        <div className="family-grow"><strong>{name}</strong><span className="family-muted">说话人{!active && ' · 已停用'}</span></div>
      </div>
    </div>
    {names.length === 0 ? <p className="family-muted">还没设置个人称呼。</p> :
      <div className="family-group">
        {names.map(item => {
          const target = memberLabel(family, item.targetId);
          const enabled = family.members.some(m => m.id === item.targetId && m.status === 'active');
          const confirming = removing?.targetId === item.targetId && removing.alias === item.alias;
          return <div className="family-row" key={item.targetId + ':' + item.alias}>
            {confirming && active && enabled ? <div className="family-grow">
              <p>确定移除{name}对{target}的称呼「{item.alias}」吗？</p>
              <p className="family-muted">其他人的叫法和家庭关系都不变。</p>
              <div className="family-toolbar">
                <button className="family-link" type="button" disabled={busy} onClick={() => setRemoving(undefined)}>取消</button>
                <button className="family-link family-danger" type="button" disabled={busy || offline} onClick={() => {
                  void save({type:'remove_alias', ...item}).then(saved => {
                    if (saved) setRemoving(undefined);
                  });
                }}>确认移除</button>
              </div>
            </div> : <>
              <span className="family-grow">叫{target}「{item.alias}」{!enabled && <small className="family-muted">这位家人已停用</small>}</span>
              {enabled && active && <button type="button" className="family-link family-danger" disabled={busy}
                aria-label={'移除对' + target + '的称呼「' + item.alias + '」'} onClick={() => setRemoving(item)}>移除</button>}
            </>}
          </div>;
        })}
      </div>}
    {canAdd && <button type="button" className="family-primary" disabled={busy}
      onClick={() => go({tab:'aliases',mode:'add',memberId:speaker.id,title:'添加称呼'})}>添加称呼</button>}
    {!active && <p className="family-muted">重新启用后可以修改称呼。</p>}
    {active && names.length >= maxAliases && <p className="family-muted">已有 {maxAliases} 个称呼，请先移除一个再添加。</p>}
  </>;
}

export function AliasesPanel(props: FamilyPanelProps) {
  const { family, screen, go } = props;
  if (screen.mode === 'add') return <AddAlias {...props} />;
  if (screen.mode === 'member') {
    const speaker = family.members.find(m => m.id === screen.memberId);
    return speaker ? <SpeakerAliases {...props} speaker={speaker} /> : <p role="alert">这位家人已不可用，请返回称呼列表。</p>;
  }

  const canAdd = family.members.filter(m => m.status === 'active').length >= 2;
  return <>
    <div className="family-toolbar">
      <span>谁在说话</span>
      {canAdd && <button className="family-link" type="button" onClick={() => go({tab:'aliases',mode:'add',title:'添加称呼'})}>
        <span aria-hidden="true">＋</span>添加称呼
      </button>}
    </div>
    <div className="family-group">
      {family.members.map(member => {
        const names = family.aliases.filter(item => item.speakerId === member.id);
        const first = names[0];
        const name = memberLabel(family,member.id);
        return <button type="button" className="family-row" key={member.id}
          onClick={() => go({tab:'aliases',mode:'member',memberId:member.id,title:'个人称呼'})}>
          <FamilyAvatar member={member} />
          <span className="family-grow">
            <strong>{name}</strong>{member.status === 'inactive' && <span className="family-chip">已停用</span>}
            <span className="family-muted">
              {first ? '叫' + memberLabel(family,first.targetId) + '「' + first.alias + '」' : '还没设置称呼'}
              {names.length > 1 && '等 ' + names.length + ' 个称呼'}
            </span>
          </span>
          <span className="family-chev" aria-hidden="true"/>
        </button>;
      })}
    </div>
    <p className="family-muted">{canAdd ? '每个人的叫法只对自己生效。' : '至少需要两位已启用的家人才能添加称呼。'}</p>
  </>;
}
