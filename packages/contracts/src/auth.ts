import { Type, type Static } from '@sinclair/typebox';
import { API_SCHEMA_VERSION, StrictObject } from './common';
export const RedeemInvitationRequestSchema=StrictObject({schemaVersion:Type.Literal(API_SCHEMA_VERSION),deviceLabel:Type.Optional(Type.String({minLength:1,maxLength:100}))});
export const InvitationPreviewSchema=StrictObject({householdName:Type.Optional(Type.String({maxLength:256})),memberName:Type.Optional(Type.String({maxLength:256})),valid:Type.Boolean()});
export const SessionViewSchema=StrictObject({memberName:Type.String({maxLength:256}),deviceName:Type.String({maxLength:256}),timezone:Type.String({maxLength:64}),features:Type.Array(Type.String({maxLength:64}),{maxItems:32}),csrfToken:Type.String({minLength:32,maxLength:128})});
export const LoginRequestSchema=StrictObject({schemaVersion:Type.Literal(API_SCHEMA_VERSION),username:Type.String({minLength:1,maxLength:64}),password:Type.Optional(Type.String({minLength:1,maxLength:128})),deviceLabel:Type.Optional(Type.String({minLength:1,maxLength:100}))});
export type RedeemInvitationRequest=Static<typeof RedeemInvitationRequestSchema>;
export type SessionView=Static<typeof SessionViewSchema>;
