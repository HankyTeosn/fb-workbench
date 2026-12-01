import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function shown(value) {
  if (value === undefined) return 'undefined';
  try { return JSON.stringify(value); } catch { return String(value); }
}

function assertThat(condition, name, expected, actual) {
  if (!condition) throw new Error(`${name}；期望：${shown(expected)}；实际：${shown(actual)}`);
}

function event() {
  const listeners = [];
  return {
    listeners,
    addListener(fn) { listeners.push(fn); },
    removeListener(fn) {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    hasListener(fn) { return listeners.includes(fn); }
  };
}

function finish(value, args) {
  const callback = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null;
  if (callback) {
    callback(value);
    return undefined;
  }
  return Promise.resolve(value);
}

function createStorageArea() {
  const data = Object.create(null);
  return {
    data,
    get(keys, callback) {
      let result = {};
      if (keys == null) result = { ...data };
      else if (typeof keys === 'string') {
        if (Object.hasOwn(data, keys)) result[keys] = data[keys];
      } else if (Array.isArray(keys)) {
        for (const key of keys) if (Object.hasOwn(data, key)) result[key] = data[key];
      } else if (typeof keys === 'object') {
        result = { ...keys };
        for (const key of Object.keys(keys)) if (Object.hasOwn(data, key)) result[key] = data[key];
      }
      return finish(result, arguments);
    },
    set(items, callback) {
      Object.assign(data, items || {});
      return finish(undefined, arguments);
    },
    remove(keys, callback) {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key];
      return finish(undefined, arguments);
    }
  };
}

function createChrome() {
  const onMessage = event();
  const local = createStorageArea();
  const session = createStorageArea();
  let downloadId = 0;
  const chrome = {
    storage: { local, session },
    runtime: {
      onMessage,
      onInstalled: event(),
      onStartup: event(),
      lastError: null,
      getURL(value = '') { return `chrome-extension://smoke/${String(value).replace(/^\//, '')}`; },
      sendMessage(...args) { return finish(undefined, args); }
    },
    tabs: {
      query(...args) { return finish([], args); },
      get(id, ...args) { return finish({ id, active: false, discarded: false, url: 'https://example.test/' }, args); },
      sendMessage(id, message, ...args) { return finish(undefined, args); },
      create(options, ...args) { return finish({ id: 1, ...options }, args); },
      update(id, options, ...args) { return finish({ id, ...options }, args); },
      discard(id, ...args) { return finish({ id, discarded: true }, args); },
      reload(id, ...args) { return finish(undefined, args); },
      onActivated: event(), onUpdated: event(), onRemoved: event(), onReplaced: event()
    },
    windows: {
      WINDOW_ID_NONE: -1,
      onFocusChanged: event(),
      getAll(...args) { return finish([], args); },
      getCurrent(...args) { return finish({ id: 1, tabs: [] }, args); },
      create(options, ...args) { return finish({ id: 1, ...options }, args); }
    },
    downloads: {
      download(options, ...args) { downloadId += 1; return finish(downloadId, args); },
      cancel(id, ...args) { return finish(undefined, args); },
      search(query, ...args) { return finish([], args); },
      onChanged: event()
    },
    contextMenus: {
      create(item, ...args) { return finish(item?.id, args); },
      update(id, item, ...args) { return finish(undefined, args); },
      remove(id, ...args) { return finish(undefined, args); },
      removeAll(...args) { return finish(undefined, args); },
      onClicked: event()
    },
    alarms: {
      create(name, info, ...args) { return finish(undefined, args); },
      clear(name, ...args) { return finish(true, args); },
      onAlarm: event()
    },
    sidePanel: {
      setPanelBehavior(options, ...args) { return finish(undefined, args); },
      open(options, ...args) { return finish(undefined, args); }
    },
    permissions: {
      contains(options, ...args) { return finish(false, args); },
      request(options, ...args) { return finish(false, args); }
    },
    scripting: {
      executeScript(options, ...args) { return finish([], args); }
    },
    notifications: {
      create(...args) {
        const callbackArgs = args.slice(typeof args[0] === 'string' ? 2 : 1);
        return finish('notification-smoke', callbackArgs);
      }
    },
    action: {
      setBadgeText(options, ...args) { return finish(undefined, args); },
      setBadgeBackgroundColor(options, ...args) { return finish(undefined, args); }
    },
    debugger: {
      attach(target, version, ...args) { return finish(undefined, args); },
      sendCommand(target, method, params, ...args) { return finish({}, args); },
      detach(target, ...args) { return finish(undefined, args); }
    }
  };
  return chrome;
}

function checkFile(file) {
  assertThat(fs.existsSync(file), `加载文件 ${path.relative(root, file).replaceAll('\\', '/')}`, '文件存在', '文件不存在');
}

async function main() {
  const coreFile = path.join(root, 'bg', 'core.js');
  checkFile(coreFile);

  const chrome = createChrome();
  let timerId = 0;
  const sandbox = {
    chrome,
    console,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Blob,
    AbortController,
    atob: globalThis.atob,
    btoa: globalThis.btoa,
    fetch: async () => ({
      ok: false, status: 404,
      headers: { get() { return null; } },
      text: async () => '', arrayBuffer: async () => new ArrayBuffer(0), blob: async () => new Blob()
    }),
    setTimeout() { timerId += 1; return timerId; },
    clearTimeout() {},
    setInterval() { timerId += 1; return timerId; },
    clearInterval() {},
    queueMicrotask
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  const context = vm.createContext(sandbox, { name: 'FB extension smoke sandbox' });

  sandbox.importScripts = (...names) => {
    for (const name of names) {
      const normalized = String(name).replace(/\\/g, '/').replace(/^\/+/, '');
      const file = path.resolve(root, normalized);
      const relative = path.relative(root, file);
      assertThat(!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative), `importScripts(${name})`, '扩展根目录内路径', file);
      checkFile(file);
      vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file, displayErrors: true });
    }
  };

  vm.runInContext(fs.readFileSync(coreFile, 'utf8'), context, { filename: coreFile, displayErrors: true });

  assertThat(!!sandbox.FB, 'a) 全局 FB 存在', true, !!sandbox.FB);
  assertThat(typeof sandbox.FB?.reg === 'function', 'a) FB.reg 存在', 'function', typeof sandbox.FB?.reg);
  assertThat(typeof sandbox.FB?.key === 'function', 'a) FB.key 存在', 'function', typeof sandbox.FB?.key);
  assertThat(typeof sandbox.FB?.menus === 'function', 'a) FB.menus 存在', 'function', typeof sandbox.FB?.menus);
  const handlerMap = sandbox.FB?.handlers;
  const mapLike = handlerMap && typeof handlerMap.get === 'function' && typeof handlerMap.set === 'function';
  const getHandler = (id) => mapLike ? handlerMap.get(id) : handlerMap?.[id];
  const setHandler = (id, fn) => mapLike ? handlerMap.set(id, fn) : (handlerMap[id] = fn);
  const registered = mapLike ? [...handlerMap.keys()].sort() : Object.keys(handlerMap || {}).sort();
  assertThat(['m03', 'm04', 'm05'].every((id) => typeof getHandler(id) === 'function'), 'a) 注册 m03/m04/m05', ['m03', 'm04', 'm05'], registered);
  assertThat(chrome.runtime.onMessage.listeners.length === 1, 'core 只注册一个 onMessage 监听器', 1, chrome.runtime.onMessage.listeners.length);

  const calls = { m03: 0, m04: 0, m05: 0 };
  for (const id of Object.keys(calls)) {
    const original = getHandler(id);
    setHandler(id, function (...args) {
      calls[id] += 1;
      return original.apply(this, args);
    });
  }

  const listener = chrome.runtime.onMessage.listeners[0];
  async function dispatch(message, expectResponse = true) {
    let responseCount = 0;
    let response;
    let resolveResponse;
    const responsePromise = new Promise((resolve) => { resolveResponse = resolve; });
    const returned = listener(message, { id: 'smoke-sender', tab: { id: 1 } }, (value) => {
      responseCount += 1;
      response = value;
      resolveResponse();
    });
    if (expectResponse) {
      await Promise.race([
        responsePromise,
        new Promise((_, reject) => globalThis.setTimeout(() => reject(new Error(`消息 ${shown(message)} 等待响应超时`)), 1000))
      ]);
    } else {
      await Promise.resolve();
      await Promise.resolve();
    }
    return { returned, responseCount, response };
  }

  const m03 = await dispatch({ __m: 'm03', type: 'getQueue' });
  assertThat(m03.response?.ok === true && Array.isArray(m03.response?.queue), 'b) m03 getQueue', { ok: true, queue: '数组' }, m03.response);

  const m04 = await dispatch({ __m: 'm04', type: 'getState' });
  assertThat(
    m04.response?.ok === true && Array.isArray(m04.response?.jobs) && Array.isArray(m04.response?.history) && m04.response?.settings && typeof m04.response.settings === 'object',
    'c) m04 getState', { ok: true, jobs: '数组', history: '数组', settings: '对象' }, m04.response
  );

  const m05 = await dispatch({ __m: 'm05', type: 'getState' });
  assertThat(
    m05.response?.ok === true && m05.response?.settings && typeof m05.response.settings === 'object' && m05.response?.stats && typeof m05.response.stats === 'object' && m05.response?.counts && typeof m05.response.counts === 'object',
    'd) m05 getState', { ok: true, settings: '对象', stats: '对象', counts: '对象' }, m05.response
  );

  const beforeMissing = { ...calls };
  const missing = await dispatch({ type: 'getState' }, false);
  assertThat(missing.returned === false && missing.responseCount === 0 && shown(calls) === shown(beforeMissing), 'e) 缺少 __m 不路由且不响应', { returned: false, responseCount: 0, calls: beforeMissing }, { returned: missing.returned, responseCount: missing.responseCount, calls });

  const beforeUnknown = { ...calls };
  const unknown = await dispatch({ __m: 'm99', type: 'getState' }, false);
  assertThat(unknown.returned === false && unknown.responseCount === 0 && shown(calls) === shown(beforeUnknown), 'f) 未注册模块不路由且不响应', { returned: false, responseCount: 0, calls: beforeUnknown }, { returned: unknown.returned, responseCount: unknown.responseCount, calls });

  const set03 = await dispatch({ __m: 'm03', type: 'setSettings', settings: { concurrency: 9 } });
  assertThat(set03.response?.ok === true, 'g) m03 setSettings', { ok: true }, set03.response);
  const settings03 = await dispatch({ __m: 'm03', type: 'getQueue' });
  const settings04 = await dispatch({ __m: 'm04', type: 'getState' });
  const settings05 = await dispatch({ __m: 'm05', type: 'getState' });
  assertThat(settings03.response?.settings?.concurrency === 9, 'g) m03 设置已生效', 9, settings03.response?.settings?.concurrency);
  assertThat(settings04.response?.settings?.concurrency !== 9, 'g) m04 设置与 m03 隔离', '不等于 9', settings04.response?.settings?.concurrency);
  assertThat(settings05.response?.settings?.concurrency !== 9, 'g) m05 设置与 m03 隔离', '不等于 9', settings05.response?.settings?.concurrency);
  const storedKeys = [...Object.keys(chrome.storage.local.data), ...Object.keys(chrome.storage.session.data)].sort();
  const badStoredKeys = storedKeys.filter((key) => !/^m(?:03|04|05)\./.test(key));
  assertThat(badStoredKeys.length === 0, 'g) 实际存储键均带模块前缀', '全部匹配 m03./m04./m05.', { storedKeys, badStoredKeys });

  const beforeCancel = { ...calls };
  const canceled = await dispatch({ __m: 'm03', type: 'cancel', id: 'x' });
  assertThat(canceled.response?.ok === true && calls.m03 === beforeCancel.m03 + 1 && calls.m04 === beforeCancel.m04 && calls.m05 === beforeCancel.m05, 'h) cancel 只路由 m03', { ok: true, callDelta: { m03: 1, m04: 0, m05: 0 } }, { response: canceled.response, callDelta: { m03: calls.m03 - beforeCancel.m03, m04: calls.m04 - beforeCancel.m04, m05: calls.m05 - beforeCancel.m05 } });

  console.log('ALL TESTS PASSED');
}

main().catch((error) => {
  console.error(`FAILED: ${error?.stack || error}`);
  process.exitCode = 1;
});
