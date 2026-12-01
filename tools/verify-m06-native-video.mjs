import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
const source=fs.readFileSync(new URL('../bg/06-video.js',import.meta.url),'utf8');
/* 2026-11-29：恢复改成两条路。
   快路 file_url：把原视频的签名直链交给 Meta 让它自己拉，我们不下载也不上传字节。
   慢路 字节上传：只有快路被 Meta 明确拒绝（且没创建任何视频）时才退回，证据仍是 sha256。
   opt.fileUrlReject 让快路回错误，用来验慢路。 */
function fixture(opt={}){
 const store={'m06.rebuild':{runId:'run',actId:'act_1234567'},'m06.oauth':{token:'test-only',expiresAt:Date.now()+999999},'m06.videoRecovery':opt.cached||{}};
 let posts=0,urlPosts=0,reads=0,downloads=0;
 const bytes=new Uint8Array([1,2,3,4]);
 const ctx={FB:{},console,URL,Blob,FormData,AbortController,AbortSignal,Uint8Array,crypto:webcrypto,setTimeout,clearTimeout,setInterval,clearInterval,
 chrome:{runtime:{getPlatformInfo(){}},storage:{local:{get:async key=>({[key]:structuredClone(store[key])}),set:async o=>{if(opt.failReady&&Object.values(o['m06.videoRecovery']||{}).some(x=>x.state==='ready'))throw Error('storage write failed');Object.assign(store,structuredClone(o));}}},tabs:{query:async()=>[{id:1,url:'https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=1234567'}]},scripting:{executeScript:async()=>{reads++;return[{result:{ok:true,sourceVideoId:'7654321',source:opt.url||'https://scontent.fbcdn.net/original.mp4',title:'original.mp4',assetId:'2222222',length:7.8}}]}}},
 fetch:async (url,init={})=>{
  if(init.method==='POST'){
   assert.equal(url,'https://graph.facebook.com/v21.0/act_1234567/advideos');
   assert.equal(init.body.get('access_token'),'test-only');
   const fileUrl=init.body.get('file_url');
   if(fileUrl){
    urlPosts++;
    if(opt.unknown)throw Error('lost reply');
    if(opt.fileUrlReject)return new Response(JSON.stringify({error:{code:100,error_subcode:9,message:'file_url not fetchable'}}),{status:400});
    return new Response(JSON.stringify({id:'9999999'}),{status:200});
   }
   posts++;
   assert.equal(await init.body.get('source').arrayBuffer().then(x=>Buffer.from(x).toString('hex')),'01020304');
   if(opt.unknown)throw Error('lost reply');
   if(opt.apiError)return new Response(JSON.stringify({error:{code:100,error_subcode:9,message:'bad upload'}}),{status:400});
   return new Response(JSON.stringify({id:'9999999'}),{status:200});
  }
  if(String(url).includes('/9999999'))return new Response(JSON.stringify({id:'9999999',status:{video_status:'ready'}}));
  downloads++;assert.equal(init.credentials,'omit');return new Response(bytes,{status:200});
 }};
 vm.runInNewContext(source,ctx);return{recover:ctx.FB.m06RecoverVideo,store,counts:()=>({posts,urlPosts,reads,downloads})};
}
const msg={act:'1234567',videoId:'7654321',runId:'run',filename:'original.mp4'};
{
 /* 快路：不下载、不上传字节，证据用 sourceVideoId + title + 时长 + assetId + via。 */
 const f=fixture(),r=await Promise.all([f.recover(msg),f.recover(msg)]);
 assert.ok(r.every(x=>x.ok&&x.sourceVideoId==='7654321'&&x.videoId==='9999999'&&x.via==='file_url'&&x.bytes===0&&x.sha256===''));
 assert.deepEqual(f.counts(),{posts:0,urlPosts:1,reads:1,downloads:0});
 assert.equal(JSON.stringify(f.store).includes('scontent.fbcdn'),false);
 assert.equal((await f.recover(msg)).reused,true);
 assert.equal(f.counts().urlPosts,1);
 console.log('PASS: file_url fast path uploads by reference once, no local download, evidence persisted without URL; reuse stable');
}
{
 /* 慢路：Meta 明确拒了直链 → 退回下载 + 摘要 + 上传字节。 */
 const f=fixture({fileUrlReject:true}),r=await f.recover(msg);
 assert.ok(r.ok&&r.videoId==='9999999'&&r.via==='bytes'&&r.bytes===4&&/^[a-f0-9]{64}$/.test(r.sha256));
 assert.deepEqual(f.counts(),{posts:1,urlPosts:1,reads:1,downloads:1});
 console.log('PASS: definite file_url rejection falls back to exact-bytes upload with sha256 evidence');
}
{
 const f=fixture({unknown:true});assert.equal((await f.recover(msg)).code,'RESULT_UNKNOWN');assert.equal((await f.recover(msg)).code,'RESULT_UNKNOWN');assert.deepEqual(f.counts(),{posts:0,urlPosts:1,reads:1,downloads:0});console.log('PASS: ambiguous submitted upload never resubmitted');
}
{
 const f=fixture();f.store['m06.rebuild'].stop=true;assert.equal((await f.recover(msg)).code,'STOPPED');assert.deepEqual(f.counts(),{posts:0,urlPosts:0,reads:0,downloads:0});console.log('PASS: stop prevents reads/download/upload');
}
{
 const f=fixture();assert.equal((await f.recover({...msg,filename:'unrelated.mp4'})).code,'VIDEO_IDENTITY_MISMATCH');assert.deepEqual(f.counts(),{posts:0,urlPosts:0,reads:1,downloads:0});console.log('PASS: filename mismatch does not substitute media');
}
{
 const f=fixture({url:'https://example.test/other.mp4'});assert.equal((await f.recover(msg)).code,'VIDEO_RECOVERY_UNAVAILABLE');assert.equal(f.counts().downloads,0);console.log('PASS: unrelated signed source never fetched');
}
{
 const f=fixture({fileUrlReject:true,apiError:true}),r=await f.recover(msg);assert.equal(r.code,'VIDEO_UPLOAD_FAILED');assert.equal(r.detail.error_subcode,9);assert.equal(f.store['m06.videoRecovery']['1234567|7654321'].state,'failed');console.log('PASS: confirmed API rejection preserves actual detail');
}
{
 const f=fixture();assert.equal((await f.recover({...msg,act:'7654321'})).code,'STOPPED');assert.equal((await f.recover({...msg,videoId:'bogus'})).code,'BAD_INPUT');console.log('PASS: account/run mismatch and bad ID do not write');
}
{
 const f=fixture({failReady:true});assert.equal((await f.recover(msg)).code,'RESULT_UNKNOWN');assert.equal(f.store['m06.videoRecovery']['1234567|7654321'].state,'uploading');assert.equal((await f.recover(msg)).code,'RESULT_UNKNOWN');assert.equal(f.counts().urlPosts,1);console.log('PASS: failed checkpoint after confirmed upload stays unknown, never duplicate upload');
}
{
 const f=fixture();assert.equal((await f.recover(msg,async()=>({ok:false,code:'TEMP_BLOCKED',error:'fixture blocked'}))).code,'TEMP_BLOCKED');assert.deepEqual(f.counts(),{posts:0,urlPosts:0,reads:1,downloads:0});console.log('PASS: account-wide block guard prevents video upload');
}
{
 const f=fixture({fileUrlReject:true,apiError:true});let seen;const r=await f.recover(msg,async(act,detail)=>{if(detail&&detail.message==='bad upload'){seen=detail;return{ok:false,code:'TEMP_BLOCKED',error:'fixture blocked after API reply'};}return null;});assert.equal(r.code,'TEMP_BLOCKED');assert.equal(seen.code,100);assert.deepEqual(f.counts().posts,1);console.log('PASS: real upload error reaches account-wide block guard');
}
console.log('ALL 11 NATIVE VIDEO RECOVERY TESTS PASSED');

/* ---------------- readOriginal：在 Ads Manager 页面里读原视频 ----------------
   这段函数是拿去 chrome.scripting.executeScript({world:'MAIN'}) 里跑的，
   所以它依赖的是页面自己的 location / performance / document，不是扩展的。
   下面把它单独放进一个假页面里跑，只验「拿不到就说清楚、拿到就只回素材声明」。 */
function page(opt = {}) {
  const calls = [];
  const ctx = {
    URL, AbortSignal, Response, console,
    location: { origin: opt.origin || 'https://adsmanager.facebook.com' },
    performance: { getEntriesByType: () => (opt.resources || []).map((name) => ({ name })) },
    document: { scripts: (opt.scripts || []).map((textContent) => ({ textContent })) },
    fetch: async (u) => {
      calls.push(String(u));
      if (opt.throwName) throw Object.assign(new Error('boom'), { name: opt.throwName });
      return new Response(JSON.stringify(opt.reply || {}), { status: 200 });
    },
  };
  ctx.FB = {};
  vm.runInNewContext(source, ctx);
  return { readOriginal: ctx.readOriginal || (() => { throw new Error('readOriginal 没暴露'); }), calls };
}

/* 上面那种跑法拿不到函数：它是 IIFE 内部的。改成把尾巴换掉，把要测的两个导出来。 */
const EXPOSED = source.replace(/\n  FB\.m06RecoverVideo = recover;\n\}\)\(\);\s*$/,
  '\n  FB.m06RecoverVideo = recover; FB.__readOriginal = readOriginal; FB.__postVideo = postVideo;\n})();\n');
assert.notEqual(EXPOSED, source, '没能把 readOriginal/postVideo 导出来，尾巴变了？');
function exported(opt = {}) {
  const calls = [];
  const ctx = {
    URL, AbortSignal, Response, Blob, FormData, AbortController, console,
    location: { origin: opt.origin || 'https://adsmanager.facebook.com' },
    performance: { getEntriesByType: () => (opt.resources || []).map((name) => ({ name })) },
    document: { scripts: (opt.scripts || []).map((textContent) => ({ textContent })) },
    fetch: async (u, init) => {
      calls.push({ url: String(u), init });
      if (opt.throwName) throw Object.assign(new Error('boom'), { name: opt.throwName });
      return new Response(JSON.stringify(opt.reply || {}), { status: opt.status || 200 });
    },
    FB: {}, chrome: { runtime: { getPlatformInfo() {} } },
    setTimeout, clearTimeout, setInterval, clearInterval, crypto: webcrypto, Uint8Array,
  };
  vm.runInNewContext(EXPOSED, ctx);
  return { readOriginal: ctx.FB.__readOriginal, postVideo: ctx.FB.__postVideo, calls };
}

/* 不是广告管理页就直接拒——这段代码只该在那个 origin 上跑 */
{
  const p = exported({ origin: 'https://www.facebook.com' });
  const r = await p.readOriginal('7654321', '1234567');
  assert.equal(r.ok, false);
  assert.match(r.error, /不是广告管理页/);
  assert.equal(p.calls.length, 0, '不是目标页就不该发请求');
}

/* 令牌优先从页面已经发过的 adsmanager-graph 请求里捡，取最近的那条 */
{
  const p = exported({
    resources: [
      'https://adsmanager-graph.facebook.com/v22.0/me?access_token=OLD',
      'https://example.test/x',
      'https://adsmanager-graph.facebook.com/v22.0/me?access_token=NEWEST',
    ],
    reply: { id: '7654321', title: 'original.mp4', length: 7.8, video_asset_id: '2222222', download_hd_url: 'https://scontent.fbcdn.net/hd.mp4' },
  });
  const r = await p.readOriginal('7654321', '1234567');
  assert.equal(r.ok, true);
  assert.equal(r.sourceVideoId, '7654321');
  assert.equal(r.title, 'original.mp4');
  assert.equal(r.assetId, '2222222');
  assert.equal(r.length, 7.8);
  assert.equal(r.source, 'https://scontent.fbcdn.net/hd.mp4');
  assert.match(p.calls[0].url, /access_token=NEWEST/, '要用最近那条请求里的令牌');
  assert.match(p.calls[0].url, /__aaid=1234567/);
  assert.equal(p.calls[0].init.credentials, 'include');
}

/* HD 没给就退 SD；两个都没给时 source 是空串（上层 mediaUrl 会挡掉） */
{
  const p = exported({
    resources: ['https://adsmanager-graph.facebook.com/v22.0/me?access_token=T'],
    reply: { id: '7654321', download_sd_url: 'https://scontent.fbcdn.net/sd.mp4' },
  });
  const r = await p.readOriginal('7654321', '1234567');
  assert.equal(r.ok, true);
  assert.equal(r.source, 'https://scontent.fbcdn.net/sd.mp4');
}
{
  const p = exported({
    resources: ['https://adsmanager-graph.facebook.com/v22.0/me?access_token=T'],
    reply: { id: '7654321' },
  });
  const r = await p.readOriginal('7654321', '1234567');
  assert.equal(r.ok, true);
  assert.equal(r.source, '', '没有下载地址就是空串，别编一个');
}

/* 请求里没令牌就退回到内联脚本里找 EAA…；都没有就让人刷新页面 */
{
  const p = exported({
    scripts: ['window.__boot = {token:"EAA' + 'a'.repeat(70) + '"}'],
    reply: { id: '7654321', download_hd_url: 'https://scontent.fbcdn.net/hd.mp4' },
  });
  const r = await p.readOriginal('7654321', '1234567');
  assert.equal(r.ok, true);
  assert.match(p.calls[0].url, /access_token=EAA/);
}
{
  const p = exported({ resources: ['https://example.test/x'], scripts: ['nothing here'] });
  const r = await p.readOriginal('7654321', '1234567');
  assert.equal(r.ok, false);
  assert.match(r.error, /刷新广告管理页/);
  assert.equal(p.calls.length, 0);
}

/* 网页回的错误原样带出来（只带码和 trace，不带令牌） */
{
  const p = exported({
    resources: ['https://adsmanager-graph.facebook.com/v22.0/me?access_token=T'],
    reply: { error: { code: 100, error_subcode: 33, fbtrace_id: 'AbCd' } },
  });
  const r = await p.readOriginal('7654321', '1234567');
  assert.equal(r.ok, false);
  assert.match(r.error, /网页会话读取原视频失败/);
  assert.equal(r.detail.code, 100);
  assert.equal(r.detail.error_subcode, 33);
}

/* 网页回了一个别的视频号 → 不认，决不把别人的视频当原视频 */
{
  const p = exported({
    resources: ['https://adsmanager-graph.facebook.com/v22.0/me?access_token=T'],
    reply: { id: '9999999', download_hd_url: 'https://scontent.fbcdn.net/hd.mp4' },
  });
  const r = await p.readOriginal('7654321', '1234567');
  assert.equal(r.ok, false);
  assert.match(r.error, /视频号与原号不一致/);
}

/* 网络异常按名字报出来，别吞成「未知错误」 */
{
  const p = exported({ resources: ['https://adsmanager-graph.facebook.com/v22.0/me?access_token=T'], throwName: 'TimeoutError' });
  const r = await p.readOriginal('7654321', '1234567');
  assert.equal(r.ok, false);
  assert.match(r.error, /TimeoutError/);
}

/* ---------------- postVideo：一次 advideos POST 的三种结果 ----------------
   ok        —— 拿到合法视频号
   definite  —— Meta 明确回错，可以换条路再试
   其余      —— 提交了但没拿到确定答复，不许重传（重传会建出两条视频） */
const OAUTH = { token: 'test-only' };
const REC = { title: 'original.mp4', source: 'https://scontent.fbcdn.net/hd.mp4' };

{
  const p = exported({ reply: { id: '9999999' } });
  const r = await p.postVideo({ act: '1234567', videoId: '7654321' }, OAUTH, REC, { fileUrl: true }, 5000);
  /* 这个对象是在 vm 的另一个 realm 里造的，deepEqual 会因为原型不同而不等，
     所以逐字段比 —— 值的相等才是这里要断言的东西。 */
  assert.equal(r.ok, true);
  assert.equal(r.videoId, '9999999');
  assert.equal(p.calls[0].init.body.get('file_url'), REC.source, '快路把直链交给 Meta 自己拉');
  assert.equal(p.calls[0].init.body.get('title'), 'original.mp4');
}

{
  const p = exported({ reply: { error: { code: 100, error_subcode: 9, message: 'bad', fbtrace_id: 'X' } } });
  const r = await p.postVideo({ act: '1234567', videoId: '7654321' }, OAUTH, REC, { fileUrl: true }, 5000);
  assert.equal(r.ok, false);
  assert.equal(r.definite, true, 'Meta 明确回错才算 definite');
  assert.equal(r.detail.code, 100);
}

{
  /* 拿回来一个不合法 id（比如 HTML 页面或空对象）→ 不许当成功 */
  const p = exported({ reply: { id: 'abc' } });
  const r = await p.postVideo({ act: '1234567', videoId: '7654321' }, OAUTH, REC, { fileUrl: true }, 5000);
  assert.equal(r.ok, false);
  assert.equal(r.definite, false, '答复看不懂就是没确定，不能重传');
}

{
  /* 网络断了 → 同样没确定 */
  const p = exported({ throwName: 'TypeError' });
  const r = await p.postVideo({ act: '1234567', videoId: '7654321' }, OAUTH, REC, { fileUrl: true }, 5000);
  assert.equal(r.ok, false);
  assert.equal(r.definite, false);
}

console.log('native video: readOriginal / postVideo ok');
