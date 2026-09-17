import { SafeError } from '../../../contracts/src/errors';
import { SubmitMessageRequestSchema } from '../../../contracts/src/http';
import { parseOrThrow } from '../../../contracts/src/common';

export interface TrustedMessageIdentity {householdId:string;operatorMemberId:string;sessionId:string}
export interface SubmitMessageInput {clientMessageKey:string;text?:string;attachmentIds?:string[];replyToConfirmationId?:string}
export interface SubmittedMessage {message:{id:string;originalText:string|null;attachmentIds:string[]};run:{id:string;status:'queued';processingVersion:string};supersededRunIds:string[]}
export interface ReliableMessageStore {submit(identity:TrustedMessageIdentity,input:SubmitMessageInput):Promise<SubmittedMessage>}
export function createReliableMessageIngress(store:ReliableMessageStore){return {async submit(identity:TrustedMessageIdentity,value:unknown){
 let input;try{input=parseOrThrow(SubmitMessageRequestSchema,value);}catch{throw invalid();}
 const text=typeof input.text==='string'&&input.text.trim()?input.text:undefined;const attachmentIds=(input.attachmentIds as string[]|undefined)??[];if(!text&&!attachmentIds.length)throw invalid();
 return store.submit(identity,{clientMessageKey:input.clientMessageKey,...(text?{text}:{}),...(attachmentIds.length?{attachmentIds}:{})});
}}}
function invalid(){return new SafeError({code:'VALIDATION_ERROR',category:'validation',retryable:false,userMessage:'消息内容无效。'});}
