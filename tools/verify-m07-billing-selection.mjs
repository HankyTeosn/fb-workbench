/* Offline regression: node tools/verify-m07-billing-selection.mjs
 * Load the complete production IIFE, keeping its helpers and alias tables real.
 * Only browser startup and readTriple's DOM boundary are replaced. No message
 * handler is invoked, no DOM is supplied, and no payment operation is run.
 * Missing helpers are failures: this file intentionally precedes their repair.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const sourceUrl = new URL('../06/billing.js', import.meta.url);
const source = fs.readFileSync(sourceUrl, 'utf8');
const anchor = /^[ \t]*chrome\.runtime\.onMessage\.addListener\s*\(/m;
assert.equal([...source.matchAll(new RegExp(anchor.source, 'gm'))].length, 1,
  'Expected one runtime listener anchor for in-memory IIFE instrumentation');

// Insert declarations before listener registration, after all helper tables
// have initialized. Never extract functions or substitute production helpers.
const exportsSource = `
  globalThis.__billingTest = {
    billingProfile: typeof billingProfile === 'function' ? billingProfile : undefined,
    profileValueMatches: typeof profileValueMatches === 'function' ? profileValueMatches : undefined,
    tripleOk,
    setTriple(value) { readTriple = () => ({ ...value }); },
    traceSharedMatchers(o) {
      if (typeof billingProfile !== 'function' || typeof profileValueMatches !== 'function') {
        throw new Error('billingProfile/profileValueMatches are required');
      }
      const originalProfile = billingProfile;
      const originalMatches = profileValueMatches;
      const calls = { profile: 0, matches: 0 };
      try {
        billingProfile = function (...args) {
          calls.profile++;
          return originalProfile(...args);
        };
        profileValueMatches = function (...args) {
          calls.matches++;
          return originalMatches(...args);
        };
        return { result: tripleOk(o, true), calls };
      } finally {
        billingProfile = originalProfile;
        profileValueMatches = originalMatches;
      }
    }
  };
`;
const context = vm.createContext({
  window: {},
  location: { pathname: '/offline/billing_hub/accounts', href: 'https://billing.invalid/offline/billing_hub/accounts' },
  chrome: { runtime: { onMessage: { addListener() {} } } },
});
new vm.Script(source.replace(anchor, (match) => exportsSource + '\n' + match), {
  filename: sourceUrl.pathname,
}).runInContext(context, { timeout: 2000 });
const api = context.__billingTest;
assert.ok(api, 'Complete IIFE must reach the test export insertion');

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('PASS ' + name);
  } catch (error) {
    failed++;
    console.error('FAIL ' + name + '\n  ' + error.message);
  }
}
function required(name) {
  assert.equal(typeof api[name], 'function', `${name} must exist in the production IIFE`);
  return api[name];
}
function profile(options) {
  const result = required('billingProfile')(options);
  assert.ok(result && typeof result === 'object', 'billingProfile must return an object');
  for (const field of ['region', 'currency', 'tz']) {
    assert.ok(Array.isArray(result[field]), `${field} must be an array`);
    assert.ok(result[field].every((value) => typeof value === 'string'), `${field} must contain strings`);
  }
  return result;
}
function matches(value, wants, expected) {
  assert.equal(required('profileValueMatches')(value, wants), expected,
    JSON.stringify({ value, wants, expected }));
}
const hongKong = { region: '中国香港', currency: 'USD', timeZone: 'Asia/Hong_Kong', tzOffset: '+08:00' };
const correct = { region: '中国香港', currency: 'USD', tz: '香港 GMT+08:00' };
function verifyTriple(want, now, strict, expected) {
  api.setTriple(now);
  const result = api.tripleOk(want, strict);
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(result[key], value, `${key}: ${JSON.stringify({ want, now, strict, result })}`);
  }
  return result;
}

test('billingProfile exports arrays of strings for all three fields', () => profile(hongKong));
for (const region of ['中国香港', '香港特別行政區', 'Hong Kong']) {
  test(`billingProfile expands Hong Kong region input: ${region}`, () => {
    const p = profile({ ...hongKong, region });
    for (const alias of ['中国香港', '香港特別行政區', 'Hong Kong']) {
      assert.ok(p.region.includes(alias), `missing region alias ${alias}: ${JSON.stringify(p.region)}`);
    }
  });
}
for (const currency of ['USD', '美元']) {
  test(`billingProfile expands currency input: ${currency}`, () => {
    const p = profile({ ...hongKong, currency });
    assert.ok(p.currency.includes('USD'), 'missing USD alias');
    assert.ok(p.currency.includes('美元'), 'missing 美元 alias');
  });
}
for (const [currency, label] of [['EUR', '欧元'], ['HKD', '港币'], ['BRL', '巴西雷亚尔']]) {
  test(`billingProfile recognizes ${currency} without matching USD`, () => {
    const p = profile({ currency });
    matches(currency, p.currency, true);
    matches(label, p.currency, true);
    matches('USD', p.currency, false);
  });
}

// Literal expectations catch case/accent/underscore normalization being removed,
// and substring matching accepting currency codes or cities inside other words.
for (const [value, wants, expected] of [
  ['usd', ['USD'], true],
  ['美元 (USD)', ['USD'], true],
  ['  HONG\tKONG  ', ['Hong Kong'], true],
  ['São Paulo (GMT-03:00)', ['Sao Paulo'], true],
  ['Sao Paulo', ['São Paulo'], true],
  ['Sa\u0303o Paulo', ['Sao Paulo'], true],
  ['America/Sao_Paulo', ['Sao Paulo'], true],
  ['Asia/Hong_Kong', ['Hong Kong'], true],
  ['Hong Kong', ['Hong_Kong'], true],
  ['Singapore GMT+08:00', ['Singapore'], true],
  ['中国香港', ['香港'], true],
  ['USDX', ['USD'], false],
  ['XUSD', ['USD'], false],
  ['AUSDZ', ['USD'], false],
  ['Singaporean GMT+08:00', ['Singapore'], false],
  ['New Yorkshire', ['New York'], false],
  ['FakeHong Kong', ['Hong Kong'], false],
  ['Hong Konger', ['Hong Kong'], false],
  ['EUR', ['USD', '美元'], false],
  ['', ['USD'], false],
  ['USD', [], false],
]) {
  test(`profileValueMatches ${JSON.stringify(value)} / ${JSON.stringify(wants)} => ${expected}`,
    () => matches(value, wants, expected));
}

for (const [options, city] of [
  [{ timeZone: 'Asia/Hong_Kong', tzOffset: '+08:00' }, 'Hong Kong'],
  [{ timeZone: 'America/Sao_Paulo', tzOffset: '-03:00' }, 'São Paulo'],
  [{ timeZone: 'Europe/Prague', tzOffset: '+01:00' }, 'Prague'],
  [{ timeZone: 'Asia/Kolkata', tzLabel: '加尔各答 +5.5', tzOffset: '+05:30' }, '加尔各答'],
  [{ tzLabel: '加尔各答 +5.5' }, '加尔各答'],
  [{ tzLabel: 'Kolkata +5.5' }, 'Kolkata'],
]) {
  test(`billingProfile keeps city identity: ${JSON.stringify(options)}`, () => {
    const p = profile(options);
    matches(city, p.tz, true);
    matches('GMT' + (options.tzOffset || '+05:30'), p.tz, false);
  });
}

for (const [name, want, now, expected] of [
  ['Chinese Hong Kong and USD', hongKong, correct, true],
  ['traditional Hong Kong and Chinese dollar', hongKong,
    { region: '香港特別行政區', currency: '美元', tz: 'Hong Kong GMT+08:00' }, true],
  ['English Hong Kong and IANA city', hongKong,
    { region: 'Hong Kong', currency: 'usd', tz: 'Asia/Hong_Kong' }, true],
  ['reverse region and currency aliases', { ...hongKong, region: 'Hong Kong', currency: '美元' }, correct, true],
  ['accented Sao Paulo', { region: '巴西', currency: 'BRL', timeZone: 'America/Sao_Paulo' },
    { region: '巴西', currency: 'BRL', tz: 'São Paulo GMT-03:00' }, true],
  ['IANA city absent from alias table', { timeZone: 'Europe/Prague' },
    { tz: 'Europe/Prague GMT+01:00' }, true],
  ['Kolkata decimal label with IANA', { timeZone: 'Asia/Kolkata', tzLabel: '加尔各答 +5.5', tzOffset: '+05:30' },
    { tz: '加尔各答 GMT+05:30' }, true],
  ['Kolkata decimal label alone', { tzLabel: '加尔各答 +5.5' }, { tz: '加尔各答 GMT+05:30' }, true],
  ['Kolkata decimal label in English', { tzLabel: 'Kolkata +5.5' }, { tz: 'Kolkata GMT+05:30' }, true],
  ['wrong country', hongKong, { ...correct, region: '西班牙' }, false],
  ['wrong currency EUR', hongKong, { ...correct, currency: 'EUR' }, false],
  ['wrong currency HKD', hongKong, { ...correct, currency: '港币 (HKD)' }, false],
  ['currency code embedded in a word', hongKong, { ...correct, currency: 'USDX' }, false],
  ['same offset wrong city Singapore', hongKong, { ...correct, tz: 'Singapore GMT+08:00' }, false],
  ['same offset wrong city Shanghai', hongKong, { ...correct, tz: 'Asia/Shanghai GMT+08:00' }, false],
  ['offset alone does not prove Hong Kong', hongKong, { ...correct, tz: 'GMT+08:00' }, false],
  ['same offset wrong city Tashkent', { timeZone: 'Asia/Karachi', tzOffset: '+05:00' },
    { tz: 'Tashkent GMT+05:00' }, false],
  ['English city substring', { timeZone: 'Asia/Singapore', tzOffset: '+08:00' },
    { tz: 'Singaporean GMT+08:00' }, false],
]) {
  for (const strict of [true, false]) {
    test(`tripleOk ${name} (strict=${strict})`, () => {
      verifyTriple(want, now, strict, { ok: expected });
    });
  }
}
for (const field of ['region', 'currency', 'tz']) {
  for (const strict of [true, false]) {
    test(`tripleOk missing ${field} (strict=${strict})`, () => {
      verifyTriple(hongKong, { ...correct, [field]: '' }, strict,
        { ok: !strict, ...(field === 'tz' ? { tzChecked: false } : {}) });
    });
  }
}
test('tripleOk confirms a read and matched timezone', () => {
  verifyTriple(hongKong, correct, false, { ok: true, tzChecked: true });
});
test('tripleOk rejects readable wrong timezone even in loose mode', () => {
  verifyTriple(hongKong, { ...correct, tz: 'Singapore GMT+08:00' }, false,
    { ok: false, tzOk: false, tzChecked: false });
});
test('tripleOk does not require fields absent from the requested profile', () => {
  verifyTriple({}, { region: '', currency: '', tz: '' }, true, { ok: true, tzChecked: false });
});
test('tripleOk uses the shared profile builder and value matcher', () => {
  api.setTriple(correct);
  const { result, calls } = api.traceSharedMatchers(hongKong);
  assert.equal(result.ok, true);
  assert.ok(calls.profile > 0, 'tripleOk must call billingProfile');
  assert.ok(calls.matches >= 3, 'tripleOk must use profileValueMatches for all three fields');
});

console.log(`\nBilling selection: ${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exitCode = failed ? 1 : 0;
