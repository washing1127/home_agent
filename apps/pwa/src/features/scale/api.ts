import {
  SafeError, ScaleStart as Start, ScaleCancel as Cancel, ScaleSessionSchema as Session,
  ScaleSnapshotSchema as Snapshot,
} from '@home-health/contracts';
import type { Static } from '@sinclair/typebox';
export type { ScaleSnapshot, ScaleSession } from '@home-health/contracts';
import { parseClientValue } from '../../api/client-validation';
import type { ApiClient } from '../../api/http-client';

function invalidResponse(): never {
  throw new SafeError({code:'INVALID_API_RESPONSE',category:'protocol',retryable:false,userMessage:'无法确认称重对象，请刷新后重试。'});
}

export function createScaleApi(client: ApiClient) {
  return {
    async load(signal:AbortSignal) {
      const { data:snapshot, serverTime } = await client.getWithServerTime('/api/v1/scale', Snapshot, signal);
      const serverOffsetMs = Date.parse(serverTime) - Date.now();
      const ids = new Set(snapshot.members.map(m=>m.id));
      if (ids.size!==snapshot.members.length || !ids.has(snapshot.operatorId) ||
          (snapshot.session && !ids.has(snapshot.session.subjectId))) invalidResponse();
      return {...snapshot,serverOffsetMs};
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
