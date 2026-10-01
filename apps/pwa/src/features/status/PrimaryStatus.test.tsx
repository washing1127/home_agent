// @vitest-environment jsdom
import {cleanup,render,screen} from '@testing-library/react';
import {afterEach,describe,expect,test} from 'vitest';
import {PrimaryStatus,selectPrimaryStatus,type PrimaryStatusInput} from './PrimaryStatus';
afterEach(cleanup);
const base:PrimaryStatusInput={connection:'online',hasUnsentMessage:false,hasSavedAgentFailure:false,hasSavedAttachmentFailure:false};
describe('selectPrimaryStatus',()=>{
 test.each([
  [{...base,connection:'online'},null],
  [{...base,connection:'reconnecting'},'正在重新连接；已经保存的内容不会丢失。'],
  [{...base,connection:'offline'},'当前无法连接；已经保存的内容不会丢失。'],
  [{...base,connection:'offline',hasUnsentMessage:true},'这条消息尚未保存，请恢复网络后重试。'],
  [{...base,connection:'offline',hasSavedAgentFailure:true},'消息已经保存，但回复暂时未完成，请稍后重试。'],
  [{...base,hasSavedAttachmentFailure:true},'文件原件已经保存，但处理未完成；可重试或移除。'],
 ] as const)('chooses one primary status for %j',(input,expected)=>expect(selectPrimaryStatus(input)).toBe(expected));
 test('unsaved content wins over downstream failures',()=>expect(selectPrimaryStatus({...base,connection:'offline',hasUnsentMessage:true,hasSavedAgentFailure:true,hasSavedAttachmentFailure:true})).toContain('尚未保存'));
});
test('renders no empty status region while online',()=>{const {rerender}=render(<PrimaryStatus input={base}/>);expect(screen.queryByRole('status')).toBeNull();rerender(<PrimaryStatus input={{...base,connection:'offline'}}/>);expect(screen.getByRole('status').textContent).toContain('已经保存');});
