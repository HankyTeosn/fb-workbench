import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';
const source = fs.readFileSync(new URL('../06/content.js', import.meta.url), 'utf8');
function runtime(graph, coordinate) {
 const calls=[];
 const ctx=vm.createContext({URL,URLSearchParams,console,setTimeout:(fn)=>setTimeout(fn,0),document:{querySelectorAll:()=>[]},performance:{getEntriesByType:()=>[]},chrome:{runtime:{onMessage:{addListener(){}}}}});
 ctx.window=ctx;ctx.self=ctx;ctx.localStorage={getItem:()=> 'EAA_fixture_token_123456789012345'};
 /* 建链前的主页守卫会 GET 主页本身（裸数字 path），要求返回的对象 id 就是它自己。
    这些用例的单测桩只关心「POST 发了几次、存档里有什么」，对主页一向回同一个假对象；
    真让它走 graph 桩会拿到 'id-777' 这种拼出来的 id，守卫就会判「不是它自己」整轮退出。 */
 const pageStub = (m) => (String(m.method || 'GET').toUpperCase() === 'GET' && /^[0-9]+$/.test(String(m.path)))
   ? { ok: true, data: { id: String(m.path), name: 'page' } } : null;
 /* 离屏文档里没有 chrome.storage，长期令牌记录由后台代读（content.js 的 readOauthRecord）。
    这个桩里没有后台，所以直接回「没有长期令牌」；不这么拦的话，这条查询会漏到下面
    被当成 Graph 请求，白白吃掉 graph 桩的一次应答——那些靠「第几次应答」造数据的
    用例（RESULT_UNKNOWN、占位创意 id 递增）会整体错位一位。 */
  /* 2.7.25 起每建完一个系列都会回读一次 act_X/ads 核对 effective_status（verifyBuiltAds）。
     回读走 GET + filtering，形状必须是 {data:[{id,effective_status,issues_info}]}。
     这些用例的 graph 桩是给 POST 造 id 用的，回读落到它上面只会拿到 {id:"…"} 这种非数组，
     于是「一条都没验到」被判成 partial、complete 变假——看着像产品坏了，其实是夹具
     不认识这个新请求（跟 verify-m06-resume.mjs 那份同一个坑）。
     只认「GET + act_X/ads + 带 filtering」这一种形状，别的一律放行给各用例自己的桩。 */
  const verifyRead = (m) => {
    if (String(m.method || 'GET').toUpperCase() !== 'GET') return null;
    if (!/^act_[0-9]+\/ads$/.test(String(m.path))) return null;
    let want = [];
    try { want = (JSON.parse((m.qs || {}).filtering) || [])[0].value || []; } catch (e) { want = []; }
    if (!want.length) return null;
    return { ok: true, data: { data: want.map((id) => ({ id: String(id), effective_status: 'ACTIVE', issues_info: [] })) } };
  };
 ctx.FBKit={sendBg:async m=>{ if(m && m.type==='oauthToken') return {ok:true, record:null};
   if(m.type!=='graph' && coordinate) return coordinate(m); calls.push(m);
   const vr = verifyRead(m); if (vr) return vr;
   const p = pageStub(m); if (p) return p;
   return m.path==='me/adaccounts'?{ok:true,data:{data:[]}}:graph(m); }};
 vm.runInContext(source.replace('  chrome.runtime.onMessage.addListener','  globalThis.subject={request,rebuildCampaign,scanRejected,ensurePlaceholder,dropPlaceholder,trackedRebuildCampaign,deleteAds,repairAdvertiser,repairAndDelete,isRejected,rejectionEvidence,owns:owner=>owner===rebuildOwner && activeRebuilds.size>0};\n  chrome.runtime.onMessage.addListener'),ctx);
 return {subject:ctx.subject,calls};
}
/* 视频广告现在必须在请求体里带上封面（video_data 的 image_hash 或 image_url），
   否则 Meta 回 1443226。fixture 里给表里那一列填个封面地址，走 image_url 这条路，
   不必让测试去打缩略图接口。 */
const campaign={name:'C',adsets:[{name:'S',pageId:'777',ads:[{name:'A',videoId:'100',link:'https://example.test',thumbnailUrl:'https://example.test/cover.jpg',languages:[]}]}]};
test('创建网络结果未知只发一次，GET仍可恢复',async()=>{
 let n=0;const {subject,calls}=runtime(async()=>++n===1?{ok:false,code:'NETWORK',error:'lost'}:{ok:true,data:{id:'new'}});
 await assert.rejects(subject.request('v21.0','act_123/campaigns',{method:'POST',body:{name:'C'}}),e=>e.code==='RESULT_UNKNOWN');
 assert.equal(calls.filter(m=>m.path==='act_123/campaigns').length,1);
 n=0;assert.equal((await subject.request('v21.0','me',{})).id,'new');
});
test('失败广告续建复用系列、广告组和创意，只补广告',async()=>{
 let fail=true; const {subject,calls}=runtime(async m=>({ok:true,data:m.path==='act_123/ads'&&fail?{error:{code:100,message:'fixture rejected'}}:{id:m.path.endsWith('/ads')?'ad':'id-'+m.path,data:[]}}));
 let saved; const opts={checkpoint:async x=>saved=structuredClone(x)};
 const first=await subject.rebuildCampaign(campaign,'123',opts);
 assert.equal(first.complete,false);assert.ok(saved.nodes['s:0/a:0/p:0'].creativeId);
 fail=false;calls.length=0;
 const next=await subject.rebuildCampaign(campaign,'123',{...opts,resume:saved});
 assert.equal(next.complete,true);
 assert.deepEqual(calls.filter(m=>m.method==='POST').map(m=>m.path),['act_123/ads']);
 /* 续建时这条广告的创意已经在存档里。若还去解析封面，就会多下载一次图片、
    往目标户素材库再传一遍——页面刷新后 ad.thumbHashes 必然丢了，
    每次续建都重传等于拿素材库当垃圾桶。要求续建整轮里一次封面动作都没有。 */
 assert.equal(calls.filter(m=>m.type==='imageBytes').length,0,'续建不该再下载封面');
 assert.equal(calls.filter(m=>/adimages$/.test(String(m.path))).length,0,'续建不该再上传封面');
});
test('扫描分页达到上限返回partial',async()=>{
 const {subject}=runtime(async()=>({ok:true,data:{data:[],paging:{next:'https://graph.facebook.com/v21.0/act_123/ads?after=x'}}}));
 const r=await subject.scanRejected(['act_123']);assert.equal(r.partial,true);assert.equal(r.partialAccounts[0],'act_123');
});
test('同户占位创意并发仅创建一个，跨户全部清理',async()=>{
 let id=0;const {subject,calls}=runtime(async m=>({ok:true,data:m.path==='me/accounts'?{data:[{id:'p',tasks:['ADVERTISE']}]}:{id:'cr'+(++id)}}));
 assert.deepEqual(await Promise.all([subject.ensurePlaceholder('123'),subject.ensurePlaceholder('123')]),['cr1','cr1']);
 await subject.ensurePlaceholder('456');await subject.dropPlaceholder();
 assert.deepEqual(calls.filter(m=>m.method==='DELETE').map(m=>m.path).sort(),['cr1','cr2']);
});
function background(storage = {}, tabs = new Map(), fetchImpl) {
 let handle;
 const ctx=vm.createContext({URL,URLSearchParams,console,fetch:fetchImpl,setTimeout,clearTimeout,setInterval:(fn,ms)=>{const timer=setInterval(fn,ms);timer.unref();return timer;},clearInterval,AbortController,
 chrome:{storage:{local:{get:async k=>({[k]:structuredClone(storage[k])}),set:async v=>Object.assign(storage,structuredClone(v)),remove:async k=>{delete storage[k];}}},runtime:{sendMessage:async m=>({ok:true,result:{alive:!!tabs.get("offscreen")?.subject.owns(m.owner)}})},tabs:{sendMessage:async(id,m)=>({ok:true,result:{alive:tabs.size ? !!tabs.get(id)?.subject.owns(m.owner) : true}})}},FB:{reg:(_,fn)=>handle=fn}});
 vm.runInContext(fs.readFileSync(new URL('../bg/06.js',import.meta.url),'utf8').replace("  FB.reg('m06'","  globalThis.bgSubject = { ensurePlaceholder };\n  FB.reg('m06'"),ctx);
 return {call:m=>handle(m,m.offscreen ? {url:"chrome-extension://fixture/io/off.html"} : {tab:{id:m.tabId||1}}),storage,subject:ctx.bgSubject};
}
test('后台跨content认领仅一个owner，存档合并保留并发系列',async()=>{
 const b=background();
 const base={runId:'r',planHash:'h',actId:'act_123',total:2,entries:[],done:[],stats:{adsTotal:2}};
 const begin=await b.call({type:'rebuildBegin',base}); assert.equal(begin.ok,true);
 const [a,c]=await Promise.all(['owner-a','owner-b'].map(owner=>b.call({type:'rebuildClaim',runId:'r',key:'c:0',name:'C',owner})));
 assert.equal([a,c].filter(x=>x.claimed).length,1);
 await b.call({type:'rebuildClaim',runId:'r',key:'c:1',name:'D',owner:'owner-d'});
 await Promise.all([['c:0','owner-a'],['c:1','owner-d']].map(([key,owner])=>b.call({type:'rebuildSave',runId:'r',key,owner,entry:{name:key,result:{complete:true,ads:[{id:key,ok:true}],errors:[]}},release:true})));
 assert.equal(b.storage['m06.rebuild'].entries.length,2);assert.equal(b.storage['m06.rebuild'].stats.ads,2);assert.equal(b.storage['m06.rebuild'].finished,true);
});

test('停止发生在检查点await期间，不再提交POST，恢复仍可补建',async()=>{
 const {subject,calls}=runtime(async m=>({ok:true,data:{id:m.path,data:[]}}));
 let saved,stopped=false;
 const checkpoint=async value=>{saved=structuredClone(value);if(saved.nodes.campaign?.inflight)stopped=true;};
 await assert.rejects(subject.rebuildCampaign(campaign,'123',{checkpoint,shouldStop:async()=>stopped}),e=>e.code==='STOPPED');
 assert.equal(calls.filter(m=>m.method==='POST').length,0);
 assert.equal(saved.nodes.campaign.inflight,undefined);
 const r=await subject.rebuildCampaign(campaign,'123',{resume:saved});assert.equal(r.complete,true);
});
test('未知创建响应落盘后再次续建保持未知，零重复POST',async()=>{
 const {subject,calls}=runtime(async()=>({ok:false,code:'BAD_RESPONSE',error:'lost response'}));
 let saved;const checkpoint=async value=>saved=structuredClone(value);
 await assert.rejects(subject.rebuildCampaign(campaign,'123',{checkpoint}),e=>e.code==='RESULT_UNKNOWN');
 assert.equal(saved.nodes.campaign.unknown,true);
 calls.length=0;
 await assert.rejects(subject.rebuildCampaign(campaign,'123',{resume:saved,checkpoint}),e=>e.code==='RESULT_UNKNOWN');
 assert.equal(calls.filter(m=>m.method==='POST').length,0);
});
test('两个content和同content重复调用只创建一套节点，owner结束后结果共享',async()=>{
 const tabs=new Map(),b=background({},tabs);
 const base={runId:'r2',planHash:'h2',actId:'act_123',total:1,entries:[],done:[],stats:{adsTotal:1}};
 await b.call({type:'rebuildBegin',base});
 let release;const gate=new Promise(r=>release=r);
 const graph=async m=>{if(m.path.endsWith('/ads'))await gate;return {ok:true,data:{id:'new-'+m.path,data:[]}};};
 const h1=runtime(graph,m=>b.call({...m,tabId:1})),h2=runtime(graph,m=>b.call({...m,tabId:2}));tabs.set(1,h1);tabs.set(2,h2);
 const opts={runId:'r2',planHash:'h2',campaignKey:'c:0'};
 const p1=h1.subject.trackedRebuildCampaign(campaign,'act_123',opts);
 assert.equal(h1.subject.trackedRebuildCampaign(campaign,'act_123',opts),p1);
 for(let i=0;i<200 && !h1.calls.some(m=>m.path==='act_123/ads');i++) await new Promise(r=>setImmediate(r));
 assert.ok(h1.calls.some(m=>m.path==='act_123/ads'));
 const p2=h2.subject.trackedRebuildCampaign(campaign,'act_123',opts);
 for(let i=0;i<10;i++)await new Promise(r=>setImmediate(r));
 assert.equal(h2.calls.filter(m=>m.method==='POST').length,0);
 release();const results=await Promise.all([p1,p2]);
 assert.equal(results[0].result.campaign.id,results[1].result.campaign.id);
 assert.equal([...h1.calls,...h2.calls].filter(m=>m.method==='POST').length,4);
 assert.equal(b.storage['m06.rebuild'].finished,true);
});
test('离屏没有tabId时仍阻止页签夺权，两个content只建一套并清空节点占位',async()=>{
 const tabs=new Map(),b=background({},tabs);
 await b.call({type:'rebuildBegin',base:{runId:'off-r',planHash:'h',actId:'act_123',total:1,entries:[],done:[],stats:{adsTotal:1}}});
 let release;const gate=new Promise(r=>release=r);
 const graph=async m=>{if(m.path==='act_123/ads')await gate;return {ok:true,data:{id:'off-'+m.path,data:[]}};};
 const off=runtime(graph,m=>b.call({...m,offscreen:true}));tabs.set('offscreen',off);
 const tab=runtime(graph,m=>b.call({...m,tabId:7}));tabs.set(7,tab);
 const opts={runId:'off-r',planHash:'h',campaignKey:'c:0'};
 const p1=off.subject.trackedRebuildCampaign(campaign,'act_123',opts);
 for(let i=0;i<200&&!off.calls.some(m=>m.path==='act_123/ads');i++)await new Promise(r=>setImmediate(r));
 assert.ok(off.calls.some(m=>m.path==='act_123/ads'));
 assert.equal(b.storage['m06.rebuild'].entries[0].tabId,undefined);
 assert.equal(Object.keys(b.storage).filter(k=>k.startsWith('m06.claim.')).length,1);
 const p2=tab.subject.trackedRebuildCampaign(campaign,'act_123',opts);
 for(let i=0;i<10;i++)await new Promise(r=>setImmediate(r));
 assert.equal(tab.calls.filter(m=>m.method==='POST').length,0);
 release();await Promise.all([p1,p2]);
 assert.equal([...off.calls,...tab.calls].filter(m=>m.method==='POST').length,4);
 assert.equal(b.storage['m06.rebuild'].finished,true);
 assert.equal(Object.keys(b.storage).filter(k=>k.startsWith('m06.claim.')).length,0);
});

test('后台重启后已有owner仍被认领保护；停止run会拒绝后续写入',async()=>{
 const tabs=new Map(),b=background({},tabs);
 await b.call({type:'rebuildBegin',base:{runId:'restart',planHash:'h',actId:'act_123',total:1,entries:[],done:[],stats:{adsTotal:1}}});
 await b.call({type:'rebuildClaim',runId:'restart',key:'c:0',name:'C',owner:'alive',tabId:1});
 const restarted=background(b.storage);
 assert.equal((await restarted.call({type:'rebuildClaim',runId:'restart',key:'c:0',name:'C',owner:'other'})).claimed,false);
 await restarted.call({type:'rebuildStop',runId:'restart'});
 const r=await restarted.call({type:'graph',path:'act_123/ads',method:'POST',runId:'restart',token:'offline'});
 assert.equal(r.code,'STOPPED');
});

test('后台占位创意同户Promise单飞，跨户ID在批末全部清理',async()=>{
 const calls=[];let counter=0;
 const b=background({},new Map(),async(url,init)=>{
   const p=new URL(url).pathname.replace(/^\/v[^/]+\//,'');calls.push({p,method:init.method});
   const data=p==='me/accounts'?{data:[{id:'page',tasks:['ADVERTISE']}]}:p.endsWith('/adcreatives')?{id:'placeholder-'+(++counter)}:{success:true};
   return {status:200,text:async()=>JSON.stringify(data)};
 });
 const [a,c]=await Promise.all([b.subject.ensurePlaceholder('fixture','123'),b.subject.ensurePlaceholder('fixture','123')]);
 assert.equal(a,c);await b.subject.ensurePlaceholder('fixture','456');
 assert.equal(calls.filter(c=>c.method==='POST').length,2);
 const started=await b.call({type:'deleteJob',token:'fixture',ids:['ad-1'],runId:'delete-fixture'});assert.equal(started.ok,true);
 for(let i=0;i<200 && !(await b.call({type:'jobState'})).job.finished;i++)await new Promise(r=>setImmediate(r));
 assert.equal((await b.call({type:'jobState'})).job.finished,true);
 assert.deepEqual(calls.filter(c=>c.method==='DELETE'&&c.p.startsWith('placeholder')).map(c=>c.p).sort(),['placeholder-1','placeholder-2']);
});

test('创建完成检查点同时保存发布意图，断点重载仍仅补发布',async()=>{
 const b=background();
 await b.call({type:'rebuildBegin',base:{runId:'atomic-active',planHash:'h',actId:'act_123',total:1,entries:[],done:[],stats:{adsTotal:1}}});
 let completeSnapshot;
 const first=runtime(async m=>({ok:true,data:{id:'new-'+m.path,data:[]}}),async m=>{
   const response=await b.call(m);
   if(m.type==='rebuildSave'&&m.entry.result?.complete&&!completeSnapshot)completeSnapshot=structuredClone(b.storage);
   return response;
 });
 const opts={runId:'atomic-active',planHash:'h',campaignKey:'c:0',active:true};
 await first.subject.trackedRebuildCampaign(campaign,'act_123',opts);
 assert.equal(completeSnapshot['m06.rebuild'].entries[0].publishPending,true);
 // 模拟content恰在最终创建检查点落盘后重载，旧owner已不存在。
 const restarted=background(completeSnapshot,new Map([[99,null]]));
 const next=runtime(async()=>({ok:true,data:{success:true}}),m=>restarted.call(m));
 await next.subject.trackedRebuildCampaign(campaign,'act_123',opts);
 /* 补发布只开启系列本身，不再连带把组和广告一起开成 ACTIVE。
    这条断言以前写的是三层（`…/campaigns` + `…/adsets` + `…/ads`），
    那正是「勾了『建完把系列开启』，表里写着 PAUSED 的组和广告也被开」的旧口径
    （codex 审查第 1 条：正常操作就能稳定触发的静默状态改写）。
    组和广告各自的投放状态已经由表里的 Ad Set Run Status / Ad Status 决定，
    补发布这一步不许再覆盖它们。 */
 assert.deepEqual(next.calls.filter(m=>m.method==='POST').map(m=>m.path),['new-act_123/campaigns']);
 assert.equal(restarted.storage['m06.rebuild'].finished,true);
});

test('造不出占位创意就借户内现成创意，归档后再删，失效广告也能删干净',async()=>{
 let deletes=0;
 const {subject}=runtime(async m=>{
  if(m.path==='me/adaccounts') return {ok:true,data:{data:[]}};
  if(m.method==='GET' && /\/adcreatives$/.test(String(m.path))) return {ok:true,data:{data:[{id:'cr-existing',name:'旧创意'}]}};
  if(m.method==='GET') return {ok:true,data:{account_id:'123',status:'ACTIVE',effective_status:'ACTIVE'}};
  if(m.method==='POST') return {ok:true,data:{success:true}};
  deletes++;
  /* 前 3 次 DELETE（首删 + 换创意后两次重试）都撞 2446289；第 4 次是归档之后那一发 */
  if(deletes<4) return {ok:true,data:{error:{code:100,error_subcode:2446289,message:'帖子不可用',error_user_msg:'此广告的帖子不可用'}}};
  return {ok:true,data:{success:true}};
 });
 const r=await subject.deleteAds(['ad_1'],null,1,'run-x');
 assert.equal(r[0].state,'ok');
});

test('DELETE 报 Invalid parameter 但回读已是删除状态，记成功不记失败',async()=>{
 const {subject}=runtime(async m=>{
  if(m.method==='DELETE') return {ok:true,data:{error:{code:100,message:'Invalid parameter'}}};
  return {ok:true,data:{status:'DELETED',effective_status:'DELETED'}};
 });
 const r=await subject.deleteAds(['ad_2'],null,1,'run-y');
 assert.equal(r[0].state,'ok');
 assert.match(String(r[0].message||''),/回读确认/);
});

test('广告主被拒时优先沿用它自己组里已有的公示，只补空着的另一半',async()=>{
 let posted=null;
 const {subject}=runtime(async m=>{
  if(m.path==='ad_3') return {ok:true,data:{adset_id:'as1'}};
  if(m.path==='as1' && (!m.method||m.method==='GET')) return {ok:true,data:{id:'as1',regional_regulation_identities:{universal_beneficiary:'1001'}}};
  if(m.method==='POST' && m.path==='as1'){ posted=m.body; return {ok:true,data:{success:true}}; }
  return {ok:true,data:{}};
 });
 await subject.repairAdvertiser('ad_3','123');
 assert.deepEqual(JSON.parse(posted.regional_regulation_identities),{universal_beneficiary:'1001'});
});

test('组里没有公示时用账户默认公示，不拿同户别的组来猜',async()=>{
 let posted=null;
 const {subject}=runtime(async m=>{
  if(m.path==='ad_3') return {ok:true,data:{adset_id:'as1'}};
  if(m.path==='as1' && (!m.method||m.method==='GET')) return {ok:true,data:{id:'as1',regional_regulation_identities:{}}};
  if(m.path==='act_123') return {ok:true,data:{default_dsa_beneficiary:'9001',default_dsa_payor:'9002'}};
  /* 同户别的组配了别的身份——不许拿来覆盖 */
  if(String(m.path)==='act_123/adsets') return {ok:true,data:{data:[{id:'s9',regional_regulation_identities:{universal_beneficiary:'7777',universal_payer:'8888'}}]}};
  if(m.method==='POST' && m.path==='as1'){ posted=m.body; return {ok:true,data:{success:true}}; }
  return {ok:true,data:{}};
 });
 await subject.repairAdvertiser('ad_3','123');
 assert.deepEqual(JSON.parse(posted.regional_regulation_identities),{universal_beneficiary:'9001',universal_payer:'9002'});
});

test('组里和账户都读不到公示时如实失败，不猜一个写上去',async()=>{
 let posted=null;
 const {subject}=runtime(async m=>{
  if(m.path==='ad_3') return {ok:true,data:{adset_id:'as1'}};
  if(m.path==='as1' && (!m.method||m.method==='GET')) return {ok:true,data:{id:'as1',regional_regulation_identities:{}}};
  if(m.path==='act_123') return {ok:true,data:{}};
  if(String(m.path)==='act_123/adsets') return {ok:true,data:{data:[{id:'s9',regional_regulation_identities:{universal_beneficiary:'7777'}}]}};
  if(m.method==='POST'){ posted=m.body; return {ok:true,data:{success:true}}; }
  return {ok:true,data:{}};
 });
 await assert.rejects(()=>subject.repairAdvertiser('ad_3','123'), /读不到可用的公示/);
 assert.equal(posted, null, '读不到就不该发任何 POST');
});

/* 被拒判定：没在跑的广告（状态被父级继承成 ADSET_PAUSED / CAMPAIGN_PAUSED）只要审核被拒，
   一样要清——老大原话「未投放这类被拒的广告也是一并清理的」。 */
const judge = runtime(async () => ({ ok: true, data: {} })).subject;

test('正在投且明确被拒 → 算', () => {
  assert.equal(judge.isRejected({ id: 'a1', status: 'ACTIVE', effective_status: 'DISAPPROVED' }), true);
});

test('广告组停了、状态显示 ADSET_PAUSED，但审核被拒 → 也算', () => {
  assert.equal(judge.isRejected({
    id: 'a2', status: 'ACTIVE', effective_status: 'ADSET_PAUSED',
    issues_info: [{ error_code: 9, error_type: 'POLICY', error_summary: '广告被拒', error_message: '内容违反广告政策' }]
  }), true);
});

test('系列暂停、状态显示 CAMPAIGN_PAUSED，issues 里只有英文拒绝理由 → 也算', () => {
  assert.equal(judge.isRejected({
    id: 'a3', status: 'ACTIVE', effective_status: 'CAMPAIGN_PAUSED',
    issues_info: [{ error_code: '', error_type: 'CONTENT', error_summary: 'Ad disapproved', error_message: 'Prohibited content' }]
  }), true);
});

test('待审核、没有任何拒绝证据 → 不碰', () => {
  assert.equal(judge.isRejected({
    id: 'a4', status: 'ACTIVE', effective_status: 'PENDING_REVIEW', issues_info: []
  }), false);
});

test('有 WITH_ISSUES 但问题不是审核（要验证身份）→ 不碰', () => {
  assert.equal(judge.isRejected({
    id: 'a5', status: 'ACTIVE', effective_status: 'WITH_ISSUES',
    issues_info: [{ error_code: 3858385, error_type: 'BUSINESS', error_summary: '需要验证账户身份', error_message: '请完成身份验证' }]
  }), false);
});

test('已归档 / 已删除的不管有没有拒绝证据都不列', () => {
  assert.equal(judge.isRejected({ id: 'a6', status: 'ARCHIVED', effective_status: 'DISAPPROVED' }), false);
  assert.equal(judge.isRejected({ id: 'a7', status: 'DELETED', effective_status: 'DISAPPROVED' }), false);
});

test('ad_review_feedback 里写着审核被拒，即使 effective_status 是 PAUSED 也算', () => {
  assert.equal(judge.isRejected({
    id: 'a8', status: 'PAUSED', effective_status: 'PAUSED', ad_review_feedback: '审核未通过：广告被拒'
  }), true);
});
