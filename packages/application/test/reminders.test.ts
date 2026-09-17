import { describe, expect, it } from 'vitest';
import { createConfirmationService, createReminderService } from '../src';
import { ACTOR, fixture, IDS, NOW, newId } from './support/fake-unit-of-work';
import { command, responseCommand, reminderPayload } from './support/commands';

function setup() {
  const db = fixture();
  const dependencies = { unitOfWork: db.run, newId, now: () => new Date(NOW) };
  return { db, reminder: createReminderService(dependencies), confirmation: createConfirmationService(dependencies) };
}
async function activeReminder() {
  const state = setup();
  const pending = await state.reminder.execute(ACTOR, command({ action: 'reminder.propose', payload: reminderPayload }));
  const result = await state.confirmation.execute(ACTOR, responseCommand(state.db, { action: 'confirmation.resolve', payload: { confirmationRef: pending.confirmation!.confirmationRef, decision: 'approve' } }, 'approve-1'));
  return { ...state, objectRef: result.result!.objectRef!, version: result.result!.currentVersion! };
}

describe('ReminderService', () => {
  it('创建永远先待确认，适用成员可为儿童但收件人仍是操作者', async () => {
    const { db, reminder } = setup();
    const input = command({ action: 'reminder.propose', payload: reminderPayload });
    const result = await reminder.execute(ACTOR, input);
    expect(result.status).toBe('needs_confirmation');
    expect(db.rows('reminders')).toEqual([expect.objectContaining({ recipientMemberId: IDS.actor, createdByMemberId: IDS.actor, status: 'pending_confirmation', nextTriggerAt: null })]);
    expect(db.rows('reminder_instances')).toHaveLength(0);
    expect(await reminder.execute(ACTOR, input)).toEqual(result);
    expect(db.rows('reminders')).toHaveLength(1);
    expect(db.rows('confirmation_requests')).toHaveLength(1);
  });

  it('不能替其他登录成员创建推送提醒', async () => {
    const { db, reminder } = setup();
    const result = await reminder.execute(ACTOR, command({ action: 'reminder.propose', payload: { ...reminderPayload, recipientMemberRef: IDS.other } }));
    expect(result.status).toBe('rejected');
    expect(db.rows('reminders')).toHaveLength(0);
  });

  it('确认后允许明确修改，再依次暂停、恢复和取消并保留版本', async () => {
    const { db, reminder, objectRef, version } = await activeReminder();
    expect(db.rows('reminders')[0]?.status).toBe('active');
    const changed = await reminder.execute(ACTOR, command({ action: 'reminder.modify', payload: { target: { targetRef: objectRef, expectedVersion: version }, content: '记录孩子的早餐', reason: '用户明确要求修改提醒内容' } }, 'modify-1'), { explicitUserIntent: { kind: 'reminder.modify', operatorMemberId: IDS.actor, sourceMessageId: IDS.message, targetRef: objectRef } });
    expect(changed.status).toBe('succeeded');
    expect(db.rows('reminders')[0]?.content).toBe('记录孩子的早餐');
    let currentVersion = changed.result!.currentVersion!;
    for (const [action, status] of [['reminder.pause', 'paused'], ['reminder.resume', 'active'], ['reminder.cancel', 'cancelled']] as const) {
      const result = await reminder.execute(ACTOR, command({ action, payload: { target: { targetRef: objectRef, expectedVersion: currentVersion }, reason: '用户明确指令' } }, action));
      expect(result.status).toBe('succeeded');
      expect(db.rows('reminders')[0]?.status).toBe(status);
      currentVersion = result.result!.currentVersion!;
    }
    expect(db.rows('reminder_versions').length).toBeGreaterThanOrEqual(2);
    expect(db.rows('reminders')[0]?.nextTriggerAt).toBeNull();
    const resumeCancelled = await reminder.execute(ACTOR, command({ action: 'reminder.resume', payload: { target: { targetRef: objectRef, expectedVersion: currentVersion } } }, 'resume-cancelled'));
    expect(resumeCancelled.status).toBe('rejected');
  });

  it('模型 reason 不能替代可信的用户修改授权', async () => {
    const { db, reminder, objectRef, version } = await activeReminder();
    const result = await reminder.execute(ACTOR, command({ action: 'reminder.modify', payload: { target: { targetRef: objectRef, expectedVersion: version }, content: '伪造的修改', reason: '用户明确要求修改' } }, 'forged-intent'));
    expect(result.status).toBe('rejected');
    expect(db.rows('reminders')[0]?.content).toBe(reminderPayload.content);
  });

  it('其他成员不能修改、暂停或取消操作者的提醒', async () => {
    const { db, reminder, objectRef, version } = await activeReminder();
    const before = db.rows('reminders');
    for (const action of ['reminder.pause', 'reminder.cancel'] as const) {
      const result = await reminder.execute({ ...ACTOR, operatorMemberId: IDS.other }, command({ action, payload: { target: { targetRef: objectRef, expectedVersion: version } } }, `other-${action}`));
      expect(result.status).toBe('rejected');
    }
    expect(db.rows('reminders')).toEqual(before);
  });

  it('过期版本不能修改提醒且重试失败事务不会产生重复版本', async () => {
    const { db, reminder, objectRef, version } = await activeReminder();
    const stale = await reminder.execute(ACTOR, command({ action: 'reminder.modify', payload: { target: { targetRef: objectRef, expectedVersion: 99 }, content: '不会生效' } }, 'stale'));
    expect(stale.error?.category).toBe('conflict');
    const before = db.rows('reminder_versions').length;
    const input = command({ action: 'reminder.modify', payload: { target: { targetRef: objectRef, expectedVersion: version }, content: '新提醒内容', reason: '用户明确修改' } }, 'modify-retry');
    db.failOnCreate('reminder_versions');
    await reminder.execute(ACTOR, input, { explicitUserIntent: { kind: 'reminder.modify', operatorMemberId: IDS.actor, sourceMessageId: IDS.message, targetRef: objectRef } }).catch(() => undefined);
    expect(db.rows('reminders')[0]?.content).toBe(reminderPayload.content);
    expect((await reminder.execute(ACTOR, input, { explicitUserIntent: { kind: 'reminder.modify', operatorMemberId: IDS.actor, sourceMessageId: IDS.message, targetRef: objectRef } })).status).toBe('succeeded');
    expect(db.rows('reminder_versions')).toHaveLength(before + 1);
  });
});
