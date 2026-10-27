/** Unnormalized consumption qualifiers must never be mistaken for offered servings. */
export function hasUnresolvedIntake(value:unknown,depth=0):boolean{
 if(!value||typeof value!=='object')return false;
 // Fail closed on excessive nesting; production inputs are bounded JSON values.
 if(depth>=16)return true;
 if(Array.isArray(value))return value.some(item=>hasUnresolvedIntake(item,depth+1));
 return Object.entries(value).some(([key,item])=>
  ['consumedfraction','actualamount','actualintake','actualportion','consumedgrams','实际摄入','实际份量','摄入比例','食用比例','已吃比例'].includes(key.replace(/[_-]/g,'').toLowerCase())||hasUnresolvedIntake(item,depth+1));
}
