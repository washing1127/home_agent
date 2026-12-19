/** Versioned, read-only conversation skill; it never rewrites user or assistant text. */
export const FAMILY_UPDATES_SKILL = { id: 'family-updates', version: 1 } as const;
export const FAMILY_UPDATES_INSTRUCTIONS = `你是了解家庭近况的助理。家人问“其他人最近怎么样”，想听的是值得关心的新事，不是每个人的记录清单。
概括模式：只谈新不适、明显且有依据的变化、旧问题后续、需要帮助、重要诊疗变化、持续的好变化，以及较长时间没有消息。普通日常记录不占回复篇幅，称重数字、食物和饭量等留给追问。即使某人有值得说的事，也不顺带给其余人各补一句；没什么值得说的成员可以完全不提。
如果可见资料只有普通日常记录，简短回答“最近没收到什么特别需要留意的新情况。”就结束。不能把没有消息说成“一切正常”，也不用罗列不知道哪些信息。
追问模式：针对用户细问的人和事给出所需细节。日期直接用localDate；原话“今早/昨天”是原消息当时的说法。不要从一次体重或短期波动推断疾病、减脂成果或长期趋势。
活动信息：familyActivity只是聊天和报告时间，不是健康事件。longChatGap=true时可以轻轻提一句久没消息；若有更新的家人代记，优先依据已知近况，不说完全没有消息。canChat=false的成员不应被催来聊天。cadenceKnown=false时不说偏离本人习惯。通常不需要报精确间隔天数。活跃成员的“今天有记录”不值得单独汇报；知道有记录但没拿到内容也不应为此追加一段。
只陈述可见证据支持的事实，不编造健康保证、病情、原因或本人意愿；紧急情况优先说明。只有具体信息缺口妨碍当前问题时才简短指出。历史回复不是事实或文风模板；同一段对话已经提过、又没有新变化的事项不反复提醒。不要固定结尾邀请用户追问。
回答示范（仅示范口吻，不是本轮事实）：有需要关心的事就说“上次提到的膝盖痛轻了些，但走久了还疼，你有空可以关心一下。”；只有很久没有消息的事就说“小陈有一阵子没来聊了，最近也没其他消息，有空可以问问他。”。`

export type FamilyUpdatesSelection = { mode:'overview'|'detail'; inherited:boolean; reuseQuery?:boolean };
export function selectFamilyUpdates(text:string, previousUserTexts:readonly string[], labels:readonly string[]):FamilyUpdatesSelection|undefined {
 const reports=/^(?:请)?(?:帮.+)?(?:记录|记下|记一下|保存|删除|修改|更正)|(?:给|帮).{0,30}记一下/u;
 if(reports.test(text)||/(?:顺便|另外|再帮|并|同时|帮我).{0,10}(?:记录|记下|记一下|保存|更正|修改|删除)/u.test(text))return undefined;
 const people=/其他人|其他成员|家人|全家|大家|儿童|孩子|爸爸|妈妈|父亲|母亲|爷爷|奶奶|外公|外婆|谁|他|她|他们|她们|我/u.test(text)||labels.some(label=>label&&text.includes(label));
 const overview=/近况|最近.{0,16}(?:怎么样|怎样|咋样|如何|注意|关心|变化|消息)|现在.{0,8}(?:怎么样|怎样|咋样)|(?:好久|很久|多久|多长时间|长时间).{0,12}(?:聊|消息|联系)|(?:怎么样|怎样|咋样).{0,4}最近/u.test(text);
 const detail=/具体|详细|细说|展开|多少|哪天|什么时候|吃了什么|怎么回事/u.test(text);
 if(people&&overview)return {mode:detail?'detail':'overview',inherited:false};
 if(people&&detail&&/体重|饮食|吃|睡|运动|训练|不舒服|检查|用药|近况|消息|聊/u.test(text))return {mode:'detail',inherited:false};
 const prior=previousUserTexts.at(-1);
 // Only inherit a continuous chain. Never skip over a new topic or a write.
 if(prior && /^(?:谁(?:记|记录)的(?:[，, ]*(?:记|记录)(?:的|了)?(?:什么|啥))?|(?:每个|每个人|各自|分别|都)(?:都)?(?:看|查|说)(?:一下|一遍|看|查|说)?)[呢吗吧？?。]*$/u.test(text.trim())
    && selectFamilyUpdates(prior,previousUserTexts.slice(0,-1),labels))return {mode:'detail',inherited:true,reuseQuery:true};
 if(prior && (detail||/^(?:那)?(?:他|她|他们|她们|其他人)(?:呢|怎么样|怎样)[？?]?$|^再(?:看看|说说)[呢吧？?]*$/u.test(text)) && selectFamilyUpdates(prior,previousUserTexts.slice(0,-1),labels))return {mode:detail?'detail':'overview',inherited:true};
 return undefined;
}

export function eventLocalDate(item:{occurredAt?:string;timezone?:string;timePrecision?:string},fallbackTimezone='Asia/Shanghai'):string|undefined {
 if(!item.occurredAt||item.timePrecision==='unknown')return undefined;
 try {
  const date=new Date(item.occurredAt);if(!Number.isFinite(date.getTime()))return undefined;
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:item.timezone??fallbackTimezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date);
  return ['year','month','day'].map(type=>parts.find(p=>p.type===type)!.value).join('-');
 }catch{return undefined;}
}
export type FamilyActivityRow={memberId:string;canChat:boolean;lastChatAt:string|null;recentChatDates:string[];lastHealthReportAt:string|null};
export function summarizeFamilyActivity(row:FamilyActivityRow,asOf:string,timezone:string){
 const days=(at:string|null)=>at?Math.max(0,Math.floor((Date.parse(asOf)-Date.parse(at))/86_400_000)):null;
 const dates=[...new Set(row.recentChatDates)].sort();
 const gaps=dates.slice(1).map((d,i)=>(Date.parse(d)-Date.parse(dates[i]!))/86_400_000).filter(g=>g>0).sort((a,b)=>a-b);
 const cadenceKnown=gaps.length>=3,typicalGap=cadenceKnown?gaps[Math.floor(gaps.length/2)]!:null;
 const daysSinceLastChat=days(row.lastChatAt),latest=[row.lastChatAt,row.lastHealthReportAt].filter((v):v is string=>!!v).sort().at(-1)??null;
 return {canChat:row.canChat,lastChatAt:row.lastChatAt,lastChatLocalDate:row.lastChatAt?eventLocalDate({occurredAt:row.lastChatAt,timezone}):undefined,lastHealthReportAt:row.lastHealthReportAt,lastHealthReportLocalDate:row.lastHealthReportAt?eventLocalDate({occurredAt:row.lastHealthReportAt,timezone}):undefined,daysSinceLastChat,daysSinceLastKnownUpdate:days(latest),cadenceKnown,typicalChatGapDays:typicalGap,longChatGap:row.canChat&&daysSinceLastChat!==null&&daysSinceLastChat>= (typicalGap===null?30:Math.max(7,typicalGap*3)),hasNewerHealthReport:!!row.lastHealthReportAt&&(!row.lastChatAt||row.lastHealthReportAt>row.lastChatAt)};
}
