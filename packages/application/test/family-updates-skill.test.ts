import { expect, test } from 'vitest';
import { selectFamilyUpdates, summarizeFamilyActivity, eventLocalDate, FAMILY_UPDATES_INSTRUCTIONS } from '../src/agent/skills/family-updates';
const roster=['虚构管理员','虚构儿童','虚构成员'];
test.each(['再看看呢，其他人现在怎么样？','儿童最近怎样？','全家最近有什么需要注意的？','虚构管理员近况如何','谁好久没来聊天了'])('activates for family updates: %s',text=>{expect(selectFamilyUpdates(text,[],roster)?.mode).toBe('overview');});
test.each(['我今天吃了两个包子','记一下孩子今天体重','你好','帮我解释一下什么是蛋白质'])('does not attach a family skill to unrelated messages: %s',text=>{expect(selectFamilyUpdates(text,[],roster)).toBeUndefined();});
test('detail followups inherit the skill intent without rewriting the question',()=>{
 expect(selectFamilyUpdates('具体多少斤？',['儿童最近怎样？'],roster)).toMatchObject({mode:'detail',inherited:true});
 expect(selectFamilyUpdates('他体重具体多少？',[],roster)?.mode).toBe('detail');
 expect(selectFamilyUpdates('具体怎么做？',['怎么煮饭？'],roster)).toBeUndefined();
});
test('day dates are supplied directly in the event timezone; unknown dates stay unknown',()=>{
 expect(eventLocalDate({occurredAt:'2026-09-16T16:00:00Z',timezone:'Asia/Shanghai',timePrecision:'day'})).toBe('2026-09-17');
 expect(eventLocalDate({occurredAt:'2026-09-16T16:00:00Z',timezone:'America/New_York',timePrecision:'day'})).toBe('2026-09-16');
 expect(eventLocalDate({timePrecision:'unknown',timezone:'Asia/Shanghai'})).toBeUndefined();
});
test('inactivity uses actual history and distinguishes proxy updates and managed members',()=>{
 const frequent={memberId:'a',canChat:true,lastChatAt:'2026-09-01T02:00:00Z',recentChatDates:['2026-09-01','2026-08-31','2026-08-30','2026-08-29'],lastHealthReportAt:null};
 expect(summarizeFamilyActivity(frequent,'2026-09-20T02:00:00Z','Asia/Shanghai')).toMatchObject({longChatGap:true,hasNewerHealthReport:false,lastChatLocalDate:'2026-09-01'});
 expect(summarizeFamilyActivity({...frequent,lastHealthReportAt:'2026-09-19T02:00:00Z'},'2026-09-20T02:00:00Z','Asia/Shanghai')).toMatchObject({longChatGap:true,hasNewerHealthReport:true,daysSinceLastKnownUpdate:1});
 expect(summarizeFamilyActivity({...frequent,canChat:false,lastChatAt:null,recentChatDates:[]},'2026-09-20T02:00:00Z','Asia/Shanghai')).toMatchObject({longChatGap:false});
 expect(summarizeFamilyActivity({...frequent,recentChatDates:['2026-09-01']},'2026-09-20T02:00:00Z','Asia/Shanghai')).toMatchObject({longChatGap:false,cadenceKnown:false});
 expect(summarizeFamilyActivity({...frequent,recentChatDates:['2026-09-01','2026-08-01','2026-07-01','2026-06-01']},'2026-09-20T02:00:00Z','Asia/Shanghai')).toMatchObject({longChatGap:false,cadenceKnown:true});
});
test('skill asks for noteworthy changes, not routine numbers or blanket health assurances',()=>{
 for(const phrase of ['日常记录','追问','不能把没有消息','代记','不反复','新不适','后续'])expect(FAMILY_UPDATES_INSTRUCTIONS).toContain(phrase);
});

test.each(['他今天体重75公斤','他今天吃了两个包子'])('a new factual report does not inherit overview mode: %s',text=>{expect(selectFamilyUpdates(text,['孩子最近怎样？'],roster)).toBeUndefined();});

test.each(['其他人最近怎么样？顺便记一下我的体重','孩子最近怎样，并记录今天的早餐'])('mixed write request stays on the ordinary agent path: %s',text=>{expect(selectFamilyUpdates(text,[],roster)).toBeUndefined();});

test('record follow-ups stop at a topic change or a new report',()=>{
 expect(selectFamilyUpdates('每个人都查一下',['家人最近怎样？','换个话题，周末去哪玩？'],roster)).toBeUndefined();
 expect(selectFamilyUpdates('谁记的？',['家人最近怎样？','我今天吃了苹果'],roster)).toBeUndefined();
 expect(selectFamilyUpdates('每个都看一下，顺便记下今天的体重',['家人最近怎样？'],roster)).toBeUndefined();
});
