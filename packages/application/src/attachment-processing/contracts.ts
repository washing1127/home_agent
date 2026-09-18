import { Type, type Static } from '@sinclair/typebox';
import { StrictObject, UUIDSchema } from '@home-health/contracts';
export const AttachmentPrepareTaskPayloadSchema=StrictObject({attachmentId:UUIDSchema,processingVersion:Type.Integer({minimum:1})});
export const AttachmentPartTaskPayloadSchema=StrictObject({attachmentId:UUIDSchema,processingVersion:Type.Integer({minimum:1}),planVersion:Type.Integer({minimum:1}),fingerprint:Type.String({pattern:'^[0-9a-f]{64}$'}),kind:Type.Union([Type.Literal('audio'),Type.Literal('image'),Type.Literal('pdf')]),partNo:Type.Integer({minimum:1}),partCount:Type.Integer({minimum:1})});
export const AttachmentProviderRequestSchema=StrictObject({attachmentId:UUIDSchema,processingVersion:Type.Integer({minimum:1}),partNo:Type.Integer({minimum:1}),partCount:Type.Integer({minimum:1}),inputDerivativeId:Type.Optional(UUIDSchema)});
export const AttachmentProviderResultSchema=StrictObject({inputSha256:Type.String({pattern:'^[0-9a-f]{64}$'}),text:Type.String({maxLength:64_000}),warnings:Type.Array(Type.String({maxLength:256}),{maxItems:32}),confidence:Type.Optional(Type.Number({minimum:0,maximum:1})),startedAtMs:Type.Optional(Type.Integer({minimum:0})),endedAtMs:Type.Optional(Type.Integer({minimum:0})),region:Type.Optional(StrictObject({x:Type.Number({minimum:0}),y:Type.Number({minimum:0}),width:Type.Number({exclusiveMinimum:0}),height:Type.Number({exclusiveMinimum:0})})),pageNo:Type.Optional(Type.Integer({minimum:1}))});
export type AttachmentPartTaskPayload=Static<typeof AttachmentPartTaskPayloadSchema>;
export type AttachmentProviderRequest=Static<typeof AttachmentProviderRequestSchema>;
export type AttachmentProviderResult=Static<typeof AttachmentProviderResultSchema>;
