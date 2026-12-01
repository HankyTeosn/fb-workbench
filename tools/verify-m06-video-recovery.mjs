/* Offline contract tests: real content execution in VM; no browser or network. */
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const root = new URL('../', import.meta.url);
const source = fs.readFileSync(new URL('06/content.js', root), 'utf8');
let tests = 0;
async function test(name, run) { await run(); tests++; console.log('PASS ' + name); }
const old = '1234567890123456', other = '2234567890123456', alt = '3234567890123456';
const fresh = '4234567890123456', freshOther = '5234567890123456';
function denied() { return Object.assign(new Error('Unsupported get request'), {code:'API_ERROR',detail:{code:100,error_subcode:33,message:'Unsupported get request'}}); }
function receipt(id, newId = fresh) { return {ok:true,sourceVideoId:id,videoId:newId,sha256:'a'.repeat(64),bytes:123,title:'original',assetId:'777777777',reused:false}; }
function env({readable = [], recover = id => receipt(id), mediaMissing = false} = {}) {
  const calls = [], writes = [], checkpoints = [];
  const api = async (p, o = {}) => {
    if (o.method === 'POST') { writes.push({p,o}); return {id:String(900000 + writes.length)}; }
    if (o.qs?.fields === 'timezone_offset_hours_utc') return {timezone_offset_hours_utc:0};
    if (p === 'act_77/advideos') return {data: mediaMissing ? [] : [old,other,alt].map(id=>({id}))};
    if (p === 'act_77/adimages') return {data:[]};
    if (/^\d+$/.test(p) && o.qs?.fields === 'id') {
      if (readable.includes(p)) return {id:p};
      throw denied();
    }
    return {data:[]};
  };
  const context = vm.createContext({window:{addEventListener(){}},self:{},chrome:{runtime:{onMessage:{addListener(){}}}},
    URL, URLSearchParams, console, setTimeout, clearTimeout, __api:api,
    __send:async (p, timeout)=>{calls.push({p,timeout}); return recover(p.videoId);}});
  const exposed = `\napi = __api; sendToBackground = __send;\n globalThis.t = {resolveVideo, videoAlive, videoAliveCache, videoKey, swapVideoId, creativeBodies, creativeAttempts, rebuildCampaign, prepareVideoThumbnails, resolveVideoThumbnail, igPairKey, igPairProbeTake, igPairProbeSettle, igPairProbeDrain};\n})();`;
  vm.runInContext(source.replace(/\}\)\(\);\s*$/, exposed),context);
  return {t:context.t,calls,writes,checkpoints,ctx:context};
}
function ad() { return {name:'A',kind:'video',videoId:old,videoFileName:'original.mp4',imageHash:'b'.repeat(32),link:'https://example.test',languages:[{videoId:old,locale:'en_US',localeId:6,title:'English',body:'one',link:'https://example.test'},{videoId:other,locale:'zh_CN',localeId:20,title:'中文',body:'二',link:'https://example.test'}]}; }
function campaign(a) { return {name:'C',adsets:[{name:'S',countries:['US'],ads:[a]}]}; }
await test('readable primary: zero recovery', async()=>{
  const e=env({readable:[old,other]}); const a=ad(); const r=await e.t.resolveVideo(a,'77','r');
  assert.equal(r.ok,true); assert.equal(e.calls.length,0); assert.equal(a.videoId,old);
});
await test('denied primary / readable Permalink: zero recovery; unrelated language preserved', async()=>{
  const e=env({readable:[alt,other]}); const a=ad(); a.videoIdAlt=alt;
  const r=await e.t.resolveVideo(a,'77','r'); assert.equal(r.ok,true); assert.equal(e.calls.length,0);
  assert.equal(a.videoId,alt); assert.equal(a.languages[0].videoId,alt); assert.equal(a.languages[1].videoId,other);
});
await test('same-source recovery swaps equal slots only and records allowlisted evidence',async()=>{
  const e=env({readable:[other],recover:id=>({...receipt(id),url:'https://signed.test?token=secret',token:'secret'})});
  const a=ad(); a.thumbHashes={[old]:'existing-cover'};
  const r=await e.t.resolveVideo(a,'77','r'); assert.equal(r.ok,true);
  assert.equal(a.videoId,fresh); assert.equal(a.languages[0].videoId,fresh); assert.equal(a.languages[1].videoId,other);
  assert.equal(a.thumbHashes[fresh],'existing-cover'); assert.equal(e.calls[0].p.filename,'original.mp4');
  assert.equal(e.calls[0].timeout,300000); assert.equal(e.calls[0].p.runId,'r');
  assert.equal(r.recoveries.length,1); assert(!JSON.stringify(r.recoveries).includes('secret'));
  assert.equal((await e.t.resolveVideo(a,'77','r')).ok,true); assert.equal(e.calls.length,1);
});
await test('source mismatch rejected without mutation', async()=>{
  const e=env({recover:()=>receipt(other)}); const a=ad();
  await assert.rejects(e.t.resolveVideo(a,'77','r'),{code:'VIDEO_RECOVERY_INVALID'}); assert.equal(a.videoId,old);
});
await test('strict new id rejects numbers, prefixes, whitespace, zero and same id',async()=>{
  for(const id of [4234567890123456,'v:4234567890123456',' 4234567890123456','0',old,'9'.repeat(31)]) {
    const e=env({recover:()=>receipt(old,id)}); await assert.rejects(e.t.resolveVideo(ad(),'77','r'),{code:'VIDEO_RECOVERY_INVALID'});
  }
});
await test('RESULT_UNKNOWN / STOPPED / transport timeout are not ordinary denied',async()=>{
  for(const code of ['RESULT_UNKNOWN','STOPPED','TIMEOUT']) {
    const e=env({recover:()=>({ok:false,code,error:code})});
    await assert.rejects(e.t.resolveVideo(ad(),'77','r'),{code:code==='TIMEOUT'?'RESULT_UNKNOWN':code}); assert.equal(e.calls.length,1);
  }
});
await test('both languages recover independently and stay in creative',async()=>{
  const e=env({recover:id=>receipt(id,id===old?fresh:freshOther)}); const a=ad();
  const r=await e.t.resolveVideo(a,'77','r'); assert.equal(r.ok,true); assert.equal(e.calls.length,2);
  assert.equal(a.languages.length,2); assert.equal(a.languages[0].videoId,fresh); assert.equal(a.languages[1].videoId,freshOther);
  const body=e.t.creativeBodies({},a,'666666','')[0].body; const feed=JSON.parse(body.asset_feed_spec);
  assert.deepEqual(feed.videos.map(v=>v.video_id),[fresh,freshOther]); assert.equal(feed.asset_customization_rules.length,2);
  assert(!e.t.creativeAttempts(body,a,'666666',a.languages,'').some(x=>/统一改引/.test(x.label)));
});
await test('preflight keeps real Graph 100/33, no synthetic 2013004',async()=>{
  const e=env({recover:()=>({ok:false,code:'VIDEO_RECOVERY_UNAVAILABLE'})});
  const r=await e.t.rebuildCampaign(campaign(ad()),'77',{});
  assert.equal(r.ads.length,1); assert.equal(r.ads[0].phase,'preflight'); assert.equal(r.ads[0].preflight,true);
  assert.equal(r.ads[0].detail.code,100); assert.equal(r.ads[0].detail.error_subcode,33);
  assert(!r.ads[0].message.includes('2013004')); assert.equal(e.writes.filter(x=>/adcreatives|\/ads$/.test(x.p)).length,0);
});
await test('preflight unknown / STOPPED stop whole run before object creation',async()=>{
  for(const code of ['RESULT_UNKNOWN','STOPPED']) {
    const e=env({mediaMissing:true,recover:()=>({ok:false,code,error:code})});
    const r=await e.t.rebuildCampaign(campaign(ad()),'77',{});
    assert.equal(e.writes.length,0); assert(code==='STOPPED'?r.stopped:r.fatal==='RESULT_UNKNOWN');
  }
});
await test('ad-stage unknown stops run and checkpoints exact failure',async()=>{
  const e=env({recover:()=>({ok:false,code:'RESULT_UNKNOWN',error:'upload pending'})});
  const r=await e.t.rebuildCampaign(campaign(ad()),'77',{checkpoint:async x=>e.checkpoints.push(x)});
  assert.equal(r.fatal,'RESULT_UNKNOWN'); assert.equal(e.calls.length,1); assert(e.checkpoints.some(x=>x.fatal==='RESULT_UNKNOWN'));
});
await test('recovery evidence retained on partial success followed by unknown',async()=>{
  const e=env({recover:id=>id===old?receipt(id):{ok:false,code:'RESULT_UNKNOWN',error:'pending'}});
  const r=await e.t.rebuildCampaign(campaign(ad()),'77',{});
  assert.equal(r.fatal,'RESULT_UNKNOWN'); assert.equal(r.videoRecoveries.length,1); assert.equal(r.videoRecoveries[0].sourceVideoId,old);
});
await test('recovered original cover hash is tried before generated thumbnails',async()=>{
  const e=env({readable:[other]}); const a=ad(); await e.t.resolveVideo(a,'77','r');
  const paths=[]; e.ctx.__coverApi=async(p)=>{paths.push(p);return p==='act_77/adimages'?{data:[{hash:'b'.repeat(32)}]}:{data:[]};};
  vm.runInContext('void 0',e.ctx);
  // A new VM exposes a setter while preserving the exact source implementation.
  const c=vm.createContext({window:{addEventListener(){}},self:{},chrome:{runtime:{onMessage:{addListener(){}}}},URL,URLSearchParams,setTimeout,clearTimeout,__coverApi:e.ctx.__coverApi});
  vm.runInContext(source.replace(/\}\)\(\);\s*$/, '\napi=__coverApi; globalThis.cover=resolveVideoThumbnail;\n})();'),c);
  assert.equal(await c.cover('77',fresh,'','r',{hash:'b'.repeat(32)},true),'b'.repeat(32));
  assert.deepEqual(paths,['act_77/adimages']);
});
await test('plan preserves Video File Name only as original metadata',async()=>{
  const c=vm.createContext({URL}); vm.runInContext(fs.readFileSync(new URL('06/plan.js',root),'utf8'),c);
  const r=c.FBImportPlan.buildPlan({headers:['Campaign Name','Ad Set Name','Ad Name','Video ID','Video File Name','Link'],rows:[['C','S','A',old,'original.mp4','https://example.test']]},{});
  assert.equal(r.campaigns[0].adsets[0].ads[0].videoFileName,'original.mp4');
});
/* 「主页 + IG 号」这道闸只靠缓存放不住：3 路并发同时发出去时谁都还没拿到 1815202，
   缓存来不及写，36 条的表会打出 51 次 POST /ads（2026-11-28 实测）。
   下面把闸的三个动作按调用顺序走一遍，包括「等 90 秒不如直接放行」那条。 */
await test('igPairKey 把主页与 IG 号拼成一把钥匙，空值不串味', async () => {
  const e = env();
  assert.equal(e.t.igPairKey('p1', 'ig1'), 'p1|ig1');
  assert.equal(e.t.igPairKey('p1', 'ig1'), e.t.igPairKey('p1', 'ig1'));
  assert.notEqual(e.t.igPairKey('p1', 'ig2'), e.t.igPairKey('p1', 'ig1'));
  assert.notEqual(e.t.igPairKey('p2', 'ig1'), e.t.igPairKey('p1', 'ig1'));
  /* 空值必须落到不同分支，不然「没填 IG 号」和「填了别的号」会共用一道闸 */
  assert.equal(e.t.igPairKey(null, undefined), '|');
  assert.notEqual(e.t.igPairKey(null, 'ig1'), '|');
});

await test('同一对主键第一条拿到闸，第二条等着同一个 promise', async () => {
  const e = env();
  const a = e.t.igPairProbeTake('p1', 'ig1');
  assert.equal(a.mine, true);
  const b = e.t.igPairProbeTake('p1', 'ig1');
  assert.equal(b.mine, false, '第二条不该再发一次 POST');
  assert.equal(b.promise, a.promise, '等待方必须等第一条那个 promise');
  /* 不同的一对互不影响 */
  const c = e.t.igPairProbeTake('p1', 'ig2');
  assert.equal(c.mine, true);
});

await test('结论交给等待方，交完闸就放开', async () => {
  const e = env();
  const first = e.t.igPairProbeTake('p1', 'ig1');
  const wait = e.t.igPairProbeTake('p1', 'ig1');
  e.t.igPairProbeSettle('p1', 'ig1', 'bad');
  assert.equal(await wait.promise, 'bad', '等待方拿到第一条的结论');
  assert.equal(await first.promise, 'bad');
  e.t.igPairProbeDrain();
  /* 清空之后同一对可以重新拿闸 */
  assert.equal(e.t.igPairProbeTake('p1', 'ig1').mine, true);
});

await test('没交结论的按 unknown 放行，不猜 ok', async () => {
  const e = env();
  const hung = e.t.igPairProbeTake('p1', 'ig1');
  e.t.igPairProbeDrain();
  /* 放成 unknown 只会让等待方照常带自己的 IG 号去建，最多多撞一次 400；
     放成 ok 就会把本来配不上的号当成能用，所以只许 unknown。 */
  assert.equal(await hung.promise, 'unknown');
  assert.notEqual(await hung.promise, 'ok');
});

await test('settle 一个不存在的对不会炸', async () => {
  const e = env();
  e.t.igPairProbeSettle('nope', 'nope', 'ok');
  e.t.igPairProbeDrain();
});

console.log(`m06 video recovery: ${tests} tests passed`);

/* recordVideoRecoveries：恢复证据是「一条原视频号 → 一条新视频号」的对应关系，
   同一对重复推进去会让面板把「恢复了 1 条」说成「恢复了 3 条」，
   所以按 (sourceVideoId, videoId) 去重。它挂在 rebuildCampaign 里，走 resume 传进去测。 */
await test('同一对恢复证据重复出现只记一条', async () => {
  const seen = [{ sourceVideoId: old, videoId: fresh, via: 'file_url' }];
  const e = env({ recover: (id) => (id === old ? receipt(id) : { ok: false, code: 'RESULT_UNKNOWN', error: 'pending' }) });
  const r = await e.t.rebuildCampaign(campaign(ad()), '77', {
    resume: { campaign: null, adsets: [], ads: [], errors: [], warnings: [], videoRecoveries: seen },
  });
  const pairs = r.videoRecoveries.filter((x) => x.sourceVideoId === old && x.videoId === fresh);
  assert.equal(pairs.length, 1, '旧存档里已经有这一对，不能再推一条');
  assert.equal(r.videoRecoveries.length, 1);
});

await test('不同的原视频号各记各的', async () => {
  const seen = [{ sourceVideoId: other, videoId: '9999999999999999', via: 'bytes' }];
  const e = env({ recover: (id) => (id === old ? receipt(id) : { ok: false, code: 'RESULT_UNKNOWN', error: 'pending' }) });
  const r = await e.t.rebuildCampaign(campaign(ad()), '77', {
    resume: { campaign: null, adsets: [], ads: [], errors: [], warnings: [], videoRecoveries: seen },
  });
  assert.equal(r.videoRecoveries.length, 2, '两条来源不同，都要留档');
  assert(r.videoRecoveries.some((x) => x.sourceVideoId === other));
  assert(r.videoRecoveries.some((x) => x.sourceVideoId === old));
});

await test('resume 没带 videoRecoveries 时自己建一份，不炸', async () => {
  const e = env({ recover: (id) => (id === old ? receipt(id) : { ok: false, code: 'RESULT_UNKNOWN', error: 'pending' }) });
  const r = await e.t.rebuildCampaign(campaign(ad()), '77', {
    resume: { campaign: null, adsets: [], ads: [], errors: [], warnings: [] },
  });
  assert(Array.isArray(r.videoRecoveries));
  assert.equal(r.videoRecoveries.length, 1);
});
