import { expect,test } from 'vitest';
import { safeNotification } from './notification-payload';
test('push payload is bounded to a fixed title, safe summary and local target',()=>{
 expect(safeNotification({title:'forged',body:'提醒已到期',target:'https://evil.invalid'})).toEqual({title:'家庭健康助理',body:'提醒已到期',target:'/'});
 expect(safeNotification({body:'x'.repeat(500),target:'/reminders'}).body).toHaveLength(120);
});
