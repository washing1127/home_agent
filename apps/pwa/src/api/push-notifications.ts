export type PushSubscriptionBody={endpoint:string;keys:{p256dh:string;auth:string}};
export type PushNotificationDependencies={
  requestPermission():Promise<NotificationPermission>;
  getRegistration():Promise<ServiceWorkerRegistration>;
  getPublicKey():Promise<string>;
  saveSubscription(value:PushSubscriptionBody):Promise<void>;
  timeoutMs?:number;
};
type Stage='service_worker'|'public_key'|'browser_subscription'|'server_save';
async function atStage<T>(stage:Stage,operation:()=>Promise<T>,timeoutMs:number):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  const timeout=new Promise<T>((_,reject)=>{timer=globalThis.setTimeout(()=>reject(new Error(`Push setup failed at ${stage}`)),timeoutMs);});
  try{return await Promise.race([Promise.resolve().then(operation),timeout]);}
  catch(error){
    if(error instanceof Error&&error.message===`Push setup failed at ${stage}`)throw error;
    const name=error instanceof Error&&error.name?error.name:'UnknownError';
    // eslint-disable-next-line preserve-caught-error -- The browser error can contain provider details; expose only its stable name.
    throw new Error(`Push setup failed at ${stage}:${name}`);
  }
  finally{if(timer!==undefined)globalThis.clearTimeout(timer);}
}

export function decodeApplicationServerKey(value:string):Uint8Array<ArrayBuffer>{
  const normalized=value.replaceAll('-','+').replaceAll('_','/').padEnd(Math.ceil(value.length/4)*4,'=');
  const bytes=atob(normalized);
  const result=new Uint8Array(new ArrayBuffer(bytes.length));
  for(let index=0;index<bytes.length;index++)result[index]=bytes.charCodeAt(index);
  return result;
}

export async function enablePushNotifications(dependencies:PushNotificationDependencies):Promise<'enabled'|'denied'>{
  if(await dependencies.requestPermission()!=='granted')return'denied';
  const timeoutMs=dependencies.timeoutMs??15_000;
  const registration=await atStage('service_worker',()=>dependencies.getRegistration(),timeoutMs),existing=await atStage('browser_subscription',()=>registration.pushManager.getSubscription(),timeoutMs);
  const publicKey=existing?undefined:await atStage('public_key',()=>dependencies.getPublicKey(),timeoutMs);
  const subscription=existing??await atStage('browser_subscription',()=>registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:decodeApplicationServerKey(publicKey!)}),timeoutMs);
  const json=subscription.toJSON(),endpoint=json.endpoint,p256dh=json.keys?.p256dh,auth=json.keys?.auth;
  if(!endpoint||!p256dh||!auth)throw new Error('Browser returned an incomplete push subscription');
  await atStage('server_save',()=>dependencies.saveSubscription({endpoint,keys:{p256dh,auth}}),timeoutMs);
  return'enabled';
}
