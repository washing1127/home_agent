import type {ConnectionState} from '../chat/types';
export interface PrimaryStatusInput{readonly connection:ConnectionState;readonly hasUnsentMessage:boolean;readonly hasSavedAgentFailure:boolean;readonly hasSavedAttachmentFailure:boolean;readonly hasUnsavedAttachmentFailure?:boolean;readonly actionError?:string;}
export function selectPrimaryStatus(input:PrimaryStatusInput):string|null{
 if(input.hasUnsentMessage)return '这条消息尚未保存，请恢复网络后重试。';
 if(input.hasUnsavedAttachmentFailure)return '文件尚未保存，可重试上传或移除。';
 if(input.hasSavedAgentFailure)return '消息已经保存，但回复暂时未完成，请稍后重试。';
 if(input.hasSavedAttachmentFailure)return '文件原件已经保存，但处理未完成；可重试或移除。';
 if(input.actionError)return input.actionError;
 if(input.connection==='reconnecting')return '正在重新连接；已经保存的内容不会丢失。';
 if(input.connection==='offline')return '当前无法连接；已经保存的内容不会丢失。';
 return null;
}
export function PrimaryStatus({input}:{readonly input:PrimaryStatusInput}){const message=selectPrimaryStatus(input);return message?<p className="offline-notice" role={input.actionError?'alert':'status'}>{message}</p>:null;}
