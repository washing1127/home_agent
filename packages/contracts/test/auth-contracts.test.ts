import { describe,expect,test } from 'vitest';
import { RedeemInvitationRequestSchema,SessionViewSchema,parseOrThrow } from '../src';
describe('auth runtime contracts',()=>{
 test('redeem request strictly rejects forged identity and type coercion',()=>{expect(()=>parseOrThrow(RedeemInvitationRequestSchema,{schemaVersion:1,operatorMemberId:'forged'})).toThrow();expect(()=>parseOrThrow(RedeemInvitationRequestSchema,{schemaVersion:'1'})).toThrow();expect(parseOrThrow(RedeemInvitationRequestSchema,{schemaVersion:1,deviceLabel:'家庭设备'})).toEqual({schemaVersion:1,deviceLabel:'家庭设备'});});
 test('session view rejects unknown fields and malformed csrf token',()=>{const view={memberName:'成员',deviceName:'设备',timezone:'Asia/Shanghai',features:['chat'],csrfToken:'x'.repeat(32)};expect(parseOrThrow(SessionViewSchema,view)).toEqual(view);expect(()=>parseOrThrow(SessionViewSchema,{...view,operatorMemberId:'forged'})).toThrow();expect(()=>parseOrThrow(SessionViewSchema,{...view,csrfToken:'short'})).toThrow();});
});
