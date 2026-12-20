import { Type, type TSchema, type Static } from '@sinclair/typebox';
import { SafeIdentifierSchema, StrictObject, UUIDSchema as id } from './common';

const nullable = <T extends TSchema>(value: T) =>
  Type.Union([value, Type.Null()]);
const name = Type.String({ minLength: 1, maxLength: 256 });
const username = Type.String({ minLength: 1, maxLength: 64 });
const kind = Type.Union([Type.Literal('managed'), Type.Literal('login_capable')]);
const status = Type.Union([Type.Literal('active'), Type.Literal('inactive')]);
const sex = nullable(Type.Union([Type.Literal('male'), Type.Literal('female')]));
const birthDate = nullable(Type.String({ pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' }));
const relation = StrictObject({ subjectId: id, relativeId: id, kind: Type.Union([Type.Literal('parent'), Type.Literal('spouse')]) });
const alias = { speakerId: id, targetId: id, alias: Type.String({ minLength: 1, maxLength: 24 }) };
const version = Type.String({ minLength: 1, maxLength: 128 });
const mutation = { expectedVersion: version, clientActionKey: SafeIdentifierSchema };
export const FamilyAvatarSchema = StrictObject({ ...mutation, memberId: id });
export const FamilyRequestSchema = StrictObject({
  schemaVersion: Type.Literal(1), ...mutation,
  action: Type.Union([
    StrictObject({ type: Type.Literal('create'), displayName: name, kind, username: Type.Optional(username) }),
    StrictObject({ type: Type.Literal('profile'), memberId: id, displayName: name, preferredName: nullable(name), sex, birthDate, username: Type.Optional(username) }),
    StrictObject({ type: Type.Literal('enable_login'), memberId: id, username }),
    StrictObject({ type: Type.Literal('status'), memberId: id, status }),
    StrictObject({ type: Type.Literal('replace_relation'), previous: relation, relation }),
    StrictObject({ type: Type.Literal('add_relation'), relation }),
    StrictObject({ type: Type.Literal('remove_relation'), relation }),
    StrictObject({ type: Type.Literal('add_alias'), ...alias }),
    StrictObject({ type: Type.Literal('remove_alias'), ...alias }),
  ]),
});
export const FamilyViewSchema = StrictObject({
  schemaVersion: Type.Literal(1), version, operatorId: id,
  members: Type.Array(StrictObject({
    id, displayName: name, preferredName: name, sex, birthDate, kind, status,
    role: Type.Union([Type.Literal('admin'), Type.Literal('member')]),
    username: nullable(username), avatarUrl: nullable(Type.String({ pattern: '^/api/v1/avatar-assets/[0-9a-f-]{36}/content$' })),
  })),
  relationships: Type.Array(relation), aliases: Type.Array(StrictObject(alias)),
  derived: Type.Array(StrictObject({ subjectId: id, relativeId: id, label: name })),
});
export type FamilyRequest = Static<typeof FamilyRequestSchema>;
export type FamilyAvatar = Static<typeof FamilyAvatarSchema>;
export type FamilyView = Static<typeof FamilyViewSchema>;
