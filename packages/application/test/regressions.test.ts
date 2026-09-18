import { describe, expect, it } from 'vitest';
import { createConfirmationService, createHealthEventService, createMemoryService, createReminderService } from '../src';
import { ACTOR, fixture, IDS, newId, NOW } from './support/fake-unit-of-work';
import { command, responseCommand, eventPayload, memoryPayload, reminderPayload, time } from './support/commands';
function setup() {
  const db = fixture(); const deps = { unitOfWork: db.run, newId, now: () => new Date(NOW) };
  return { db, event: createHealthEventService(deps), memory: createMemoryService(deps), confirmation: createConfirmationService(deps), reminder: createReminderService(deps) };
}
describe('业务边界回归', () => {
  it('measurement事件待确认，approve生效且保留原始修订', async () => {
    const { db, event, confirmation } = setup();
    const pending = await event.execute(ACTOR, command({ action: 'health_event.record', payload: { ...eventPayload, eventKind: 'measurement', details: { value: 38.5, unit: 'C' } } }));
    expect(pending.status).toBe('needs_confirmation');
    expect(db.rows('health_events')[0]?.confirmationStatus).toBe('pending_confirmation');
    const approved = await confirmation.execute(ACTOR, responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'approve' } }, 'approve'));
    expect(approved.status).toBe('succeeded');
    expect(db.rows('health_events')[0]).toMatchObject({ confirmationStatus: 'effective', eventDataJson: { value: 38.5, unit: 'C' }, normalizedText: '{"unit":"C","value":38.5}', keywords: ['C', '38.5'] });
    expect(db.rows('health_event_revisions').map((row) => row.revisionNo)).toEqual([1, 2]);
  });
  it('健康事件确认修改正文后同步更新检索投影', async () => {
    const { db, event, confirmation } = setup();
    const pendingPayload = { ...eventPayload, eventKind: 'measurement' as const, details: { fieldType: 'temperature', value: 38.5, note: '虚构候选体温' } };
    const pending = await event.execute(ACTOR, command({ action: 'health_event.record', payload: pendingPayload }));
    const modifiedPayload = { ...pendingPayload, details: { fieldType: 'temperature', value: 37.2, note: '虚构确认体温' } };
    const result = await confirmation.execute(ACTOR, responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'modify', modifiedPayload } }));
    expect(result.status).toBe('succeeded');
    expect(db.rows('health_events')[0]).toMatchObject({
      eventDataJson: modifiedPayload.details,
      normalizedText: '{"fieldType":"temperature","note":"虚构确认体温","value":37.2} 体温',
      keywords: ['体温', 'temperature', '虚构确认体温', '37.2'],
    });
  });
  it('共同健康事件确认修改公共正文后同步更新检索投影', async () => {
    const { db, event, confirmation } = setup();
    const payload = {
      commonEvent: { relatedMemberRefs: [IDS.child], eventKind: 'symptom' as const, occurredAt: time, statementKind: 'family_report' as const, detailsSchemaVersion: 1 as const, details: { text: '虚构候选症状' } },
      memberDetails: [{ memberRef: IDS.child, detailSchemaVersion: 1 as const, details: { allergy: '虚构候选过敏原' } }],
    };
    const pending = await event.execute(ACTOR, command({ action: 'health_event.composite_record', payload }));
    const modifiedPayload = { ...payload, commonEvent: { ...payload.commonEvent, details: { text: '虚构确认症状' } } };
    const result = await confirmation.execute(ACTOR, responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'modify', modifiedPayload } }));
    expect(result.status).toBe('succeeded');
    expect(db.rows('health_events')[0]).toMatchObject({
      eventDataJson: modifiedPayload.commonEvent.details,
      normalizedText: '{"text":"虚构确认症状"} {"allergy":"虚构候选过敏原"}',
      keywords: ['虚构确认症状', '虚构候选过敏原'],
    });
  });
  it('共同健康事件确认批准后保持公共正文与检索投影一致', async () => {
    const { db, event, confirmation } = setup();
    const payload = {
      commonEvent: { relatedMemberRefs: [IDS.child], eventKind: 'symptom' as const, occurredAt: time, statementKind: 'family_report' as const, detailsSchemaVersion: 1 as const, details: { text: '虚构共同症状' } },
      memberDetails: [{ memberRef: IDS.child, detailSchemaVersion: 1 as const, details: { allergy: '虚构过敏原' } }],
    };
    const pending = await event.execute(ACTOR, command({ action: 'health_event.composite_record', payload }));
    const result = await confirmation.execute(ACTOR, responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'approve' } }));
    expect(result.status).toBe('succeeded');
    expect(db.rows('health_events')[0]).toMatchObject({ eventDataJson: payload.commonEvent.details, normalizedText: '{"text":"虚构共同症状"} {"allergy":"虚构过敏原"}', keywords: ['虚构共同症状', '虚构过敏原'] });
  });
  it('原关键记忆修订为普通文本也不能绕过关键事实确认', async () => {
    const { memory, confirmation, db } = setup();
    const pending = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: { ...memoryPayload, content: { fieldType: 'allergy', substance: '虚构过敏原' } } }));
    const approved = await confirmation.execute(ACTOR, responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'approve' } }, 'approve'));
    const correction = await memory.execute(ACTOR, command({ action: 'memory.correct', payload: { target: { targetRef: approved.result!.objectRef!, expectedVersion: approved.result!.currentVersion! }, contentSchemaVersion: 1, content: { text: '没有过敏' }, reason: '更正' } }, 'correct'));
    expect(correction.status).toBe('needs_confirmation');
    expect(db.rows('memories')[0]?.status).toBe('pending');
  });
  it('引用过去的明确共享消息不能为当前消息授权家庭写入', async () => {
    const { memory, db } = setup();
    const oldMessage = newId(), oldSource = newId();
    db.seed('messages', { id: oldMessage, householdId: IDS.household, conversationId: IDS.conversation, operatorMemberId: IDS.actor, role: 'user', contentType: 'text', originalText: '请记录到家庭：旧规则' });
    db.seed('source_items', { id: oldSource, householdId: IDS.household, sourceKind: 'message', messageId: oldMessage });
    const input = command({ action: 'family_knowledge.propose', payload: { contentSchemaVersion: 1, content: { text: '新规则' }, explicitSharingEvidenceRef: oldSource } });
    input.proposal.sourceRefs = [oldSource];
    expect((await memory.execute(ACTOR, input)).status).toBe('rejected');
    expect(db.rows('family_knowledge')).toHaveLength(0);
  });
  it('健康正文不得出现在存储错误回执中，失败后重试可提交', async () => {
    const { event, db } = setup();
    db.failOnCreate('health_event_sources');
    const input = command({ action: 'health_event.record', payload: { ...eventPayload, details: { text: '虚构但敏感的健康正文' } } });
    const failure = await event.execute(ACTOR, input);
    expect(failure.status).toBe('failed_retryable');
    expect(JSON.stringify(failure)).not.toContain('虚构但敏感');
    expect(db.rows('idempotency_records')).toHaveLength(0);
    expect((await event.execute(ACTOR, input)).status).toBe('succeeded');
  });
  it('不同modify内容的第二次确认冲突，原批准内容不被改写', async () => {
    const { memory, confirmation, db } = setup();
    const pending = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: { ...memoryPayload, sensitivity: 'critical' } }));
    const confirmationRef = pending.confirmation!.confirmationRef;
    const payload = { ...memoryPayload, content: { fieldType: 'allergy', substance: '甲' } };
    expect((await confirmation.execute(ACTOR, responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef, decision: 'modify', modifiedPayload: payload } }, 'first'))).status).toBe('succeeded');
    const versions = db.rows('memory_versions').length;
    const conflict = await confirmation.execute(ACTOR, responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef, decision: 'modify', modifiedPayload: { ...payload, content: { fieldType: 'allergy', substance: '乙' } } } }, 'second'));
    expect(conflict.error?.category).toBe('conflict');
    expect(db.rows('memory_versions')).toHaveLength(versions);
  });
  it('修改授权必须绑定实际操作者和目标，不得借用其他对象的授权', async () => {
    const { reminder, confirmation, db } = setup();
    const pending = await reminder.execute(ACTOR, command({ action: 'reminder.propose', payload: reminderPayload }));
    const approved = await confirmation.execute(ACTOR, responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'approve' } }, 'approve'));
    const modified = await reminder.execute(ACTOR, command({ action: 'reminder.modify', payload: { target: { targetRef: approved.result!.objectRef!, expectedVersion: approved.result!.currentVersion! }, content: '非法修改' } }, 'modify'), { explicitUserIntent: { kind: 'reminder.modify', operatorMemberId: IDS.other, sourceMessageId: IDS.message, targetRef: approved.result!.objectRef! } });
    expect(modified.status).toBe('rejected');
    expect(db.rows('reminders')[0]?.content).toBe(reminderPayload.content);
  });
  it('提醒适用成员在确认快照和业务回执中持久保留', async () => {
    const { reminder, db } = setup();
    const pending = await reminder.execute(ACTOR, command({ action: 'reminder.propose', payload: reminderPayload }));
    expect(JSON.stringify(db.rows('confirmation_requests')[0]?.displaySnapshotJson)).toContain(IDS.child);
    expect(pending.result?.summary).toContain('1');
    expect(pending.confirmation?.confirmationRef).toBe(db.rows('confirmation_requests')[0]?.id);
  });
  it('共同事件个人时间范围倒置时整组拒绝', async () => {
    const { event, db } = setup();
    const result = await event.execute(ACTOR, command({ action: 'health_event.composite_record', payload: { commonEvent: { relatedMemberRefs: [IDS.child], eventKind: 'symptom', occurredAt: time, statementKind: 'family_report', detailsSchemaVersion: 1, details: {} }, memberDetails: [{ memberRef: IDS.child, occurredAt: { ...time, end: '2026-09-15T01:00:00.000Z' }, detailSchemaVersion: 1, details: {} }] } }));
    expect(result.status).toBe('rejected');
    expect(db.rows('health_events')).toHaveLength(0);
  });
  it('健康事件不能把为孩子代记的内容标成操作者本人陈述', async () => {
    const { event, db } = setup();
    const result = await event.execute(ACTOR, command({ action: 'health_event.record', payload: { ...eventPayload, statementKind: 'self_report' } }));
    expect(result.status).toBe('rejected');
    expect(db.rows('health_events')).toHaveLength(0);
  });
  it('确认必须引用本次响应消息作为确认来源，历史陈述不能冒充确认', async () => {
    const { memory, confirmation, db } = setup();
    const pending = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: { ...memoryPayload, sensitivity: 'critical' } }));
    const responseMessage = newId();
    db.seed('messages', { id: responseMessage, sequenceNo: '2', householdId: IDS.household, conversationId: IDS.conversation, role: 'user', operatorMemberId: IDS.actor, contentType: 'text', originalText: '另一条消息' });
    const input = responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'approve' } }, 'approve');
    input.sourceMessageId = responseMessage;
    expect((await confirmation.execute(ACTOR, input)).status).toBe('rejected');
    expect(db.rows('confirmation_requests')[0]?.status).toBe('pending');
  });
  it('关键健康事件的修订确认允许modify时间并保留修订链', async () => {
    const { event, confirmation, db } = setup();
    const pending = await event.execute(ACTOR, command({ action: 'health_event.record', payload: { ...eventPayload, eventKind: 'measurement' } }));
    const approved = await confirmation.execute(ACTOR, responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'approve' } }, 'approve'));
    const correctionPayload = { target: { targetRef: approved.result!.objectRef!, expectedVersion: approved.result!.currentVersion! }, correctionReason: '更正测量时间', replace: { occurredAt: { ...time, start: '2026-09-16T03:00:00.000Z' } } };
    const corrected = await event.execute(ACTOR, command({ action: 'health_event.correct', payload: correctionPayload }, 'correct'));
    expect(corrected.status).toBe('needs_confirmation');
    const result = await confirmation.execute(ACTOR, responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: corrected.confirmation!.confirmationRef, decision: 'modify', modifiedPayload: { ...correctionPayload, replace: { occurredAt: { ...time, start: '2026-09-16T04:00:00.000Z' } } } } }, 'modify'));
    expect(result.status).toBe('succeeded');
    expect(db.rows('health_events')[0]?.occurredStartAt).toEqual(new Date('2026-09-16T04:00:00.000Z'));
  });

  it('提醒32名适用成员不会导致回执超长或遗漏权威成员集', async () => {
    const { reminder, db } = setup();
    const applicableMemberRefs = Array.from({ length: 32 }, () => newId());
    for (const id of applicableMemberRefs) db.seed('members', { id, householdId: IDS.household, memberKind: 'managed', role: 'member', displayName: '虚构成员', preferredName: '虚构成员', status: 'active' });
    const result = await reminder.execute(ACTOR, command({ action: 'reminder.propose', payload: { ...reminderPayload, applicableMemberRefs } }));
    expect(result.status).toBe('needs_confirmation');
    expect(result.result!.summary.length).toBeLessThanOrEqual(1000);
    const snapshot = db.rows('confirmation_requests')[0]!.displaySnapshotJson;
    for (const id of applicableMemberRefs) expect(JSON.stringify(snapshot)).toContain(id);
  });
  it('显式critical敏感度在确认和后续修订后仍保持确认规则', async () => {
    const { memory, confirmation, db } = setup();
    const pending = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: { ...memoryPayload, sensitivity: 'critical' } }));
    const approved = await confirmation.execute(ACTOR, responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'approve' } }, 'approve'));
    const result = await memory.execute(ACTOR, command({ action: 'memory.correct', payload: { target: { targetRef: approved.result!.objectRef!, expectedVersion: approved.result!.currentVersion! }, contentSchemaVersion: 1, content: { text: '修订关键记录' }, reason: '更正' } }, 'correct'));
    expect(result.status).toBe('needs_confirmation');
  });

  it('共同事件确认修改个人明细时，新旧修订快照分别保留对应内容', async () => {
    const { event, confirmation, db } = setup();
    const payload = { commonEvent: { relatedMemberRefs: [IDS.child], eventKind: 'symptom', occurredAt: time, statementKind: 'family_report', detailsSchemaVersion: 1 as const, details: {} }, memberDetails: [{ memberRef: IDS.child, detailSchemaVersion: 1 as const, details: { allergy: '虚构候选甲' } }] };
    const pending = await event.execute(ACTOR, command({ action: 'health_event.composite_record', payload }));
    const result = await confirmation.execute(ACTOR, responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'modify', modifiedPayload: { ...payload, memberDetails: [{ ...payload.memberDetails[0], details: { allergy: '虚构修订乙' } }] } } }, 'modify'));
    expect(result.status).toBe('succeeded');
    const revisions = db.rows('health_event_revisions');
    expect(JSON.stringify(revisions[0]?.snapshotJson)).toContain('虚构候选甲');
    expect(JSON.stringify(revisions[1]?.snapshotJson)).toContain('虚构修订乙');
  });
  it('更正共同事件成员后保留仍相关成员的个人明细', async () => {
    const { event, db } = setup();
    const recorded = await event.execute(ACTOR, command({ action: 'health_event.composite_record', payload: { commonEvent: { relatedMemberRefs: [IDS.actor, IDS.child], eventKind: 'symptom', occurredAt: time, statementKind: 'family_report', detailsSchemaVersion: 1, details: {} }, memberDetails: [{ memberRef: IDS.child, detailSchemaVersion: 1, details: { text: '需要保留的儿童明细' } }] } }));
    const corrected = await event.execute(ACTOR, command({ action: 'health_event.correct', payload: { target: { targetRef: recorded.result!.objectRef!, expectedVersion: 1 }, correctionReason: '只有孩子出现症状', replace: { relatedMemberRefs: [IDS.child] } } }, 'correct'));
    expect(corrected.status).toBe('succeeded');
    expect(db.rows('health_event_member_details').filter((row) => row.healthEventId === corrected.result!.objectRef)).toEqual([expect.objectContaining({ memberId: IDS.child, detailJson: { text: '需要保留的儿童明细' } })]);
  });

});
