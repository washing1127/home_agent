import {parseBooheeCatalog,type BooheeCatalogCache} from './boohee-catalog';
import { Type, type Static } from '@sinclair/typebox';
import { parseOrThrow, type ProviderAttemptContext, type ProviderError, type ProviderResult, type SecretValueLike } from '@home-health/application';

export type BooheeMealAnalysisResult = Readonly<{ energyKcal:number|null; proteinGrams:number|null; carbohydrateGrams:number|null; fatGrams:number|null; assumptions:string }>;
export type BooheeFoodDatabaseRequest = Readonly<{ foodName:string; amount:number; unit:string }>;
export type BooheeFoodDatabaseOptions = Readonly<{ instanceName:string; apiKey:SecretValueLike; fetch?:typeof globalThis.fetch; catalogCache?:BooheeCatalogCache; maxResponseBytes?:number; timeoutMs?:number; cacheTtlMs?:number; maxCacheEntries?:number }>;
type Nutrients = Omit<BooheeMealAnalysisResult,'assumptions'>;
type CatalogFood = {code:string;name:string;nutrients:Nutrients;units:{name:string;edibleGrams:number|null}[]};
type Flight = {controller:AbortController;users:number;settled:boolean;promise:Promise<unknown>};
const canonical=(text:string)=>text.normalize('NFKC').trim().toLowerCase();
const number=(maximum:number)=>Type.Optional(Type.Union([Type.Number({minimum:0,maximum}),Type.Null()]));
const weight=Type.Optional(Type.Union([Type.Number({minimum:0,maximum:100_000}),Type.String({pattern:'^[0-9]+(?:\\.[0-9]+)?$',maxLength:16}),Type.Null()]));
const unitsSchema=Type.Optional(Type.Array(Type.Object({unit_name:Type.String({minLength:1,maxLength:40,pattern:'\\S'}),weight,eat_weight:weight}),{maxItems:64}));
const identity={code:Type.String({minLength:1,maxLength:128,pattern:'\\S'}),name:Type.String({minLength:1,maxLength:300,pattern:'\\S'}),units:unitsSchema};
const searchFoodSchema=Type.Object({...identity,calories:number(1000),protein:number(100),fat:number(100),carbohydrate:number(100)});
const searchSchema=Type.Object({code:Type.Literal(0),data:Type.Object({foods:Type.Array(searchFoodSchema,{maxItems:50})})});
const nutrientObject=(maximum:number,unit:string)=>Type.Optional(Type.Union([Type.Object({value:number(maximum),unit:Type.Literal(unit)}),Type.Null()]));
const detailSchema=Type.Object({code:Type.Literal(0),data:Type.Object({...identity,calories:nutrientObject(1000,'kcal'),protein:nutrientObject(100,'g'),fat:nutrientObject(100,'g'),carbohydrate:nutrientObject(100,'g')})});
const requestSchema=Type.Object({foodName:Type.String({minLength:1,maxLength:30,pattern:'\\S'}),amount:Type.Number({exclusiveMinimum:0,maximum:100_000}),unit:Type.String({minLength:1,maxLength:40,pattern:'\\S'})},{additionalProperties:false});
const limits={energyKcal:20_000,proteinGrams:2000,carbohydrateGrams:5000,fatGrams:2000} as const;
const keys=Object.keys(limits) as (keyof Nutrients)[];
const round=(value:number)=>Math.round(value*100)/100;
class ProviderFault extends Error {constructor(readonly error:ProviderError){super(error.code);}}
const invalidResponse=():ProviderError=>({category:'invalid_response',code:'boohee_invalid_response',retryable:false,switchProviderAllowed:true,safeMessage:'Nutrition provider returned invalid catalog data.'});
const invalidRequest=():ProviderError=>({category:'invalid_request',code:'boohee_invalid_request',retryable:false,switchProviderAllowed:false,safeMessage:'Nutrition provider input is invalid or exceeds its limit.'});
const cancelled=():ProviderError=>({category:'cancelled',code:'boohee_cancelled',retryable:false,switchProviderAllowed:false,safeMessage:'Nutrition provider call was cancelled.'});
const timedOut=():ProviderError=>({category:'timeout',code:'boohee_timeout',retryable:true,switchProviderAllowed:true,safeMessage:'Nutrition provider call timed out.'});
const unsupported=():ProviderError=>({category:'invalid_response',code:'boohee_match_unavailable',retryable:false,switchProviderAllowed:true,safeMessage:'An exact food or unambiguous serving weight is unavailable.'});

/** Free catalog endpoints only. Cache contains public food data, never user portions or event identities. */
export class BooheeFoodDatabaseProvider {
 readonly providerType='nutrition' as const;
 readonly #options:BooheeFoodDatabaseOptions;
 readonly #maxBytes:number;readonly #timeoutMs:number;readonly #ttl:number;readonly #maxEntries:number;
 readonly #cache=new Map<string,{expiresAt:number;value:unknown}>();
 readonly #flights=new Map<string,Flight>();
 constructor(options:BooheeFoodDatabaseOptions){this.#options=options;this.#maxBytes=bounded(options.maxResponseBytes,262_144,1_048_576);this.#timeoutMs=bounded(options.timeoutMs,15_000,30_000);this.#ttl=bounded(options.cacheTtlMs,86_400_000,86_400_000);this.#maxEntries=bounded(options.maxCacheEntries,256,512);}
 async analyzeMeal(request:BooheeFoodDatabaseRequest,context:ProviderAttemptContext):Promise<ProviderResult<BooheeMealAnalysisResult>>{
  const startedAt=new Date().toISOString(),fail=(error:ProviderError):ProviderResult<BooheeMealAnalysisResult>=>({ok:false,error,metadata:this.#metadata(startedAt)});
  if(context.signal.aborted)return fail(cancelled());
  const remaining=Date.parse(context.deadlineAt)-Date.now();if(!Number.isFinite(remaining))return fail(invalidRequest());if(remaining<=0)return fail(timedOut());
  let input:BooheeFoodDatabaseRequest;
  try{input=parseOrThrow(requestSchema,request);const grams=massGrams(input);if(grams!==undefined&&grams>100_000)return fail(invalidRequest());}catch{return fail(invalidRequest());}
  const controller=new AbortController();let abortError=cancelled();const abort=()=>controller.abort();context.signal.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(()=>{abortError=timedOut();controller.abort();},Math.min(remaining,this.#timeoutMs));
  try{const value=await this.#estimate(input,controller.signal);if(controller.signal.aborted)return fail(abortError);return{ok:true,value,metadata:this.#metadata(startedAt)};}
  catch(cause){return fail(controller.signal.aborted?abortError:cause instanceof ProviderFault?cause.error:{category:'network',code:'boohee_network',retryable:true,switchProviderAllowed:true,safeMessage:'Nutrition provider network request failed.'});}
  finally{clearTimeout(timer);context.signal.removeEventListener('abort',abort);}
 }
 async #estimate(input:BooheeFoodDatabaseRequest,signal:AbortSignal):Promise<BooheeMealAnalysisResult>{
  const foods=await this.#catalog<CatalogFood[]>('search:'+canonical(input.foodName),signal,async shared=>{
   const raw=await this.#request('search',{keyword:input.foodName.trim(),page:'1',per_page:'20',with_units:'true'},shared);
   try{return parseOrThrow(searchSchema,raw).data.foods.map(fromSearch);}catch{throw new ProviderFault(invalidResponse());}
  });
  const matches=foods.filter(food=>canonical(food.name)===canonical(input.foodName));
  if(matches.length!==1)throw new ProviderFault(unsupported());
  const selected=matches[0]!;let nutrients={...selected.nutrients},serving=resolveServing(input,selected.units);
  if(serving===undefined||keys.some(key=>nutrients[key]===null)){
   const details=await this.#catalog<CatalogFood>('detail:'+selected.code,signal,async shared=>{
    const raw=await this.#request('detail',{code:selected.code,with_units:'true'},shared);
    try{const value=parseOrThrow(detailSchema,raw).data;if(value.code!==selected.code)throw new Error('Mismatched food.');return fromDetail(value);}catch{throw new ProviderFault(invalidResponse());}
   });
   nutrients=Object.fromEntries(keys.map(key=>[key,nutrients[key]??details.nutrients[key]])) as Nutrients;
   serving??=resolveServing(input,details.units);
  }
  if(!serving||serving.grams<=0||serving.grams>100_000||keys.every(key=>nutrients[key]===null))throw new ProviderFault(unsupported());
  const totals={...nutrients};
  for(const key of keys){const nutrient=nutrients[key];if(nutrient===null)continue;const value=nutrient*serving.grams/100;if(!Number.isFinite(value)||value>limits[key])throw new ProviderFault(invalidResponse());totals[key]=round(value);}
  const portion=String(round(input.amount))+input.unit.trim();
  const basis=serving.referenceGrams===undefined?'按提供重量':`按薄荷每${input.unit.trim()}可食部参考重量${round(serving.referenceGrams)}克`;
  return{...totals,assumptions:`${selected.name}：${portion}，${basis}换算为${round(serving.grams)}克；使用薄荷每100克营养值估算，实际烹调和份量可能不同。${keys.some(key=>totals[key]===null)?'部分营养数据缺失。':''}`};
 }
 #catalog<T>(key:string,signal:AbortSignal,load:(signal:AbortSignal)=>Promise<T>):Promise<T>{
  if(signal.aborted)return Promise.reject(new ProviderFault(cancelled()));
  const now=Date.now();for(const[id,entry]of this.#cache)if(entry.expiresAt<=now)this.#cache.delete(id);
  const cached=this.#cache.get(key);if(cached){this.#cache.delete(key);this.#cache.set(key,cached);return Promise.resolve(cached.value as T);}
  let flight=this.#flights.get(key);
  if(!flight){
   if(this.#flights.size>=this.#maxEntries)return Promise.reject(new ProviderFault({category:'rate_limited',code:'boohee_pending_limit',retryable:true,switchProviderAllowed:true,safeMessage:'Nutrition catalog request capacity reached.'}));
   const created:Flight={controller:new AbortController(),users:0,settled:false,promise:Promise.resolve(undefined)};flight=created;this.#flights.set(key,created);
   created.promise=Promise.resolve().then(async()=>{
    if(created.controller.signal.aborted)throw new ProviderFault(cancelled());
    try{const cached=await this.#options.catalogCache?.get(key);if(cached!==undefined){const parsed=parseBooheeCatalog(key,cached);if(!Array.isArray(parsed)||parsed.length)return parsed;}}catch{/* A stale or unavailable cache is a miss. */}
    if(created.controller.signal.aborted)throw new ProviderFault(cancelled());
    const value=await load(created.controller.signal);
    const validated=parseBooheeCatalog(key,value);
    if(!created.controller.signal.aborted&&(!Array.isArray(validated)||validated.length)){
     try{await this.#options.catalogCache?.put(key,validated,new Date(Date.now()+30*86_400_000));}catch{/* Cache writes cannot discard successful catalog responses. */}
    }
    return validated;
   }).then(value=>{
    if(!created.controller.signal.aborted){while(this.#cache.size>=this.#maxEntries)this.#cache.delete(this.#cache.keys().next().value!);this.#cache.set(key,{expiresAt:Date.now()+this.#ttl,value});}return value;
   }).finally(()=>{created.settled=true;if(this.#flights.get(key)===created)this.#flights.delete(key);});
   void created.promise.catch(()=>undefined);
  }
  const active=flight;active.users++;
  return new Promise<T>((resolve,reject)=>{
   let finished=false;
   const finish=()=>{if(finished)return false;finished=true;signal.removeEventListener('abort',abort);active.users--;if(active.users===0&&!active.settled){active.controller.abort();if(this.#flights.get(key)===active)this.#flights.delete(key);}return true;};
   const abort=()=>{if(finish())reject(new ProviderFault(cancelled()));};signal.addEventListener('abort',abort,{once:true});
   if(signal.aborted)abort();
   void active.promise.then(value=>{if(finish())resolve(value as T);},error=>{if(finish())reject(error);});
  });
 }
 async #request(operation:'search'|'detail',query:Record<string,string>,signal:AbortSignal):Promise<unknown>{
  const url=new URL('https://api.boohee.com/open-apis/v1/food/'+operation);url.search=new URLSearchParams(query).toString();
  const response=await(this.#options.fetch??globalThis.fetch)(url.href,{method:'GET',redirect:'error',signal,headers:{'X-Api-Key':this.#options.apiKey.reveal(),Accept:'application/json'}});
  if(!response.ok||response.redirected){void response.body?.cancel().catch(()=>undefined);throw new ProviderFault(httpError(response.redirected?302:response.status,response.headers.get('retry-after')));}
  let raw:unknown;try{raw=await boundedJson(response,this.#maxBytes,signal);}catch{throw new ProviderFault(invalidResponse());}
  if(raw!==null&&typeof raw==='object'&&'code'in raw&&raw.code===1101053)throw new ProviderFault({category:'authentication',code:'boohee_permission_denied',retryable:false,switchProviderAllowed:false,safeMessage:'Nutrition provider API permission is unavailable.',providerStatus:response.status});
  return raw;
 }
 #metadata(startedAt:string){const finishedAt=new Date().toISOString();return{schemaVersion:1 as const,providerType:this.providerType,providerInstance:this.#options.instanceName,serviceOrModel:'food-search-detail-v1',startedAt,finishedAt,latencyMs:Math.max(0,Date.parse(finishedAt)-Date.parse(startedAt))};}
}
function bounded(value:number|undefined,fallback:number,max:number){if(value===undefined)return fallback;if(!Number.isInteger(value)||value<1||value>max)throw new Error('Invalid Boohee provider limit.');return value;}
function normalizeUnits(units:Static<typeof unitsSchema>|undefined):CatalogFood['units']{return(units??[]).map(unit=>{const grams=unit.eat_weight===null||unit.eat_weight===undefined?null:Number(unit.eat_weight);if(grams!==null&&(!Number.isFinite(grams)||grams>100_000))throw new Error('Invalid serving weight.');return{name:unit.unit_name,edibleGrams:grams!==null&&grams>0?grams:null};});}
function fromSearch(food:Static<typeof searchFoodSchema>):CatalogFood{return{code:food.code,name:food.name,nutrients:{energyKcal:food.calories??null,proteinGrams:food.protein??null,carbohydrateGrams:food.carbohydrate??null,fatGrams:food.fat??null},units:normalizeUnits(food.units)};}
function fromDetail(food:Static<typeof detailSchema>['data']):CatalogFood{return{code:food.code,name:food.name,nutrients:{energyKcal:food.calories?.value??null,proteinGrams:food.protein?.value??null,carbohydrateGrams:food.carbohydrate?.value??null,fatGrams:food.fat?.value??null},units:normalizeUnits(food.units)};}
function massGrams(input:BooheeFoodDatabaseRequest):number|undefined{const unit=canonical(input.unit);if(['g','克'].includes(unit))return input.amount;if(['kg','千克','公斤'].includes(unit))return input.amount*1000;return undefined;}
function resolveServing(input:BooheeFoodDatabaseRequest,units:CatalogFood['units']):{grams:number;referenceGrams?:number}|undefined{const grams=massGrams(input);if(grams!==undefined)return{grams};const matches=units.filter(unit=>canonical(unit.name)===canonical(input.unit));if(matches.length!==1||matches[0]!.edibleGrams===null)return undefined;const referenceGrams=matches[0]!.edibleGrams;return{grams:input.amount*referenceGrams,referenceGrams};}
async function boundedJson(response:Response,maxBytes:number,signal:AbortSignal):Promise<unknown>{
 if(!response.body)throw new Error('Missing response.');const reader=response.body.getReader(),cancel=()=>{void reader.cancel().catch(()=>undefined);};signal.addEventListener('abort',cancel,{once:true});let size=0;const chunks:Uint8Array[]=[];
 try{if(signal.aborted)throw new Error('Aborted.');for(;;){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.byteLength;if(size>maxBytes){cancel();throw new Error('Response limit.');}chunks.push(chunk.value);}return JSON.parse(Buffer.concat(chunks,size).toString('utf8')) as unknown;}
 finally{signal.removeEventListener('abort',cancel);reader.releaseLock();}
}
function httpError(status:number,retryAfter:string|null):ProviderError{
 if(status===401||status===403)return{category:'authentication',code:'boohee_authentication',retryable:false,switchProviderAllowed:false,safeMessage:'Nutrition provider authentication failed.',providerStatus:status};
 if(status===429){const seconds=retryAfter===null?NaN:Number(retryAfter);return{category:'rate_limited',code:'boohee_rate_limited',retryable:true,switchProviderAllowed:true,safeMessage:'Nutrition provider rate limit reached.',providerStatus:status,...(Number.isFinite(seconds)&&seconds>=0?{retryAfterMs:Math.min(30_000,Math.ceil(seconds*1000))}:{})};}
 if(status>=500)return{category:'service_unavailable',code:'boohee_service_unavailable',retryable:true,switchProviderAllowed:true,safeMessage:'Nutrition provider unavailable.',providerStatus:status};
 if(status>=300&&status<400)return{...invalidResponse(),providerStatus:status};return{...invalidRequest(),providerStatus:status};
}
