import { expect, test, vi } from 'vitest';
import { enablePushNotifications } from './push-notifications';

test('requests permission, subscribes with the server public key and persists the browser subscription',async()=>{
  const subscription={toJSON:()=>({endpoint:'https://push.invalid/device',keys:{p256dh:'public',auth:'auth'}})} as unknown as PushSubscription;
  const subscribe=vi.fn(async()=>subscription),save=vi.fn(async()=>undefined);
  const result=await enablePushNotifications({requestPermission:async()=>'granted',getRegistration:async()=>({pushManager:{getSubscription:async()=>null,subscribe}} as unknown as ServiceWorkerRegistration),getPublicKey:async()=>'AQID',saveSubscription:save});
  expect(result).toBe('enabled');
  expect(subscribe).toHaveBeenCalledWith({userVisibleOnly:true,applicationServerKey:new Uint8Array([1,2,3])});
  expect(save).toHaveBeenCalledWith({endpoint:'https://push.invalid/device',keys:{p256dh:'public',auth:'auth'}});
});

test('permission denial is explicit and never creates a subscription',async()=>{
  const getRegistration=vi.fn();
  expect(await enablePushNotifications({requestPermission:async()=>'denied',getRegistration,getPublicKey:async()=>'AQID',saveSubscription:vi.fn()})).toBe('denied');
  expect(getRegistration).not.toHaveBeenCalled();
});

test('reports the exact browser stage instead of waiting forever',async()=>{
 await expect(enablePushNotifications({requestPermission:async()=>'granted',getRegistration:()=>new Promise(()=>undefined),getPublicKey:async()=>'AQID',saveSubscription:vi.fn(),timeoutMs:5})).rejects.toThrow('service_worker');
});

test('labels a browser push rejection without exposing its message',async()=>{
 const registration={pushManager:{getSubscription:async()=>null,subscribe:async()=>{throw new DOMException('provider detail','AbortError');}}} as unknown as ServiceWorkerRegistration;
 await expect(enablePushNotifications({requestPermission:async()=>'granted',getRegistration:async()=>registration,getPublicKey:async()=>'AQID',saveSubscription:vi.fn()})).rejects.toThrow('browser_subscription:AbortError');
});
