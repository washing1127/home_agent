// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { AliasesPanel } from './AliasesPanel';
import { familyFixture } from './fixture.test-data';
import { memberLabel, type FamilyPanelProps } from './model';

afterEach(cleanup);

function setup(view: Partial<FamilyPanelProps['screen']> = {}, options: Partial<FamilyPanelProps> = {}) {
  const props: FamilyPanelProps = {
    family: familyFixture(), screen: { tab: 'aliases', ...view },
    today: '2026-12-20', busy: false, offline: false, back: vi.fn(), go: vi.fn(),
    save: vi.fn(async () => true), saveAvatar: vi.fn(async () => true), ...options,
  };
  const result = render(<AliasesPanel {...props}/>);
  return { ...props, ...result };
}
function fill(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
}
const submit = () => screen.getByRole<HTMLButtonElement>('button', {name:'保存称呼'});

test('称呼按说话人展示，点开小明只显示小明自己说的叫法', () => {
  const { family, go } = setup();
  expect(screen.getByRole('button',{name:/张三.*小明.*老大/})).toBeDefined();
  expect(screen.getByRole('button',{name:/李四.*小明.*宝贝/})).toBeDefined();
  fireEvent.click(screen.getByRole('button',{name:/小明.*张三.*爸爸/}));
  expect(go).toHaveBeenCalledWith(expect.objectContaining({tab:'aliases',mode:'member',memberId:family.members[2]!.id}));
});

test('添加前说明叫法的归属，允许其他人使用相同叫法，保存失败保留输入', async () => {
  const family = familyFixture();
  const speakerId = family.members[1]!.id, targetId = family.members[3]!.id;
  const save = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const { back } = setup({mode:'add', memberId:speakerId}, {family, save});
  expect((screen.getByLabelText('谁在说话') as HTMLSelectElement).value).toBe(speakerId);
  fill('称呼哪位家人', targetId);
  fill('怎么叫',' 老大 ');
  expect(screen.getByText(/李四.*老大.*小雨/)).toBeDefined();
  fireEvent.click(submit());
  await waitFor(()=>expect(save).toHaveBeenCalledWith({type:'add_alias', speakerId, targetId, alias:'老大'}));
  expect(back).not.toHaveBeenCalled();
  expect(screen.getByLabelText<HTMLInputElement>('怎么叫').value).toBe(' 老大 ');
  fireEvent.click(submit());
  await waitFor(()=>expect(back).toHaveBeenCalledTimes(1));
});

test('切换说话人时清空对象，不允许自己或停用成员成为对象，重名按编号区分', () => {
  const family = familyFixture();
  const [a,b,c,d] = family.members;
  family.members[3] = {...c!,id:d!.id};
  setup({mode:'add'},{family});
  fill('谁在说话',a!.id);
  const targets = within(screen.getByLabelText('称呼哪位家人'));
  expect(targets.queryByRole('option',{name:'张三'})).toBeNull();
  expect(targets.queryByRole('option',{name:/王五/})).toBeNull();
  for(const member of [c!, d!]) {
    const label = memberLabel(family,member.id);
    expect(targets.getByRole<HTMLOptionElement>('option',{name:label}).value).toBe(member.id);
  }
  fill('称呼哪位家人',b!.id);
  fill('谁在说话',b!.id);
  expect((screen.getByLabelText('称呼哪位家人') as HTMLSelectElement).value).toBe('');
  expect(submit().disabled).toBe(true);
});

test('同一人同一对象不重复保存，同称多人会提示歧义但允许登记，超限先提示移除', () => {
  const family=familyFixture();
  const speaker=family.members[0]!;
  const { save }=setup({mode:'add',memberId:speaker.id},{family});
  fill('称呼哪位家人',family.members[2]!.id);
  fill('怎么叫','老大');
  expect(submit().disabled).toBe(true);
  fireEvent.click(submit());
  expect(save).not.toHaveBeenCalled();
  fill('称呼哪位家人',family.members[3]!.id);
  expect(screen.getByRole('alert').textContent).toContain('小明');
  fireEvent.click(submit());
  expect(save).toHaveBeenCalledWith({type:'add_alias',speakerId:speaker.id,targetId:family.members[3]!.id,alias:'老大'});
  cleanup();
  family.aliases=Array.from({length:32},(_,i)=>({speakerId:speaker.id,targetId:family.members[2]!.id,alias:'昵称'+i}));
  setup({mode:'add',memberId:speaker.id},{family});
  expect(screen.getByText(/32/)).toBeDefined();
  expect(submit().disabled).toBe(true);
});

test('移除要二次确认，取消无副作用，确认仅移除该说话人的该条称呼', async () => {
  const family=familyFixture();
  const speakerId=family.members[0]!.id;
  const {save,back}=setup({mode:'member',memberId:speakerId},{family});
  expect(screen.queryByText(/宝贝/)).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:/移除/}));
  expect(screen.getByText(/确定移除张三对小明的称呼「老大」吗/)).toBeDefined();
  fireEvent.click(screen.getByRole('button',{name:'取消'}));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:/移除/}));
  fireEvent.click(screen.getByRole('button',{name:'确认移除'}));
  await waitFor(()=>expect(save).toHaveBeenCalledWith({type:'remove_alias',speakerId,targetId:family.members[2]!.id,alias:'老大'}));
  expect(back).not.toHaveBeenCalled();
});

test.each([{offline:true},{busy:true}])('离线或正在保存时不能提交 %j', options=>{
  const family=familyFixture();
  setup({mode:'add',memberId:family.members[0]!.id},{family,...options});
  fill('称呼哪位家人',family.members[3]!.id);
  fill('怎么叫','小宝');
  expect(submit().disabled).toBe(true);
});

test('停用成员保留记录，但不能增减称呼', () => {
  const family=familyFixture();
  const memberId=family.members[4]!.id;
  family.aliases.push({speakerId:memberId,targetId:family.members[2]!.id,alias:'大宝'});
  setup({mode:'member',memberId},{family});
  expect(screen.getByText(/大宝/)).toBeDefined();
  expect(screen.queryByRole('button',{name:/添加称呼|移除/})).toBeNull();
});
