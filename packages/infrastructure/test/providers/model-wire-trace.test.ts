import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { DeepSeekModelProvider } from '../../src/providers/cloud/index';
const dirs:string[]=[];
afterEach(async()=>{for(const dir of dirs.splice(0))await rm(dir,{recursive:true,force:true});});
async function directory(){const dir=await mkdtemp(join(tmpdir(),'model-wire-'));dirs.push(dir);return join(dir,'traces');}
const secret={reveal:()=> 'fictional-secret-never-log'};
const context=()=>({householdId:'household-fictional',runId:'run-fictional',configSnapshotId:'fixture',purpose:'decide_next_step',idempotencyKey:'fictional-key',deadlineAt:'2099-01-01T00:00:00Z',signal:new AbortController().signal,trace:{requestId:'run-fictional'},providerCallId:'call-fictional',attemptNo:1});
const output=JSON.stringify({choices:[{message:{content:JSON.stringify({protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',message:{text:'虚构回复',receiptRefs:[],evidenceRefs:[]}})}}]});
async function records(dir:string){return Promise.all((await readdir(dir)).sort().map(async file=>({file,value:JSON.parse(await readFile(join(dir,file),'utf8')) as Record<string,unknown>})));}
test('logs the exact transmitted body before fetch and raw response before parsing, without credentials',async()=>{
 const dir=await directory();let sent='';
 const provider=new DeepSeekModelProvider({instanceName:'test',model:'deepseek-chat',apiKey:secret,modelTraceDirectory:dir,fetch:async(_url,init)=>{sent=String(init?.body);const rows=await records(dir);expect(rows).toHaveLength(1);expect(rows[0]?.value.body).toBe(sent);return new Response(output,{headers:{'set-cookie':'private-cookie'}});}});
 expect(await provider.decideNextStep({operation:'decide_next_step',systemPrompt:'完整系统提示',input:'{"text":"虚构消息"}'},context())).toMatchObject({ok:true});
 const rows=await records(dir);expect(rows).toHaveLength(3);expect(rows.find(r=>r.file.endsWith('.request.json'))?.value).toMatchObject({body:sent,runId:'run-fictional',providerCallId:'call-fictional',attemptNo:1});
 expect(rows.find(r=>r.file.endsWith('.response.json'))?.value).toMatchObject({body:output,httpStatus:200});expect(rows.find(r=>r.file.endsWith('.result.json'))?.value.status).toBe('succeeded');
 expect(JSON.stringify(rows)).not.toMatch(/fictional-secret-never-log|private-cookie|authorization/i);
 expect((await stat(dir)).mode&0o777).toBe(0o700);for(const r of rows)expect((await stat(join(dir,r.file))).mode&0o777).toBe(0o600);
});
test.each([{status:429,body:'{"error":"quota"}',code:'provider_rate_limited'},{status:200,body:'not-json',code:'provider_invalid_response'},{status:200,body:'{"choices":[{"message":{"content":"not-json"}}]}',code:'provider_invalid_json'}])('keeps failed provider response intact: $code',async sample=>{
 const dir=await directory();const provider=new DeepSeekModelProvider({instanceName:'test',model:'deepseek-chat',apiKey:secret,modelTraceDirectory:dir,fetch:async()=>new Response(sample.body,{status:sample.status})});
 expect(await provider.decideNextStep({operation:'decide_next_step',input:'{}'},context())).toMatchObject({ok:false,error:{code:sample.code}});
 const rows=await records(dir);expect(rows.find(r=>r.file.endsWith('.response.json'))?.value.body).toBe(sample.body);expect(rows.find(r=>r.file.endsWith('.result.json'))?.value).toMatchObject({status:'failed',errorCode:sample.code});
});
test('network failure records a safe classification; retries never overwrite earlier attempts',async()=>{
 const dir=await directory();const provider=new DeepSeekModelProvider({instanceName:'test',model:'deepseek-chat',apiKey:secret,modelTraceDirectory:dir,fetch:async()=>{throw new Error('URL and fictional-secret-never-log');}});
 for(let i=1;i<=2;i++)expect(await provider.decideNextStep({operation:'decide_next_step',input:'{}'},{...context(),attemptNo:i})).toMatchObject({ok:false,error:{code:'provider_network'}});
 const rows=await records(dir);expect(rows).toHaveLength(4);expect(rows.filter(r=>r.file.endsWith('.request.json'))).toHaveLength(2);expect(JSON.stringify(rows)).not.toContain(secret.reveal());
});
test('trace write failure is explicit and prevents an unrecorded request',async()=>{
 const dir=await directory();await writeFile(dir,'not a directory');const fetcher=vi.fn();const provider=new DeepSeekModelProvider({instanceName:'test',model:'deepseek-chat',apiKey:secret,modelTraceDirectory:dir,fetch:fetcher});
 expect(await provider.decideNextStep({operation:'decide_next_step',input:'{}'},context())).toMatchObject({ok:false,error:{code:'model_trace_write_failed',retryable:false}});expect(fetcher).not.toHaveBeenCalled();
});

test('provider-echoed credential is redacted while response evidence remains available',async()=>{
 const dir=await directory();const provider=new DeepSeekModelProvider({instanceName:'test',model:'deepseek-chat',apiKey:secret,modelTraceDirectory:dir,endpoint:'https://api.deepseek.com?credential=do-not-log',fetch:async()=>new Response(`invalid credential ${secret.reveal()}`,{status:401})});
 await provider.decideNextStep({operation:'decide_next_step',input:'{}'},context());
 const rows=await records(dir);expect(JSON.stringify(rows)).not.toMatch(/fictional-secret-never-log|do-not-log/);expect(rows.find(r=>r.file.endsWith('.response.json'))?.value.body).toContain('[REDACTED_CREDENTIAL]');
});


test('compatible final metadata preserves the exact provider response in trace', async () => {
 const dir=await directory();
 const content=JSON.stringify({protocol:'home-health-agent/model-turn/v1',schemaVersion:1,kind:'final_response',message:{text:' 虚构原话\n保留换行。 '},evidenceRefs:[],receiptRefs:[]});
 const raw=JSON.stringify({choices:[{message:{content}}]});
 const provider=new DeepSeekModelProvider({instanceName:'test',model:'deepseek-chat',apiKey:secret,modelTraceDirectory:dir,fetch:async()=>new Response(raw)});
 expect(await provider.composeFinalResponse({operation:'compose_final_response',input:'{}'},context())).toMatchObject({ok:true,value:{output:content,structured:{message:{text:' 虚构原话\n保留换行。 ',evidenceRefs:[],receiptRefs:[]}}}});
 const rows=await records(dir);expect(rows.find(r=>r.file.endsWith('.response.json'))?.value.body).toBe(raw);expect(rows.find(r=>r.file.endsWith('.result.json'))?.value.status).toBe('succeeded');
});
