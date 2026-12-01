/* 把 plan 的结果喂给 content.js 的创意组装函数，打印**真正会发给 Meta 的那段 body**。
 *
 * 跑法：node tools/check-creative-body.mjs <xlsx>...
 *       M06_LIMIT=3 node tools/check-creative-body.mjs xxx.xlsx   # 每种形态只看几条
 *
 * 为什么需要这个：形态判对（kind）只是一半，另一半是创意字段拼得对不对。
 * 真机跑一次要过登录、要花配额，而「body 里少一个必填字段」在本地就能看出来。
 * 这里切的是 06/content.js 的真实源码，不是抄一份——抄的那份改坏了也不会红。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CONTENT = fs.readFileSync(path.join(ROOT, '06', 'content.js'), 'utf8');

/* 按函数签名切一段源码出来。签名必须能在源文件里唯一命中——
   06/content.js 里有两个 report 函数，就是被这个坑过一次。 */
function sliceFn(src, signature) {
  const i = src.indexOf(signature);
  if (i < 0) throw new Error('切不到源码：' + signature);
  if (src.indexOf(signature, i + 1) >= 0) throw new Error('源码里有多个同名函数，签名要更具体：' + signature);
  let depth = 0;
  let started = false;
  for (let k = i; k < src.length; k += 1) {
    const ch = src[k];
    if (ch === '{') { depth += 1; started = true; }
    else if (ch === '}') {
      depth -= 1;
      if (started && depth === 0) return src.slice(i, k + 1);
    }
  }
  throw new Error('花括号没闭合：' + signature);
}

const PARTS = [
  'function j(v) {',
  'function thumbHashFor(ad, videoId, url) {',
  'function thumbErrorFor(ad, videoId, url) {',
  'function postCreative(ad) {',
  'function catalogCreative(ad, pageId, igId) {',
  'function singleCreative(ad, pageId, one, igId) {',
  'function multiCreative(ad, pageId, langs, label, igId, set) {',
  'function creativeBodies(set, ad, pageId, igId) {',
  /* bodiesFor 是 creativeBodies 的内层调用：按 kind 分派到 catalogCreative /
     postCreative / singleCreative / multiCreative。少了它，切片出来的
     creativeBodies 一调就 ReferenceError——而外面看起来只是「组装失败」，
     很容易被当成创意数据有问题。 */
  'function bodiesFor(set, ad, pageId, igId) {',
  /* withEnhance 给创意挂「进阶赋能型素材增强」那 11 个 enroll_status。
     ADVANCED_KEYS / REST_KEYS 是它体内自己的常量，跟着切片一起搬。 */
  'function withEnhance(body, ad) {',
];
const CREATIVE_SRC = PARTS.map((s) => sliceFn(CONTENT, s)).join('\n\n');

const ctx = {
  TextDecoder, TextEncoder, Promise, console, Uint8Array, ArrayBuffer, DataView,
  Math, JSON, String, Number, Object, Array, parseInt, parseFloat, isNaN, Date, RegExp, Error,
  Map, Set,
};
ctx.globalThis = ctx;
vm.createContext(ctx);
for (const f of ['01/lib/engine/00-ns.js', '01/lib/engine/40-xlsx.js']) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
}
new Function('globalThis', fs.readFileSync(path.join(ROOT, '06', 'plan.js'), 'utf8'))(ctx);
/* 必须把 ctx 当形参传进去：new Function 里的 globalThis 在 Node 里指向真 global，
   不是我们造的沙箱——直接写 globalThis.x = 会在 Node 上挂，沙箱里查不到。 */
new Function('globalThis', CREATIVE_SRC + '\nglobalThis.__creativeBodies = creativeBodies;')(ctx);

const files = process.argv.slice(2);
if (!files.length) { console.log('用法：node tools/check-creative-body.mjs <xlsx>...'); process.exit(1); }
const LIMIT = Math.max(1, Number(process.env.M06_LIMIT) || 2);

/* 封面的解析在真机上要打 Graph 接口，本地没法做。
   这里给一个「目标户已经解析好了」的桩，只看 body 形状对不对。 */
function stubHashes(ad) {
  if (!ad.videoId) return ad;
  ad.thumbHashes = ad.thumbHashes || {};
  ad.thumbHashes[String(ad.videoId)] = 'deadbeefdeadbeefdeadbeefdeadbeef';
  return ad;
}

function norm(h) {
  return String(h == null ? '' : h).trim().toLowerCase().replace(/[\s_()（）]/g, '');
}

for (const f of files) {
  const abs = path.resolve(f);
  if (!fs.existsSync(abs)) { console.log(abs + ' 不存在'); continue; }
  const parsed = await ctx.FBAdCleaner.parseXlsx(new Uint8Array(fs.readFileSync(abs)));
  const plan = ctx.FBImportPlan.buildPlan({ headers: parsed.headers, rows: parsed.rows }, {});

  /* 表里 Link Object ID 是面板预填 pageId 的来源，跟 popup 的行为保持一致 */
  const idx = {};
  parsed.headers.forEach((h, i) => { idx[norm(h)] = i; });
  const iLinkObj = idx['linkobjectid'];
  const guessPage = iLinkObj != null && parsed.rows[0]
    ? String(parsed.rows[0][iLinkObj] || '').replace(/^[a-z]{1,3}:\s*/i, '').replace(/\D/g, '')
    : '';

  console.log('\n================ ' + path.basename(abs) + ' ================');
  console.log('推断的 pageId（面板预填）：' + (guessPage || '（空）'));

  const seenKinds = new Map();
  plan.campaigns.forEach((c) => {
    c.adsets.forEach((s) => {
      s.ads.forEach((ad) => {
        const n = seenKinds.get(ad.kind) || 0;
        if (n >= LIMIT) return;
        seenKinds.set(ad.kind, n + 1);
        stubHashes(ad);
        console.log('\n  ── kind=' + (ad.kind || '（空）') + '  「' + ad.name + '」');
        if (ad.postId) console.log('     postId=' + ad.postId + (ad.postOwner ? '  postOwner=' + ad.postOwner : ''));
        let parts;
        try {
          parts = ctx.__creativeBodies(s, ad, ad.pageId || guessPage, '');
        } catch (e) {
          console.log('     ✗ 组装失败：' + String((e && e.message) || e).slice(0, 300));
          return;
        }
        parts.forEach((p, i) => {
          console.log('     创意[' + i + '] ' + (p.suffix || '（单包）'));
          let body = p.body;
          /* object_story_spec / asset_feed_spec 在真请求里是 JSON 字符串，
             这里展开来看，不然关键字段全挤在一行里读不出来 */
          const shown = Object.assign({}, body);
          ['object_story_spec', 'asset_feed_spec'].forEach((k) => {
            if (typeof shown[k] === 'string') {
              try { shown[k] = JSON.parse(shown[k]); } catch (e) { /* 留着原样 */ }
            }
          });
          const txt = JSON.stringify(shown, null, 2);
          console.log(txt.split('\n').map((l) => '       ' + l).join('\n'));
        });
      });
    });
  });

  console.log('\n  已组装的形态：' + Array.from(seenKinds.keys()).map((k) => k || '(空)').join(', '));
}
