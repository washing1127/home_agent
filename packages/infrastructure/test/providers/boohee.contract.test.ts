import {expect,test,vi} from 'vitest';
import {ProviderRegistry} from '@home-health/application';
import * as cloud from '../../src/providers/cloud/index';
const secret={reveal:()=> 'synthetic-key-never-log'};
const attempt=(signal=new AbortController().signal)=>({householdId:'018f0f4d-7b35-7cc0-9d39-01b718eef001',configSnapshotId:'test',purpose:'nutrition-contract',idempotencyKey:'test',deadlineAt:'2099-01-01T00:00:00Z',signal,trace:{requestId:'test'},providerCallId:'018f0f4d-7b35-7cc0-9d39-01b718eef002',attemptNo:1});
const meal={foodName:'虚构米饭',amount:200,unit:'克'};
const unit=(extra:Record<string,unknown>={})=>({unit_id:1,unit_name:'碗',weight:'180.00',eat_weight:'180.00',...extra});
const food=(extra:Record<string,unknown>={})=>({code:'rice',name:'虚构米饭',calories:116,protein:2.6,fat:0.3,carbohydrate:25.7,units:[unit()],...extra});
const search=(foods:unknown[]=[food()])=>({code:0,message:'ok',data:{page:1,per_page:20,has_more:false,foods}});
const detail=(extra:Record<string,unknown>={})=>({code:0,message:'ok',data:{code:'rice',name:'虚构米饭',calories:{value:116,unit:'kcal'},protein:{value:2.6,unit:'g'},fat:{value:0.3,unit:'g'},carbohydrate:{value:25.7,unit:'g'},units:[unit()],...extra}});
const response=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status});
const make=(fetch:typeof globalThis.fetch,options:Partial<cloud.BooheeFoodDatabaseOptions>={})=>new cloud.BooheeFoodDatabaseProvider({instanceName:'boohee-test',apiKey:secret,fetch,...options});
test('complete search uses one authenticated GET and converts only once',async()=>{
 const fetcher=vi.fn(async(...args:[string|URL|Request,RequestInit?])=>{void args;return response(search());});
 const result=await make(fetcher).analyzeMeal(meal,attempt());
 expect(result).toMatchObject({ok:true,value:{energyKcal:232,proteinGrams:5.2,fatGrams:0.6,carbohydrateGrams:51.4},metadata:{serviceOrModel:'food-search-detail-v1'}});
 expect(fetcher).toHaveBeenCalledTimes(1);const[url,init]=fetcher.mock.calls[0]!,parsed=new URL(String(url));
 expect(parsed.origin+parsed.pathname).toBe('https://api.boohee.com/open-apis/v1/food/search');expect(parsed.searchParams.get('keyword')).toBe('虚构米饭');expect(parsed.searchParams.get('with_units')).toBe('true');
 expect(init).toMatchObject({method:'GET',redirect:'error'});expect(init?.body).toBeUndefined();expect(new Headers(init?.headers).get('x-api-key')).toBe(secret.reveal());expect(JSON.stringify(result)).not.toContain(secret.reveal());
});
test('half a matched bowl uses its edible grams and preserves the exact assumption',async()=>{
 const result=await make(async()=>response(search())).analyzeMeal({...meal,amount:0.5,unit:'碗'},attempt());
 expect(result).toMatchObject({ok:true,value:{energyKcal:104.4,proteinGrams:2.34,fatGrams:0.27,carbohydrateGrams:23.13}});expect(result.ok&&result.value.assumptions).toMatch(/虚构米饭.*0.5碗.*180.*90克/);
});
test('missing search fields use detail once and cached catalog entries never cache eaten portions',async()=>{
 const urls:string[]=[];const provider=make(async url=>{urls.push(String(url));return response(String(url).includes('/search?')?search([food({protein:null,units:undefined})]):detail());});
 expect(await provider.analyzeMeal({...meal,amount:0.5,unit:'碗'},attempt())).toMatchObject({ok:true,value:{energyKcal:104.4,proteinGrams:2.34}});
 expect(await provider.analyzeMeal({...meal,amount:1,unit:'碗'},attempt())).toMatchObject({ok:true,value:{energyKcal:208.8,proteinGrams:4.68}});expect(urls).toHaveLength(2);expect(new URL(urls[1]!).searchParams.get('code')).toBe('rice');
});
test('zero is preserved and missing nutrients remain null after detail',async()=>{
 const provider=make(async url=>response(String(url).includes('/search?')?search([food({calories:0,fat:undefined})]):detail({fat:null})));
 expect(await provider.analyzeMeal(meal,attempt())).toMatchObject({ok:true,value:{energyKcal:0,fatGrams:null,proteinGrams:5.2}});
});
test.each([{foods:[food({name:'炒饭'})]},{foods:[food(),food({code:'rice-2'})]},{foods:[]}])('missing or ambiguous exact food matches cannot pick a first result',async({foods})=>{
 const fetcher=vi.fn(async()=>response(search(foods)));expect(await make(fetcher).analyzeMeal(meal,attempt())).toMatchObject({ok:false});expect(fetcher).toHaveBeenCalledTimes(1);
});
test.each([{units:[]},{units:[unit({unit_name:'小碗'})]},{units:[unit({eat_weight:undefined})]},{units:[unit({eat_weight:'0'})]},{units:[unit(),unit({unit_id:2})]}])('unknown or ambiguous units never use invented gram weights',async({units})=>{
 const provider=make(async url=>response(String(url).includes('/search?')?search([food({units})]):detail({units})));
 expect(await provider.analyzeMeal({...meal,amount:0.5,unit:'碗'},attempt())).toMatchObject({ok:false});
});
test('edible weight rather than gross weight is used',async()=>{
 expect(await make(async()=>response(search([food({units:[unit({weight:'210',eat_weight:'159.6'})]})]))).analyzeMeal({...meal,amount:1,unit:'碗'},attempt())).toMatchObject({ok:true,value:{energyKcal:185.14}});
});
test.each([{amount:0},{amount:-1},{amount:100001},{foodName:''},{foodName:'饭'.repeat(31)},{unit:''},{amount:101,unit:'kg'}])('invalid input does not reveal credentials or consume quota',async change=>{
 const reveal=vi.fn(secret.reveal),fetcher=vi.fn(async()=>response(search()));expect(await make(fetcher,{apiKey:{reveal}}).analyzeMeal({...meal,...change},attempt())).toMatchObject({ok:false,error:{category:'invalid_request'}});expect(fetcher).not.toHaveBeenCalled();expect(reveal).not.toHaveBeenCalled();
});
test.each([{calories:-1},{calories:'116'},{protein:101},{code:''},{units:[unit({eat_weight:'-1'})]}])('invalid catalog fields cannot generate plausible totals',async change=>{
 expect(await make(async()=>response(search([food(change)]))).analyzeMeal(meal,attempt())).toMatchObject({ok:false,error:{category:'invalid_response'}});
});
test('detail validates food identity and nutrient units',async()=>{
 for(const change of [{code:'different'},{protein:{value:2.6,unit:'mg'}}])expect(await make(async url=>response(String(url).includes('/search?')?search([food({protein:null})]):detail(change))).analyzeMeal(meal,attempt())).toMatchObject({ok:false,error:{category:'invalid_response'}});
});
test('cache TTL and entry bounds prevent indefinite growth or stale results',async()=>{
 vi.useFakeTimers();try{const fetcher=vi.fn(async url=>response(search([food({name:new URL(String(url)).searchParams.get('keyword')})]))),provider=make(fetcher,{cacheTtlMs:1000,maxCacheEntries:1});
 await provider.analyzeMeal(meal,attempt());await provider.analyzeMeal({...meal,amount:100},attempt());expect(fetcher).toHaveBeenCalledTimes(1);
 await vi.advanceTimersByTimeAsync(1001);await provider.analyzeMeal(meal,attempt());expect(fetcher).toHaveBeenCalledTimes(2);
 await provider.analyzeMeal({...meal,foodName:'另一米饭'},attempt());await provider.analyzeMeal(meal,attempt());expect(fetcher).toHaveBeenCalledTimes(4);
 }finally{vi.useRealTimers();}
});
test('concurrent duplicate lookup is shared while one caller cancellation preserves the other',async()=>{
 let release!:()=>void,signal:AbortSignal|null|undefined;const gate=new Promise<void>(resolve=>{release=resolve;}),fetcher=vi.fn(async(_url:string|URL|Request,init?:RequestInit)=>{signal=init?.signal;await gate;return response(search());}),provider=make(fetcher),controller=new AbortController();
 const first=provider.analyzeMeal(meal,attempt(controller.signal)),second=provider.analyzeMeal({...meal,amount:100},attempt());await vi.waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(1));controller.abort();expect(await first).toMatchObject({ok:false,error:{category:'cancelled'}});expect(signal?.aborted).toBe(false);release();expect(await second).toMatchObject({ok:true,value:{energyKcal:116}});
});
test('cancellation after a catalog cache hit still cancels the caller',async()=>{
 const fetcher=vi.fn(async()=>response(search())),provider=make(fetcher);
 await provider.analyzeMeal(meal,attempt());
 const controller=new AbortController(),pending=provider.analyzeMeal(meal,attempt(controller.signal));
 controller.abort();
 expect(await pending).toMatchObject({ok:false,error:{category:'cancelled'}});
 expect(fetcher).toHaveBeenCalledTimes(1);
});
test.each(['cancel','deadline','adapter-timeout'] as const)('last caller %s aborts shared HTTP even if fetch ignores abort',async mode=>{
 vi.useFakeTimers();try{const controller=new AbortController();let signal:AbortSignal|null|undefined;const provider=make(async(_url,init)=>{signal=init?.signal;return new Promise<Response>(()=>undefined);},{timeoutMs:100});
 const pending=provider.analyzeMeal(meal,{...attempt(controller.signal),...(mode==='deadline'?{deadlineAt:new Date(Date.now()+50).toISOString()}:{})});await vi.advanceTimersByTimeAsync(0);if(mode==='cancel')controller.abort();else await vi.advanceTimersByTimeAsync(mode==='deadline'?50:100);
 expect(await pending).toMatchObject({ok:false,error:{category:mode==='cancel'?'cancelled':'timeout'}});expect(signal?.aborted).toBe(true);
 }finally{vi.useRealTimers();}
});
test.each([[401,'authentication',false],[429,'rate_limited',true],[503,'service_unavailable',true],[302,'invalid_response',false]] as const)('HTTP %s is safe and not cached',async(status,category,retryable)=>{
 let calls=0;const provider=make(async()=>++calls===1?response({message:secret.reveal()},status):response(search())),result=await provider.analyzeMeal(meal,attempt());expect(result).toMatchObject({ok:false,error:{category,retryable}});expect(JSON.stringify(result)).not.toContain(secret.reveal());expect(await provider.analyzeMeal(meal,attempt())).toMatchObject({ok:true});expect(calls).toBe(2);
});
test('1101053 is terminal authentication failure and vendor text is discarded',async()=>{
 const result=await make(async()=>response({code:1101053,message:secret.reveal(),data:null})).analyzeMeal(meal,attempt());expect(result).toMatchObject({ok:false,error:{category:'authentication',code:'boohee_permission_denied',retryable:false,switchProviderAllowed:false}});expect(JSON.stringify(result)).not.toContain(secret.reveal());
});
test('network causes and response streams are bounded and sanitized',async()=>{
 const error=await make(async()=>{throw new Error(secret.reveal());}).analyzeMeal(meal,attempt());expect(error).toMatchObject({ok:false,error:{category:'network'}});expect(JSON.stringify(error)).not.toContain(secret.reveal());
 let cancelled=false;const stream=new ReadableStream<Uint8Array>({start(controller){controller.enqueue(new Uint8Array(101));},cancel(){cancelled=true;}});expect(await make(async()=>new Response(stream),{maxResponseBytes:100}).analyzeMeal(meal,attempt())).toMatchObject({ok:false,error:{category:'invalid_response'}});expect(cancelled).toBe(true);
});
test('free database adapter is created through production registry',async()=>{
 const registry=await ProviderRegistry.build({registrations:cloud.createInitialCloudProviderRegistrations({fetch:async()=>response(search())}),instances:[{instanceName:'boohee-test',providerType:'nutrition',adapterName:'boohee-food-database',enabled:true,serviceOrModel:'food-search-detail-v1',secretRefs:{apiKey:'boohee.key'},capabilities:{supportsAbort:true,supportsProviderIdempotency:false,supportsResultLookup:false,reportsUsage:false,reportsCost:false,supportsMealAnalysis:true},limits:{cacheTtlMs:86400000,maxCacheEntries:256}}],routes:{},secrets:{async getRequired(){return secret;}}});expect(await(registry.get('boohee-test')!.provider as cloud.BooheeFoodDatabaseProvider).analyzeMeal(meal,attempt())).toMatchObject({ok:true});
});

test('persistent public catalog survives provider recreation and never stores eaten portions',async()=>{
 const entries=new Map<string,unknown>(),writes:unknown[]=[];
 const catalogCache={async get(key:string){return entries.get(key);},async put(key:string,value:unknown,expiresAt:Date){entries.set(key,structuredClone(value));writes.push({key,value,expiresAt});}};
 const fetcher=vi.fn(async()=>response(search()));
 expect(await make(fetcher,{catalogCache}).analyzeMeal(meal,attempt())).toMatchObject({ok:true,value:{energyKcal:232}});
 expect(await make(fetcher,{catalogCache}).analyzeMeal({...meal,amount:100},attempt())).toMatchObject({ok:true,value:{energyKcal:116}});
 expect(fetcher).toHaveBeenCalledTimes(1);expect(writes).toHaveLength(1);
 const stored=JSON.stringify(writes);expect(stored).not.toContain('householdId');expect(stored).not.toContain('amount');expect(stored).not.toContain(secret.reveal());
});
test('corrupt persistent data is ignored and replaced only by validated catalog values',async()=>{
 const put=vi.fn(async()=>undefined),fetcher=vi.fn(async()=>response(search()));
 const catalogCache={async get(){return[{code:'rice',name:'虚构米饭',nutrients:{energyKcal:-1},units:[],secret:'bad'}];},put};
 expect(await make(fetcher,{catalogCache}).analyzeMeal(meal,attempt())).toMatchObject({ok:true,value:{energyKcal:232}});expect(fetcher).toHaveBeenCalledTimes(1);expect(put).toHaveBeenCalledTimes(1);
});
test('persistent cache read/write failures do not discard a successful food lookup',async()=>{
 const catalogCache={async get(){throw new Error('cache unavailable');},async put(){throw new Error('cache unavailable');}};
 expect(await make(async()=>response(search()),{catalogCache}).analyzeMeal(meal,attempt())).toMatchObject({ok:true,value:{energyKcal:232}});
});
test('empty and unsuccessful catalog responses never enter persistent cache',async()=>{
 const put=vi.fn(async()=>undefined),catalogCache={async get(){return undefined;},put};
 for(const payload of [search([]),{code:1101053,data:null},search([food({calories:-1})])])expect(await make(async()=>response(payload),{catalogCache}).analyzeMeal(meal,attempt())).toMatchObject({ok:false});
 expect(put).not.toHaveBeenCalled();
});
