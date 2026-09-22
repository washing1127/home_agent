import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { link, lstat, mkdir, open, rm, stat, statfs } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { once } from 'node:events';
import { SafeError } from '../../../contracts/src/errors';
import type { ObjectStorage } from '../../../application/src/attachments/object-storage';

const media=(head:Buffer):string|undefined=>{
 if(head.subarray(0,4).equals(Buffer.from('%PDF')))return 'application/pdf';
 if(head[0]===0xff&&head[1]===0xd8&&head[2]===0xff)return 'image/jpeg';
 if(head.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';
 if(head.subarray(0,4).toString()==='RIFF'&&head.subarray(8,12).toString()==='WEBP')return 'image/webp';
 if(head.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3])))return 'audio/webm';
 if(head.length>=12&&head.subarray(4,8).toString()==='ftyp')return 'audio/mp4';
 return undefined;
};
const compatible=(actual:string,declared:string)=>actual==='audio/webm'?/^audio\/webm(?:;\s*codecs=opus)?$/i.test(declared):declared.split(';')[0]?.trim().toLowerCase()===actual;
export class LocalObjectStorage implements ObjectStorage {
 constructor(private readonly root:string,private readonly allowedMediaTypes:readonly string[]=['audio/webm','audio/mp4','image/jpeg','image/png','image/webp','application/pdf'],private readonly capacity:Readonly<{minimumFreeBytes:number;probe():Promise<number>}>= {minimumFreeBytes:256*1024*1024,async probe(){const value=await statfs(resolve(root));return value.bavail*value.bsize;}}){}
 async store(input:AsyncIterable<Uint8Array>,options:{maxBytes:number;declaredMediaType:string}){
   await this.ensureControlled('.tmp',true);const available=await this.capacity.probe();if(!Number.isFinite(available)||available<options.maxBytes+this.capacity.minimumFreeBytes)throw new SafeError({code:'INSUFFICIENT_STORAGE',category:'internal',retryable:true,userMessage:'存储空间不足，请稍后重试。'});const token=randomUUID(); const temporary=join(this.root,'.tmp',token);
   const output=createWriteStream(temporary,{flags:'wx',mode:0o600}); const hash=createHash('sha256'); let size=0; const prefix:Buffer[]=[]; let prefixSize=0;
   try {
    for await(const chunkValue of input){const chunk=Buffer.from(chunkValue);size+=chunk.length;if(size>options.maxBytes)throw new SafeError({code:'ATTACHMENT_TOO_LARGE',category:'validation',retryable:false,userMessage:'文件过大，单个文件最大支持 25 MiB。'});hash.update(chunk);if(prefixSize<32){const part=chunk.subarray(0,32-prefixSize);prefix.push(part);prefixSize+=part.length;}if(!output.write(chunk))await once(output,'drain');}
    output.end();await once(output,'close');
    const detected=media(Buffer.concat(prefix));if(!detected||!this.allowedMediaTypes.includes(detected)||!compatible(detected,options.declaredMediaType))throw new SafeError({code:'ATTACHMENT_TYPE_UNSUPPORTED',category:'validation',retryable:false,userMessage:'文件内容与类型不符或不受支持。'});
    const digest=hash.digest('hex');const key=`sha256/${digest.slice(0,2)}/${digest}`;await this.ensureControlled(dirname(key),true);const target=join(this.root,key);
    let published=false;try{await link(temporary,target);published=true;}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;const existing=await stat(target);if(existing.size!==size)throw new Error('Stored object integrity conflict',{cause:error});const existingHash=createHash('sha256');for await(const chunk of createReadStream(target))existingHash.update(chunk);if(existingHash.digest('hex')!==digest)throw new Error('Stored object integrity conflict',{cause:error});}finally{await rm(temporary,{force:true});}
    return {storageKey:key,sizeBytes:size,sha256:digest,detectedMediaType:detected,published};
   }catch(error){output.destroy();await rm(temporary,{force:true}).catch(()=>undefined);if((error as NodeJS.ErrnoException).code==='ENOSPC')throw new SafeError({code:'INSUFFICIENT_STORAGE',category:'internal',retryable:true,userMessage:'存储空间不足，请稍后重试。',cause:error});throw error;}
 }
 async remove(key:string){this.assertKey(key);await this.ensureControlled(dirname(key),false);await rm(join(this.root,key),{force:true});}
 async open(key:string){this.assertKey(key);await this.ensureControlled(dirname(key),false);await open(join(this.root,key),'r').then(handle=>handle.close());return createReadStream(join(this.root,key));}
 private assertKey(key:string){if(!/^sha256\/[0-9a-f]{2}\/[0-9a-f]{64}$/.test(key))throw new Error('Invalid storage key');}
 private async ensureControlled(relative:string,create:boolean){const absoluteRoot=resolve(this.root);if(create)await mkdir(absoluteRoot,{recursive:true});const rootInfo=await lstat(absoluteRoot);if(rootInfo.isSymbolicLink()||!rootInfo.isDirectory())throw new Error('Unsafe storage root');let current=absoluteRoot;for(const part of relative.split(/[\\/]/).filter(Boolean)){current=join(current,part);if(!current.startsWith(`${absoluteRoot}${sep}`))throw new Error('Invalid storage path');if(create)await mkdir(current).catch(error=>{if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;});const info=await lstat(current);if(info.isSymbolicLink()||!info.isDirectory())throw new Error('Unsafe storage path');}}
}
