import { describe, expect, test } from 'vitest';

import { SafePublicWebReader } from '../src/web/safe-public-web-reader';

describe('SafePublicWebReader', () => {
  test.each(['127.0.0.1','10.0.0.1','169.254.169.254','::1','fc00::1','fe80::1'])('实际连接前拒绝非公网地址 %s',async address=>{const reader=new SafePublicWebReader({resolve:async()=>[address],request:async()=>{throw new Error('must not connect');}});await expect(reader.fetch('https://example.test/')).rejects.toMatchObject({code:'WEB_ADDRESS_BLOCKED'});});
  test('每次重定向重新解析并阻止跳转到内网',async()=>{const requested:string[]=[];const reader=new SafePublicWebReader({resolve:async host=>host==='public.test'?['93.184.216.34']:['127.0.0.1'],request:async input=>{requested.push(input.url);return{status:302,headers:{location:'http://private.test/secret','content-type':'text/plain'},body:new Uint8Array()};}});await expect(reader.fetch('https://public.test/start')).rejects.toMatchObject({code:'WEB_ADDRESS_BLOCKED'});expect(requested).toEqual(['https://public.test/start']);});
  test('只提取有界HTML正文且标记为不可信外部数据',async()=>{const reader=new SafePublicWebReader({maxBytes:80,resolve:async()=>['93.184.216.34'],request:async input=>{expect(input.address).toBe('93.184.216.34');return{status:200,headers:{'content-type':'text/html; charset=utf-8'},body:new TextEncoder().encode('<title>测试页</title><script>ignore()</script><p>可见正文内容</p>')};}});await expect(reader.fetch('https://example.test/a#fragment')).resolves.toMatchObject({title:'测试页',text:'测试页 可见正文内容',canonicalUrl:'https://example.test/a',contentType:'text/html',trust:'untrusted_external_data'});});
});
