import pg from 'pg';
import { MEMBER_EVENT_CHANNEL } from './event-store';
export interface MemberEventWakeups { subscribe(listener:()=>void):()=>void; close():Promise<void> }
export function createMemberEventWakeups(connectionString:string):MemberEventWakeups {
  const listeners=new Set<()=>void>(),client=new pg.Client({connectionString});let startPromise:Promise<void>|undefined,closed=false;
  client.on('error',()=>undefined);
  const start=()=>startPromise??=(async()=>{await client.connect();client.on('notification',message=>{if(message.channel===MEMBER_EVENT_CHANNEL)for(const listener of [...listeners])listener();});await client.query(`LISTEN ${MEMBER_EVENT_CHANNEL}`);})().catch(error=>{startPromise=undefined;throw error;});
  return {subscribe(listener){if(closed)throw new Error('Member event wakeups closed');listeners.add(listener);void start().catch(()=>undefined);return()=>listeners.delete(listener);},async close(){closed=true;listeners.clear();if(startPromise)await startPromise.catch(()=>undefined);await client.end().catch(()=>undefined);}};
}
