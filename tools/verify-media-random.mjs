import fs from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
for (const part of fs.readFileSync(new URL('01/lib/engine/index.txt', root), 'utf8').split(/\r?\n/).filter(p => p && !p.startsWith('#'))) {
  await import(new URL('01/lib/engine/' + part, root));
}
const E = globalThis.FBAdCleaner;
const headers = ['Ad Name', 'Default Language', 'Video ID', 'Video Thumbnail URL',
  'Additional Language 1', 'Additional Video 1 ID', 'Additional Video 1 Thumbnail URL',
  'Additional Language 2', 'Additional Video 2 ID', 'Additional Video 2 Thumbnail URL'];

test('随机新视频清理旧封面，固定语言素材和封面完整保留', () => {
  const row = ['A', 'English', '111111', 'https://old/111', 'Portuguese', '222222', 'https://old/222', '', '', ''];
  const out = E.randomizeMedia(headers, [row], { videos: ['333333', '444444'], images: [] }, { seed: 'test', skipSlots: [1] });
  assert.ok(['333333', '444444'].includes(out.rows[0][2]));
  assert.equal(out.rows[0][3], '');
  assert.deepEqual(out.rows[0].slice(4, 7), row.slice(4, 7));
  assert.deepEqual(out.rows[0].slice(7), ['', '', '']);
  assert.equal(row[3], 'https://old/111');
});

test('池类型与文件不匹配时明确告知零条受影响', () => {
  const out = E.randomizeMedia(headers, [['A', 'English', '111111']], { images: ['a'.repeat(32)], videos: [] });
  assert.equal(out.changed, 0);
  assert.ok(out.warnings.some(w => /视频|类型/.test(w.message)), JSON.stringify(out.warnings));
});

test('只补空白时避开保留的素材，有备选时不重复选原素材', () => {
  const base = ['A', 'English', '111111', 'https://old', 'French', '', '', '', '', ''];
  for (let n = 0; n < 100; n++) {
    const fill = E.randomizeMedia(headers, [base], { images: [], videos: ['111111', '222222'] }, { seed: n, onlyEmpty: true });
    assert.equal(fill.rows[0][2], '111111');
    assert.equal(fill.rows[0][5], '222222');
    const replace = E.randomizeMedia(['Video ID'], [['111111']], { images: [], videos: ['111111', '222222'] }, { seed: n });
    assert.equal(replace.rows[0][0], '222222');
  }
});

test('池足够时同广告内去重，池不足时才允许重复并明确说明', () => {
  const cols = ['Video ID', ...Array.from({ length: 9 }, (_, i) => 'Additional Video ' + (i + 1) + ' ID')];
  const videos = Array.from({ length: 10 }, (_, i) => String(900000 + i));
  for (let n = 0; n < 120; n++) {
    const out = E.randomizeMedia(cols, [cols.map(() => '')], { images: [], videos }, { seed: n });
    assert.equal(new Set(out.rows[0]).size, 10);
  }
  const small = E.randomizeMedia(cols, [cols.map(() => '')], { images: [], videos: videos.slice(0, 2) }, { seed: 1 });
  assert.ok(small.warnings.some(w => /重复|不足/.test(w.message)));
});

test('素材池不把标题列名或任意普通字符串当图片Hash，视频前缀被正确识别', () => {
  const pool = E.parseMediaPool('Image Hash\nVideo ID\nfilename,hash\nlandscape\nv:123456789\n' + 'a'.repeat(32));
  assert.deepEqual(pool.images, ['a'.repeat(32)]);
  assert.deepEqual(pool.videos, ['123456789']);
});

test('同一广告混合类型按原位匹配，空的另一种素材列不被填入', () => {
  const h = ['Default Language', 'Image Hash', 'Image File Name', 'Video ID', 'Video Thumbnail URL',
    'Additional Language 1', 'Additional Image 1 Hash', 'Additional Image 1 File Name', 'Additional Video 1 ID', 'Additional Video 1 Thumbnail URL',
    'Additional Language 2', 'Additional Image 2 Hash', 'Additional Image 2 File Name', 'Additional Video 2 ID', 'Additional Video 2 Thumbnail URL'];
  const row = ['English', 'a'.repeat(32), 'old.jpg', '', '', 'French', '', '', '111111', 'old-thumb',
    'Portuguese', '', '', '222222', 'fixed-thumb'];
  const pool = { images: ['b'.repeat(32)], videos: ['333333', '444444'] };
  const out = E.randomizeMedia(h, [row], pool, { skipLanguage: 'Portuguese' });
  assert.equal(out.rows[0][1], 'b'.repeat(32));
  assert.equal(out.rows[0][2], '');
  assert.deepEqual(out.rows[0].slice(3, 5), ['', '']);
  assert.deepEqual(out.rows[0].slice(6, 8), ['', '']);
  assert.ok(pool.videos.includes(out.rows[0][8]));
  assert.equal(out.rows[0][9], '');
  assert.deepEqual(out.rows[0].slice(10), row.slice(10));
  assert.deepEqual(E.randomizeMedia(h, [row], pool, { onlyEmpty: true, skipLanguage: 'Portuguese' }).rows, [row]);
  const stale = row.slice();
  stale[4] = 'stale-video-thumb';
  stale[7] = 'stale-image-name.jpg';
  const staleResult = E.randomizeMedia(h, [stale], pool, { skipLanguage: 'Portuguese' }).rows[0];
  assert.equal(staleResult[3], '');
  assert.equal(staleResult[6], '');
  const missing = E.randomizeMedia(h, [row], { images: [], videos: pool.videos }, { skipLanguage: 'Portuguese' });
  assert.deepEqual(missing.rows[0].slice(0, 5), row.slice(0, 5));
  assert.ok(missing.warnings.some(w => /图片.*(?:不足|缺少|为空)/.test(w.message)));
  const empty = E.randomizeMedia(h, [h.map((_, i) => [0, 5, 10].includes(i) ? 'English' : '')], pool);
  assert.equal(empty.changed, 0);
  assert.ok(empty.warnings.some(w => /类型.*(?:不明|无法|判定)/.test(w.message)));
});

const file = process.env.M06_XLSX_FIXTURE || '<用户目录>/Desktop/39V多语言随机.xlsx';
test('逐行按固定语言保护素材与文案，支持稀疏列和不同位置', () => {
  const h = ['Default Language', 'Video ID', 'Video Thumbnail URL', 'Title',
    'Additional Language 3', 'Additional Video 3 ID', 'Additional Video 3 Thumbnail URL', 'Additional Title 3'];
  const rows = [
    ['English', '111111', 'old-en', 'en', 'Portuguese', '222222', 'old-pt', 'pt'],
    ['Portuguese', '333333', 'old-pt2', 'pt2', 'English', '444444', 'old-en2', 'en2']
  ];
  const out = E.randomizeMedia(h, rows, { images: [], videos: ['222222', '333333', '555555'] }, { skipLanguage: 'Portuguese' });
  assert.deepEqual(out.rows[0].slice(4), rows[0].slice(4));
  assert.deepEqual(out.rows[1].slice(0, 4), rows[1].slice(0, 4));
  assert.notEqual(out.rows[0][1], '222222');
  assert.notEqual(out.rows[1][5], '333333');
  assert.notEqual(out.rows[0][1], '111111');
  assert.notEqual(out.rows[1][5], '444444');
  const copy = E.applyCopy(h, rows, { English: { title: 'new-en', body: 'new' }, Portuguese: { title: 'new-pt', body: 'new' } }, { skipLanguage: 'Portuguese' });
  assert.equal(copy.rows[0][7], 'pt');
  assert.equal(copy.rows[1][3], 'pt2');
  assert.equal(copy.rows[0][3], 'new-en');
  assert.equal(copy.rows[1][7], 'new-en');
  assert.equal(E.applyCopy(h, [rows[0]], { Portuguese: { title: 'changed' } }, { skipSlots: [3] }).rows[0][7], 'pt');
});

test('固定版本换位后可从原表恢复整组，其他链接成对洗牌且可复现', () => {
  const h = [0, 2, 5, 9].flatMap(s => E.slotBundleColumns(s));
  const rows = [h.map((_, i) => 'value-' + i), h.map((_, i) => 'other-' + i)];
  for (const row of rows) {
    [0, 2, 5, 9].forEach((s, i) => {
      const cols = E.slotBundleColumns(s);
      row[h.indexOf(cols[0])] = ['English', 'Portuguese', 'French', 'German'][i];
    });
  }
  const changed = E.randomizeLanguages(h, rows, { pin: 'Portuguese', seed: 17 }).rows;
  const originalPin = E.slotBundleIndexes(h, 2).map(c => rows[0][c.index]);
  assert.deepEqual(E.slotBundleIndexes(h, 9).map(c => changed[0][c.index]), originalPin);
  const otherPairs = (row, slots) => slots.map(s => E.slotBundleColumns(s).slice(4, 6).map(c => row[h.indexOf(c)]));
  assert.deepEqual(otherPairs(changed[0], [0, 2, 5]).sort(), otherPairs(rows[0], [0, 5, 9]).sort());
  assert.notDeepEqual(otherPairs(changed[0], [0, 2, 5]), otherPairs(rows[0], [0, 9, 5]));
  assert.deepEqual(E.randomizeLanguages(h, rows, { pin: 'Portuguese', seed: 17 }).rows, changed);
  const cleared = changed.map(r => r.map(v => /^value-|^other-/.test(v) ? '' : v));
  const restored = E.preservePinnedLanguage(h, rows, cleared, 'Portuguese');
  assert.deepEqual(E.slotBundleIndexes(h, 9).map(c => restored[0][c.index]), originalPin);
  assert.equal(restored[0][h.indexOf('Link')], '');
  assert.equal(cleared[0][h.indexOf('Additional Link 9')], '');
});

test('原表56广告560语言位，随机ID导出回读一致且无旧封面', { skip: !fs.existsSync(file) }, async () => {
  const sheet = await E.parseXlsx(new Uint8Array(fs.readFileSync(file)));
  const videos = Array.from({ length: 12 }, (_, i) => String(900000000000001n + BigInt(i)));
  const out = E.randomizeMedia(sheet.headers, sheet.rows, { images: [], videos }, { seed: 'real-file' });
  assert.equal(out.changed, 56);
  for (const row of out.rows) {
    const picked = [];
    for (let i = 0; i < 10; i++) {
      const video = sheet.headers.indexOf(i ? 'Additional Video ' + i + ' ID' : 'Video ID');
      const thumb = sheet.headers.indexOf(i ? 'Additional Video ' + i + ' Thumbnail URL' : 'Video Thumbnail URL');
      assert.ok(videos.includes(row[video]));
      assert.equal(row[thumb], '');
      picked.push(row[video]);
    }
    assert.equal(new Set(picked).size, 10);
  }
  const exported = await E.parseXlsx(E.buildXlsx(sheet.headers, out.rows));
  assert.deepEqual(exported, { headers: sheet.headers, rows: out.rows });
  assert.deepEqual(E.randomizeMedia(sheet.headers, sheet.rows, { images: [], videos }, { seed: 'real-file' }).rows, out.rows);
});
