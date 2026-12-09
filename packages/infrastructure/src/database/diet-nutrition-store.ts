import {sql,type Transaction} from 'kysely';
import {Type} from '@sinclair/typebox';
import {JsonValueRef,StrictObject,UUIDSchema,parseOrThrow} from '../../../contracts/src/common';
import {NutritionContextSchema,NutritionEstimateSchema,NutritionEstimatesSchema,type NutritionEstimate} from '../../../contracts/src/nutrition';
import {SafeError} from '../../../contracts/src/errors';
import {fingerprint} from '../../../application/src/ports/context';
import {buildNutritionSummary,NUTRIENT_KEYS} from '../../../application/src/nutrition/summary';
import type {DailyDietContext} from '../../../application/src/health-insights/daily-diet-context';
import type {DietNutritionArchive,TrustedRunContext} from '../../../application/src/agent/types';
import type {DatabaseSchema} from './schema';

const ArchiveSchema=StrictObject({providerEstimates:NutritionEstimatesSchema,modelEstimates:NutritionEstimatesSchema});
const InputSchema=StrictObject({details:JsonValueRef,intakeStatus:Type.Literal('reported')});
const StoredSchema=StrictObject({event_ref:Type.String({pattern:'^diet-[0-9a-f]{24}$'}),member_id:UUIDSchema,schema_version:Type.Literal(1),input_hash:Type.String({pattern:'^[0-9a-f]{64}$'}),input_json:InputSchema,estimate_json:NutritionEstimateSchema,source:Type.Union([Type.Literal('provider'),Type.Literal('model')])});
const fail=():never=>{throw new SafeError({code:'NUTRITION_ARCHIVE_SCOPE_INVALID',category:'validation',retryable:false,userMessage:'营养存档范围无效。'});};
type Binding={memberId:string;input:{details:DailyDietContext['groups'][number]['items'][number]['details'];intakeStatus:'reported'};inputHash:string};
function bindings(run:TrustedRunContext,raw:DailyDietContext,persisted:DailyDietContext|undefined):Map<string,Binding>{
 const context=parseOrThrow(NutritionContextSchema,raw);
 const signature=(value:DailyDietContext)=>fingerprint({...value,groups:value.groups.map(group=>({...group,items:group.items.map(item=>({eventRef:item.eventRef,details:item.details,intakeStatus:item.intakeStatus}))}))});
 if(!persisted||signature(context)!==signature(parseOrThrow(NutritionContextSchema,persisted)))fail();
 // Reuse the same scope/reference validation as arithmetic aggregation.
 buildNutritionSummary(context,[],[]);
 const result=new Map<string,Binding>();
 for(const group of context.groups){
  const memberId=run.memberRefs.get(group.memberRef);if(!memberId)fail();parseOrThrow(UUIDSchema,memberId);
  for(const item of group.items){
   if(item.intakeStatus!=='reported')continue;
   if(!/^diet-[0-9a-f]{24}$/u.test(item.eventRef))fail();
   const input={details:item.details,intakeStatus:'reported' as const},inputHash=fingerprint({memberId,input});
   const previous=result.get(item.eventRef);if(previous&&previous.inputHash!==inputHash)fail();
   result.set(item.eventRef,{memberId:memberId!,input,inputHash});
  }
 }
 return result;
}
async function read(tx:Transaction<DatabaseSchema>,run:TrustedRunContext,scope:Map<string,Binding>):Promise<DietNutritionArchive>{
 const result:DietNutritionArchive={providerEstimates:[],modelEstimates:[]};if(!scope.size)return result;
 const rows=await sql<Record<string,unknown>>`SELECT event_ref,member_id,schema_version,input_hash,input_json,estimate_json,source FROM diet_nutrition_snapshots WHERE household_id=${run.householdId} AND event_ref=ANY(${sql.val([...scope.keys()])}::text[]) ORDER BY event_ref`.execute(tx);
 for(const raw of rows.rows){
  const row=parseOrThrow(StoredSchema,raw),binding=scope.get(row.event_ref)!;
  if(row.member_id!==binding.memberId||row.input_hash!==binding.inputHash||fingerprint({memberId:row.member_id,input:row.input_json})!==binding.inputHash||row.estimate_json.eventRef!==row.event_ref)fail();
  result[row.source==='provider'?'providerEstimates':'modelEstimates'].push(row.estimate_json);
 }
 return result;
}
export async function loadDietNutrition(tx:Transaction<DatabaseSchema>,run:TrustedRunContext,context:DailyDietContext,persisted:DailyDietContext|undefined):Promise<DietNutritionArchive>{
 return read(tx,run,bindings(run,context,persisted));
}
export async function saveDietNutrition(tx:Transaction<DatabaseSchema>,run:TrustedRunContext,context:DailyDietContext,raw:DietNutritionArchive,persisted:DailyDietContext|undefined):Promise<DietNutritionArchive>{
 const scope=bindings(run,context,persisted),values=parseOrThrow(ArchiveSchema,raw);
 const summary=buildNutritionSummary(context,values.modelEstimates,values.providerEstimates);if(!summary.modelEstimatesAccepted)fail();
 const candidates=new Map<string,{estimate:NutritionEstimate;source:'provider'|'model'}>();
 for(const estimate of values.modelEstimates)candidates.set(estimate.eventRef,{estimate,source:'model'});
 for(const estimate of values.providerEstimates)candidates.set(estimate.eventRef,{estimate,source:'provider'});
 // Lock ordering is deterministic across concurrently processed conversations.
 for(const [eventRef,{estimate,source}] of [...candidates].sort(([a],[b])=>a.localeCompare(b))){
  const binding=scope.get(eventRef);if(!binding||NUTRIENT_KEYS.every(key=>estimate[key]===null))continue;
  await sql`INSERT INTO diet_nutrition_snapshots(household_id,event_ref,member_id,input_hash,input_json,estimate_json,source,source_run_id)
   VALUES(${run.householdId},${eventRef},${binding.memberId},${binding.inputHash},${sql.val(JSON.stringify(binding.input))}::jsonb,${sql.val(JSON.stringify(estimate))}::jsonb,${source},${run.runId})
   ON CONFLICT(household_id,event_ref) DO NOTHING`.execute(tx);
 }
 // Return the committed winner, never the caller's losing estimate.
 return read(tx,run,scope);
}
