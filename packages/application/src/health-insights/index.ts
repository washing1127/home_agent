import { SafeError } from '../../../contracts/src/errors';

const invalid = (message:string) => new SafeError({ code:'HEALTH_CALCULATION_INVALID', category:'validation', retryable:false, userMessage:'健康数据无法计算。',adminMessage:message });
const finite=(value:number,name:string)=>{if(!Number.isFinite(value)||value<0)throw invalid(`${name} must be a non-negative finite number.`);return value;};
const round=(value:number)=>Math.round((value+Number.EPSILON)*1_000_000)/1_000_000;

export function consumedAmount(input:{recognizedAmount:number;consumedFraction:number;unit:string}){finite(input.recognizedAmount,'recognizedAmount');finite(input.consumedFraction,'consumedFraction');if(input.consumedFraction>1)throw invalid('consumedFraction must not exceed one.');if(!input.unit.trim())throw invalid('unit is required.');return{amount:round(input.recognizedAmount*input.consumedFraction),unit:input.unit,basis:'user_reported_actual_intake' as const};}

type Measurement={name:string;value:number;unit:string;occurredAt:string};
export function compareMeasurements(from:Measurement,to:Measurement){if(from.name!==to.name)throw invalid('measurement name mismatch');if(from.unit!==to.unit)throw invalid('measurement unit mismatch');finite(from.value,'from.value');finite(to.value,'to.value');if(!Number.isFinite(Date.parse(from.occurredAt))||!Number.isFinite(Date.parse(to.occurredAt)))throw invalid('occurredAt is invalid');const delta=round(to.value-from.value);return{from:from.value,to:to.value,delta,unit:from.unit,fromOccurredAt:from.occurredAt,toOccurredAt:to.occurredAt,direction:delta>0?'increased' as const:delta<0?'decreased' as const:'unchanged' as const};}

export function trainingVolume(input:{weightKg:number;sets:number;repetitionsPerSet:number}){finite(input.weightKg,'weightKg');finite(input.sets,'sets');finite(input.repetitionsPerSet,'repetitionsPerSet');if(!Number.isInteger(input.sets)||!Number.isInteger(input.repetitionsPerSet))throw invalid('sets and repetitions must be integers');return round(input.weightKg*input.sets*input.repetitionsPerSet);}

export function selectActualIntake<T extends {eventState:string}>(events:readonly T[]):T[]{return events.filter(event=>event.eventState==='occurred');}
