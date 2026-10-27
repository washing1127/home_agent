// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,test,vi} from 'vitest';
import {ConfirmationCard} from './ConfirmationCard';
afterEach(cleanup);
const confirmation={id:'c',summary:'虚构体重',about:'甲',status:'pending' as const,editFields:[{key:'value' as const,label:'数值',kind:'number' as const,value:'70',minimum:1,maximum:300,step:0.1,suffix:'公斤'}]};
test.each(['确认记录','不记录','保存修改'])('%s blocks synchronous duplicate submissions and permits retry after failure',async label=>{
 let finish!:(ok:boolean)=>void;const pending=new Promise<boolean>(resolve=>{finish=resolve;});
 const action=vi.fn(()=>pending);
 render(<ConfirmationCard confirmation={confirmation} onConfirm={action} onModify={action}/>);
 if(label==='保存修改')fireEvent.click(screen.getByRole('button',{name:'修改'}));
 const button=screen.getByRole('button',{name:label});
 act(()=>{button.click();button.click();});
 expect(action).toHaveBeenCalledTimes(1);
 expect(button.hasAttribute('disabled')).toBe(true);
 await act(async()=>finish(false));
 await waitFor(()=>expect(button.hasAttribute('disabled')).toBe(false));
 fireEvent.click(button);expect(action).toHaveBeenCalledTimes(2);
});
