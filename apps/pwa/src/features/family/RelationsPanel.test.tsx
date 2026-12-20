// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { familyFixture } from './fixture.test-data';
import type { FamilyPanelProps } from './model';
import { RelationsPanel } from './RelationsPanel';

afterEach(cleanup);

function setup() {
  const family = familyFixture();
  const [father, mother, son, daughter] = family.members.map(m => m.id) as [string,string,string,string];
  const props: FamilyPanelProps = {
    family, today:'2026-12-20', screen:{ tab:'relations' }, busy:false, offline:false,
    save:vi.fn(async () => true), saveAvatar:vi.fn(), go:vi.fn(), back:vi.fn(),
  };
  return { props, father, mother, son, daughter };
}

const select = (label:string, value:string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const button = (name:string | RegExp) => screen.getByRole<HTMLButtonElement>('button', {name});

test('从个人资料查看双方的关系，使用原始索引编辑，自动推算的关系只读', () => {
  const { props, daughter, father } = setup();
  render(<RelationsPanel {...props} screen={{tab:'relations', mode:'member', memberId:daughter}}/>);
  expect(screen.queryByText(/张三.*李四/)).toBeNull();
  expect(screen.getByText(/小明.*小雨.*哥哥/)).toBeDefined();
  expect(screen.queryByRole('button',{name:/哥哥/})).toBeNull();
  fireEvent.click(button(/张三.*小雨.*爸爸/));
  const index = props.family.relationships.findIndex(r => r.subjectId===father && r.relativeId===daughter);
  expect(props.go).toHaveBeenCalledWith(expect.objectContaining({mode:'edit',index}));
});

test('亲子只登记一次，保存前能读到双向预览，停用成员不能入选', async () => {
  const { props, mother, daughter } = setup();
  render(<RelationsPanel {...props} screen={{tab:'relations',mode:'add'}}/>);
  expect(screen.queryByRole('option',{name:'王五'})).toBeNull();
  select('家长', mother);
  select('孩子', daughter);
  expect(screen.getByRole('status').textContent).toContain('李四是小雨的妈妈。小雨是李四的女儿。');
  fireEvent.click(button('保存关系'));
  await waitFor(()=>expect(props.back).toHaveBeenCalledOnce());
  expect(props.save).toHaveBeenCalledExactlyOnceWith({
    type:'add_relation',relation:{subjectId:mother,relativeId:daughter,kind:'parent'},
  });
});

test('只提交一次替换，同一家庭中重名时仍使用成员编号，失败保留修改', async () => {
  const { props, father, mother, daughter } = setup();
  props.family.members[3]!.displayName = '小明';
  const index = props.family.relationships.findIndex(r => r.subjectId===father && r.relativeId===daughter);
  const save = vi.fn(async () => false);
  render(<RelationsPanel {...props} save={save} screen={{tab:'relations',mode:'edit',index}}/>);
  expect(button('保存修改').disabled).toBe(true);
  select('家长', mother);
  fireEvent.click(button('保存修改'));
  await waitFor(()=>expect(save).toHaveBeenCalledExactlyOnceWith({
    type:'replace_relation', previous:props.family.relationships[index],
    relation:{subjectId:mother,relativeId:daughter,kind:'parent'},
  }));
  expect(props.back).not.toHaveBeenCalled();
  expect(screen.getByRole<HTMLSelectElement>('combobox',{name:'家长'}).value).toBe(mother);
});

test('解除关系二次确认指明原始双方，取消不丢当前选择', async () => {
  const { props, father, mother, daughter } = setup();
  const index = props.family.relationships.findIndex(r => r.subjectId===father && r.relativeId===daughter);
  render(<RelationsPanel {...props} screen={{tab:'relations',mode:'edit',index}}/>);
  select('家长', mother);
  fireEvent.click(button('解除这条关系'));
  expect(screen.getByText(/张三.*小雨/)).toBeDefined();
  fireEvent.click(button('保留关系'));
  expect(props.save).not.toHaveBeenCalled();
  expect(screen.getByRole<HTMLSelectElement>('combobox',{name:'家长'}).value).toBe(mother);
  fireEvent.click(button('解除这条关系'));
  fireEvent.click(button('确认解除'));
  await waitFor(()=>expect(props.back).toHaveBeenCalledOnce());
  expect(props.save).toHaveBeenCalledExactlyOnceWith({type:'remove_relation',relation:props.family.relationships[index]});
});

test('不让自己成为自己的家长，阻止重复登记和生日冲突，交换双方也不能重复添加配偶', () => {
  const { props, father, mother, son } = setup();
  render(<RelationsPanel {...props} screen={{tab:'relations',mode:'add'}}/>);
  select('家长',father);
  select('孩子',father);
  expect(screen.getByRole('alert').textContent).toMatch(/不同/);
  select('孩子',son);
  expect(screen.getByRole('alert').textContent).toMatch(/已登记/);
  select('家长',son);
  select('孩子',father);
  expect(screen.getByRole('alert').textContent).toMatch(/出生/);
  select('关系','spouse');
  select('一方',mother);
  expect(screen.getByRole('alert').textContent).toMatch(/已登记/);
  expect(button('保存关系').disabled).toBe(true);
  expect(props.save).not.toHaveBeenCalled();
});

test('成员未填性别仍可登记，离线和保存中都不允许提交', () => {
  const { props, mother, daughter } = setup();
  props.family.members[1]!.sex = null;
  const add = {...props, screen:{tab:'relations' as const,mode:'add'}};
  const view = render(<RelationsPanel {...add} offline/>);
  select('家长',mother);
  select('孩子',daughter);
  expect(screen.getByRole('status').textContent).toMatch(/李四是小雨的家长/);
  expect(button('保存关系').disabled).toBe(true);
  view.rerender(<RelationsPanel {...add} busy/>);
  expect(screen.getByRole<HTMLButtonElement>('button',{name:/保存/}).disabled).toBe(true);
  expect(props.save).not.toHaveBeenCalled();
});

test('从成员资料添加时带上这位家人，交换双方后可以给孩子登记家长', () => {
  const { props, mother, daughter } = setup();
  const view = render(<RelationsPanel {...props} screen={{tab:'relations',mode:'member',memberId:daughter}}/>);
  fireEvent.click(button('添加关系'));
  expect(props.go).toHaveBeenCalledWith(expect.objectContaining({mode:'add',memberId:daughter}));
  view.rerender(<RelationsPanel {...props} screen={{tab:'relations',mode:'add',memberId:daughter}}/>);
  expect(screen.getByRole<HTMLSelectElement>('combobox',{name:'家长'}).value).toBe(daughter);
  fireEvent.click(button('交换双方'));
  select('家长',mother);
  expect(screen.getByRole('status').textContent).toContain('李四是小雨的妈妈');
  expect(button('保存关系').disabled).toBe(false);
});

test('停用家人的原有关系仍显示，无法进入编辑或解除', () => {
  const { props, father, daughter } = setup();
  props.family.members[3]!.status = 'inactive';
  const view = render(<RelationsPanel {...props}/>);
  expect(screen.getByText(/张三.*小雨/)).toBeDefined();
  expect(screen.queryByRole('button',{name:/张三.*小雨/})).toBeNull();
  const index = props.family.relationships.findIndex(r => r.subjectId===father && r.relativeId===daughter);
  view.rerender(<RelationsPanel {...props} screen={{tab:'relations',mode:'edit',index}}/>);
  expect(screen.getByRole('alert').textContent).toMatch(/停用/);
  expect(screen.queryByRole('button',{name:'解除这条关系'})).toBeNull();
});

test('已有配偶时阻止重复登记另一位配偶，修改原关系时允许替换', async () => {
  const { props, mother } = setup();
  const other = props.family.members[4]!;
  other.status = 'active';
  const index = props.family.relationships.findIndex(r => r.kind==='spouse');
  const view = render(<RelationsPanel {...props} screen={{tab:'relations',mode:'add'}}/>);
  select('关系','spouse');
  select('一方',other.id);
  select('另一方',mother);
  expect(screen.getByRole('alert').textContent).toMatch(/已登记配偶/);
  expect(button('保存关系').disabled).toBe(true);
  view.unmount();
  render(<RelationsPanel {...props} screen={{tab:'relations',mode:'edit',index}}/>);
  select('一方',other.id);
  expect(screen.getByRole('status').textContent).toMatch(/王五和李四互为配偶/);
  fireEvent.click(button('保存修改'));
  await waitFor(()=>expect(props.back).toHaveBeenCalledOnce());
  expect(props.save).toHaveBeenCalledExactlyOnceWith({
    type:'replace_relation',previous:props.family.relationships[index],
    relation:{subjectId:other.id,relativeId:mother,kind:'spouse'},
  });
});
