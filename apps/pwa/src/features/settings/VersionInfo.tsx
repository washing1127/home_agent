import {useEffect, useState} from 'react';
import {ChatIcon} from '../chat/ChatIcon';
import './version.css';

const apkPath='/downloads/family-assistant.apk';
const versionPattern=/^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
interface Release {version:string;sizeBytes:number}

function readRelease(value:unknown):Release {
  if(!value || typeof value!=='object' ||
    !('version' in value) || typeof value.version!=='string' || !versionPattern.test(value.version) ||
    !('sizeBytes' in value) || typeof value.sizeBytes!=='number' || !Number.isSafeInteger(value.sizeBytes) ||
    value.sizeBytes<=0 || !('sha256' in value) || typeof value.sha256!=='string' || !/^[a-f0-9]{64}$/.test(value.sha256))
    throw new Error('Invalid Android release');
  return {version:value.version,sizeBytes:value.sizeBytes};
}

function CopyDownload({primary}:{primary:boolean}) {
  const [result,setResult]=useState<'copied'|'manual'>();
  const url=new URL(apkPath,window.location.origin).href;
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setResult('copied');
    } catch { setResult('manual'); }
  }
  return <>
    <button className={primary?'version-download':'version-copy'} type="button" onClick={()=>void copy()}>
      {result==='copied'?<span role="status">链接已复制</span>:'复制下载链接'}
    </button>
    {result==='manual' && <>
      <p role="status">长按下方链接，选择复制。</p>
      <input autoFocus readOnly aria-label="安装包下载链接" value={url} onFocus={event=>event.currentTarget.select()}/>
    </>}
  </>;
}

export function VersionInfo({offline}:{offline:boolean}) {
  const [release,setRelease]=useState<Release>();
  const [failed,setFailed]=useState(false);
  const [retry,setRetry]=useState(0);
  // The first Android build injected this marker without a version or a download handler.
  const marker=document.querySelector<HTMLMetaElement>('meta#home-android-theme');
  const installed=marker && (versionPattern.test(marker.content)?marker.content:'0.1.0');
  const legacy=installed==='0.1.0';
  useEffect(()=>{
    if(offline) return;
    const controller=new AbortController();
    setFailed(false);
    setRelease(undefined);
    async function load() {
      try {
        const response=await fetch('/downloads/android.json',{
          credentials:'omit',cache:'no-store',redirect:'error',
          signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]),
        });
        if(!response.ok) throw new Error('Release unavailable');
        const info=readRelease(await response.json());
        if(!controller.signal.aborted) setRelease(info);
      } catch { if(!controller.signal.aborted) setFailed(true); }
    }
    void load();
    return ()=>controller.abort();
  },[offline,retry]);

  return <section className="version-info" aria-label="安卓安装包">
    <img src="/icons/app-icon.svg" alt="" width="64" height="64"/>
    <strong>家庭助手</strong>
    {installed && <p>当前版本 {installed}</p>}
    {offline ? <p role="status">网络已断开，联网后可下载。</p> : failed ? <>
      <p role="alert">暂时无法获取安装包，请稍后重试。</p>
      <button type="button" className="version-download" onClick={()=>setRetry(n=>n+1)}>重试</button>
    </> : !release ? <p role="status">正在查看版本…</p> : <>
      <div className="version-summary">
        <span>{installed===release.version?'已是最新版':'安卓版 '+release.version} · {Math.ceil(release.sizeBytes/1024)} KB</span>
        <p>适用于 Android 10 及以上</p>
      </div>
      {legacy ? <p>首次升级请复制链接，用浏览器下载后直接安装，无需卸载。</p> :
        <a className="version-download" href={apkPath} download={installed?undefined:'family-assistant.apk'}>
          <ChatIcon name="download"/>下载 APK
        </a>}
      <CopyDownload primary={legacy}/>
    </>}
  </section>;
}
