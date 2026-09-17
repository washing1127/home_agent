import { describe, expect, it } from 'vitest';
import { createHealthEventService, createMessageIngress } from '../src';
import { ACTOR, fixture, IDS, NOW, newId } from './support/fake-unit-of-work';
import { command, eventPayload } from './support/commands';

describe('可信身份边界', () => {
  it('MessageIngress 根据可信Actor构造命令；客户端姓名不成为身份', async () => {
    const db = fixture();
    const ingress = createMessageIngress({ unitOfWork: db.run, newId, now: () => new Date(NOW) });
    const prepared = await ingress.prepare(ACTOR, { conversationId: IDS.conversation, clientMessageKey: 'fictional-message-1', contentType: 'text', text: '替孩子记录今天食欲正常' });
    expect(prepared.operatorMemberId).toBe(IDS.actor);
    expect(prepared.householdId).toBe(IDS.household);
    // 阶段3只验证命令边界，不实现阶段5消息持久化/排队。
    expect(db.rows('messages')).toHaveLength(1);
  });

  it('unknown请求携带伪造operator字段时拒绝，不覆盖可信Actor', async () => {
    const db = fixture();
    const ingress = createMessageIngress({ unitOfWork: db.run, newId, now: () => new Date(NOW) });
    const body: unknown = { conversationId: IDS.conversation, clientMessageKey: 'forged-message', contentType: 'text', text: '替孩子记录', operatorMemberId: IDS.other, name: '其他成员' };
    await expect(ingress.prepare(ACTOR, body)).rejects.toThrow();
    expect(db.rows('messages')).toHaveLength(1);
  });

  it('业务命令载荷中的伪造操作者也不能覆盖Actor', async () => {
    const db = fixture();
    const service = createHealthEventService({ unitOfWork: db.run, newId, now: () => new Date(NOW) });
    const input = command({ action: 'health_event.record', payload: eventPayload });
    Object.assign(input.proposal.payload, { operatorMemberId: IDS.other });
    const result = await service.execute(ACTOR, input);
    expect(result.status).toBe('rejected');
    expect(db.rows('health_events')).toHaveLength(0);
  });

  it('MessageIngress拒绝其他成员的对话', async () => {
    const db = fixture();
    const ingress = createMessageIngress({ unitOfWork: db.run, newId, now: () => new Date(NOW) });
    await expect(ingress.prepare(ACTOR, { conversationId: IDS.otherConversation, clientMessageKey: 'other-conversation', contentType: 'text', text: '测试' })).rejects.toThrow();
  });
});
