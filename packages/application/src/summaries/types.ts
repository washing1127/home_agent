import type { JsonValue } from '@home-health/contracts';
export type BatchMessage=Readonly<{messageRef:string;sequenceNo:number;createdAt:Date;estimatedTokens:number}>;
export type BatchDecision=Readonly<{kind:'wait'}>|Readonly<{kind:'close';reason:'idle_window'|'message_count'|'token_count'|'daily_catch_up';startSequenceNo:number;endSequenceNo:number}>;
export type SummaryDependency=Readonly<{kind:'health_event'|'memory_version'|'profile_version'|'family_knowledge_version'|'examination_report_version'|'examination_item'|'reminder_version'|'summary';id:string;revision?:number}>;
export type SummaryReferences=Readonly<{messages:ReadonlyMap<string,string>;members:ReadonlyMap<string,string>;sources:ReadonlyMap<string,string>;dependencies:ReadonlyMap<string,SummaryDependency>;sourcesByMessageRef?:ReadonlyMap<string,readonly string[]>;dependenciesBySourceRef?:ReadonlyMap<string,readonly string[]>;suppressedSourceIds?:ReadonlySet<string>;suppressedMessageIds?:ReadonlySet<string>}>;
export type ResolvedTopic=Readonly<{title:string;body:string;index:JsonValue;messageIds:readonly string[];memberIds:readonly string[];sourceIds:readonly string[];dependencies:readonly SummaryDependency[]}>;
