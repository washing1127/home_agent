import { describe, expect, it } from 'vitest';
import { createConfirmationService, createHealthEventService, createMemoryService, createReminderService, type BusinessCommand } from '../src';
import { ACTOR, fixture, IDS, newId, NOW } from './support/fake-unit-of-work';
import { command, responseCommand, eventPayload, memoryPayload, reminderPayload, time } from './support/commands';
import type { ActionProposal } from '../../contracts/src/actions';
function setup() { const db = fixture(); const deps = { unitOfWork: db.run, newId, now: () => new Date(NOW) }; return { db, event: createHealthEventService(deps), memory: createMemoryService(deps), confirmation: createConfirmationService(deps), reminder: createReminderService(deps) }; }
function reusingSource(input: BusinessCommand, proposal: Omit<ActionProposal, 'proposalKey' | 'actionVersion' | 'sourceRefs'>) { const result = command(proposal, newId()); return { ...result, sourceMessageId: input.sourceMessageId, proposal: { ...result.proposal, sourceRefs: input.proposal.sourceRefs } }; }
const critical = { ...memoryPayload, content: { fieldType: 'allergy', substance: '虚构过敏原' } };
describe('阶段3审查回归', () => {
  it('候选原始消息不能同时充当确认响应', async () => {
    const { memory, confirmation, db } = setup();
    const pending = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: critical }));
    const result = await confirmation.execute(ACTOR, command({ action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'approve' } }, 'forged-confirmation'));
    expect(result.status).toBe('rejected');
    expect(db.rows('memories')[0]?.status).toBe('pending');
  });
  it('候选创建前已存在的较晚消息也不能充当新响应', async () => {
    const { memory, confirmation, db } = setup();
    const oldResponse = responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: newId(), decision: 'approve' } });
    const pending = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: critical }));
    if (oldResponse.proposal.action === 'confirmation.resolve') oldResponse.proposal.payload.confirmationRef = pending.confirmation!.confirmationRef;
    expect((await confirmation.execute(ACTOR, oldResponse)).status).toBe('rejected');
  });
  it('修订内容的真实纠正来源在撤回后被抑制，新来源不受影响', async () => {
    const { memory, db } = setup();
    const recorded = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: memoryPayload }));
    const correctedContent = { fieldType: 'diet', text: '实际只吃一口' };
    const correction = responseCommand(db, { action: 'memory.correct', payload: { target: { targetRef: recorded.result!.objectRef!, expectedVersion: 1 }, reason: '更正', contentSchemaVersion: 1, content: correctedContent } });
    expect((await memory.execute(ACTOR, correction)).status).toBe('succeeded');
    await memory.execute(ACTOR, responseCommand(db, { action: 'memory.retract', payload: { target: { targetRef: recorded.result!.objectRef!, expectedVersion: 2 }, reason: '撤回' } }));
    const payload = { ...memoryPayload, content: correctedContent };
    expect((await memory.execute(ACTOR, reusingSource(correction, { action: 'memory.propose', payload }))).status).toBe('rejected');
    expect((await memory.execute(ACTOR, responseCommand(db, { action: 'memory.propose', payload }))).status).toBe('succeeded');
  });
  it('确认修改消息引入的内容在撤回后也不能从该确认来源复活', async () => {
    const { memory, confirmation, db } = setup();
    const pending = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: critical }));
    const modifiedPayload = { ...critical, content: { fieldType: 'allergy', substance: '修正后的虚构过敏原' } };
    const response = responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'modify', modifiedPayload } });
    const approved = await confirmation.execute(ACTOR, response);
    await memory.execute(ACTOR, responseCommand(db, { action: 'memory.retract', payload: { target: { targetRef: approved.result!.objectRef!, expectedVersion: approved.result!.currentVersion! }, reason: '撤回' } }));
    expect((await memory.execute(ACTOR, reusingSource(response, { action: 'memory.propose', payload: modifiedPayload }))).status).toBe('rejected');
    expect((await memory.execute(ACTOR, responseCommand(db, { action: 'memory.propose', payload: modifiedPayload }))).status).toBe('needs_confirmation');
  });
  it('撤回修订内容只抑制实际引入该内容的来源，不误伤历史原始来源', async () => {
    const { memory, confirmation, db } = setup();
    const original = command({ action: 'memory.propose', payload: critical });
    const pending = await memory.execute(ACTOR, original);
    const modifiedPayload = { ...critical, content: { fieldType: 'allergy', substance: '确认响应修正值' } };
    const response = responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'modify', modifiedPayload } });
    const approved = await confirmation.execute(ACTOR, response);
    await memory.execute(ACTOR, responseCommand(db, { action: 'memory.retract', payload: { target: { targetRef: approved.result!.objectRef!, expectedVersion: approved.result!.currentVersion! }, reason: '撤回' } }));
    expect((await memory.execute(ACTOR, reusingSource(response, { action: 'memory.propose', payload: modifiedPayload }))).status).toBe('rejected');
    expect((await memory.execute(ACTOR, reusingSource(original, { action: 'memory.propose', payload: modifiedPayload }))).status).toBe('needs_confirmation');
  });
  it('关键事实纠正再确认后撤回只抑制当前内容的纠正与确认来源', async () => {
    const { memory, confirmation, db } = setup();
    const original = command({ action: 'memory.propose', payload: critical });
    const initialPending = await memory.execute(ACTOR, original);
    const initialApproval = responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: initialPending.confirmation!.confirmationRef, decision: 'approve' } });
    const initiallyApproved = await confirmation.execute(ACTOR, initialApproval);
    const correctedContent = { fieldType: 'allergy', substance: '纠正后的虚构过敏原' };
    const correction = responseCommand(db, { action: 'memory.correct', payload: { target: { targetRef: initiallyApproved.result!.objectRef!, expectedVersion: initiallyApproved.result!.currentVersion! }, reason: '纠正', contentSchemaVersion: 1, content: correctedContent } });
    const correctionPending = await memory.execute(ACTOR, correction);
    const correctionApproval = responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: correctionPending.confirmation!.confirmationRef, decision: 'approve' } });
    const approved = await confirmation.execute(ACTOR, correctionApproval);
    await memory.execute(ACTOR, responseCommand(db, { action: 'memory.retract', payload: { target: { targetRef: approved.result!.objectRef!, expectedVersion: approved.result!.currentVersion! }, reason: '撤回' } }));
    const correctedPayload = { ...critical, content: correctedContent };
    expect((await memory.execute(ACTOR, reusingSource(correction, { action: 'memory.propose', payload: correctedPayload }))).status).toBe('rejected');
    expect((await memory.execute(ACTOR, reusingSource(correctionApproval, { action: 'memory.propose', payload: correctedPayload }))).status).toBe('rejected');
    expect((await memory.execute(ACTOR, reusingSource(original, { action: 'memory.propose', payload: correctedPayload }))).status).toBe('needs_confirmation');
    expect((await memory.execute(ACTOR, reusingSource(initialApproval, { action: 'memory.propose', payload: correctedPayload }))).status).toBe('needs_confirmation');
  });
  it('同一纠正来源连续引入不同内容时仍归因并抑制最后内容', async () => {
    const { memory, db } = setup();
    const original = command({ action: 'memory.propose', payload: memoryPayload });
    const recorded = await memory.execute(ACTOR, original);
    const contentB = { fieldType: 'diet', text: '纠正内容B' };
    const firstCorrection = responseCommand(db, { action: 'memory.correct', payload: { target: { targetRef: recorded.result!.objectRef!, expectedVersion: 1 }, reason: '第一次纠正', contentSchemaVersion: 1, content: contentB } });
    expect((await memory.execute(ACTOR, firstCorrection)).status).toBe('succeeded');
    const contentC = { fieldType: 'diet', text: '纠正内容C' };
    const secondCorrection = reusingSource(firstCorrection, { action: 'memory.correct', payload: { target: { targetRef: recorded.result!.objectRef!, expectedVersion: 2 }, reason: '第二次纠正', contentSchemaVersion: 1, content: contentC } });
    expect((await memory.execute(ACTOR, secondCorrection)).status).toBe('succeeded');
    await memory.execute(ACTOR, responseCommand(db, { action: 'memory.retract', payload: { target: { targetRef: recorded.result!.objectRef!, expectedVersion: 3 }, reason: '撤回最后内容' } }));
    const payloadC = { ...memoryPayload, content: contentC };
    expect((await memory.execute(ACTOR, reusingSource(secondCorrection, { action: 'memory.propose', payload: payloadC }))).status).toBe('rejected');
    expect((await memory.execute(ACTOR, reusingSource(original, { action: 'memory.propose', payload: payloadC }))).status).toBe('succeeded');
  });
  it('confirmation.modify拒绝改变不会持久化的纠正原因字段', async () => {
    const { memory, confirmation, db } = setup();
    const pending = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: critical }));
    const approved = await confirmation.execute(ACTOR, responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'approve' } }));
    const correctionPayload = { target: { targetRef: approved.result!.objectRef!, expectedVersion: approved.result!.currentVersion! }, reason: '原纠正原因', contentSchemaVersion: 1 as const, content: { fieldType: 'allergy', substance: '修订值' } };
    const correction = await memory.execute(ACTOR, responseCommand(db, { action: 'memory.correct', payload: correctionPayload }));
    const result = await confirmation.execute(ACTOR, responseCommand(db, {
      action: 'confirmation.resolve',
      payload: { confirmationRef: correction.confirmation!.confirmationRef, decision: 'modify', modifiedPayload: { ...correctionPayload, reason: '不应被静默忽略的新原因' } },
    }));
    expect(result.status).toBe('rejected');
    expect(result.error?.code).toBe('CONFIRMATION_FIELD_CHANGE_UNSUPPORTED');
    expect(db.rows('confirmation_requests')[1]?.status).toBe('pending');
  });
  it('confirmation.modify拒绝改变不会重建的健康事件关联', async () => {
    const { event, confirmation, db } = setup();
    const first = await event.execute(ACTOR, command({ action: 'health_event.record', payload: eventPayload }, newId()));
    const second = await event.execute(ACTOR, command({ action: 'health_event.record', payload: { ...eventPayload, details: { text: '第二个关联事件' } } }, newId()));
    const pendingPayload = { ...eventPayload, eventKind: 'measurement' as const, relatedEventRef: first.result!.objectRef!, details: { fieldType: 'blood_pressure', systolic: 120 } };
    const pending = await event.execute(ACTOR, command({ action: 'health_event.record', payload: pendingPayload }, newId()));
    const result = await confirmation.execute(ACTOR, responseCommand(db, {
      action: 'confirmation.resolve',
      payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'modify', modifiedPayload: { ...pendingPayload, relatedEventRef: second.result!.objectRef! } },
    }));
    expect(result.status).toBe('rejected');
    expect(result.error?.code).toBe('CONFIRMATION_FIELD_CHANGE_UNSUPPORTED');
    expect(db.rows('confirmation_requests')[0]?.status).toBe('pending');
  });
  it('confirmation.modify拒绝改变不会持久化的事件纠正原因', async () => {
    const { event, confirmation, db } = setup();
    const pending = await event.execute(ACTOR, command({ action: 'health_event.record', payload: { ...eventPayload, eventKind: 'measurement' } }, newId()));
    const approved = await confirmation.execute(ACTOR, responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'approve' } }));
    const correctionPayload = { target: { targetRef: approved.result!.objectRef!, expectedVersion: approved.result!.currentVersion! }, correctionReason: '原纠正原因', replace: { details: { fieldType: 'blood_pressure', systolic: 118 } } };
    const correction = await event.execute(ACTOR, responseCommand(db, { action: 'health_event.correct', payload: correctionPayload }));
    const result = await confirmation.execute(ACTOR, responseCommand(db, {
      action: 'confirmation.resolve',
      payload: { confirmationRef: correction.confirmation!.confirmationRef, decision: 'modify', modifiedPayload: { ...correctionPayload, correctionReason: '不应静默忽略的新原因' } },
    }));
    expect(result.status).toBe('rejected');
    expect(result.error?.code).toBe('CONFIRMATION_FIELD_CHANGE_UNSUPPORTED');
  });
  it.each(['health_event.retract', 'health_event.correct'] as const)('健康事件%s后禁止旧来源复活旧内容，允许新来源', async (action) => {
    const { event, db } = setup();
    const input = command({ action: 'health_event.record', payload: eventPayload });
    const recorded = await event.execute(ACTOR, input);
    const target = { targetRef: recorded.result!.objectRef!, expectedVersion: 1 };
    const changed = action === 'health_event.retract' ? { action, payload: { target, reason: '撤回' } } : { action, payload: { target, correctionReason: '更正', replace: { details: { text: '更正后的食欲' } } } };
    expect((await event.execute(ACTOR, responseCommand(db, changed))).status).toBe('succeeded');
    expect((await event.execute(ACTOR, reusingSource(input, { action: 'health_event.record', payload: eventPayload }))).status).toBe('rejected');
    expect((await event.execute(ACTOR, responseCommand(db, { action: 'health_event.record', payload: eventPayload }))).status).toBe('succeeded');
    expect(db.rows('memory_suppressions')[0]).toMatchObject({ memoryType: 'health_event:daily_health', memoryId: null });
  });
  it('self_report不能通过主体纠错静默转为替孩子记录', async () => {
    const { event, db } = setup();
    const recorded = await event.execute(ACTOR, command({ action: 'health_event.record', payload: { ...eventPayload, relatedMemberRefs: [IDS.actor], statementKind: 'self_report' } }));
    const correction = await event.execute(ACTOR, responseCommand(db, { action: 'health_event.correct', payload: { target: { targetRef: recorded.result!.objectRef!, expectedVersion: 1 }, correctionReason: '换主体', replace: { relatedMemberRefs: [IDS.child] } } }));
    expect(correction.status).toBe('rejected');
    expect(db.rows('health_events')).toHaveLength(1);
  });
  it('管理员可修正他人self_report内容但不能改变原始陈述主体', async () => {
    const { event, db } = setup();
    const adminId = newId(), conversationId = newId(), messageId = newId(), sourceId = newId();
    db.seed('members', { id: adminId, householdId: IDS.household, memberKind: 'login_capable', role: 'admin', displayName: '虚构管理员', preferredName: '管理员', status: 'active' });
    db.seed('conversations', { id: conversationId, householdId: IDS.household, ownerMemberId: adminId });
    db.seed('messages', { id: messageId, householdId: IDS.household, conversationId, sequenceNo: '1', role: 'user', operatorMemberId: adminId, contentType: 'text', originalText: '管理员纠正记录' });
    db.seed('source_items', { id: sourceId, householdId: IDS.household, sourceKind: 'message', messageId });
    const admin = { ...ACTOR, operatorMemberId: adminId, role: 'admin' as const };
    const asAdmin = (proposal: Omit<ActionProposal, 'proposalKey' | 'actionVersion' | 'sourceRefs'>) => {
      const input = command(proposal, newId());
      return { ...input, conversationId, sourceMessageId: messageId, proposal: { ...input.proposal, sourceRefs: [sourceId] } };
    };
    const recorded = await event.execute(ACTOR, command({ action: 'health_event.record', payload: { ...eventPayload, relatedMemberRefs: [IDS.actor], statementKind: 'self_report' } }, newId()));
    const corrected = await event.execute(admin, asAdmin({ action: 'health_event.correct', payload: { target: { targetRef: recorded.result!.objectRef!, expectedVersion: 1 }, correctionReason: '修正正文', replace: { details: { text: '管理员修正后的本人陈述' } } } }));
    expect(corrected.status).toBe('succeeded');
    expect(db.rows('health_events')[0]).toMatchObject({ recordedByMemberId: IDS.actor, statementKind: 'self_report', eventDataJson: { text: '管理员修正后的本人陈述' } });
    const changedSubject = await event.execute(admin, asAdmin({ action: 'health_event.correct', payload: { target: { targetRef: recorded.result!.objectRef!, expectedVersion: 2 }, correctionReason: '错误换主体', replace: { relatedMemberRefs: [IDS.child] } } }));
    expect(changedSubject.status).toBe('rejected');
    expect(db.rows('health_events')).toHaveLength(1);
  });
  it('纠错使直接和多级间接摘要失效，依赖环不会死循环', async () => {
    const { memory, db } = setup();
    const original = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: memoryPayload }));
    const versionId = db.rows('memories')[0]!.currentVersionId;
    const ids = [newId(), newId(), newId()];
    for (const id of ids) db.seed('summaries', { id, householdId: IDS.household, status: 'active' });
    db.seed('summary_dependencies', { id: newId(), householdId: IDS.household, summaryId: ids[0]!, memoryVersionId: versionId });
    db.seed('summary_dependencies', { id: newId(), householdId: IDS.household, summaryId: ids[1]!, dependencySummaryId: ids[0]! });
    db.seed('summary_dependencies', { id: newId(), householdId: IDS.household, summaryId: ids[2]!, dependencySummaryId: ids[1]! });
    db.seed('summary_dependencies', { id: newId(), householdId: IDS.household, summaryId: ids[0]!, dependencySummaryId: ids[2]! });
    await memory.execute(ACTOR, responseCommand(db, { action: 'memory.correct', payload: { target: { targetRef: original.result!.objectRef!, expectedVersion: 1 }, reason: '更正', contentSchemaVersion: 1, content: { fieldType: 'diet', text: '更正内容' } } }));
    expect(db.rows('summaries').map((row) => row.status)).toEqual(['expired', 'expired', 'expired']);
  });
  it('确认modify提交的新validFrom被持久化', async () => {
    const { memory, confirmation, db } = setup();
    const pending = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: { ...critical, validFrom: time } }));
    const start = '2026-09-18T01:00:00.000Z';
    const approved = await confirmation.execute(ACTOR, responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'modify', modifiedPayload: { ...critical, validFrom: { ...time, start } } } }));
    expect(approved.status).toBe('succeeded');
    const id = db.rows('memories')[0]!.currentVersionId;
    expect(db.rows('memory_versions').find((row) => row.id === id)?.effectiveFrom).toEqual(new Date(start));
  });
  it('不同秒小数精度的合法事件时间范围按毫秒比较', async () => {
    const { event } = setup();
    const occurredAt = { ...time, start: '2026-09-16T01:00:00Z', end: '2026-09-16T01:00:00.500Z', precision: 'range' as const };
    expect((await event.execute(ACTOR, command({ action: 'health_event.record', payload: { ...eventPayload, occurredAt } }))).status).toBe('succeeded');
  });
  it('重复提醒结束时间不同小数精度按毫秒比较', async () => {
    const { reminder } = setup();
    const startAt = { ...time, start: '2026-09-16T01:00:00Z' };
    const endAt = { ...time, start: '2026-09-16T01:00:00.500Z' };
    expect((await reminder.execute(ACTOR, command({ action: 'reminder.propose', payload: { ...reminderPayload, schedule: { kind: 'recurring', rule: { kind: 'daily', startAt, endAt } } } }))).status).toBe('needs_confirmation');
  });
  it('共同事件撤回原子撤回所有个人明细并追加快照', async () => {
    const { event, db } = setup();
    const created = await event.execute(ACTOR, command({ action: 'health_event.composite_record', payload: { commonEvent: { relatedMemberRefs: [IDS.child], eventKind: 'symptom', occurredAt: time, statementKind: 'family_report', detailsSchemaVersion: 1, details: { text: '虚构症状' } }, memberDetails: [{ memberRef: IDS.child, detailSchemaVersion: 1, details: { severity: 'mild' } }] } }));
    const input = responseCommand(db, { action: 'health_event.retract', payload: { target: { targetRef: created.result!.objectRef!, expectedVersion: 1 }, reason: '撤回' } });
    db.failOnCreate('health_event_revisions');
    expect((await event.execute(ACTOR, input)).status).toBe('failed_retryable');
    expect(db.rows('health_event_member_details')[0]?.confirmationStatus).toBe('effective');
    expect((await event.execute(ACTOR, input)).status).toBe('succeeded');
    expect(db.rows('health_event_member_details')[0]).toMatchObject({ confirmationStatus: 'withdrawn', currentRevisionNo: 2 });
    expect(db.rows('health_event_revisions')[1]?.snapshotJson).toMatchObject({ memberDetails: [expect.objectContaining({ confirmationStatus: 'withdrawn', currentRevisionNo: 2 })] });
  });
});
