import { useEffect, useState } from 'react';
import { cropAvatarImageBlob } from '../settings/AvatarEditor';
import { FamilyAvatar } from './FamilyAvatar';
import { ageOn, memberLabel, type FamilyAction, type FamilyMember, type FamilyPanelProps } from './model';

type MemberProps = FamilyPanelProps & {member: FamilyMember};
const kindName = (m: FamilyMember) => m.kind === 'managed' ? '托管成员' : '独立成员';

function MemberList({family, today, go}: FamilyPanelProps) {
  const active = family.members.filter(m => m.status === 'active');
  const inactive = family.members.filter(m => m.status === 'inactive');
  const row = (m: FamilyMember) => {
    const age = ageOn(m.birthDate, today);
    return <button type="button" key={m.id} className="family-row"
      onClick={() => go({tab:'members',mode:'detail',memberId:m.id,title:'成员资料'})}>
      <FamilyAvatar member={m}/>
      <span className="family-grow">
        <strong>{memberLabel(family,m.id)}</strong>
        {m.role === 'admin' && <span className="family-chip">{m.id === family.operatorId ? '我 · 管理员' : '管理员'}</span>}
        <span className="family-muted">{kindName(m)}{age !== null && <span className="family-age">{age} 岁</span>}</span>
      </span>
      <span className="family-muted">{m.status === 'inactive' ? '已停用' : m.kind === 'managed' ? '家人代记' : '已开通'}</span>
      <span className="family-chev" aria-hidden="true"/>
    </button>;
  };
  return <>
    <div className="family-toolbar"><span>家人 · {active.length} 人</span>
      <button type="button" className="family-link" aria-label="添加成员"
        onClick={() => go({tab:'members',mode:'new',title:'添加成员'})}>＋ 添加成员</button>
    </div>
    <div className="family-group">{active.map(row)}</div>
    <p className="family-muted">托管成员由家人代为记录，随时可以开通登录。</p>
    {inactive.length > 0 && <details>
      <summary>已停用（{inactive.length}）</summary>
      <div className="family-group">{inactive.map(row)}</div>
    </details>}
  </>;
}

function MemberDetail({member, family, today, go}: MemberProps) {
  const active = member.status === 'active';
  const age = ageOn(member.birthDate,today);
  const open = (mode: string, title: string) => go({tab:'members',mode,memberId:member.id,title});
  const link = (title: string, action:()=>void) =>
    <button className="family-row" type="button" onClick={action}>
      <span className="family-grow">{title}</span><span className="family-chev" aria-hidden="true"/>
    </button>;
  const statusLabel = active ? '停用成员' : '重新启用';
  return <>
    <div className="family-row">
      <FamilyAvatar member={member}/>
      <div className="family-grow">
        <strong>{memberLabel(family,member.id)}</strong>
        <span className="family-muted">{kindName(member)} · {active ? '已启用' : '已停用'}</span>
      </div>
      {active && <button className="family-link" type="button" onClick={() => open('avatar','更换头像')}>更换头像</button>}
    </div>
    <div className="family-group">
      <div className="family-row"><span className="family-label">助理称呼</span><span>{member.preferredName}</span></div>
      <div className="family-row"><span className="family-label">性别</span><span>{member.sex === 'male' ? '男' : member.sex === 'female' ? '女' : '未填写'}</span></div>
      <div className="family-row"><span className="family-label">出生日期</span>
        <span>{member.birthDate ?? '未填写'}{age !== null && ' · '+age+' 岁'}</span>
      </div>
      <div className="family-row"><span className="family-label">登录用户名</span><span>{member.username ?? '未开通'}</span></div>
      {active && link('编辑资料', () => open('edit','编辑资料'))}
      {active && member.kind === 'managed' && link('开通独立登录', () => open('login','开通独立登录'))}
    </div>
    {active && <div className="family-group">
      {link('家庭关系', () => go({tab:'relations',mode:'member',memberId:member.id,title:'家庭关系'}))}
      {link('个人称呼', () => go({tab:'aliases',mode:'member',memberId:member.id,title:'个人称呼'}))}
    </div>}
    {member.id !== family.operatorId && <button type="button"
      className={active ? 'family-secondary family-danger' : 'family-primary'}
      onClick={() => open('status',statusLabel)}>{statusLabel}</button>}
  </>;
}

function MemberForm({member,family,today,busy,offline,screen,save,back}: FamilyPanelProps & {member?: FamilyMember}) {
  const adding = screen.mode === 'new', login = screen.mode === 'login';
  const [name, setName] = useState(member?.displayName ?? '');
  const [kind, setKind] = useState<FamilyMember['kind']>(member?.kind ?? 'managed');
  const [username, setUsername] = useState(member?.username ?? '');
  const [preferred, setPreferred] = useState(member?.preferredName === member?.displayName ? '' : member?.preferredName ?? '');
  const [sex, setSex] = useState(member?.sex ?? '');
  const [birthDate, setBirthDate] = useState(member?.birthDate ?? '');
  const [error,setError] = useState('');
  const age = ageOn(birthDate || null,today);
  const needsUsername = login || kind === 'login_capable';
  const account = username.trim().replace(/[A-Z]/g, letter => letter.toLowerCase());
  const changingUsername = needsUsername && account !== member?.username;
  const sameName = family.members.filter(m => m.id !== member?.id && m.displayName === name.trim());

  async function submit() {
    if (busy || offline) return;
    const displayName = name.trim();
    if (!displayName) return setError('请填写姓名。');
    if (changingUsername) {
      if (!/^[a-z][a-z0-9._-]{2,31}$/.test(account)) return setError('用户名需以英文字母开头，长度为 3 到 32 个字符，可用英文字母、数字、点、下划线和短横线。');
      if (family.members.some(m => m.id !== member?.id && m.username?.toLowerCase() === account)) {
        return setError('这个用户名已有人使用，请换一个。');
      }
    }
    const credentials = changingUsername ? { username: account } : {};
    let action: FamilyAction;
    if (adding) action = {type:'create',displayName,kind,...credentials};
    else if (!member) return;
    else if (login) action = {type:'enable_login',memberId:member.id,username:account};
    else {
      const nickname = preferred.normalize('NFKC').trim();
      if (nickname && (!/^[\p{L}\p{N}·_-]{1,24}$/u.test(nickname) || !/\p{L}/u.test(nickname))) {
        return setError('助理称呼最多 24 个字，至少包含一个汉字或字母，可以搭配数字、间隔号、下划线或短横线。');
      }
      if (birthDate && birthDate !== member.birthDate) {
        const birthday = (id: string) => family.members.find(m => m.id === id)?.birthDate;
        for (const link of family.relationships) {
          if (link.kind !== 'parent') continue;
          const parent = link.relativeId === member.id && birthday(link.subjectId);
          const child = link.subjectId === member.id && birthday(link.relativeId);
          if ((parent && parent >= birthDate) || (child && child <= birthDate)) {
            return setError('家长的出生日期要早于孩子，请核对生日和家庭关系。');
          }
        }
      }
      action = {type:'profile',memberId:member.id,displayName,preferredName:nickname || null,
        sex:sex === 'male' || sex === 'female' ? sex : null,birthDate:birthDate || null,...credentials};
    }
    setError('');
    if (await save(action)) back();
  }

  return <form className="family-form" onSubmit={e => { e.preventDefault(); void submit(); }}
    onChange={() => setError('')} autoComplete="off">
    {login && member ? <p className="family-note">为{memberLabel(family,member.id)}开通登录后，原来的记录、关系和称呼都会保留。</p> :
      <label className="family-field">姓名<input required maxLength={256} value={name} disabled={busy}
        placeholder="输入家人的姓名" onChange={e => setName(e.target.value)}/></label>}
    {!login && sameName.length > 0 && <p className="family-note">已有同名成员{sameName.map(m=>memberLabel(family,m.id)).join('、')}。请确认是不同的家人。</p>}
    {adding && <>
      <div className="family-choices" role="group" aria-label="谁来记录">
        <button type="button" aria-pressed={!needsUsername} disabled={busy} onClick={() => { setKind('managed'); setError(''); }}>家人代记</button>
        <button type="button" aria-pressed={needsUsername} disabled={busy} onClick={() => { setKind('login_capable'); setError(''); }}>本人可登录</button>
      </div>
      <span className="family-muted">{needsUsername ? '独立成员有自己的聊天空间。' : '托管成员不需要账号，以后可以开通登录。'}</span>
    </>}
    {screen.mode === 'edit' && <>
      <label className="family-field">助理称呼<input value={preferred} placeholder="留空时使用姓名" disabled={busy}
        onChange={e => setPreferred(e.target.value)}/></label>
      <span className="family-muted">只决定助理怎么称呼这位家人，不影响其他人的叫法。</span>
      <label className="family-field">性别<select value={sex} disabled={busy} onChange={e => setSex(e.target.value)}>
        <option value="">未填写</option><option value="male">男</option><option value="female">女</option>
      </select></label>
      <label className="family-field">出生日期<input type="date" value={birthDate} max={today} disabled={busy}
        onChange={e => setBirthDate(e.target.value)}/></label>
      {age !== null && <span className="family-muted">年龄 · {age} 岁</span>}
    </>}
    {needsUsername && <>
      <label className="family-field">登录用户名<input required value={username} autoCapitalize="none" spellCheck={false}
        placeholder="例如 xiaoming" disabled={busy} onChange={e => setUsername(e.target.value)}/></label>
      {screen.mode === 'edit' && changingUsername && account &&
        <p className="family-note" role="status">保存后，下次登录要用新用户名。</p>}
      <span className="family-muted">用英文字母开头，3 到 32 个字符。只需用户名就能登录，请妥善保管。</span>
    </>}
    {adding && <p className="family-muted">头像、助理称呼、性别和生日可以以后再补。</p>}
    {error && <p role="alert">{error}</p>}
    <button type="submit" className="family-primary" disabled={busy || offline}>
      {busy ? '正在保存…' : adding ? '添加成员' : login ? '确认开通' : '保存修改'}
    </button>
  </form>;
}

function MemberStatus({family,member,save,busy,offline,back}: MemberProps) {
  const activating = member.status === 'inactive';
  async function submit() {
    if (busy || offline || member.id === family.operatorId) return;
    if (await save({type:'status',memberId:member.id,status:activating ? 'active' : 'inactive'})) back();
  }
  return <>
    <p className="family-note">确定{activating ? '重新启用' : '停用'}「{memberLabel(family,member.id)}」吗？</p>
    <p>{activating ? (member.kind === 'managed' ? '启用后，家人可以继续代为记录。' : '启用后，这位家人可以使用原用户名重新登录。') :
      (member.kind === 'managed' ? '已保存的资料不会删除，以后可以重新启用。' : '已登录的设备都会退出，历史记录会保留。以后可以重新启用。')}</p>
    <button type="button" className="family-primary" disabled={busy || offline} onClick={() => void submit()}>
      {activating ? '确认启用' : '确认停用'}
    </button>
    <button type="button" className="family-secondary" disabled={busy} onClick={back}>取消</button>
  </>;
}

function MemberAvatar({family,member,busy,offline,saveAvatar,back}: MemberProps) {
  const [blob,setBlob] = useState<Blob>();
  const [url,setUrl] = useState<string>();
  const [preparing,setPreparing] = useState(false);
  const [error,setError] = useState('');
  useEffect(() => {
    if (!blob) return;
    const preview = URL.createObjectURL(blob);
    setUrl(preview);
    return () => URL.revokeObjectURL(preview);
  }, [blob]);
  async function prepare(file: File) {
    setPreparing(true);
    setError('');
    setBlob(undefined);
    setUrl(undefined);
    try { setBlob(await cropAvatarImageBlob(file)); }
    catch { setError('无法读取这张图片，请换一张。原头像已保留。'); }
    finally { setPreparing(false); }
  }
  async function submit() {
    if (!busy && !offline && !preparing && blob && await saveAvatar(member.id,blob)) back();
  }
  return <>
    <div className="family-row">
      {url ? <img className="family-avatar-preview" src={url} alt="新头像预览" width="88" height="88"/> : <FamilyAvatar member={member}/>}
      <strong>{memberLabel(family,member.id)}</strong>
    </div>
    <label className="family-field">选择头像
      <input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy || preparing}
        onChange={e => {
          const photo = e.target.files?.[0];
          e.target.value = '';
          if (photo) void prepare(photo);
        }}/>
    </label>
    <p className="family-muted">{preparing ? '正在处理图片…' : '照片会从中间裁成正方形。保存后才会替换原头像。'}</p>
    {error && <p role="alert">{error}</p>}
    <button className="family-primary" type="button" disabled={busy || offline || !blob || preparing}
      onClick={() => void submit()}>{busy ? '正在保存…' : '保存头像'}</button>
  </>;
}

export function MembersPanel(props: FamilyPanelProps) {
  const { family,screen } = props;
  if (!screen.mode) return <MemberList {...props}/>;
  if (screen.mode === 'new') return <MemberForm {...props}/>;
  const member = family.members.find(m => m.id === screen.memberId);
  if (member) {
    if (screen.mode === 'detail') return <MemberDetail {...props} member={member}/>;
    if (screen.mode === 'status' && member.id !== family.operatorId) return <MemberStatus {...props} member={member}/>;
    if (member.status === 'active') {
      if (screen.mode === 'avatar') return <MemberAvatar key={member.id} {...props} member={member}/>;
      if (screen.mode === 'edit' || (screen.mode === 'login' && member.kind === 'managed')) return <MemberForm key={screen.mode + member.id} {...props} member={member}/>;
    }
  }
  return <p role="alert">成员资料已变化，请返回成员列表重新选择。</p>;
}
