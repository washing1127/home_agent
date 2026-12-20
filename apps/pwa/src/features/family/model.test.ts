import { expect, test } from 'vitest';
import { parseClientValue } from '../../api/client-validation';
import { familyFixture } from './fixture.test-data';
import { FamilyViewSchema } from '@home-health/contracts';
import { ageOn, memberLabel, todayIn } from './model';

test('年龄随家庭所在地跨日更新，缺失生日不填假年龄', () => {
  const day = todayIn('Asia/Shanghai', new Date('2026-02-02T16:00:00Z'));
  expect(day).toBe('2026-02-03');
  expect(ageOn('2015-02-03', day)).toBe(11);
  expect(ageOn('2015-02-04', day)).toBe(10);
  expect(ageOn('2026-02-03', day)).toBe(0);
  expect(ageOn(null, day)).toBeNull();
});

test('重名且生日和助理称呼也相同时仍能区分托管成员', () => {
  const family = familyFixture();
  const a = family.members[2]!, b = family.members[3]!;
  family.members[3] = {...a, id:b.id};
  expect(memberLabel(family,a.id)).not.toBe(memberLabel(family,b.id));
  expect(memberLabel(family,b.id)).toContain(a.displayName);
});

test('家庭快照只允许已知字段和同源头像', () => {
  const family = familyFixture();
  expect(parseClientValue(FamilyViewSchema, family)).toEqual(family);
  expect(()=>parseClientValue(FamilyViewSchema, {...family,extra:'x'})).toThrow();
  family.members[0]!.avatarUrl='https://example.invalid/1.png';
  expect(()=>parseClientValue(FamilyViewSchema, family)).toThrow();
});
