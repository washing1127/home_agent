import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';

import { SafeError } from '../../../contracts/src/errors';

type Response={status:number;headers:Record<string,string|undefined>;body:Uint8Array};
type RequestInput={url:string;address:string;signal:AbortSignal;maxBytes:number};
type Dependencies={maxBytes?:number;maxRedirects?:number;timeoutMs?:number;resolve?(host:string):Promise<string[]>;request?(input:RequestInput):Promise<Response>};
const fail=(code:string,message:string)=>new SafeError({code,category:'permission',retryable:false,userMessage:'无法安全读取该网页。',adminMessage:message});

function publicAddress(address:string):boolean{
  const family=isIP(address);if(!family)return false;
  if(family===4){const parts=address.split('.').map(Number),[a,b,c]=parts;if(a===0||a===10||a===127||a!>=224||(a===169&&b===254)||(a===172&&b!>=16&&b!<=31)||(a===192&&b===168)||(a===100&&b!>=64&&b!<=127)||(a===198&&(b===18||b===19))||(a===192&&b===0&&c===2)||(a===198&&b===51&&c===100)||(a===203&&b===0&&c===113))return false;return true;}
  const normalized=address.toLowerCase();if(normalized==='::'||normalized==='::1'||normalized.startsWith('fc')||normalized.startsWith('fd')||/^fe[89ab]/.test(normalized)||normalized.startsWith('ff')||normalized.startsWith('2001:db8:'))return false;
  const mapped=normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);return mapped?publicAddress(mapped[1]!):true;
}

function plainText(html:string){return html.replace(/<script\b[\s\S]*?<\/script>/gi,' ').replace(/<style\b[\s\S]*?<\/style>/gi,' ').replace(/<[^>]+>/g,' ').replace(/&nbsp;/gi,' ').replace(/&amp;/gi,'&').replace(/\s+/g,' ').trim();}

export class SafePublicWebReader{
  readonly #maxBytes:number;readonly #maxRedirects:number;readonly #timeoutMs:number;readonly #resolve:(host:string)=>Promise<string[]>;readonly #request:(input:RequestInput)=>Promise<Response>;
  constructor(dependencies:Dependencies={}){this.#maxBytes=dependencies.maxBytes??256_000;this.#maxRedirects=dependencies.maxRedirects??3;this.#timeoutMs=dependencies.timeoutMs??10_000;this.#resolve=dependencies.resolve??(async host=>(await lookup(host,{all:true,verbatim:true})).map(value=>value.address));this.#request=dependencies.request??requestPinned;}
  async fetch(rawUrl:string){let current=new URL(rawUrl);current.hash='';for(let redirect=0;redirect<=this.#maxRedirects;redirect++){
    if(!['http:','https:'].includes(current.protocol)||current.username||current.password||!current.hostname||!['', '80','443'].includes(current.port))throw fail('WEB_URL_INVALID','Only credential-free HTTP(S) URLs on standard ports are allowed.');
    const addresses=await this.#resolve(current.hostname);if(!addresses.length||addresses.some(address=>!publicAddress(address)))throw fail('WEB_ADDRESS_BLOCKED','Target resolved to a non-public address.');
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),this.#timeoutMs);let response:Response;try{response=await this.#request({url:current.toString(),address:addresses[0]!,signal:controller.signal,maxBytes:this.#maxBytes});}finally{clearTimeout(timer);}
    if(response.status>=300&&response.status<400){const location=response.headers.location;if(!location)throw fail('WEB_REDIRECT_INVALID','Redirect response omitted Location.');if(redirect===this.#maxRedirects)throw fail('WEB_REDIRECT_LIMIT','Redirect limit exceeded.');current=new URL(location,current);current.hash='';continue;}
    if(response.status<200||response.status>=300)throw fail('WEB_PAGE_UNAVAILABLE',`Unexpected HTTP status ${response.status}.`);
    const rawType=(response.headers['content-type']??'').split(';')[0]!.trim().toLowerCase();if(rawType!=='text/html'&&rawType!=='text/plain')throw fail('WEB_CONTENT_TYPE_UNSUPPORTED','Unsupported public page content type.');
    const truncated=response.body.byteLength>this.#maxBytes,body=response.body.subarray(0,this.#maxBytes),decoded=new TextDecoder().decode(body),title=rawType==='text/html'?decoded.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g,' ').trim():undefined,text=rawType==='text/html'?plainText(decoded):decoded.replace(/\s+/g,' ').trim();
    return{...(title?{title}:{}),text,canonicalUrl:current.toString(),contentType:rawType as 'text/html'|'text/plain',retrievedAt:new Date().toISOString(),truncated,trust:'untrusted_external_data' as const};
  }throw fail('WEB_REDIRECT_LIMIT','Redirect limit exceeded.');}
}

function requestPinned(input:RequestInput):Promise<Response>{return new Promise((resolve,reject)=>{const url=new URL(input.url),transport=url.protocol==='https:'?httpsRequest:httpRequest;const request=transport(url,{method:'GET',headers:{accept:'text/html,text/plain;q=0.9','user-agent':'home-health-agent/1'},signal:input.signal,lookup:(_host,_options,callback)=>callback(null,input.address,isIP(input.address) as 4|6)},response=>{const chunks:Buffer[]=[],headers:Record<string,string|undefined>={};for(const [key,value] of Object.entries(response.headers))headers[key]=Array.isArray(value)?value.join(', '):value;let size=0;response.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>input.maxBytes+1){request.destroy(fail('WEB_BODY_TOO_LARGE','Response body exceeded the configured limit.'));return;}chunks.push(chunk);});response.on('end',()=>resolve({status:response.statusCode??0,headers,body:Buffer.concat(chunks)}));});request.on('error',reject);request.end();});}
