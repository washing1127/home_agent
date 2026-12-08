import { SafeError } from '../../../contracts/src/errors';
import type { ObjectStorage, StoredObject } from './object-storage';

export const DEFAULT_ATTACHMENT_LIMIT = 25 * 1024 * 1024;
export interface AttachmentIdentity { householdId:string; operatorMemberId:string; sessionId:string }
export interface AttachmentRecord { id:string; clientAttachmentKey:string; fileName:string; mediaType:string; sizeBytes:number; sha256:string }
export interface AttachmentStore {
  findReadable(identity:AttachmentIdentity,id:string):Promise<{storageKey:string;mediaType:string;fileName:string}|undefined>;
  findByClientKey(identity:AttachmentIdentity,key:string):Promise<AttachmentRecord|undefined>;
  create(identity:AttachmentIdentity,input:{clientAttachmentKey:string;fileName:string;declaredMediaType:string;object:StoredObject}):Promise<AttachmentRecord>;
}
const cleanName=(name:string)=>Array.from(name.normalize('NFC'),character=>{const code=character.charCodeAt(0);return character==='/'||character==='\\'||code<32||code===127?'_':character;}).join('').slice(0,255)||'attachment';
export function createAttachmentService(deps:{storage:ObjectStorage;store:Pick<AttachmentStore,'findByClientKey'|'create'>;maxBytes?:number}) {
 return { async upload(identity:AttachmentIdentity,input:{clientAttachmentKey:string;fileName:string;declaredMediaType:string;body:AsyncIterable<Uint8Array>}):Promise<AttachmentRecord>{
   if(!/^[A-Za-z0-9._:-]{1,128}$/.test(input.clientAttachmentKey)) throw new SafeError({code:'VALIDATION_ERROR',category:'validation',retryable:false,userMessage:'附件编号无效。'});
   const existing=await deps.store.findByClientKey(identity,input.clientAttachmentKey);
   let object:StoredObject;
   try { object=await deps.storage.store(input.body,{maxBytes:deps.maxBytes??DEFAULT_ATTACHMENT_LIMIT,declaredMediaType:input.declaredMediaType}); }
   catch(error){ if(error instanceof SafeError) throw error; throw new SafeError({code:'INTERNAL_ERROR',category:'internal',retryable:true,userMessage:'附件保存失败，请重试。'}); }
   if(existing){
     if(existing.sha256!==object.sha256||existing.sizeBytes!==object.sizeBytes)throw new SafeError({code:'IDEMPOTENCY_CONFLICT',category:'conflict',retryable:false,userMessage:'附件编号已用于其他文件。'});
     return existing;
   }
   try { return await deps.store.create(identity,{clientAttachmentKey:input.clientAttachmentKey,fileName:cleanName(input.fileName),declaredMediaType:input.declaredMediaType,object}); }
   catch(error){throw error instanceof SafeError?error:new SafeError({code:'INTERNAL_ERROR',category:'internal',retryable:true,userMessage:'附件登记失败，请重试。'}); }
 }};
}
