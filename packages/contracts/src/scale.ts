import { Type, type Static } from '@sinclair/typebox';
import { StrictObject, UUIDSchema } from './common';

const requestId = Type.String({pattern:'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'});
const identity = {requestId,subjectId:UUIDSchema};
export const ScaleStart = StrictObject({...identity,deadlineMs:Type.Optional(Type.Integer({minimum:1,maximum:8640000000000000}))});
export const ScaleCancel = StrictObject({requestId});
const fields = {...identity, remainingMs:Type.Integer({minimum:0,maximum:60_000})};
export const ScaleSessionSchema = Type.Union([
  StrictObject({...fields,status:Type.Literal('completed'),grams:Type.Integer({minimum:5000,maximum:180000})}),
  StrictObject({...fields,status:Type.Union([
    Type.Literal('waiting'),Type.Literal('connected'),Type.Literal('cancelled'),Type.Literal('expired'),Type.Literal('failed'),
  ]),grams:Type.Null()}),
]);
export const ScaleSnapshotSchema = StrictObject({
  operatorId:UUIDSchema,
  online:Type.Boolean(),
  members:Type.Array(StrictObject({id:UUIDSchema,name:Type.String({minLength:1,maxLength:256})})),
  session:Type.Union([ScaleSessionSchema,Type.Null()]),
});

export type ScaleSnapshot = Static<typeof ScaleSnapshotSchema>;
export type ScaleSession = Static<typeof ScaleSessionSchema>;

export const ScalePoll = StrictObject({});
export const ScaleReport = Type.Union([
  StrictObject({requestId, status:Type.Literal('connected')}),
  StrictObject({requestId, status:Type.Literal('completed'), grams:Type.Integer({minimum:5000,maximum:180000})}),
]);
export type ScaleReportInput = Static<typeof ScaleReport>;
