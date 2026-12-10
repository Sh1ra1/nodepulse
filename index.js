// ==UserScript==
// @name         NodeSeek 热榜 · NodePulse
// @namespace    https://nodepulse.wfso.cn/
// @version      1.0.0
// @description  实时 / 日榜 / 周榜，主题背景、拖动定位、已读标记和移动端悬浮面板。
// @author       Misaka
// @license      MIT
// @match        https://www.nodeseek.com/*
// @match        https://nodeseek.com/*
// @connect      nodepulse.wfso.cn
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.listValues
// @grant        GM.xmlHttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_listValues
// @grant        GM_xmlhttpRequest
// @run-at       document-end
// @noframes
// @downloadURL https://update.greasyfork.org/scripts/610134/NodeSeek%20%E7%83%AD%E6%A6%9C%20%C2%B7%20NodePulse.user.js
// @updateURL https://update.greasyfork.org/scripts/610134/NodeSeek%20%E7%83%AD%E6%A6%9C%20%C2%B7%20NodePulse.meta.js
// ==/UserScript==

(async () => {
'use strict';
const TYPES = ['realtime', 'daily', 'weekly'];
const LABELS = { realtime: '实时', daily: '日榜', weekly: '周榜' };
const POLL_MS = 120000;
const DEFAULTS = Object.freeze({
  theme: 'auto', palette: 'neutral', opacity: 96, imageUrl: '', overlay: 72,
  mode: 'sidebar', x: 20, y: 90, locked: false, minimized: false,
});

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, Number.isFinite(Number(value)) ? Number(value) : min));
}

function imageUrl(value) {
  if (!String(value || '').trim()) return '';
  try {
    const url = new URL(String(value).trim());
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function settingsFrom(raw = {}) {
  if (!raw || typeof raw !== 'object') raw = {};
  return {
    theme: ['auto', 'light', 'dark'].includes(raw.theme) ? raw.theme : DEFAULTS.theme,
    palette: ['neutral', 'blue', 'mint', 'lavender', 'transparent'].includes(raw.palette) ? raw.palette : DEFAULTS.palette,
    opacity: clamp(raw.opacity ?? DEFAULTS.opacity, 0, 100),
    imageUrl: imageUrl(raw.imageUrl) || '',
    overlay: clamp(raw.overlay ?? DEFAULTS.overlay, 0, 100),
    mode: raw.mode === 'floating' ? 'floating' : 'sidebar',
    x: clamp(raw.x ?? DEFAULTS.x, 0, 100000), y: clamp(raw.y ?? DEFAULTS.y, 0, 100000),
    locked: raw.locked === true, minimized: raw.minimized === true,
  };
}

function postId(path) {
  const match = /^\/post-(\d+)(?:-\d+)?\/?$/.exec(path);
  return match && /^[1-9]\d{0,14}$/.test(match[1]) ? match[1] : null;
}

function fitPosition(position, viewport, size) {
  return {
    x: clamp(position.x, 8, Math.max(8, viewport.width - size.width - 8)),
    y: clamp(position.y, 8, Math.max(8, viewport.height - size.height - 8)),
  };
}

function normalizeRanking(payload, type) {
  if (!TYPES.includes(type)) throw new Error('未知榜单');
  if (!payload || typeof payload !== 'object' || !Object.hasOwn(payload, 'data')) throw new Error('接口返回格式不正确');
  if (payload.data === null) return { type, capturedAt: null, stale: true, items: [], note: '数据源尚未生成榜单' };
  const data = payload.data;
  if (!Array.isArray(data.items) || (data.type && data.type !== type)) throw new Error('榜单数据不完整');
  const seen = new Set();
  const items = data.items.flatMap((item, index) => {
    const id = String(item?.id ?? '');
    if (!/^[1-9]\d{0,14}$/.test(id) || typeof item.title !== 'string' || !item.title.trim() || seen.has(id)) return [];
    seen.add(id);
    return [{ id, title: item.title.trim(), rank: Number.isInteger(item.rank) && item.rank > 0 ? item.rank : index + 1 }];
  });
  if (data.items.length && !items.length) throw new Error('没有可用的帖子数据');
  return {
    type, items,
    capturedAt: typeof data.capturedAt === 'string' && Number.isFinite(Date.parse(data.capturedAt)) ? data.capturedAt : null,
    stale: data.stale === true || payload.status?.stale === true,
    note: typeof data.coverage?.note === 'string' ? data.coverage.note : typeof data.note === 'string' ? data.note : '',
  };
}

function cacheFrom(raw, type) {
  if (!raw || raw.version !== 1 || raw.ranking?.type !== type || !Number.isFinite(raw.savedAt)) return null;
  try {
    const ranking = normalizeRanking({ data: raw.ranking }, type);
    return { version: 1, ranking, savedAt: raw.savedAt };
  } catch { return null; }
}

function timeLabel(timestamp, now = Date.now()) {
  if (!timestamp || !Number.isFinite(Date.parse(timestamp))) return '采集时间未知';
  const minutes = Math.max(0, Math.floor((now - Date.parse(timestamp)) / 60000));
  if (minutes < 1) return '刚刚采集';
  if (minutes < 60) return `${minutes} 分钟前采集`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时前采集`;
  return `${Math.floor(minutes / 1440)} 天前采集`;
}

function shouldPoll({ visible, mobile, open, minimized }) {
  return visible && (mobile ? open : !minimized);
}

function createStorage(env) {
  const prefix = 'nodepulse.v1.';
  const modern = env.GM;
  const legacy = typeof env.GM_getValue === 'function';
  const memory = new Map();
  let degraded = false;
  async function get(key, fallback) {
    try {
      if (typeof modern?.getValue === 'function') return await modern.getValue(prefix + key, fallback);
      if (legacy) return await env.GM_getValue(prefix + key, fallback);
      const value = env.localStorage.getItem(prefix + key);
      return value === null ? fallback : JSON.parse(value);
    } catch { degraded = true; return memory.has(key) ? memory.get(key) : fallback; }
  }
  async function set(key, value) {
    memory.set(key, value);
    try {
      if (typeof modern?.setValue === 'function') await modern.setValue(prefix + key, value);
      else if (typeof env.GM_setValue === 'function') await env.GM_setValue(prefix + key, value);
      else env.localStorage.setItem(prefix + key, JSON.stringify(value));
    } catch { degraded = true; }
  }
  async function keys() {
    try {
      const all = typeof modern?.listValues === 'function' ? await modern.listValues()
        : typeof env.GM_listValues === 'function' ? await env.GM_listValues()
        : Object.keys(env.localStorage);
      return [...new Set([...all.filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length)), ...memory.keys()])];
    } catch { degraded = true; return [...memory.keys()]; }
  }
  return { get, set, keys, get degraded() { return degraded; } };
}

function requestJSON(env, url) {
  return new Promise((resolve, reject) => {
    let done = false;
    let handle;
    const controller = typeof env.AbortController === 'function' ? new env.AbortController() : null;
    const finish = (error, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      error ? reject(error) : resolve(value);
    };
    const timer = setTimeout(() => {
      finish(new Error('请求超时'));
      handle?.abort?.(); controller?.abort();
    }, 15000);
    const accept = response => {
      if (response.status < 200 || response.status >= 300) return finish(new Error(`接口暂不可用（${response.status}）`));
      try { finish(null, JSON.parse(response.responseText)); }
      catch { finish(new Error('接口返回了无效数据')); }
    };
    try {
      const request = typeof env.GM?.xmlHttpRequest === 'function' ? env.GM.xmlHttpRequest.bind(env.GM) : env.GM_xmlhttpRequest;
      if (typeof request === 'function') {
        handle = request({ method: 'GET', url, timeout: 15000, anonymous: true,
          headers: { Accept: 'application/json' }, onload: accept,
          onerror: () => finish(new Error('网络连接失败')), ontimeout: () => finish(new Error('请求超时')),
          onabort: () => finish(new Error('请求已取消')),
        });
        // Some managers also return a Promise; consume rejection to avoid an unhandled error.
        handle?.catch?.(error => finish(new Error(error?.message || '网络连接失败')));
      } else {
        env.fetch(url, { credentials: 'omit', signal: controller?.signal, headers: { Accept: 'application/json' } })
          .then(async response => accept({ status: response.status, responseText: await response.text() }))
          .catch(() => finish(new Error('网络连接失败')));
      }
    } catch (error) { finish(new Error(error.message || '请求失败')); }
  });
}

const CSS = ":host{--np-bg:255,255,255;--np-text:#313843;--np-muted:#7b8490;--np-line:rgba(104,118,137,.14);--np-accent:#ed615c;--np-soft:rgba(104,118,137,.08);--np-shadow:0 12px 36px rgba(27,37,52,.12);display:block;position:relative;width:100%;min-width:0;margin:16px 0;font:14px/1.5 -apple-system,BlinkMacSystemFont,\"Segoe UI\",\"Microsoft YaHei\",sans-serif;color:var(--np-text);color-scheme:light;text-align:left;isolation:isolate}\n:host([data-theme=dark]){--np-bg:38,39,42;--np-text:#d9dde4;--np-muted:#969ca6;--np-line:rgba(190,199,211,.12);--np-soft:rgba(190,199,211,.07);--np-shadow:0 12px 36px rgba(0,0,0,.25);color-scheme:dark}\n:host([data-placement=floating]){position:fixed;width:320px;max-width:calc(100vw - 16px);margin:0;z-index:99990}\n:host([data-placement=entry]){position:fixed;inset:auto 20px 24px auto;width:54px;margin:0;z-index:99990}\n*{box-sizing:border-box}.shell{display:contents} [hidden]{display:none!important} button,input,select{font:inherit} button,a,input,select{-webkit-tap-highlight-color:transparent} button{color:inherit;cursor:pointer}button:disabled{cursor:wait;opacity:.5}button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--np-accent);outline-offset:3px}button{border:0;background:none;padding:0}a{color:inherit;text-decoration:none}a:hover{color:var(--np-accent)}\n.panel{position:relative;overflow:hidden;border:1px solid var(--np-line);border-radius:12px;background:rgba(var(--np-bg),var(--np-opacity,.96));box-shadow:0 2px 8px rgba(0,0,0,.035);width:100%;max-height:calc(100dvh - 16px);display:flex;flex-direction:column}\n:host([data-placement=floating]) .panel{box-shadow:var(--np-shadow)}\n.surface{position:absolute;inset:0;background-size:cover;background-position:center;z-index:-1;pointer-events:none}.surface:after{content:\"\";position:absolute;inset:0;background:rgba(var(--np-bg),var(--np-overlay,.72))}\n.panel.has-image{isolation:isolate;background:transparent}.panel.has-image .surface{z-index:-1;opacity:var(--np-opacity,.96);background-color:rgb(var(--np-bg))}.panel.transparent{background:transparent;box-shadow:none}.panel.transparent .surface{display:none}\n.head{display:flex;align-items:center;gap:4px;padding:13px 12px 10px;flex-shrink:0}.handle{display:flex;align-items:center;gap:8px;min-width:0;flex:1;text-align:left;touch-action:none;cursor:grab;padding:3px 0;font-size:15px;font-weight:650;white-space:nowrap}.handle:active{cursor:grabbing}.flame{color:var(--np-accent);flex:none;width:18px;height:22px}.icon{width:29px;height:30px;border-radius:7px;display:grid;place-items:center;color:var(--np-muted)}.icon:hover{background:var(--np-soft);color:var(--np-text)}.icon svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}.icon[aria-pressed=true]{color:var(--np-accent);background:var(--np-soft)}\n.tabs{display:flex;gap:8px;margin:0 14px 5px;padding:0 0 8px;border-bottom:1px solid var(--np-line);flex:none}.tab{flex:1;padding:7px 5px;color:var(--np-muted);border-radius:6px;font-size:13px}.tab[aria-selected=true]{color:var(--np-accent);background:var(--np-soft);font-weight:650}\n.content{overflow:auto;overscroll-behavior:contain;min-height:0;max-height:620px;scrollbar-width:thin}.list{list-style:none;padding:0 14px;margin:0}.row{border-bottom:1px solid var(--np-line)}.row:last-child{border-bottom:0}.post{display:flex;align-items:center;gap:11px;padding:11px 0;min-height:48px}.rank{display:grid;place-items:center;flex:none;width:23px;height:23px;border-radius:6px;color:var(--np-muted);font-size:12px;font-weight:650;font-variant-numeric:tabular-nums}.rank[data-top=\"1\"]{background:#f35c62;color:#fff}.rank[data-top=\"2\"]{background:#f48a53;color:#fff}.rank[data-top=\"3\"]{background:#e9ac43;color:#fff}.post-title{font-size:14px;line-height:1.6;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}.post.read .post-title{color:var(--np-muted)}.post:hover .post-title{color:var(--np-accent)}.post.read .rank{filter:saturate(.72)}\n.state{padding:32px 20px;text-align:center;color:var(--np-muted);font-size:13px}.state p{margin:0 0 12px}.link-button{color:var(--np-accent);font-size:12px;padding:5px 0}.foot{display:flex;align-items:center;justify-content:space-between;gap:7px;padding:10px 14px;border-top:1px solid var(--np-line);font-size:11px;color:var(--np-muted);flex:none}.status{min-width:0;line-height:1.55}.expand{font-size:11px;white-space:nowrap;padding:4px 0}.expand:hover{color:var(--np-accent)}.source{color:var(--np-muted);font-size:10px;padding:0 14px 10px;display:flex;justify-content:space-between;gap:8px}.notice{padding:0 14px 8px;color:var(--np-accent);font-size:11px}.loading .refresh svg{animation:np-spin 1.1s linear infinite}@keyframes np-spin{to{transform:rotate(360deg)}}\n.settings{padding:4px 16px 16px;overflow:auto;overscroll-behavior:contain}.settings h3{font-size:14px;margin:6px 0 16px}.field{display:block;margin:0 0 15px;font-size:12px}.field span{display:flex;justify-content:space-between;margin-bottom:6px}.field input[type=url],.field select{width:100%;border:1px solid var(--np-line);background:rgb(var(--np-bg));color:var(--np-text);border-radius:7px;padding:9px 10px;min-height:38px}.field input[type=range]{width:100%;accent-color:var(--np-accent)}.hint{font-size:11px;color:var(--np-muted);margin:5px 0 14px;line-height:1.7}.error{color:var(--np-accent);font-size:12px;margin:8px 0}.actions{display:flex;gap:8px;margin-top:12px}.primary,.secondary{flex:1;border-radius:7px;padding:9px 10px;font-size:12px;min-height:38px}.primary{background:var(--np-accent);color:white}.secondary{border:1px solid var(--np-line);background:var(--np-soft)}.placement-action{width:100%;padding:9px;border:1px solid var(--np-line);border-radius:7px;font-size:12px;color:var(--np-muted)}\n.fab{width:54px;height:54px;border-radius:18px;background:rgb(var(--np-bg));border:1px solid var(--np-line);box-shadow:var(--np-shadow);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;color:var(--np-text)}.fab .flame{height:21px}.fab span{font-size:10px;line-height:1.2}.backdrop{position:fixed;inset:0;background:rgba(12,17,26,.36);backdrop-filter:blur(2px);z-index:-1;touch-action:none}.dragging{user-select:none}.close-mobile{display:none}\n@media(max-width:767px), (max-width:950px) and (max-height:500px){\n :host,:host([data-placement=floating]),:host([data-placement=entry]){position:fixed;inset:auto max(16px,env(safe-area-inset-right)) calc(18px + env(safe-area-inset-bottom)) auto;margin:0;width:54px;max-width:none;z-index:99990}\n :host([data-mobile-open=true]){inset:0;width:auto;display:flex;align-items:flex-end;justify-content:center;padding-top:max(12px,env(safe-area-inset-top))}\n .panel{width:100%;max-width:560px;max-height:min(84dvh,800px);border-radius:18px 18px 0 0;padding-bottom:env(safe-area-inset-bottom);box-shadow:var(--np-shadow);border-bottom:0}\n .head{padding:14px 16px 10px}.handle{cursor:default;touch-action:auto;font-size:16px}.icon{width:36px;height:36px}.lock,.minimize{display:none}.close-mobile{display:grid}.tabs{margin-left:16px;margin-right:16px}.tab{min-height:40px}.content{max-height:none}.list{padding:0 18px}.post{padding:12px 0;gap:12px}.post-title{font-size:14px}.foot{padding:11px 18px}.source{padding-left:18px;padding-right:18px}.settings{padding-left:18px;padding-right:18px}.settings input,.settings select{font-size:16px!important}.placement-action{display:none}\n}\n@media(prefers-reduced-motion:reduce){.loading .refresh svg{animation:none}}\n";
if (window.top !== window.self || document.getElementById('nodepulse-widget-v1')) return;
const env = {
  GM: typeof GM === 'object' ? GM : undefined,
  GM_getValue: typeof GM_getValue === 'function' ? GM_getValue : undefined,
  GM_setValue: typeof GM_setValue === 'function' ? GM_setValue : undefined,
  GM_listValues: typeof GM_listValues === 'function' ? GM_listValues : undefined,
  GM_xmlhttpRequest: typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : undefined,
  get localStorage() { return window.localStorage; }, fetch: window.fetch.bind(window), AbortController: window.AbortController,
};
const storage = createStorage(env);
let settings = settingsFrom(await storage.get('settings', DEFAULTS));
let selected = 'realtime';
let expanded = false;
let mobileOpen = false;
let fallbackOpen = false;
let fallback = false;
let editing = false;
let pollTimer;
let imageGeneration = 0;
let lastPath = '';
let readIds = new Set();
const rankings = new Map();
const requests = new Map();
const failures = new Map();
const fromCache = new Set();
const mobileQuery = matchMedia('(max-width: 767px), (max-width: 950px) and (max-height: 500px)');
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const host = document.createElement('div');
host.id = 'nodepulse-widget-v1';
const root = host.attachShadow({ mode: 'open' });
const style = document.createElement('style'); style.textContent = CSS; root.append(style);
const svg = paths => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
const fire = '<svg class="flame" viewBox="0 0 24 28" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M13 2c2 6-3 6-1 11 2 0 4-2 4-5 5 5 5 10 3 13-4 6-13 5-15-1-2-5 1-9 4-12-1 5 0 7 2 7C8 10 13 7 13 2Z"/></svg>';
const shell = document.createElement('div');
shell.className = 'shell';
shell.innerHTML = `
 <button class="backdrop" aria-label="关闭热榜" hidden tabindex="-1"></button>
 <section class="panel" role="region" aria-label="NodeSeek 热榜">
  <div class="surface"></div>
  <header class="head">
   <button class="handle" title="拖动标题可移出侧栏；浮窗中可用方向键移动" aria-label="NodeSeek 热榜，拖动可移动">${fire}<span>NodeSeek 热榜</span></button>
   <button class="icon refresh" title="刷新热榜" aria-label="刷新热榜">${svg('<path d="M20 8a8 8 0 0 0-14-2L3 9m0-5v5h5M4 16a8 8 0 0 0 14 2l3-3m0 5v-5h-5"/>')}</button>
   <button class="icon lock" title="锁定位置" aria-label="锁定位置" aria-pressed="false">${svg('<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4"/>')}</button>
   <button class="icon configure" title="热榜设置" aria-label="热榜设置">${svg('<path d="m9 3-1 3-3 1-2 4 2 2v4l4 3 3-1 3 1 4-3v-4l2-2-2-4-3-1-1-3Z"/><circle cx="12" cy="12" r="3"/>')}</button>
   <button class="icon minimize" title="收起热榜" aria-label="收起热榜">${svg('<path d="M5 12h14"/>')}</button>
   <button class="icon close-mobile" title="关闭热榜" aria-label="关闭热榜">${svg('<path d="m6 6 12 12M6 18 18 6"/>')}</button>
  </header>
  <div class="tabs" role="tablist" aria-label="榜单类型">${TYPES.map(type => `<button class="tab" id="np-tab-${type}" role="tab" data-type="${type}" aria-controls="np-results">${LABELS[type]}</button>`).join('')}</div>
  <div class="content" id="np-results" role="tabpanel" tabindex="0"><ol class="list"></ol><div class="state" hidden><p></p><button class="link-button retry">重试</button></div></div>
  <footer class="foot"><span class="status" role="status" aria-live="polite"></span><button class="expand">展开全部 ▾</button></footer>
  <div class="source"><a href="https://nodepulse.wfso.cn/" target="_blank" rel="noopener noreferrer">数据来自 NodePulse ↗</a><span>2 分钟检查一次</span></div>
  <div class="notice" role="status" hidden></div>
  <form class="settings" hidden>
   <h3>外观与位置</h3>
   <label class="field"><span>主题</span><select name="theme"><option value="auto">跟随 NodeSeek</option><option value="light">日间</option><option value="dark">夜间</option></select></label>
   <label class="field"><span>背景颜色</span><select name="palette"><option value="neutral">默认灰白</option><option value="blue">雾蓝</option><option value="mint">薄荷</option><option value="lavender">浅紫</option><option value="transparent">完全透明</option></select></label>
   <label class="field"><span>背景不透明度 <output data-output="opacity"></output></span><input name="opacity" type="range" min="0" max="100" step="1"></label>
   <label class="field"><span>背景图片 URL</span><input name="imageUrl" type="url" placeholder="https://example.com/background.jpg" autocomplete="off" spellcheck="false"></label>
   <label class="field"><span>图片遮罩强度 <output data-output="overlay"></output></span><input name="overlay" type="range" min="0" max="100" step="1"></label>
   <p class="hint">透明背景会隐藏图片。图片直接从填写的网址加载；遮罩可提高文字清晰度。设置和已读记录仅保存在当前浏览器。</p>
   <button class="placement-action" type="button"></button>
   <p class="error" role="alert" hidden></p>
   <div class="actions"><button class="secondary cancel" type="button">取消</button><button class="primary" type="submit">保存设置</button></div>
  </form>
 </section>
 <button class="fab" aria-label="打开 NodeSeek 热榜" aria-expanded="false" hidden>${fire}<span>热榜</span></button>`;
root.append(shell);
const $ = selector => root.querySelector(selector);
const panel = $('.panel');
const form = $('.settings');
let imageError = '';

function isShown() {
  return mobileQuery.matches ? mobileOpen : fallback ? fallbackOpen : !settings.minimized;
}

function saveSettings() { return storage.set('settings', settings); }

function mountedPosition() {
  const sidebar = document.getElementById('nsk-right-panel-container');
  fallback = !sidebar && settings.mode === 'sidebar';
  const floating = settings.mode === 'floating' || fallback;
  const entry = mobileQuery.matches || !isShown();
  host.dataset.placement = entry ? 'entry' : floating ? 'floating' : 'sidebar';
  if (!entry && !floating && sidebar) {
    if (host.parentElement !== sidebar) sidebar.insertBefore(host, sidebar.children[2] || null);
  // Keep the handle in its current DOM tree until pointerup. Reparenting during
  // a captured pointer gesture cancels dragging in Chromium and some Safari builds.
  } else if (host.parentElement !== document.body && !drag?.moved) document.body.append(host);
  if (!entry && floating) positionPanel();
  else { host.style.left = ''; host.style.top = ''; }
  host.dataset.mobileOpen = String(mobileQuery.matches && mobileOpen);
  panel.hidden = !isShown();
  $('.fab').hidden = isShown();
  $('.fab').setAttribute('aria-expanded', String(isShown()));
  $('.backdrop').hidden = !mobileQuery.matches || !mobileOpen;
  panel.setAttribute('role', mobileQuery.matches ? 'dialog' : 'region');
  if (mobileQuery.matches && mobileOpen) panel.setAttribute('aria-modal', 'true');
  else panel.removeAttribute('aria-modal');
  syncLock();
}

function positionPanel() {
  const rect = panel.getBoundingClientRect();
  const fitted = fitPosition(settings, { width: innerWidth, height: innerHeight }, { width: Math.min(320, innerWidth - 16), height: rect.height || 480 });
  host.style.left = `${fitted.x}px`; host.style.top = `${fitted.y}px`;
  return fitted;
}

function themeIsDark() {
  if (settings.theme !== 'auto') return settings.theme === 'dark';
  if (document.body.classList.contains('dark-layout') || document.documentElement.dataset.theme === 'dark') return true;
  if (document.body.classList.contains('light-layout') || document.body.classList.contains('bg1') || document.documentElement.dataset.theme === 'light') return false;
  return darkQuery.matches;
}

function applyTheme() {
  const dark = themeIsDark();
  host.dataset.theme = dark ? 'dark' : 'light';
  const colors = {
    neutral: dark ? '38,39,42' : '255,255,255', blue: dark ? '33,44,57' : '238,245,253',
    mint: dark ? '31,47,42' : '237,248,243', lavender: dark ? '44,38,56' : '246,240,252',
    transparent: dark ? '38,39,42' : '255,255,255',
  };
  host.style.setProperty('--np-bg', colors[settings.palette]);
  host.style.setProperty('--np-opacity', String(settings.opacity / 100));
  host.style.setProperty('--np-overlay', String(settings.overlay / 100));
  panel.classList.toggle('transparent', settings.palette === 'transparent');
}

function setNotice() {
  const notice = $('.notice');
  notice.textContent = imageError || (storage.degraded ? '浏览器未允许持久化存储，部分设置只能在本页保留。' : '');
  notice.hidden = !notice.textContent;
}

function applyImage() {
  const generation = ++imageGeneration;
  imageError = '';
  panel.classList.remove('has-image');
  $('.surface').style.backgroundImage = '';
  setNotice();
  if (!settings.imageUrl || settings.palette === 'transparent') return;
  const img = new Image();
  img.referrerPolicy = 'no-referrer';
  let settled = false;
  const finish = success => {
    if (settled) return; settled = true; clearTimeout(timeout);
    if (generation !== imageGeneration) return;
    if (success) {
      $('.surface').style.backgroundImage = `url(${JSON.stringify(settings.imageUrl)})`;
      panel.classList.add('has-image');
    } else imageError = '背景图片加载失败，已使用主题底色。请在设置中检查网址。';
    setNotice();
  };
  const timeout = setTimeout(() => finish(false), 12000);
  img.onload = () => finish(true); img.onerror = () => finish(false); img.src = settings.imageUrl;
}

function render() {
  const ranking = rankings.get(selected);
  root.querySelectorAll('.tab').forEach(button => {
    const active = button.dataset.type === selected;
    button.setAttribute('aria-selected', String(active)); button.tabIndex = active ? 0 : -1;
  });
  $('.content').setAttribute('aria-labelledby', `np-tab-${selected}`);
  $('.content').setAttribute('aria-busy', String(requests.has(selected)));
  panel.classList.toggle('loading', requests.has(selected));
  $('.refresh').disabled = requests.has(selected);
  const list = $('.list'); list.replaceChildren();
  for (const item of (ranking?.items || []).slice(0, expanded ? Infinity : 10)) {
    const li = document.createElement('li'); li.className = 'row';
    const a = document.createElement('a'); a.className = 'post'; a.href = `https://www.nodeseek.com/post-${item.id}-1`; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.dataset.id = item.id;
    a.classList.toggle('read', readIds.has(item.id)); a.title = `${item.title}${readIds.has(item.id) ? '（已读）' : ''}`;
    const rank = document.createElement('span'); rank.className = 'rank'; rank.textContent = String(item.rank); rank.dataset.top = String(item.rank);
    const title = document.createElement('span'); title.className = 'post-title'; title.textContent = item.title;
    a.append(rank, title); li.append(a); list.append(li);
  }
  const empty = !ranking?.items.length;
  $('.state').hidden = !empty;
  $('.state p').textContent = ranking ? '这个榜单暂时没有帖子' : requests.has(selected) ? '正在获取热榜…' : failures.get(selected) || '暂时无法获取热榜';
  $('.retry').hidden = requests.has(selected) || (!!ranking && !failures.has(selected));
  const marks = [];
  if (fromCache.has(selected)) marks.push('缓存');
  if (ranking?.stale) marks.push('数据源待更新');
  if (failures.has(selected) && ranking) marks.push('刷新失败');
  $('.status').textContent = ranking ? [timeLabel(ranking.capturedAt), ...marks].join(' · ') : requests.has(selected) ? '正在连接 NodePulse' : '连接失败，可点击刷新';
  $('.status').title = [ranking?.capturedAt ? `采集于 ${new Date(ranking.capturedAt).toLocaleString()}` : '', ranking?.note, failures.get(selected)].filter(Boolean).join('\n');
  $('.expand').hidden = !ranking || ranking.items.length <= 10;
  $('.expand').textContent = expanded ? '收起 ▴' : `展开全部 ${ranking?.items.length || ''} ▾`;
  for (const selector of ['.tabs', '.content', '.foot', '.source']) $(selector).hidden = editing;
  form.hidden = !editing;
  setNotice();
  if (host.dataset.placement === 'floating') positionPanel();
}

async function refresh(type = selected) {
  if (requests.has(type)) return requests.get(type);
  const task = (async () => {
    try {
      const response = await requestJSON(env, `https://nodepulse.wfso.cn/api/v1/rankings?type=${type}`);
      const ranking = normalizeRanking(response, type);
      rankings.set(type, ranking); failures.delete(type); fromCache.delete(type);
      await storage.set(`cache.${type}`, { version: 1, ranking, savedAt: Date.now() });
    } catch (error) {
      failures.set(type, error.message || '请求失败');
      if (rankings.has(type)) fromCache.add(type);
    } finally {
      requests.delete(type); if (selected === type) render(); schedulePoll();
    }
  })();
  requests.set(type, task); render();
  return task;
}

function schedulePoll() {
  clearTimeout(pollTimer);
  if (!shouldPoll({ visible: !document.hidden, mobile: mobileQuery.matches || fallback, open: mobileQuery.matches ? mobileOpen : fallbackOpen, minimized: settings.minimized })) return;
  pollTimer = setTimeout(() => { if (isShown() && !document.hidden) { void refreshRead(); void refresh(); } }, POLL_MS);
}

async function refreshRead() {
  const keys = await storage.keys();
  readIds = new Set(keys.filter(key => /^read\.[1-9]\d*$/.test(key)).map(key => key.slice(5)));
  await markCurrentPost(); render();
}

async function markCurrentPost() {
  const id = postId(location.pathname);
  lastPath = location.pathname;
  if (id && !readIds.has(id)) { readIds.add(id); await storage.set(`read.${id}`, Date.now()); }
}

function syncLock() {
  $('.lock').setAttribute('aria-pressed', String(settings.locked));
  $('.lock').title = settings.locked ? '解锁位置' : '锁定位置';
  $('.lock').setAttribute('aria-label', $('.lock').title);
  $('.handle').style.cursor = settings.locked || mobileQuery.matches ? 'default' : '';
}

function openPanel() {
  if (mobileQuery.matches) mobileOpen = true;
  else if (fallback) fallbackOpen = true;
  else { settings.minimized = false; void saveSettings(); }
  mountedPosition(); render();
  if (!document.hidden) void refresh();
  schedulePoll();
  $('.tab[aria-selected=true]').focus();
}

function closePanel() {
  editing = false;
  if (mobileQuery.matches) mobileOpen = false;
  else if (fallback) fallbackOpen = false;
  else { settings.minimized = true; void saveSettings(); }
  mountedPosition(); render(); schedulePoll(); $('.fab').focus();
}

function settingsOpen() {
  editing = true;
  for (const key of ['theme', 'palette', 'opacity', 'imageUrl', 'overlay']) form.elements[key].value = String(settings[key]);
  updateOutputs();
  $('.placement-action').textContent = settings.mode === 'floating' ? '恢复默认侧栏位置' : '移到独立浮窗';
  $('.error').textContent = imageError; $('.error').hidden = !imageError;
  render(); form.elements.theme.focus();
}

function updateOutputs() {
  for (const key of ['opacity', 'overlay']) $(`[data-output=${key}]`).textContent = `${form.elements[key].value}%`;
}

$('.configure').addEventListener('click', () => { if (editing) { editing = false; render(); } else settingsOpen(); });
$('.cancel').addEventListener('click', () => { editing = false; render(); $('.configure').focus(); });
form.addEventListener('input', updateOutputs);
form.addEventListener('submit', async event => {
  event.preventDefault();
  const url = imageUrl(form.elements.imageUrl.value);
  if (url === null) { $('.error').textContent = '请输入有效的 HTTPS 图片网址（不含用户名和密码）。'; $('.error').hidden = false; return; }
  settings = settingsFrom({ ...settings, ...Object.fromEntries(new FormData(form)), imageUrl: url });
  await saveSettings(); editing = false; applyTheme(); applyImage(); render(); $('.configure').focus();
});
$('.placement-action').addEventListener('click', async () => {
  settings.mode = settings.mode === 'floating' ? 'sidebar' : 'floating';
  settings.minimized = false; settings.locked = false;
  if (settings.mode === 'floating') { settings.x = innerWidth - 340; settings.y = 90; }
  else fallbackOpen = false;
  editing = false; await saveSettings(); mountedPosition(); render(); schedulePoll();
});
$('.lock').addEventListener('click', () => { settings.locked = !settings.locked; syncLock(); void saveSettings(); });
$('.refresh').addEventListener('click', () => void refresh());
$('.retry').addEventListener('click', () => void refresh());
$('.expand').addEventListener('click', () => { expanded = !expanded; render(); });
$('.fab').addEventListener('click', openPanel);
$('.minimize').addEventListener('click', closePanel);
$('.close-mobile').addEventListener('click', closePanel);
$('.backdrop').addEventListener('click', closePanel);
$('.tabs').addEventListener('click', event => {
  const type = event.target.closest('[data-type]')?.dataset.type;
  if (!TYPES.includes(type)) return;
  selected = type; expanded = false; $('.content').scrollTop = 0; render();
  if (!document.hidden && isShown()) void refresh();
});
$('.tabs').addEventListener('keydown', event => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const index = TYPES.indexOf(selected);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? 2 : (index + (event.key === 'ArrowRight' ? 1 : 2)) % 3;
  const button = $(`[data-type=${TYPES[next]}]`); button.click(); button.focus();
});
root.addEventListener('keydown', event => {
  if (event.key === 'Escape' && isShown()) {
    if (editing) { editing = false; render(); $('.configure').focus(); }
    else closePanel();
  }
  if (event.key === 'Tab' && mobileQuery.matches && mobileOpen) {
    const focusable = [...panel.querySelectorAll('button,a[href],input,select,[tabindex="0"]')].filter(el => !el.disabled && el.getClientRects().length && el.tabIndex >= 0);
    const first = focusable[0], last = focusable.at(-1);
    if (event.shiftKey && root.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && root.activeElement === last) { event.preventDefault(); first?.focus(); }
  }
});

let drag = null;
$('.handle').addEventListener('pointerdown', event => {
  if (settings.locked || mobileQuery.matches || event.button !== 0) return;
  event.preventDefault();
  const rect = host.getBoundingClientRect();
  drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, x: rect.left, y: rect.top, moved: false };
  $('.handle').setPointerCapture(event.pointerId);
});
$('.handle').addEventListener('pointermove', event => {
  if (!drag || drag.id !== event.pointerId) return;
  const dx = event.clientX - drag.startX, dy = event.clientY - drag.startY;
  if (!drag.moved && Math.hypot(dx, dy) < 5) return;
  drag.moved = true; settings.mode = 'floating'; settings.minimized = false;
  settings.x = drag.x + dx; settings.y = drag.y + dy;
  mountedPosition(); host.classList.add('dragging');
});
function finishDrag(event) {
  if (!drag || event.pointerId !== drag.id) return;
  if (drag.moved) { Object.assign(settings, positionPanel()); void saveSettings(); }
  drag = null; host.classList.remove('dragging'); mountedPosition();
}
$('.handle').addEventListener('pointerup', finishDrag);
$('.handle').addEventListener('pointercancel', finishDrag);
$('.handle').addEventListener('keydown', event => {
  if (settings.locked || mobileQuery.matches || settings.mode !== 'floating' || !event.key.startsWith('Arrow')) return;
  event.preventDefault();
  const amount = event.shiftKey ? 24 : 8;
  settings.x += event.key === 'ArrowLeft' ? -amount : event.key === 'ArrowRight' ? amount : 0;
  settings.y += event.key === 'ArrowUp' ? -amount : event.key === 'ArrowDown' ? amount : 0;
  Object.assign(settings, positionPanel()); void saveSettings();
});

let resizeFrame;
window.addEventListener('resize', () => { cancelAnimationFrame(resizeFrame); resizeFrame = requestAnimationFrame(() => { mountedPosition(); schedulePoll(); }); });
mobileQuery.addEventListener('change', () => { editing = false; mountedPosition(); render(); schedulePoll(); if (isShown() && !document.hidden) void refresh(); });
darkQuery.addEventListener('change', applyTheme);
new MutationObserver(applyTheme).observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme'] });
new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
let mountFrame;
new MutationObserver(() => {
  if (mountFrame) return;
  mountFrame = requestAnimationFrame(() => {
    mountFrame = null;
    const priorShown = isShown(); mountedPosition();
    if (location.pathname !== lastPath) void markCurrentPost().then(render);
    if (priorShown !== isShown()) { schedulePoll(); if (isShown() && !document.hidden) void refresh(); }
  });
}).observe(document.body, { childList: true, subtree: true });
window.addEventListener('popstate', () => void markCurrentPost().then(render));
window.addEventListener('focus', () => { void refreshRead(); if (isShown() && !document.hidden) void refresh(); });
window.addEventListener('storage', () => void refreshRead());
document.addEventListener('visibilitychange', () => { schedulePoll(); if (!document.hidden) { void refreshRead(); if (isShown()) void refresh(); } });

await Promise.all(TYPES.map(async type => {
  const cache = cacheFrom(await storage.get(`cache.${type}`, null), type);
  if (cache) { rankings.set(type, cache.ranking); fromCache.add(type); }
}));
await refreshRead();
applyTheme(); applyImage(); mountedPosition(); render(); schedulePoll();
if (isShown() && !document.hidden) void refresh();

})().catch(error => console.error('[NodePulse]', error));
