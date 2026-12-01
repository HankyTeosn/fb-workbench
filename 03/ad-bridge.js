(function () {
  'use strict';
  // 不读取请求体或请求头，只复制页面已经收到的响应。
  try {
    var nativeFetch = window.fetch;
    var nativeOpen = XMLHttpRequest.prototype.open;
    var nativeSend = XMLHttpRequest.prototype.send;
    var delivered = new WeakSet();
    var urls = new WeakMap();
    var watched = new WeakSet();
    function graphql(value) {
      try { return new URL(value, location.href).pathname.indexOf('/api/graphql/') >= 0; }
      catch (e) { return false; }
    }
    function post(response, url, body) {
      try {
        if (delivered.has(response) || typeof body !== 'string' || body.length >= 8 * 1024 * 1024 ||
          !/ad_archive|adArchiveID|collated_results/.test(body)) return;
        delivered.add(response);
        window.postMessage({ source: 'fbworkbench-ad-bridge', kind: 'ad-graphql', url: url, body: body }, location.origin);
      } catch (e) { /* 页面行为优先 */ }
    }
    window.fetch = function () {
      var result = nativeFetch.apply(this, arguments);
      try {
        var input = arguments[0];
        var url = typeof input === 'string' ? input : input && input.url || String(input);
        if (graphql(url)) result.then(function (res) {
          try {
            if (res.status !== 200 || delivered.has(res)) return;
            res.clone().text().then(function (body) { post(res, url, body); }).catch(function () {});
          } catch (e) { /* 忽略不可复制响应 */ }
        }, function () {});
      } catch (e) { /* 始终返回原 Promise */ }
      return result;
    };
    XMLHttpRequest.prototype.open = function () {
      var result = nativeOpen.apply(this, arguments);
      try { urls.set(this, String(arguments[1])); delivered.delete(this); } catch (e) { /* 忽略 */ }
      return result;
    };
    XMLHttpRequest.prototype.send = function () {
      try {
        var xhr = this;
        if (!watched.has(xhr)) {
          watched.add(xhr);
          xhr.addEventListener('load', function () {
            try {
              var url = urls.get(xhr);
              if (xhr.status === 200 && graphql(url) && (!xhr.responseType || xhr.responseType === 'text')) post(xhr, url, xhr.responseText);
            } catch (e) { /* 忽略非文本响应 */ }
          });
        }
      } catch (e) { /* 原 send 仍无条件执行 */ }
      return nativeSend.apply(this, arguments);
    };
  } catch (e) { /* 安装失败也不影响页面 */ }
})();
