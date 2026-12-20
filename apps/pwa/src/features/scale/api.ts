import { SafeError, StrictObject, UUIDSchema } from '@home-health/contracts';
import { Type, type Static } from '@sinclair/typebox';
import { parseClientValue } from '../../api/client-validation';
import type { ApiClient } from '../../api/http-client';

const requestId = Type.String({pattern:'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'});
const Start = StrictObject({requestId, subjectId:UUIDSchema});
const Cancel = StrictObject({requestId});
const fields = {...Start.properties, remainingMs:Type.Integer({minimum:0,maximum:60_000})};
const Session = Type.Union([
  StrictObject({...fields,status:Type.Literal('completed'),grams:Type.Integer({minimum:1})}),
  StrictObject({...fields,status:Type.Union([
    Type.Literal('waiting'),Type.Literal('connected'),Type.Literal('cancelled'),Type.Literal('expired'),Type.Literal('failed'),
  ]),grams:Type.Null()}),
]);
const Snapshot = StrictObject({
  operatorId:UUIDSchema,
  online:Type.Boolean(),
  members:Type.Array(StrictObject({id:UUIDSchema,name:Type.String({minLength:1,maxLength:256})})),
  session:Type.Union([Session,Type.Null()]),
});

export type ScaleSnapshot = Static<typeof Snapshot>;
export type ScaleSession = Static<typeof Session>;

function invalidResponse(): never {
  throw new SafeError({code:'INVALID_API_RESPONSE',category:'protocol',retryable:false,userMessage:'无法确认称重对象，请刷新后重试。'});
}

export function createScaleApi(client: ApiClient) {
  return {
    async load(signal:AbortSignal) {
      const snapshot = await client.get('/api/v1/scale', Snapshot, signal);
      const ids = new Set(snapshot.members.map(m=>m.id));
      if (ids.size!==snapshot.members.length || !ids.has(snapshot.operatorId) ||
          (snapshot.session && !ids.has(snapshot.session.subjectId))) invalidResponse();
      return snapshot;
    },
    async start(input:Static<typeof Start>, signal:AbortSignal) {
      const result = await client.post('/api/v1/scale/start', parseClientValue(Start,input), Session, signal);
      if (result.requestId!==input.requestId || result.subjectId!==input.subjectId) invalidResponse();
      return result;
    },
    async cancel(id:string, signal:AbortSignal) {
      const result = await client.post('/api/v1/scale/cancel', parseClientValue(Cancel,{requestId:id}), Session, signal);
      if (result.requestId!==id) invalidResponse();
      return result;
    },
  };
}
export type ScaleApi = ReturnType<typeof createScaleApi>;
