/* eslint-disable */
/**
 * 06/content.js 的 advertiserCandidates：从「这个户配过哪些广告主公示」里
 * 拼出候选列表，给用户在绑卡/重建时选一个「已验证的广告主」。
 *
 * 错了不报错，只是候选里少几条（用户手填 ID）或者多几条坏的
 * （填上去提交必被拒「请提供已验证的广告主」）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', '06', 'content.js'), 'utf8');

let pass = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail ? '：' + detail : ''));
}
function check(name, got, want) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) { pass++; return; }
  fails.push(name + '：期望 ' + b + '，实际 ' + a);
}
function has(name, text, needle) {
  if (String(text || '').indexOf(needle) >= 0) { pass++; return; }
  fails.push(name + '：「' + String(text || '').slice(0, 120) + '」里没有「' + needle + '」');
}

function sliceFn(sig) {
  const at = SRC.indexOf(sig);
  if (at < 0) throw new Error('切不到：' + sig);
  let i = SRC.indexOf('{', at);
  let depth = 0;
  for (; i < SRC.length; i++) {
    const ch = SRC[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return SRC.slice(at, i + 1);
    }
  }
  throw new Error('花括号不配平：' + sig);
}

const BODY = 'var out;\n'
  + sliceFn('async function advertiserCandidates(')
  + '\nreturn { advertiserCandidates: advertiserCandidates };';

/* ---------- 沙箱 ---------- */
function boot(opts) {
  const o = opts || {};
  const calls = { api: [], getAll: [] };
  const api = async function (p, opt) {
    calls.api.push({ path: p, opt: opt });
    if (o.api) return o.api(p, opt, calls);
    return {};
  };
  const getAll = async function (p, params, maxPages, onPage) {
    calls.getAll.push({ path: p, params: params, maxPages: maxPages });
    if (o.getAll) return o.getAll(p, params, maxPages, onPage, calls);
    return [];
  };
  const doc = {
    querySelectorAll: function () { return []; },
  };
  const fn = new Function('api', 'getAll', 'document', 'location', 'errText',
    'return (function () {\n' + BODY + '\n})();');
  const api2 = fn(api, getAll, doc, { href: 'https://business.facebook.com/' },
    function (e) { return (e && e.message) || String(e); });
  return { api: api2, calls: calls };
}

function cands(r) {
  return (r.candidates || []).map(function (c) { return [c.beneficiary, c.payer]; });
}

async function main() {
  console.log('[1] 账户 ID 归一');
  {
    const b = boot();
    const r = await b.api.advertiserCandidates('123');
    check('[1] 补 act_ 前缀', r.actId, 'act_123');
    const r2 = await b.api.advertiserCandidates('act_123');
    check('[1] 已有前缀不重复加', r2.actId, 'act_123');
    let threw = null;
    try { await b.api.advertiserCandidates(''); } catch (e) { threw = e; }
    check('[1] 空 ID 要抛', threw && threw.message, '缺少有效的目标广告账户 ID');
    threw = null;
    try { await b.api.advertiserCandidates('abc'); } catch (e) { threw = e; }
    has('[1] 非数字要抛', threw && threw.message, '缺少有效的目标广告账户 ID');
    /* 钉住现状：前后有空格就抛（源码不做 trim） */
    threw = null;
    try { await b.api.advertiserCandidates(' act_9 '); } catch (e) { threw = e; }
    has('[1] 钉住现状：前后带空格会抛', threw && threw.message, '缺少有效的目标广告账户 ID');
  }

  console.log('[2] 源 1：账户默认公示');
  {
    const b = boot({
      api: async function (p) {
        if (p === 'act_1') {
          return {
            id: 'act_1', name: '测试户',
            default_dsa_beneficiary: '111',
            default_dsa_payor: '222',
            end_advertiser_name: '某某公司',
          };
        }
        return {};
      },
    });
    const r = await b.api.advertiserCandidates('1');
    check('[2] 用默认公示拼一个候选', cands(r), [['111', '222']]);
    check('[2] 源标记', r.sources, ['账户默认公示']);
    check('[2] account 照抄', [r.account.name, r.account.endAdvertiser, r.account.defaultBeneficiary], ['测试户', '某某公司', '111']);
    check('[2] rank 是 0（排最前）', r.candidates[0].rank, 0);
  }
  {
    const b = boot({
      api: async function (p) {
        if (p === 'act_1') return { id: 'act_1', default_dsa_beneficiary: '某某公司', default_dsa_payor: '' };
        return {};
      },
    });
    const r = await b.api.advertiserCandidates('1');
    check('[2] 名称不是 ID，不进候选', cands(r), []);
    has('[2] 给一句提示', r.hints.join('\n'), '不是实体 ID');
    has('[2] 提示里带上名称', r.hints.join('\n'), '某某公司');
  }
  {
    const b = boot({
      api: async function (p) {
        if (p === 'act_1') throw new Error('没有查看权限');
        return {};
      },
      getAll: async function () { return []; },
    });
    const r = await b.api.advertiserCandidates('1');
    has('[2] 读失败记进 debug', r.debug.join('\n'), '账户默认公示读取失败');
    has('[2] 带上原因', r.debug.join('\n'), '没有查看权限');
  }

  console.log('[3] 源 2：广告组上真的配过的公示');
  {
    const rows = [
      { id: 'a1', regional_regulation_identities: JSON.stringify({ br_beneficiary: '111', br_payor: '222' }) },
      { id: 'a2', regional_regulation_identities: '{"br_beneficiary":"111","br_payor":"222"}' },
      { id: 'a3', dsa_beneficiary: '333', dsa_payor: '444' },
      { id: 'a4', regional_regulation_identities: { br_beneficiary: 'not-an-id' } },
      { id: 'a5' },
      { id: 'a1', regional_regulation_identities: '{"br_beneficiary":"999"}' },
    ];
    const b = boot({
      api: async function () { return {}; },
      getAll: async function (p, params, maxPages, onPage) {
        if (p === 'act_1/adsets') {
          if (onPage) onPage({ count: rows.length, hasNext: false });
          return rows;
        }
        return [];
      },
    });
    const r = await b.api.advertiserCandidates('1');
    /* 两个完整组合 + 两边各自的「仅广告主」单边候选 = 4 条 */
    check('[3] 两个组合 + 两条单边', cands(r).length, 4);
    has('[3] 111/222 在', JSON.stringify(cands(r)), '["111","222"]');
    has('[3] 333/444 在', JSON.stringify(cands(r)), '["333","444"]');
    ok('[3] 重复 id 只算一次（999 不该出现）', JSON.stringify(cands(r)).indexOf('999') < 0);
    has('[3] 非数字 ID 记一句', r.debug.join('\n'), '不是数字 ID');
    check('[3] 扫描条数来自 onPage', r.scanned, 6);
    check('[3] 源标记（完整组合 + 单边）', r.sources, ['该户广告组已配置', '仅广告主']);
  }
  {
    const b = boot({
      api: async function () { return {}; },
      getAll: async function (p, params, maxPages, onPage) {
        if (p === 'act_1/adsets') {
          if (onPage) onPage({ count: 200, hasNext: true });
          return [{ id: 'a1', dsa_beneficiary: '111' }];
        }
        return [];
      },
    });
    const r = await b.api.advertiserCandidates('1');
    has('[3] 还有下一页就提醒不完整', r.debug.join('\n'), '仍有后续广告组');
    check('[3] partial 标上', r.partial, true);
    check('[3] 只读了广告主就够', cands(r), [['111', '']]);
  }
  {
    const b = boot({
      api: async function () { return {}; },
      getAll: async function (p) {
        if (p === 'act_1/adsets') throw new Error('token 过期');
        return [];
      },
    });
    const r = await b.api.advertiserCandidates('1');
    has('[3] 读广告组失败记进 error', r.error, '广告组公示读取失败');
    ok('[3] 有 error 时不去扫别的户', b.calls.getAll.filter((c) => c.path === 'me/adaccounts').length === 0);
  }

  console.log('[4] 源 3：同 BM 其他户配过的');
  {
    /* 2.7.53 起源 3 要显式 wide 才跑：实测本户 42~202 个广告组里 0 个带公示，
       串行扫 5 个户要 3.3 秒，而导入路径等的就是这个。 */
    const b = boot({
      api: async function () { return {}; },
      getAll: async function (p) {
        if (p === 'act_1/adsets') return [];
        if (p === 'me/adaccounts') {
          return [
            { id: 'act_1', account_id: '1', name: '自己' },
            { id: 'act_2', account_id: '2', name: '另一个户' },
          ];
        }
        if (p === 'act_2/adsets') return [{ id: 'x1', regional_regulation_identities: '{"br_beneficiary":"777"}' }];
        return [];
      },
    });
    const r = await b.api.advertiserCandidates('1', { wide: true });
    check('[4] 别的户读到的也算候选', cands(r), [['777', '']]);
    has('[4] 提醒来源不是当前户', r.hints.join('\n'), '另一个户');
    has('[4] 源标记', r.sources.join(','), '同 BM 其他户已配置');
  }
  {
    /* 默认（不传 wide）绝不能跑去扫别的户：这是导入速度的关键 */
    const b = boot({
      api: async function () { return {}; },
      getAll: async function (p) {
        if (p === 'act_1/adsets') return [];
        if (p === 'me/adaccounts') return [{ id: 'act_2', account_id: '2', name: '别的户' }];
        return [];
      },
    });
    await b.api.advertiserCandidates('1');
    ok('[4] 不传 wide 就不扫别的户', b.calls.getAll.filter((c) => c.path === 'me/adaccounts').length === 0);
  }
  {
    /* 本户读到「完整组合」时不该再去扫别的户 */
    const b = boot({
      api: async function () { return {}; },
      getAll: async function (p) {
        if (p === 'act_1/adsets') return [{ id: 'a1', dsa_beneficiary: '111', dsa_payor: '222' }];
        return [];
      },
    });
    await b.api.advertiserCandidates('1', { wide: true });
    ok('[4] 本户有完整组合就不扫别的户', b.calls.getAll.filter((c) => c.path === 'me/adaccounts').length === 0);
  }
  {
    /* 钉住现状：本户只有「仅广告主」时，wide 下仍会去别的户找完整组合 ——
       因为组合候选在源 2 里加，单边候选要等到源 3 之后才加，
       所以「有没有候选」这一步看到的只有完整组合。 */
    const b = boot({
      api: async function () { return {}; },
      getAll: async function (p) {
        if (p === 'act_1/adsets') return [{ id: 'a1', dsa_beneficiary: '111' }];
        return [];
      },
    });
    await b.api.advertiserCandidates('1', { wide: true });
    ok('[4] 钉住现状：只有单边时仍去扫别的户',
      b.calls.getAll.filter((c) => c.path === 'me/adaccounts').length === 1);
  }
  {
    /* 最多扫 5 个户 */
    const b = boot({
      api: async function () { return {}; },
      getAll: async function (p) {
        if (p === 'act_1/adsets') return [];
        if (p === 'me/adaccounts') {
          return [1, 2, 3, 4, 5, 6, 7].map((n) => ({ id: 'act_' + n, name: '户' + n }));
        }
        return [];
      },
    });
    await b.api.advertiserCandidates('1', { wide: true });
    const scanned = b.calls.getAll.filter((c) => /^act_\d+\/adsets$/.test(c.path) && c.path !== 'act_1/adsets');
    ok('[4] 最多扫 5 个户', scanned.length <= 5, '实际 ' + scanned.length);
    check('[4] 每个户最多读 10 页', scanned[0] && scanned[0].maxPages, 10);
  }

  console.log('[5] 单边候选');
  {
    const b = boot({
      api: async function () { return {}; },
      getAll: async function (p) {
        if (p === 'act_1/adsets') {
          return [
            { id: 'a1', dsa_beneficiary: '111' },
            { id: 'a2', dsa_payor: '222' },
          ];
        }
        return [];
      },
    });
    const r = await b.api.advertiserCandidates('1');
    has('[5] 只有广告主的也列', JSON.stringify(cands(r)), '["111",""]');
    /* 只有付款方没有广告主的组合，Meta 要的「已验证广告主」根本对不上，
       源码里 add() 第二行就把它挡掉了，所以「仅付款方」这一支永远是空的。 */
    ok('[5] 只有付款方的不列（钉住现状）', JSON.stringify(cands(r)).indexOf('["","222"]') < 0);
  }

  console.log('[6] 同 ID 与同值归一');
  {
    const b = boot({
      api: async function (p) {
        if (p === 'act_1') return { id: 'act_1', default_dsa_beneficiary: '111', default_dsa_payor: '111' };
        return {};
      },
      getAll: async function () { return []; },
    });
    const r = await b.api.advertiserCandidates('1');
    check('[6] 广告主与付款方同 ID 时只留广告主', cands(r), [['111', '']]);
  }
  {
    const b = boot({
      api: async function () {
        return {};
      },
      getAll: async function (p) {
        if (p === 'act_1/adsets') {
          return [
            { id: 'a1', dsa_beneficiary: '111', dsa_payor: '222' },
            { id: 'a2', dsa_beneficiary: '111', dsa_payor: '222' },
          ];
        }
        return [];
      },
    });
    const r = await b.api.advertiserCandidates('1');
    check('[6] 同样的组合只留一条（不算单边那条）', cands(r).filter((c) => c[1] === '222').length, 1);
    check('[6] count 累加', r.candidates[0].count, 2);
  }

  console.log('[7] 名称解析与排序');
  {
    const b = boot({
      api: async function (p) {
        if (p === 'act_1') return { id: 'act_1', default_dsa_beneficiary: '111' };
        if (p === '111') return { id: '111', name: '甲公司' };
        return {};
      },
      getAll: async function () { return []; },
    });
    const r = await b.api.advertiserCandidates('1');
    check('[7] 名称解析出来', r.candidates[0].beneficiaryName, '甲公司');
    has('[7] label 带名称', r.candidates[0].label, '甲公司');
    has('[7] 没付款方时 label 说清楚（不能写「不填」——提交时会按同一实体补上）',
      r.candidates[0].label, '付款方同广告主实体');
  }
  {
    const b = boot({
      api: async function (p) {
        if (p === 'act_1') return { id: 'act_1', default_dsa_beneficiary: '111' };
        if (p === '111') return { id: '999', name: '不对的' };
        return {};
      },
      getAll: async function () { return []; },
    });
    const r = await b.api.advertiserCandidates('1');
    check('[7] 返回的 id 与请求的不一致时不信它', r.candidates[0].beneficiaryName, '');
    has('[7] 记一句名称读不到', r.debug.join('\n'), '名称不可读');
  }
  {
    const b = boot({
      api: async function () { return {}; },
      getAll: async function (p) {
        if (p === 'act_1/adsets') {
          return [
            { id: 'a1', dsa_beneficiary: '111' },
            { id: 'a2', dsa_beneficiary: '111' },
            { id: 'a3', dsa_beneficiary: '111' },
            { id: 'a4', dsa_beneficiary: '222' },
          ];
        }
        return [];
      },
    });
    const r = await b.api.advertiserCandidates('1');
    check('[7] 出现多的排前面', r.candidates[0].beneficiary, '111');
    check('[7] 次数', r.candidates[0].count, 3);
  }

  console.log('[8] 一条都没有时的提示');
  {
    const b = boot({ api: async function () { return {}; }, getAll: async function () { return []; } });
    const r = await b.api.advertiserCandidates('1');
    has('[8] 说清为什么没有', r.error, '没读到任何已配置的广告主');
    has('[8] 给出下一步', r.error, 'Ads Manager');
  }

  console.log('[9] 源码守护');
  {
    has('[9] 只有付款方不列', SRC, '这种组合提交必被拒，不列进候选');
    has('[9] 同 ID 归一', SRC, '语义等于「只填广告主」');
    has('[9] 其他户最多扫 5 个', SRC, ".slice(0, 5)");
    has('[9] 只在一条都没读到时才扫别的户', SRC, 'if (!out.candidates.length && !out.error) {');
    has('[9] 名称不能覆盖提交值', SRC, '不能用名称覆盖提交值');
    has('[9] 解析名称并发 4', SRC, 'i += 4');
    has('[9] 最多解析 40 个实体', SRC, 'ids.slice(0, 40)');
    has('[9] 候选上限 40', SRC, 'out.candidates.slice(0, 40)');
  }

  console.log('');
  if (fails.length) {
    fails.forEach((f) => console.log('✗ ' + f));
    console.log('广告主候选 ' + fails.length + ' 项失败（' + pass + ' 过 / ' + fails.length + ' 失败）');
    process.exit(1);
  }
  console.log('✓ 广告主候选全部通过（' + pass + ' 项）');
}

main().catch((e) => {
  console.error('炸了：' + (e && e.stack || e));
  process.exit(1);
});
