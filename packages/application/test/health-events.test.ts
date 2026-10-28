import { describe, expect, it } from 'vitest';
import { createHealthEventService } from '../src';
import { ACTOR, fixture, IDS, NOW, newId } from './support/fake-unit-of-work';
import { command, eventPayload, time } from './support/commands';

function setup() {
  const db = fixture();
  return { db, service: createHealthEventService({ unitOfWork: db.run, newId, now: () => new Date(NOW) }) };
}
const composite = {
  commonEvent: { relatedMemberRefs: [IDS.actor, IDS.child], eventKind: 'symptom', occurredAt: time, statementKind: 'family_report', detailsSchemaVersion: 1 as const, details: { text: '两人都腹泻' } },
  memberDetails: [{ memberRef: IDS.child, detailSchemaVersion: 1 as const, details: { severity: 'mild', text: '孩子症状轻' } }],
};

describe('HealthEventService', () => {
  it('明确体重代录直接生效，来源写入失败可重试且重放不会重复或污染另一成员', async () => {
    const { db, service } = setup();
    const payload = { ...eventPayload, eventKind: 'measurement' as const, details: { metric: 'weight', value: 20, unit: 'kg' } };
    const input = command({ action: 'health_event.record', payload });
    db.failOnCreate('health_event_sources');
    expect((await service.execute(ACTOR, input)).status).toBe('failed_retryable');
    expect(db.rows('health_events')).toHaveLength(0);
    const first = await service.execute(ACTOR, input);
    expect(first.status).toBe('succeeded');
    expect(await service.execute(ACTOR, input)).toEqual(first);
    expect(db.rows('health_events')).toEqual([expect.objectContaining({confirmationStatus:'effective',recordedByMemberId:IDS.actor})]);
    expect(db.rows('health_event_members')).toEqual([expect.objectContaining({memberId:IDS.child})]);
    expect(db.rows('health_event_sources')).toHaveLength(1);
    expect(db.rows('confirmation_requests')).toHaveLength(0);
    const foreign = await service.execute(ACTOR, command({action:'health_event.record',payload:{...payload,relatedMemberRefs:[IDS.foreignMember]}},'foreign-measurement'));
    expect(foreign.status).toBe('rejected');
    expect(db.rows('health_events')).toHaveLength(1);
    const selfMismatch = await service.execute(ACTOR, command({action:'health_event.record',payload:{...payload,statementKind:'self_report'}},'wrong-self-measurement'));
    expect(selfMismatch.status).toBe('rejected');
    expect(db.rows('health_events')).toHaveLength(1);
  });

  it('体检报告提取的明确体重保留确认，而日常测量无需确认', async () => {
    const { db, service } = setup();
    const result = await service.execute(ACTOR, command({ action: 'health_event.record', payload: { ...eventPayload, eventKind: 'measurement', statementKind: 'document_extract', details: { metric: 'weight', value: 62, unit: 'kg' } } }));
    expect(result.status).toBe('needs_confirmation');
    expect(db.rows('health_events')[0]?.confirmationStatus).toBe('pending_confirmation');
  });

  it('代儿童记录保留真实操作者，主体与来源独立保存', async () => {
    const { db, service } = setup();
    const result = await service.execute(ACTOR, command({ action: 'health_event.record', payload: eventPayload }));
    expect(result.status).toBe('succeeded');
    expect(db.rows('health_events')).toEqual([expect.objectContaining({ recordedByMemberId: IDS.actor, confirmationStatus: 'effective' })]);
    expect(db.rows('health_event_members')).toEqual([expect.objectContaining({ memberId: IDS.child })]);
    expect(db.rows('health_event_sources')).toEqual([expect.objectContaining({ sourceItemId: IDS.source })]);
  });

  it('创建事件时写入可检索且确定的正文和关键词', async () => {
    const { db, service } = setup();
    await service.execute(ACTOR, command({ action: 'health_event.record', payload: { ...eventPayload, details: { symptom: '头痛', durationHours: 2, note: '昨晚没睡好' } } }));

    expect(db.rows('health_events')[0]).toMatchObject({
      normalizedText: '{"durationHours":2,"note":"昨晚没睡好","symptom":"头痛"}',
      keywords: ['2', '昨晚没睡好', '头痛'],
    });
  });

  it('纠正事件时同步刷新可检索正文和关键词', async () => {
    const { db, service } = setup();
    const original = await service.execute(ACTOR, command({ action: 'health_event.record', payload: eventPayload }));
    await service.execute(ACTOR, command({ action: 'health_event.correct', payload: { target: { targetRef: original.result!.objectRef!, expectedVersion: 1 }, correctionReason: '修正症状', replace: { details: { text: '今天头痛缓解' } } } }, 'correction-search-fields'));

    expect(db.rows('health_events')[0]).toMatchObject({
      normalizedText: '{"text":"今天头痛缓解"}',
      keywords: ['今天头痛缓解'],
    });
  });

  it('更换事件主体生成的替代事件带有可检索正文和关键词', async () => {
    const { db, service } = setup();
    const original = await service.execute(ACTOR, command({ action: 'health_event.record', payload: eventPayload }));
    const correction = await service.execute(ACTOR, command({ action: 'health_event.correct', payload: { target: { targetRef: original.result!.objectRef!, expectedVersion: 1 }, correctionReason: '修正主体', replace: { relatedMemberRefs: [IDS.other], details: { text: '今天咳嗽' } } } }, 'replacement-search-fields'));

    expect(db.rows('health_events').find((event) => event.id === correction.result!.objectRef)).toMatchObject({
      normalizedText: '{"text":"今天咳嗽"}',
      keywords: ['今天咳嗽'],
    });
  });

  it('拒绝其他家庭的事件主体且不留下部分事件', async () => {
    const { db, service } = setup();
    const result = await service.execute(ACTOR, command({ action: 'health_event.record', payload: { ...eventPayload, relatedMemberRefs: [IDS.foreignMember] } }));
    expect(result.status).toBe('rejected');
    expect(db.rows('health_events')).toHaveLength(0);
  });

  it('共同事件原子保存相关成员和各自明细，明细可仅覆盖子集', async () => {
    const { db, service } = setup();
    const result = await service.execute(ACTOR, command({ action: 'health_event.composite_record', payload: composite }));
    expect(result.status).toBe('succeeded');
    const event = db.rows('health_events')[0]!;
    expect(db.rows('health_event_members').map((row) => row.memberId).sort()).toEqual([IDS.actor, IDS.child].sort());
    expect(db.rows('health_event_member_details')).toEqual([expect.objectContaining({ healthEventId: event.id, memberId: IDS.child, detailJson: { severity: 'mild', text: '孩子症状轻' } })]);
  });

  it('个人明细引用不在共同事件中的成员时整组拒绝', async () => {
    const { db, service } = setup();
    const result = await service.execute(ACTOR, command({ action: 'health_event.composite_record', payload: { ...composite, memberDetails: [{ ...composite.memberDetails[0]!, memberRef: IDS.other }] } }));
    expect(result.status).toBe('rejected');
    expect(db.rows('health_events')).toHaveLength(0);
    expect(db.rows('health_event_members')).toHaveLength(0);
  });

  it('第二条个人明细写入失败时回滚，重试只提交一组', async () => {
    const { db, service } = setup();
    const input = command({ action: 'health_event.composite_record', payload: { ...composite, memberDetails: [...composite.memberDetails, { memberRef: IDS.actor, detailSchemaVersion: 1, details: { severity: 'moderate' } }] } });
    db.failOnCreate('health_event_member_details', 2);
    await service.execute(ACTOR, input).catch(() => undefined);
    for (const table of ['health_events', 'health_event_members', 'health_event_member_details', 'health_event_sources'] as const) expect(db.rows(table)).toHaveLength(0);
    expect((await service.execute(ACTOR, input)).status).toBe('succeeded');
    expect(db.rows('health_events')).toHaveLength(1);
    expect(db.rows('health_event_member_details')).toHaveLength(2);
  });

  it('相同幂等键重放返回原对象，同键不同载荷返回冲突', async () => {
    const { db, service } = setup();
    const input = command({ action: 'health_event.record', payload: eventPayload });
    const first = await service.execute(ACTOR, input);
    const replay = await service.execute(ACTOR, input);
    expect(replay).toEqual(first);
    const conflict = await service.execute(ACTOR, command({ action: 'health_event.record', payload: { ...eventPayload, details: { text: '另一条健康事件' } } }));
    expect(conflict.error?.category).toBe('conflict');
    expect(db.rows('health_events')).toHaveLength(1);
  });

  it('过期 expectedVersion 不能覆盖已提交的事件', async () => {
    const { db, service } = setup();
    const original = await service.execute(ACTOR, command({ action: 'health_event.record', payload: eventPayload }));
    const result = await service.execute(ACTOR, command({ action: 'health_event.correct', payload: { target: { targetRef: original.result!.objectRef!, expectedVersion: 99 }, correctionReason: '更正', replace: { details: { text: '错误的覆盖' } } } }, 'correction-1'));
    expect(result.error?.category).toBe('conflict');
    expect(db.rows('health_events')[0]?.eventDataJson).toEqual({ text: '今天食欲正常' });
  });
});


describe('运动检索词不混淆负重和体重', () => {
  it('训练创建和更正使用负重索引，重试不重复创建', async () => {
    const { db, service } = setup();
    const input = command({ action: 'health_event.record', payload: { ...eventPayload, eventKind: 'exercise', details: { exercises: [{ name: '虚构划船', sets: [{ weight: 32, unit: 'kg', reps: 8 }] }] } } });
    const first = await service.execute(ACTOR, input);
    expect(first.status).toBe('succeeded');
    expect(first.result?.eventKind).toBe('exercise');
    expect(await service.execute(ACTOR, input)).toEqual(first);
    expect(db.rows('health_events')).toHaveLength(1);
    expect(db.rows('health_events')[0]!.keywords).toContain('负重');
    expect(db.rows('health_events')[0]!.normalizedText).not.toContain('体重');
    const corrected = await service.execute(ACTOR, command({ action: 'health_event.correct', payload: { target: { targetRef: first.result!.objectRef!, expectedVersion: 1 }, correctionReason: '修正训练负重', replace: { details: { name: '虚构划船', weight: 34, unit: 'kg', reps: 8 } } } }, 'exercise-load-correction'));
    expect(corrected.status).toBe('succeeded');
    expect(corrected.result?.eventKind).toBe('exercise');
    expect(db.rows('health_events')[0]!.keywords).toContain('负重');
    expect(db.rows('health_events')[0]!.normalizedText).not.toContain('体重');
  });

  it.each(['measurement', 'exercise'] as const)('明确身体重量在%s中仍按体重索引', async eventKind => {
    const { db, service } = setup();
    const details = eventKind === 'measurement' ? { metric: 'weight', value: 65, unit: 'kg' } : { body_weight: 65, unit: 'kg' };
    await service.execute(ACTOR, command({ action: 'health_event.record', payload: { ...eventPayload, eventKind, details } }));
    expect(db.rows('health_events')[0]!.keywords).toContain('体重');
    expect(db.rows('health_events')[0]!.keywords).not.toContain('负重');
  });
});
