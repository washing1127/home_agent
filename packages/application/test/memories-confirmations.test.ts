import { describe, expect, it } from 'vitest';
import { createConfirmationService, createMemoryService } from '../src';
import { ACTOR, fixture, IDS, NOW, newId } from './support/fake-unit-of-work';
import { command, responseCommand, memoryPayload } from './support/commands';

function setup() {
  const db = fixture();
  const dependencies = { unitOfWork: db.run, newId, now: () => new Date(NOW) };
  return { db, memory: createMemoryService(dependencies), confirmation: createConfirmationService(dependencies) };
}
const critical = { ...memoryPayload, content: { fieldType: 'allergy', substance: '花生' } };

describe('MemoryService 与 ConfirmationService', () => {
  it('通用测量记忆无法区分报告与自报时，即使明确体重且标为ordinary仍确认',async()=>{
    const {db,memory}=setup();
    const result=await memory.execute(ACTOR,command({action:'memory.propose',payload:{...memoryPayload,content:{fieldType:'weight',value:62,unit:'kg'},sensitivity:'ordinary'}}));
    expect(result.status).toBe('needs_confirmation');
    expect(db.rows('memory_versions')[0]?.confirmationStatus).toBe('pending_confirmation');
  });
  it('普通事实立即生效并保存来源，关键事实即使被模型标普通也只成为候选', async () => {
    const { db, memory } = setup();
    expect((await memory.execute(ACTOR, command({ action: 'memory.propose', payload: memoryPayload }))).status).toBe('succeeded');
    const pending = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: critical }, 'critical-1'));
    expect(pending.status).toBe('needs_confirmation');
    expect(db.rows('memory_versions').map((version) => version.confirmationStatus)).toEqual(['effective', 'pending_confirmation']);
    expect(db.rows('memory_version_sources')).toHaveLength(2);
    expect(db.rows('confirmation_requests')).toEqual([expect.objectContaining({ operatorMemberId: IDS.actor, status: 'pending' })]);
  });

  it('确认原子生成有效版本，重复确认不重复写入，相反决定冲突', async () => {
    const { db, memory, confirmation } = setup();
    const pending = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: critical }));
    const confirmationRef = pending.confirmation!.confirmationRef;
    const approved = await confirmation.execute(ACTOR, responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef, decision: 'approve' } }, 'approve-1'));
    expect(approved.status).toBe('succeeded');
    const versionCount = db.rows('memory_versions').length;
    const repeat = await confirmation.execute(ACTOR, responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef, decision: 'approve' } }, 'approve-2'));
    expect(repeat.result?.objectRef).toBe(approved.result?.objectRef);
    expect(db.rows('memory_versions')).toHaveLength(versionCount);
    expect(db.rows('memories')).toEqual([expect.objectContaining({ status: 'active' })]);
    expect(db.rows('confirmation_requests')[0]?.status).toBe('confirmed');
    const conflict = await confirmation.execute(ACTOR, responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef, decision: 'reject' } }, 'reject-1'));
    expect(conflict.error?.category).toBe('conflict');
  });

  it('modify 用修正后的关键内容生效，保留候选原文', async () => {
    const { db, memory, confirmation } = setup();
    const pending = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: critical }));
    const result = await confirmation.execute(ACTOR, responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'modify', modifiedPayload: { ...critical, content: { fieldType: 'allergy', substance: '核桃' } } } }, 'modify-1'));
    expect(result.status).toBe('succeeded');
    const current = db.rows('memories')[0]!;
    expect(db.rows('memory_versions').find((row) => row.id === current.currentVersionId)).toMatchObject({ contentJson: { fieldType: 'allergy', substance: '核桃' }, confirmationStatus: 'effective' });
    expect(db.rows('memory_versions').some((row) => JSON.stringify(row.contentJson).includes('花生'))).toBe(true);
    expect(db.rows('confirmation_requests')[0]?.status).toBe('modified');
  });

  it('reject 不产生正式事实，重复拒绝不会复活候选', async () => {
    const { db, memory, confirmation } = setup();
    const pending = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: critical }));
    for (const key of ['reject-1', 'reject-2']) {
      await confirmation.execute(ACTOR, responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'reject' } }, key));
    }
    expect(db.rows('memories')[0]?.status).toBe('rejected');
    expect(db.rows('memory_versions').filter((row) => row.confirmationStatus === 'effective')).toHaveLength(0);
    expect(db.rows('confirmation_requests')[0]?.status).toBe('rejected');
  });

  it('另一成员不能确认当前操作者的候选', async () => {
    const { db, memory, confirmation } = setup();
    const pending = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: critical }));
    const result = await confirmation.execute({ ...ACTOR, operatorMemberId: IDS.other }, { ...responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'approve' } }, 'other-approve'), conversationId: IDS.otherConversation });
    expect(result.status).toBe('rejected');
    expect(db.rows('confirmation_requests')[0]?.status).toBe('pending');
    expect(db.rows('memories')[0]?.status).toBe('pending');
  });

  it('确认版本写入失败时候选仍待确认，重试可成功且原始消息不丢失', async () => {
    const { db, memory, confirmation } = setup();
    const pending = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: critical }));
    const resolve = responseCommand(db, { action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'approve' } }, 'approve-1');
    db.failOnCreate('memory_versions');
    await confirmation.execute(ACTOR, resolve).catch(() => undefined);
    expect(db.rows('confirmation_requests')[0]?.status).toBe('pending');
    expect(db.rows('memories')[0]?.status).toBe('pending');
    expect(db.rows('messages')[0]?.originalText).toBe('虚构健康记录');
    expect((await confirmation.execute(ACTOR, resolve)).status).toBe('succeeded');
  });

  it('修订保留旧版本，撤回抑制同来源重提取且不误伤其他成员', async () => {
    const { db, memory } = setup();
    const original = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: memoryPayload }));
    const objectRef = original.result!.objectRef!;
    const changed = await memory.execute(ACTOR, command({ action: 'memory.correct', payload: { target: { targetRef: objectRef, expectedVersion: 1 }, reason: '摄入量说错了', contentSchemaVersion: 1, content: { fieldType: 'diet', text: '午餐吃了一碗米饭' } } }, 'correct-1'));
    expect(changed.status).toBe('succeeded');
    expect(db.rows('memory_versions')).toHaveLength(2);
    const withdrawn = await memory.execute(ACTOR, command({ action: 'memory.retract', payload: { target: { targetRef: objectRef, expectedVersion: 2 }, reason: '不要记这顿饭' } }, 'retract-1'));
    expect(withdrawn.status).toBe('succeeded');
    expect(db.rows('memories')[0]?.status).toBe('withdrawn');
    expect(db.rows('memory_suppressions')).toEqual(expect.arrayContaining([expect.objectContaining({ memberId: IDS.child, sourceFingerprint: expect.any(String) })]));
    const reextract = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: memoryPayload }, 'reextract-1'));
    expect(reextract.status).toBe('rejected');
    const otherMember = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: { ...memoryPayload, relatedMemberRefs: [IDS.other] } }, 'other-member-1'));
    expect(otherMember.status).toBe('succeeded');
    expect(db.rows('messages').find((row) => row.id === IDS.message)?.originalText).toBe('虚构健康记录');
  });

  it('修订事务失败不能切换当前版本或丢失旧内容', async () => {
    const { db, memory } = setup();
    const original = await memory.execute(ACTOR, command({ action: 'memory.propose', payload: memoryPayload }));
    const before = db.rows('memories')[0]!;
    db.failOnCreate('memory_version_sources');
    await memory.execute(ACTOR, command({ action: 'memory.correct', payload: { target: { targetRef: original.result!.objectRef!, expectedVersion: 1 }, reason: '更正', contentSchemaVersion: 1, content: { fieldType: 'diet', text: '修订值' } } }, 'correct-1')).catch(() => undefined);
    expect(db.rows('memories')[0]?.currentVersionId).toBe(before.currentVersionId);
    expect(db.rows('memory_versions')).toHaveLength(1);
  });

  it('家庭公共知识拒绝仅凭模型声称的共享意图', async () => {
    const { db, memory } = setup();
    const result = await memory.execute(ACTOR, command({ action: 'family_knowledge.propose', payload: { contentSchemaVersion: 1, content: { text: '全家改为清淡饮食' }, explicitSharingEvidenceRef: IDS.source } }));
    expect(result.status).toBe('rejected');
    expect(db.rows('family_knowledge')).toHaveLength(0);
  });

  it('家庭公共知识仅在当前用户消息明确共享时写入并可追溯', async () => {
    const { db, memory } = setup();
    const sharingMessage = '01994100-0000-7000-8000-000000000021';
    const sharingSource = '01994100-0000-7000-8000-000000000022';
    db.seed('messages', { id: sharingMessage, householdId: IDS.household, conversationId: IDS.conversation, sequenceNo: '2', role: 'user', operatorMemberId: IDS.actor, contentType: 'text', originalText: '请记录到家庭：全家晚饭少放盐' });
    db.seed('source_items', { id: sharingSource, householdId: IDS.household, sourceKind: 'message', messageId: sharingMessage });
    const input = command({ action: 'family_knowledge.propose', payload: { contentSchemaVersion: 1, content: { text: '全家晚饭少放盐' }, explicitSharingEvidenceRef: sharingSource } });
    input.sourceMessageId = sharingMessage;
    input.proposal.sourceRefs = [sharingSource];
    const result = await memory.execute(ACTOR, input);
    expect(result.status).toBe('succeeded');
    expect(db.rows('family_knowledge_versions')[0]).toMatchObject({ sharingIntent: 'explicit_user_request', recordedByMemberId: IDS.actor, confirmationStatus: 'effective' });
    expect(db.rows('family_knowledge_version_sources')[0]?.sourceItemId).toBe(sharingSource);
  });
});
