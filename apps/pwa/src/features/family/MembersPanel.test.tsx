// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { cropAvatarImageBlob } from '../settings/AvatarEditor';
import { familyFixture } from './fixture.test-data';
import type { FamilyPanelProps } from './model';
import { MembersPanel } from './MembersPanel';

vi.mock('../settings/AvatarEditor', () => ({ cropAvatarImageBlob: vi.fn() }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

function setup(mode?: string, index = 2, overrides: Partial<FamilyPanelProps> = {}) {
  const family = familyFixture();
  const member = family.members[index]!;
  const props: FamilyPanelProps = {
    family, today: '2026-12-20', busy: false, offline: false,
    screen: { tab: 'members', ...(mode ? { mode, memberId: member.id } : {}) },
    back: vi.fn(), go: vi.fn(), save: vi.fn(async () => true), saveAvatar: vi.fn(async () => true),
    ...overrides,
  };
  return { props, member, ...render(<MembersPanel {...props} />) };
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

test('列表按成员编号打开详情，停用成员单独折叠', () => {
  const { props, member } = setup();
  click(/小明/);
  expect(props.go).toHaveBeenCalledWith(expect.objectContaining({ tab:'members', memberId:member.id, mode:'detail' }));
  const group = screen.getByText(/已停用/,{selector:'summary'}).closest('details')!;
  expect(group.open).toBe(false);
  fireEvent.click(group.querySelector('summary')!);
  expect(group.open).toBe(true);
  click(/王五/);
  expect(props.go).toHaveBeenCalledWith(expect.objectContaining({ memberId:props.family.members[4]!.id }));
});

test('创建托管成员只提交姓名，重名可区分，失败后保留输入', async () => {
  const save = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const { props } = setup('new', 2, { save });
  fill('姓名',' 小明 ');
  expect(screen.getByText(/同名/)).toBeDefined();
  click('本人可登录');
  fill('登录用户名','test-member');
  click('家人代记');
  expect(screen.queryByLabelText('登录用户名')).toBeNull();
  click('添加成员');
  await waitFor(() => expect(save).toHaveBeenCalledWith({ type:'create',displayName:'小明',kind:'managed' }));
  expect(props.back).not.toHaveBeenCalled();
  expect((screen.getByLabelText('姓名') as HTMLInputElement).value).toBe(' 小明 ');
  click('添加成员');
  await waitFor(() => expect(props.back).toHaveBeenCalledOnce());
});

test('独立账号校验用户名格式、重名与大小写，创建时无密码输入', async () => {
  const { props, container } = setup('new');
  click('本人可登录');
  fill('姓名','新成员');
  expect(container.querySelector('[type=password]')).toBeNull();
  fill('登录用户名','2ab');
  click('添加成员');
  expect(screen.getByRole('alert').textContent).toMatch(/字母/);
  fill('登录用户名',props.family.members[0]!.username!.toUpperCase());
  click('添加成员');
  expect(screen.getByRole('alert').textContent).toMatch(/已.*使用/);
  expect(props.save).not.toHaveBeenCalled();
  fill('登录用户名',' Alice_01 ');
  click('添加成员');
  await waitFor(() => expect(props.save).toHaveBeenCalledWith({type:'create',displayName:'新成员',kind:'login_capable',username:'alice_01'}));
});

test('编辑资料支持生日自动计算、清空称呼以及独立成员更新用户名', async () => {
  const { props, member } = setup('edit',1);
  fill('姓名','新名字');
  fill('助理称呼','');
  fill('性别','female');
  fill('出生日期','1990-12-21');
  expect(screen.getByText(/35 岁/)).toBeDefined();
  fill('登录用户名','hello_01');
  click('保存修改');
  await waitFor(() => expect(props.save).toHaveBeenCalledWith({
    type:'profile',memberId:member.id,displayName:'新名字',preferredName:null,
    sex:'female',birthDate:'1990-12-21',username:'hello_01',
  }));
});

test('进入成员详情后以该成员为对象查看关系与个人称呼', () => {
  const { props,member } = setup('detail');
  click('家庭关系');
  expect(props.go).toHaveBeenCalledWith(expect.objectContaining({ tab:'relations', memberId:member.id, mode:'member' }));
  click('个人称呼');
  expect(props.go).toHaveBeenCalledWith(expect.objectContaining({ tab:'aliases', memberId:member.id, mode:'member' }));
  click('开通独立登录');
  expect(props.go).toHaveBeenCalledWith(expect.objectContaining({mode:'login',memberId:member.id}));
});

test('开通独立登录保留原成员，离线不可提交', async () => {
  const { props, member, rerender } = setup('login',2,{offline:true});
  fill('登录用户名','xiao_ming');
  click('确认开通');
  expect(props.save).not.toHaveBeenCalled();
  rerender(<MembersPanel {...props} offline={false}/>);
  click('确认开通');
  await waitFor(() => expect(props.save).toHaveBeenCalledWith({type:'enable_login',memberId:member.id,username:'xiao_ming'}));
});

test('管理员不能停用自己，停用他人先确认设备影响，停用后只可重新启用', async () => {
  const { props, rerender } = setup('detail',0);
  expect(screen.queryByRole('button',{name:'停用成员'})).toBeNull();
  const other = props.family.members[1]!, inactive = props.family.members[4]!;
  rerender(<MembersPanel {...props} screen={{tab:'members',mode:'status',memberId:other.id}}/>);
  expect(screen.getByText(/设备.*退出/)).toBeDefined();
  click('确认停用');
  await waitFor(() => expect(props.save).toHaveBeenCalledWith({type:'status',memberId:other.id,status:'inactive'}));
  rerender(<MembersPanel {...props} screen={{tab:'members',mode:'detail',memberId:inactive.id}}/>);
  expect(screen.queryByRole('button',{name:'编辑资料'})).toBeNull();
  click('重新启用');
  expect(props.go).toHaveBeenCalledWith(expect.objectContaining({mode:'status',memberId:inactive.id}));
  rerender(<MembersPanel {...props} screen={{tab:'members',mode:'status',memberId:inactive.id}}/>);
  click('确认启用');
  await waitFor(() => expect(props.save).toHaveBeenCalledWith({type:'status',memberId:inactive.id,status:'active'}));
});

test('头像解码失败不上传，重选预览后可用同一图片重试，离开时释放地址', async () => {
  const revoke = vi.fn();
  vi.stubGlobal('URL',{createObjectURL:()=> 'blob:preview',revokeObjectURL:revoke});
  const blob = new Blob(['cropped'],{type:'image/webp'});
  vi.mocked(cropAvatarImageBlob).mockRejectedValueOnce(new Error('decode')).mockResolvedValue(blob);
  const saveAvatar=vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const { props, member, unmount }=setup('avatar',2,{saveAvatar});
  const choose = () => fireEvent.change(screen.getByLabelText('选择头像'), { target:{files:[new File(['photo'],'image.jpg',{type:'image/jpeg'})]} });
  choose();
  await screen.findByRole('alert');
  expect(saveAvatar).not.toHaveBeenCalled();
  choose();
  expect((await screen.findByAltText('新头像预览')).getAttribute('src')).toBe('blob:preview');
  click('保存头像');
  await waitFor(() => expect(saveAvatar).toHaveBeenCalledWith(member.id,blob));
  expect(props.back).not.toHaveBeenCalled();
  click('保存头像');
  await waitFor(() => expect(props.back).toHaveBeenCalledOnce());
  expect(saveAvatar).toHaveBeenCalledTimes(2);
  expect(saveAvatar.mock.calls[0]![1]).toBe(blob);
  expect(saveAvatar.mock.calls[1]![1]).toBe(blob);
  expect(cropAvatarImageBlob).toHaveBeenCalledTimes(2);
  unmount();
  expect(revoke).toHaveBeenCalledWith('blob:preview');
});

test('生日与已有亲子关系冲突时提示更正，清空生日可提交', async () => {
  const { props,member } = setup('edit',2);
  fill('出生日期','1988-05-15');
  click('保存修改');
  expect(props.save).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toMatch(/家长.*早于.*孩子/);
  fill('出生日期','');
  click('保存修改');
  await waitFor(() => expect(props.save).toHaveBeenCalledWith({
    type:'profile',memberId:member.id,displayName:'小明',preferredName:null,sex:'male',birthDate:null,
  }));
});

test('切换编辑对象时不把上一个人的未保存资料交给下一位成员', () => {
  const { props,rerender } = setup('edit',0);
  fill('助理称呼','张先生');
  rerender(<MembersPanel {...props} screen={{tab:'members',mode:'edit',memberId:props.family.members[2]!.id}}/>);
  expect((screen.getByLabelText('姓名') as HTMLInputElement).value).toBe('小明');
  expect((screen.getByLabelText('助理称呼') as HTMLInputElement).value).toBe('');
  expect(screen.queryByLabelText('登录用户名')).toBeNull();
});

test('选择的头像只属于当前成员，切换对象时清除预览', async () => {
  const revoke = vi.fn();
  vi.stubGlobal('URL',{createObjectURL:()=> 'blob:preview',revokeObjectURL:revoke});
  vi.mocked(cropAvatarImageBlob).mockResolvedValue(new Blob(['cropped'],{type:'image/webp'}));
  const { props,rerender } = setup('avatar',2);
  fireEvent.change(screen.getByLabelText('选择头像'), {target:{files:[new File(['photo'],'photo.jpg')]}});
  await screen.findByAltText('新头像预览');
  rerender(<MembersPanel {...props} screen={{tab:'members',mode:'avatar',memberId:props.family.members[3]!.id}}/>);
  expect(screen.queryByAltText('新头像预览')).toBeNull();
  expect(revoke).toHaveBeenCalledWith('blob:preview');
  click('保存头像');
  expect(props.saveAvatar).not.toHaveBeenCalled();
});

test('助理称呼校验后按已有规则标准化，保留同一成员身份', async () => {
  const { props,member } = setup('edit',0);
  fill('助理称呼','张@');
  click('保存修改');
  expect(props.save).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toMatch(/助理称呼/);
  fill('助理称呼',' 小张２ ');
  click('保存修改');
  await waitFor(() => expect(props.save).toHaveBeenCalledWith(expect.objectContaining({
    type:'profile',memberId:member.id,preferredName:'小张2',
  })));
});

test('只改资料时不重设用户名，用户名变更时提前告知下次登录方式', async () => {
  const { props } = setup('edit',1);
  fill('登录用户名','lisi_02');
  expect(screen.getByText(/下次登录/)).toBeDefined();
  fill('登录用户名',' LISI ');
  expect(screen.queryByText(/下次登录/)).toBeNull();
  fill('助理称呼','小李');
  click('保存修改');
  await waitFor(() => expect(props.save).toHaveBeenCalledWith({
    type:'profile',memberId:props.family.members[1]!.id,displayName:'李四',preferredName:'小李',
    sex:'female',birthDate:'1990-09-10',
  }));
});
