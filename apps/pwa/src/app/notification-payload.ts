export function safeNotification(value:unknown):{title:'家庭健康助理';body:string;target:string}{
 const record=value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
 const body=typeof record.body==='string'&&record.body.length?record.body.slice(0,120):'有一条新提醒';
 const target=typeof record.target==='string'&&/^\/[A-Za-z0-9/_-]*$/.test(record.target)?record.target:'/';
 return{title:'家庭健康助理',body,target};
}
