import { expect, test } from 'vitest';
import { FamilyAvatarSchema, FamilyRequestSchema, FamilyViewSchema, parseOrThrow } from '../src';

const id = '01994100-0000-7000-8000-000000000101';
const mutation = { expectedVersion: '1', clientActionKey: id };
const action = { type: 'create', kind: 'login_capable', displayName: '林一', username: 'linone' };
const request = { schemaVersion: 1, ...mutation, action };

test('family writes cannot supply identity, grant roles or omit concurrency controls', () => {
  expect(parseOrThrow(FamilyRequestSchema, request)).toEqual(request);
  for (const invalid of [{ ...request, householdId: id }, { ...request, operatorId: id },
    { ...request, action: { ...action, role: 'admin' } }, { ...request, action: { ...action, password: '禁止' } },
    { ...request, expectedVersion: '' }, { ...request, clientActionKey: '' }]) {
    expect(() => parseOrThrow(FamilyRequestSchema, invalid)).toThrow();
  }
  expect(() => parseOrThrow(FamilyAvatarSchema, { memberId: id, ...mutation })).not.toThrow();
  expect(() => parseOrThrow(FamilyAvatarSchema, { memberId: id, expectedVersion: '1' })).toThrow();
});

test('family output includes only public member fields and same-origin avatar paths', () => {
  const member = { id, displayName: '林一', preferredName: '小林', role: 'admin', kind: 'login_capable', username: 'linone',
    birthDate: null, sex: null, status: 'active', avatarUrl: '/api/v1/avatar-assets/' + id + '/content' };
  const view = { schemaVersion: 1, version: 'v1', operatorId: id, members: [member], relationships: [], aliases: [], derived: [] };
  expect(parseOrThrow(FamilyViewSchema, view)).toEqual(view);
  for (const extra of [{ avatarUrl: 'https://other.invalid/photo' }, { passwordHash: 'forbidden' }, { storageKey: 'forbidden' }]) {
    expect(() => parseOrThrow(FamilyViewSchema, { ...view, members: [{ ...member, ...extra }] })).toThrow();
  }
});
