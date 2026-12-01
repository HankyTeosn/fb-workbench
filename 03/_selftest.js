(function () {
  'use strict';
  // 全部为构造样例，不访问 Facebook。
  var video = { ad_archive_id: '101', page_id: '9', page_name: '样例主页', start_date: 1700000000,
    is_active: false, snapshot: { body: { text: '正文,带"引号"\n第二行' }, videos: [
      { video_hd_url: 'https://example.test/v.mp4', video_sd_url: 'https://example.test/s.mp4' }
    ] } };
  var carousel = { ad_archive_id: '102', snapshot: { cards: [
    { original_image_url: 'https://example.test/a.jpg' },
    { original_image_url: 'https://example.test/a.jpg' },
    { original_image_url: 'https://example.test/b.jpg' },
    { video_hd_url: 'https://example.test/c.mp4' }
  ] } };
  var secret = { ad_archive_id: '103', access_token: { ad_archive_id: 'BAD', page_name: 'SECRET' },
    snapshot: { images: [{ original_image_url: 'https://example.test/ok.jpg' }] } };
  var passed = 0, total = 0;
  function test(name, fn) {
    total++;
    var li = document.createElement('li');
    try { if (!fn()) throw new Error('断言失败'); passed++; li.className = 'pass'; li.textContent = 'PASS ' + name; }
    catch (e) { li.className = 'fail'; li.textContent = 'FAIL ' + name + '：' + e.message; }
    document.getElementById('results').appendChild(li);
  }
  var parse = function (x) { return window.FBAdParse.parse(x); };
  test('单条视频：条数、ID、主页、HD/SD', function () {
    var r = parse('for (;;);' + JSON.stringify({ data: { node: video } }));
    return r.length === 1 && r[0].adArchiveId === '101' && r[0].pageName === '样例主页' &&
      r[0].media[0].hd === video.snapshot.videos[0].video_hd_url && r[0].media[0].sd.endsWith('/s.mp4');
  });
  test('保留官方日期、false 和正文；缺失曝光不补零', function () {
    var r = parse(JSON.stringify(video))[0];
    return r.startDate === 1700000000 && r.isActive === false && r.bodies[0] === video.snapshot.body.text &&
      r.endDate === undefined && r.impressionsText === undefined && r.euTotalReach === undefined;
  });
  test('轮播：多个媒体、图片/视频分类、按 URL 去重', function () {
    var r = parse(JSON.stringify(carousel));
    return r.length === 1 && r[0].media.length === 3 && r[0].media.filter(function (m) { return m.type === 'image'; }).length === 2;
  });
  test('敏感键：不输出 token，也不遍历其子广告', function () {
    var r = parse(JSON.stringify(secret));
    return r.length === 1 && !/access_token|SECRET|BAD/.test(JSON.stringify(r));
  });
  test('逐行 JSON：合并同 ID、后者补缺、不覆盖已有值', function () {
    var r = parse(JSON.stringify(video) + '\n' + JSON.stringify({ ad_archive_id: '101', page_name: '新名字', end_date: 1700000100 }));
    return r.length === 1 && r[0].pageName === '样例主页' && r[0].endDate === 1700000100 && r[0].media.length === 1;
  });
  test('AdArchive typename + snapshot 字段识别', function () {
    return parse(JSON.stringify({ __typename: 'AdArchive', id: '104', page_name: '四', snapshot_url: 'https://example.test/ad' }))[0].adArchiveId === '104';
  });
  test('非法 JSON 静默返回空数组', function () { return parse('not json').length === 0; });
  test('所有敏感键子树跳过，URL 敏感参数剥除', function () {
    var fixture = { ad_archive_id: '105', link_url: 'https://example.test/?access_token=SECRET&ok=1' };
    ['access_token', 'fb_dtsg', 'lsd', 'jazoest', 'session_id', 'c_user', 'xs', 'datr'].forEach(function (k) {
      fixture[k] = { ad_archive_id: 'BAD-' + k };
    });
    var r = parse(JSON.stringify(fixture));
    return r.length === 1 && r[0].linkUrl === 'https://example.test/?ok=1' && !/SECRET|BAD-/.test(JSON.stringify(r));
  });
  test('深层 JSON 使用显式栈，避免递归溢出', function () {
    return parse('{"child":'.repeat(6000) + JSON.stringify(video) + '}'.repeat(6000)).length === 1;
  });
  test('达到 8 MB 的响应丢弃', function () { return parse(' '.repeat(8 * 1024 * 1024)).length === 0; });
  test('曝光取 impressions_with_index.impressions_text（真实响应的形状）', function () {
    var r = parse(JSON.stringify({ ad_archive_id: '201', impressions_text: null,
      impressions_with_index: { impressions_text: '> 100 万', impressions_index: 39 } }))[0];
    return r.impressionsText === '> 100 万';
  });
  test('政治广告的花费区间与覆盖原文照抄，不做中点计算', function () {
    var r = parse(JSON.stringify({ ad_archive_id: '202', spend: 'US$ 5 万 - US$ 6 万', currency: 'USD',
      reach_estimate: '> 100 万' }))[0];
    return r.spendText === 'US$ 5 万 - US$ 6 万' && r.currency === 'USD' && r.reachEstimate === '> 100 万';
  });
  test('普通商业广告没有花费/覆盖字段时留空，不补零不补区间', function () {
    var r = parse(JSON.stringify({ ad_archive_id: '203', spend: null, reach_estimate: null,
      impressions_with_index: { impressions_text: null, impressions_index: -1 } }))[0];
    return r.spendText === undefined && r.reachEstimate === undefined && r.impressionsText === undefined;
  });
  test('缺 snapshot_url 时按广告 ID 拼官方详情页，不编造其他来源', function () {
    var r = parse(JSON.stringify({ ad_archive_id: '204', snapshot: { body: { text: 'x' } } }))[0];
    return r.snapshotUrl === 'https://www.facebook.com/ads/archive/render_ad/?id=204';
  });
  test('官方给了 snapshot_url 就原样用，不被兜底覆盖', function () {
    var r = parse(JSON.stringify({ ad_archive_id: '205', snapshot_url: 'https://www.facebook.com/ads/archive/render_ad/?id=205&x=1' }))[0];
    return r.snapshotUrl === 'https://www.facebook.com/ads/archive/render_ad/?id=205&x=1';
  });
  var s = document.getElementById('summary');
  s.className = passed === total ? 'pass' : 'fail';
  s.textContent = passed + '/' + total + (passed === total ? ' 全部通过' : ' 存在失败');
})();
