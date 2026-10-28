import type { JsonValue } from '../../../contracts/src/common';

const labels:Record<string,string>={strength_training:'力量训练',resistance_training:'抗阻训练',cardio:'有氧训练',legs:'腿部',upper_body:'上肢',lower_body:'下肢',full_body:'全身',kg:'公斤',g:'克',lb:'磅',lbs:'磅',minutes:'分钟',seconds:'秒',bodyweight:'自重',name:'动作',exercise:'动作',exerciseName:'动作',type:'类型',exerciseType:'训练类型',category:'类型',muscleGroup:'部位',bodyPart:'部位',target:'部位',sets:'组次',reps:'次数',repetitions:'次数',weight:'负重',load:'负重',weightKg:'负重（公斤）',loadKg:'负重（公斤）',loadType:'负重方式',body_weight:'体重',bodyWeight:'体重',unit:'单位',weightUnit:'负重单位',duration:'时长',durationMinutes:'分钟',distance:'距离',tempo:'节奏',equipment:'器械',notes:'备注',note:'备注',description:'说明',rest:'休息',restSeconds:'休息（秒）',rpe:'RPE',rir:'RIR'};
const clean=(text:string)=>text.replace(/\b(?:receipt|object|confirmation|member|evidence)-[a-z0-9-]+\b/giu,'').replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/giu,'').replace(/[\r\n]+/g,' ').trim();
const scalar=(value:JsonValue|undefined):value is string|number=>typeof value==='string'||typeof value==='number';
/** Exercise context gives weight its load meaning. Unknown fields remain labelled;
 * absent units are never silently inferred, including for older model shapes. */
export function summarizeExercise(details:JsonValue):string{
 const render=(value:JsonValue,depth:number,inheritedUnit?:string):string=>{
  if(depth>8)return '（更多明细见原记录）';
  if(value===null)return '';
  if(typeof value==='string')return clean(labels[value]??value);
  if(typeof value==='number')return String(value);
  if(typeof value==='boolean')return value?'是':'否';
  if(Array.isArray(value))return value.map(item=>render(item,depth+1,inheritedUnit)).filter(Boolean).join('、');
  const used=new Set<string>(),parts:string[]=[];
  const take=(keys:string[])=>keys.find(key=>scalar(value[key]));
  const nameKey=take(['name','exerciseName','exercise']);
  if(nameKey){parts.push(render(value[nameKey]!,depth+1));used.add(nameKey);}
  const unitKey=take(['weightUnit','unit']),unit=unitKey?render(value[unitKey]!,depth+1):inheritedUnit;
  const quantity=(item:JsonValue|undefined):item is {[key:string]:JsonValue}=>!!item&&typeof item==='object'&&!Array.isArray(item)&&scalar(item.value);
  const loadKey=['weight','load','weightKg','loadKg'].find(key=>scalar(value[key])||quantity(value[key])),repsKey=take(['reps','repetitions','repsPerSet']);
  const counts:string[]=[];
  let loadExtra:JsonValue|undefined;
  if(loadKey){
   const load=value[loadKey]!,loadObject=quantity(load)?load:undefined;
   const loadUnit=loadObject&&scalar(loadObject.unit)?render(loadObject.unit,depth+1):['weightKg','loadKg'].includes(loadKey)?'公斤':unit;
   counts.push(`${render(loadObject?loadObject.value!:load,depth+1)}${loadUnit??'（单位未说明）'}`);used.add(loadKey);
   if(unitKey&&(!loadObject||loadObject.unit===undefined||loadObject.unit===value[unitKey]))used.add(unitKey);
   if(loadObject)loadExtra=Object.fromEntries(Object.entries(loadObject).filter(([key])=>key!=='value'&&!(key==='unit'&&scalar(loadObject.unit))));
  }
  if(repsKey){counts.push(`${render(value[repsKey]!,depth+1)}次`);used.add(repsKey);if(unitKey&&['次','reps','repetitions'].includes(String(value[unitKey])))used.add(unitKey);}
  if(scalar(value.sets)){counts.push(`${render(value.sets,depth+1)}组`);used.add('sets');}
  if(counts.length)parts.push(counts.join(' × '));
  if(loadExtra){const extra=render(loadExtra,depth+1);if(extra)parts.push(`负重补充：${extra}`);}
  for(const key of ['reps','setReps'])if(Array.isArray(value[key])){parts.push(`次数：${value[key].map(item=>scalar(item)?`${render(item,depth+1)}次`:render(item,depth+1)).join('、')}`);used.add(key);}
  if(Array.isArray(value.sets)){parts.push(render(value.sets,depth+1,unit));used.add('sets');if(unitKey)used.add(unitKey);}
  for(const[key,item]of Object.entries(value)){
   if(used.has(key)||/(?:Ref|Refs|Id|Ids|schemaVersion|status)$/u.test(key))continue;
   if(['exercises','items','movements'].includes(key)&&Array.isArray(item)){const items=item.map(entry=>render(entry,depth+1,unit)).filter(Boolean);if(items.length)parts.push('\n'+items.join('\n'));continue;}
   const content=render(item,depth+1,unit);if(content)parts.push(`${labels[key]??clean(key)}：${content}`);
  }
  return parts.join('，');
 };
 return render(details,0);
}
