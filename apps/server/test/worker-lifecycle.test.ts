import {expect,test,vi} from 'vitest';
import {stopWorkerRuntime} from '../src/entrypoints/worker';

test('worker stop aborts an active handler immediately and remains bounded',async()=>{const shutdown=new AbortController(),stopQueue=vi.fn(async()=>{}),closeDatabase=vi.fn(async()=>{});let aborted=false;const active=new Promise<void>(resolve=>shutdown.signal.addEventListener('abort',()=>{aborted=true;resolve();},{once:true}));const started=Date.now();await stopWorkerRuntime({stopConsumers:[async()=>{await new Promise(resolve=>setTimeout(resolve,10));}],shutdown,active:new Set([active]),stopQueue,closeDatabase},50);expect(aborted).toBe(true);expect(Date.now()-started).toBeLessThan(200);expect(stopQueue).toHaveBeenCalledOnce();expect(closeDatabase).toHaveBeenCalledOnce();});
