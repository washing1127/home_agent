import { describe, expect, it } from 'vitest';
import { createMemberService } from '../src';
import { ACTOR, fixture, IDS, NOW, newId } from './support/fake-unit-of-work';

const managed = { displayName: '测试儿童', preferredName: '小测试', memberKind: 'managed', role: 'member' };

describe('MemberService', () => {
  it('管理员创建受管理成员，不同时创建登录凭证', async () => {
    const db = fixture();
    db.seed('members', { id: '01994100-0000-7000-8000-000000000031', householdId: IDS.household, memberKind: 'login_capable', role: 'admin', displayName: '测试管理员', preferredName: '管理员', status: 'active' });
    const service = createMemberService({ unitOfWork: db.run, newId, now: () => new Date(NOW) });
    const created = await service.create({ ...ACTOR, operatorMemberId: '01994100-0000-7000-8000-000000000031', role: 'admin' }, managed);
    expect(created).toMatchObject({ householdId: IDS.household, memberKind: 'managed', role: 'member', status: 'active', displayName: '测试儿童' });
    expect(db.rows('device_sessions')).toHaveLength(0);
    expect(db.rows('invitations')).toHaveLength(0);
    expect(db.rows('audit_events')).toEqual(expect.arrayContaining([expect.objectContaining({ operatorMemberId: '01994100-0000-7000-8000-000000000031', targetId: created.id })]));
  });

  it('普通成员不能自行创建另一个成员', async () => {
    const db = fixture();
    const service = createMemberService({ unitOfWork: db.run, newId, now: () => new Date(NOW) });
    const count = db.rows('members').length;
    await expect(service.create(ACTOR, managed)).rejects.toThrow();
    expect(db.rows('members')).toHaveLength(count);
  });

  it('停用操作者不能执行成员管理', async () => {
    const db = fixture();
    await db.run(async (repos) => { await repos.members.update(IDS.household, IDS.actor, { status: 'inactive' }); });
    const service = createMemberService({ unitOfWork: db.run, newId, now: () => new Date(NOW) });
    await expect(service.create({ ...ACTOR, role: 'admin' }, managed)).rejects.toThrow();
    expect(db.rows('members')).toHaveLength(4);
  });
});
