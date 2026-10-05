// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ConfirmationCard } from './ConfirmationCard';
import { MemoryCard } from './MemoryCard';
import { MemoryEditor } from './MemoryEditor';

afterEach(cleanup);

test('confirmation clearly names its subject and says the content is not effective yet',()=>{
 render(<ConfirmationCard confirmation={{id:'c1',summary:'记录青霉素过敏',about:'王阿姨',editFields:[],status:'pending'}} onConfirm={vi.fn()} onModify={vi.fn()}/>);
 expect(screen.getByText('请确认，尚未生效')).toBeDefined();expect(screen.getByText('关于：王阿姨')).toBeDefined();
});

test('pending confirmation edits safe fields in an inline form and saves them directly',async()=>{
 const onModify=vi.fn(async()=>true);
 render(<ConfirmationCard confirmation={{id:'c1',summary:'体重 72.3 公斤',about:'王阿姨',editFields:[{key:'value',label:'数值',kind:'number',value:'72.3'},{key:'unit',label:'单位',kind:'unit',value:'kg',options:[{value:'kg',label:'公斤'},{value:'g',label:'克'}]}],status:'pending'}} onConfirm={vi.fn()} onModify={onModify}/>);
 fireEvent.click(screen.getByRole('button',{name:'修改'}));
 fireEvent.change(screen.getByLabelText('数值'),{target:{value:'75'}});
 fireEvent.change(screen.getByLabelText('单位'),{target:{value:'kg'}});
 fireEvent.click(screen.getByRole('button',{name:'保存修改'}));
 expect(onModify).toHaveBeenCalledWith('c1',{value:'75',unit:'kg'});
});

test.each([
 ['approved','已确认并生效'],
 ['rejected','未记录'],
 ['expired','已过期'],
 ['superseded','已被新内容取代'],
] as const)('confirmation status %s replaces the pending heading with %s and removes decisions',(status,heading)=>{
 const {container}=render(<ConfirmationCard confirmation={{id:'c1',summary:'虚构记录',about:'王阿姨',editFields:[],status}} onConfirm={vi.fn()} onModify={vi.fn()}/>);
 expect(container.querySelector('.card-kicker')?.textContent).toBe(heading);
 expect(screen.queryByText('请确认，尚未生效')).toBeNull();
 expect(screen.queryByRole('button')).toBeNull();
});

test('active memory exposes correction and retraction while withdrawn memory is inert',()=>{
 const onEdit=vi.fn(),onRetract=vi.fn();const view=render(<MemoryCard memory={{id:'m1',summary:'喜欢清淡饮食',about:'王阿姨',status:'active'}} onEdit={onEdit} onRetract={onRetract}/>);
 fireEvent.click(screen.getByRole('button',{name:'修改记忆'}));fireEvent.click(screen.getByRole('button',{name:'撤回记忆'}));expect(onEdit).toHaveBeenCalledWith('m1');expect(onRetract).toHaveBeenCalledWith('m1');
 view.rerender(<MemoryCard memory={{id:'m1',summary:'喜欢清淡饮食',about:'王阿姨',status:'retracted'}} onEdit={onEdit} onRetract={onRetract}/>);expect(screen.queryByRole('button')).toBeNull();
});

test('field editor renders only server-declared safe fields and conversation mode creates a draft',()=>{
 const onSave=vi.fn(),onConversation=vi.fn();const {rerender}=render(<MemoryEditor memoryId="m1" version={2} editMode="fields" fields={[{key:'value',label:'数值',kind:'number',value:'70'},{key:'unit',label:'单位',kind:'unit',value:'kg'}]} onSave={onSave} onConversation={onConversation}/>);
 expect(screen.getByLabelText('数值')).toBeDefined();expect(screen.getByLabelText('单位')).toBeDefined();expect(screen.queryByLabelText('任意 JSON')).toBeNull();
 rerender(<MemoryEditor memoryId="m1" version={2} editMode="conversation" summary="复杂记忆" fields={[]} onSave={onSave} onConversation={onConversation}/>);fireEvent.click(screen.getByRole('button',{name:'在对话中修改'}));expect(onConversation).toHaveBeenCalledWith('我想修改这条记忆：复杂记忆');
});

test('conflict refresh replaces dirty values with the new authoritative version',()=>{
 const onSave=vi.fn(),props={memoryId:'m1',editMode:'fields' as const,onSave,onConversation:vi.fn()};
 const {rerender}=render(<MemoryEditor {...props} version={1} fields={[{key:'value',label:'数值',kind:'number',value:'70'}]}/>);
 fireEvent.change(screen.getByLabelText('数值'),{target:{value:'71'}});
 rerender(<MemoryEditor {...props} version={2} fields={[{key:'value',label:'数值',kind:'number',value:'80'}]}/>);
 expect((screen.getByLabelText('数值') as HTMLInputElement).value).toBe('80');
 fireEvent.click(screen.getByRole('button',{name:'保存修改'}));
 expect(onSave).toHaveBeenCalledWith(expect.objectContaining({expectedVersion:2,fields:{value:'80'}}));
});

test('pending and invalid memories never expose edit actions',()=>{
 const view=render(<MemoryCard memory={{id:'m1',summary:'候选内容',about:'王阿姨',status:'pending'}}/>);
 expect(screen.getByText('等待确认')).toBeDefined();expect(screen.queryByRole('button')).toBeNull();
 view.rerender(<MemoryCard memory={{id:'m1',summary:'旧内容',about:'王阿姨',status:'superseded'}}/>);
 expect(screen.getByText('已被取代')).toBeDefined();expect(screen.queryByRole('button')).toBeNull();
});
