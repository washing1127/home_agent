// Only these literals can appear between history and the current user message.
// Never interpolate a name, record, user message or model output into this role.
const dietReminder = '本轮启用饮食功能。需要记录或补查先返回规定的动作或查询。直接回答时与前文不同，必须先填本轮 dietWriteStatus，例如仅讨论时返回 {"protocol":"home-health-agent/model-turn/v1","schemaVersion":1,"kind":"final_response","dietWriteStatus":"not_requested","message":{"text":"回答","evidenceRefs":[],"receiptRefs":[]}}。不要用过去的回答格式。';
const correctionReminder = '若本轮要更正已保存的健康记录，先核对原记录的主体、日期和内容。没有匹配的 targetRef 时，先用可用的 health_context.search 查原记录，按成员、日期和类别查，query 用空字符串。查不到、结果不唯一或主体不清就追问。更正用 health_event.correct，target 只填原记录的 targetRef 和对应的 expectedVersion（取 currentVersion），不能用 evidenceRef 代替或另记一条。只调整说过的计划或假设不写入。';
export const decisionReminders = {
  continuation: '以最后一条原话为准，连续未答的消息合起来看。先核对各人的目标、数量和时长，只改用户明确改动的条件，其他条件仍按用户原话。别沿用已取消的安排，也别把助手的建议或推算当成用户确认的事实。涉及时间时分清每个人的开始时刻和持续时长。先算再下结论，简短回答。只返回协议 JSON，需操作时先提交查询或动作。直接回答示例：{"protocol":"home-health-agent/model-turn/v1","schemaVersion":1,"kind":"final_response","message":{"text":"回答","evidenceRefs":[],"receiptRefs":[]}}',
  diet: dietReminder,
  correction: correctionReminder,
  dietCorrection: `${correctionReminder}\n${dietReminder}`,
} as const;
export type DecisionReminder = typeof decisionReminders[keyof typeof decisionReminders];
