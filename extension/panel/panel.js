/**
 * 侧边栏：桥的一端。
 *
 * 它向本机 127.0.0.1:<port>/navi/* 长轮询，取到 DSH 下发的浏览器命令，
 * 转给 service worker 执行，再把结果回传。
 *
 * 面板开 = 授权；面板关 = 拔插头。这是刻意的设计。
 *
 * 注意：fetch 到 127.0.0.1 依赖 manifest 里 <all_urls> 的 host 权限。
 */

const $ = (id) => document.getElementById(id);

const logEl = $('log');
const logEmptyEl = $('log-empty');
const toastEl = $('toast');

const state = {
  settings: null,
  tab: null,
  version: '',
  running: false,
  connected: false,
  since: 0,
  controller: null,
  pending: new Map(),
  activeCmd: ''
};

let port = null;
let toastTimer = null;
let reconnectTimer = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ 小工具

function h(tag, props, ...kids) {
  const node = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'hidden') node.hidden = !!v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else node.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    node.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid);
  }
  return node;
}

function trunc(s, n) {
  s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function toast(text, ms = 2400) {
  if (toastTimer) clearTimeout(toastTimer);
  toastEl.textContent = text;
  toastEl.hidden = false;
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, ms);
}

function timeLabel(d = new Date()) {
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

// ------------------------------------------------------------------ worker 端口

function post(msg) {
  if (!port) return false;
  try {
    port.postMessage(msg);
    return true;
  } catch (_) {
    port = null;
    return false;
  }
}

function connectPort() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  try {
    port = chrome.runtime.connect({ name: 'navi' });
  } catch (_) {
    reopenPort();
    return;
  }
  port.onMessage.addListener(onWorkerMessage);
  port.onDisconnect.addListener(() => {
    port = null;
    reopenPort();
  });
  post({ type: 'hello' });
}

function reopenPort() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectPort();
  }, 800);
}

function onWorkerMessage(msg) {
  if (!msg || !msg.type) return;
  switch (msg.type) {
    case 'state': {
      state.settings = msg.settings;
      state.tab = msg.tab;
      state.version = msg.version || '';
      applySettingsToUI();
      renderPageChip();
      $('foot-version').textContent = 'v' + (state.version || '2.0.0');
      if (state.settings && state.settings.autoConnect && !state.running) {
        setTimeout(() => startBridge(false), 120);
      }
      break;
    }
    case 'settings': {
      const changedPort = state.settings && msg.settings.bridgePort !== state.settings.bridgePort;
      state.settings = msg.settings;
      applySettingsToUI();
      renderFoot();
      if (changedPort && state.running) {
        stopBridge();
        startBridge(false);
      }
      break;
    }
    case 'tab:changed':
    case 'tab:info': {
      state.tab = msg.tab;
      renderPageChip();
      if (state.running) reportTab();
      break;
    }
    case 'exec:done': {
      const resolver = state.pending.get(msg.id);
      if (resolver) {
        state.pending.delete(msg.id);
        resolver(msg);
      }
      break;
    }
    case 'error': {
      toast(msg.message || '出错了');
      break;
    }
    default:
      break;
  }
}

// ------------------------------------------------------------------ 桥

function bridgeBase() {
  const p = (state.settings && state.settings.bridgePort) || 47821;
  return 'http://127.0.0.1:' + p;
}

async function bridgeFetch(path, init = {}) {
  const res = await fetch(bridgeBase() + path, init);
  if (!res.ok) throw new Error('桥返回 HTTP ' + res.status);
  return res.json();
}

function tabSummary() {
  if (!state.tab) return null;
  return { id: state.tab.id, url: state.tab.url, title: state.tab.title };
}

async function reportHello() {
  return bridgeFetch('/navi/hello', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client: 'navi-extension',
      version: state.version || '2.0.0',
      tab: tabSummary()
    })
  });
}

function reportTab() {
  return reportHello().catch(() => {});
}

async function startBridge(manual) {
  if (state.running) return;
  state.running = true;
  state.controller = new AbortController();
  setUi('connecting');
  updateToggle();

  try {
    const health = await bridgeFetch('/navi/health');
    state.since = Number(health.seq) || 0;
    await reportHello();
    state.connected = true;
    setUi('on');
    addSystemRow('已连上 DSH 桥（' + bridgeBase() + '），开始接收指令');
    pollLoop();
  } catch (e) {
    state.running = false;
    state.connected = false;
    setUi('error', e);
    updateToggle();
    if (manual) toast('连不上 DSH 桥：先启动 DSH，再确认端口');
  }
}

function stopBridge() {
  if (!state.running) return;
  state.running = false;
  state.connected = false;
  state.activeCmd = '';
  if (state.controller) state.controller.abort();
  state.controller = null;
  setUi('off');
  updateToggle();
  addSystemRow('已暂停接收指令');
  bridgeFetch('/navi/bye', { method: 'POST' }).catch(() => {});
}

async function pollLoop() {
  const signal = state.controller && state.controller.signal;
  while (state.running) {
    let payload;
    try {
      payload = await bridgeFetch('/navi/poll?since=' + state.since + '&timeout=25000', { signal });
    } catch (e) {
      if (!state.running) break;
      state.connected = false;
      setUi('error', e);
      await sleep(1800);
      try {
        await reportHello();
        state.connected = true;
        if (state.running) setUi('on');
      } catch (_) { /* 继续重试 */ }
      continue;
    }
    if (!state.running) break;
    if (!state.connected) {
      state.connected = true;
      setUi('on');
    }
    const calls = Array.isArray(payload.calls) ? payload.calls : [];
    for (const call of calls) {
      state.since = Math.max(state.since, Number(call.seq) || 0);
      await handleCall(call);
    }
  }
}

async function handleCall(call) {
  const started = Date.now();
  const row = addLogRow(call);
  state.activeCmd = call.cmd;
  setUi('busy');

  let out;
  try {
    out = await execInWorker(call);
  } catch (e) {
    out = { ok: false, content: String((e && e.message) || e) };
  }
  const ms = Date.now() - started;
  finishLogRow(row, out, ms);
  state.activeCmd = '';
  if (state.running) setUi('on');

  try {
    await bridgeFetch('/navi/reply', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: call.id,
        ok: out.ok !== false,
        content: out.content || '',
        error: out.ok === false ? out.content : undefined
      })
    });
  } catch (_) {
    // 桥断了，结果已经在日志里；下一轮轮询会重试连接
  }
}

function execInWorker(call) {
  return new Promise((resolve, reject) => {
    if (!port) {
      reject(new Error('扩展后台未连接，请重新打开侧边栏'));
      return;
    }
    const timer = setTimeout(() => {
      state.pending.delete(call.id);
      reject(new Error('后台执行超时（50 秒）'));
    }, 50000);
    state.pending.set(call.id, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    const ok = post({ type: 'exec', id: call.id, cmd: call.cmd, args: call.args || {} });
    if (!ok) {
      clearTimeout(timer);
      state.pending.delete(call.id);
      reject(new Error('无法把指令交给扩展后台'));
    }
  });
}

// ------------------------------------------------------------------ UI

function setUi(mode, err) {
  const card = $('status-card');
  const title = $('status-title');
  const sub = $('status-sub');
  card.dataset.state = mode === 'busy' ? 'wait' : mode === 'on' ? 'on' : mode === 'error' ? 'error' : mode === 'connecting' ? 'wait' : 'off';

  if (mode === 'on') {
    title.textContent = '已连上 DSH';
    sub.textContent = '等待指令 · 关掉面板即停止授权';
  } else if (mode === 'busy') {
    title.textContent = '正在执行 ' + (state.activeCmd || '');
    sub.textContent = '结果会回传给 DSH';
  } else if (mode === 'connecting') {
    title.textContent = '正在连接桥…';
    sub.textContent = bridgeBase();
  } else if (mode === 'error') {
    title.textContent = '连不上 DSH 桥';
    sub.textContent = (err && err.message ? trunc(err.message, 48) + ' · ' : '') + '确认 DSH 已启动，端口 ' + ((state.settings && state.settings.bridgePort) || 47821);
  } else {
    title.textContent = '未连接 DSH';
    sub.textContent = '点下面的按钮开始接收指令';
  }
  renderFoot();
}

function updateToggle() {
  const btn = $('btn-toggle');
  if (state.running) {
    btn.textContent = '暂停接收指令';
    btn.classList.remove('primary');
    btn.classList.add('stop');
    $('control-hint').textContent = '正在接收指令。操作会显示在下方日志里。';
  } else {
    btn.textContent = '开始接收 DSH 指令';
    btn.classList.add('primary');
    btn.classList.remove('stop');
    $('control-hint').textContent = '保持本面板打开。关掉它就等于停止授权。';
  }
}

function renderFoot() {
  const p = (state.settings && state.settings.bridgePort) || 47821;
  $('foot-port').textContent = '127.0.0.1:' + p;
}

function renderPageChip() {
  const tab = state.tab;
  if (!tab) {
    $('pagechip-title').textContent = '没有可操作的页面';
    $('pagechip-url').textContent = '打开一个普通网页后开始';
    $('pagechip-icon').hidden = true;
    return;
  }
  $('pagechip-title').textContent = tab.title || '(无标题)';
  let shown = tab.url || '';
  try {
    const u = new URL(shown);
    shown = u.host + (u.pathname === '/' ? '' : u.pathname) + (u.search ? '?…' : '');
  } catch (_) { /* noop */ }
  $('pagechip-url').textContent = tab.blocked ? '⚠ ' + trunc(tab.blocked, 60) : trunc(shown, 80);
  if (tab.favIconUrl && /^https?:/i.test(tab.favIconUrl)) {
    $('pagechip-icon').src = tab.favIconUrl;
    $('pagechip-icon').hidden = false;
    $('pagechip-icon').onerror = () => { $('pagechip-icon').hidden = true; };
  } else {
    $('pagechip-icon').hidden = true;
  }
}

function describeArgs(cmd, args = {}) {
  switch (cmd) {
    case 'click':
      return args.ref ? '[' + args.ref + ']' + (args.allowRisky ? ' (已授权)' : '') : '';
    case 'type':
      return (args.ref ? '[' + args.ref + '] ' : '') + '← "' + trunc(args.text, 32) + '"' + (args.submit ? ' ↵' : '');
    case 'select':
      return (args.ref ? '[' + args.ref + '] ' : '') + '= ' + trunc(args.value, 24);
    case 'press_key':
      return args.key || '';
    case 'scroll':
      return (args.direction || '') + (args.ref ? ' → [' + args.ref + ']' : '');
    case 'extract':
      return (args.format || '') + (args.ref ? ' [' + args.ref + ']' : '');
    case 'find':
      return '"' + trunc(args.text, 28) + '"';
    case 'navigate':
      return (args.action || '') + (args.url ? ' ' + trunc(args.url, 40) : '');
    case 'tab':
      return (args.action || '') + (args.url ? ' ' + trunc(args.url, 32) : '') + (args.tabId ? ' #' + args.tabId : '');
    case 'observe':
      return args.mode || 'interactive';
    default:
      return '';
  }
}

function hideEmpty() {
  if (logEmptyEl && !logEmptyEl.hidden) logEmptyEl.hidden = true;
}

function addSystemRow(text) {
  hideEmpty();
  const row = h('div', { class: 'log-row', 'data-state': 'ok' },
    h('div', { class: 'log-line' },
      h('span', { class: 'log-time', text: timeLabel() }),
      h('span', { class: 'log-args', text })
    )
  );
  logEl.appendChild(row);
  logEl.scrollTop = logEl.scrollHeight;
}

function addLogRow(call) {
  hideEmpty();
  const spinner = h('span', { class: 'spinner' });
  const timeEl = h('span', { class: 'log-time', text: timeLabel() });
  const cmdEl = h('span', { class: 'log-cmd', text: call.cmd || '' });
  const argsEl = h('span', { class: 'log-args', text: describeArgs(call.cmd, call.args) });
  const msEl = h('span', { class: 'log-ms', text: '' });
  const outEl = h('div', { class: 'log-out', text: '执行中…' });
  const detailEl = h('pre', { class: 'log-detail', text: '' });
  detailEl.hidden = true;
  const node = h('div', { class: 'log-row', 'data-state': 'run' },
    h('div', { class: 'log-line' }, spinner, timeEl, cmdEl, argsEl, msEl),
    outEl,
    detailEl
  );
  node.addEventListener('click', () => {
    if (!detailEl.textContent) return;
    detailEl.hidden = !detailEl.hidden;
  });
  logEl.appendChild(node);
  logEl.scrollTop = logEl.scrollHeight;
  return { node, spinner, msEl, outEl, detailEl };
}

function finishLogRow(row, out, ms) {
  const ok = out && out.ok !== false;
  row.node.dataset.state = ok ? 'ok' : 'fail';
  if (row.spinner && row.spinner.parentNode) row.spinner.remove();
  row.msEl.textContent = ms + 'ms';
  const text = String((out && out.content) || '');
  row.outEl.textContent = (ok ? '' : '✗ ') + trunc(text, 140) || (ok ? '完成' : '失败');
  row.detailEl.textContent = text;
  logEl.scrollTop = logEl.scrollHeight;
}

// ------------------------------------------------------------------ 设置

function applySettingsToUI() {
  if (!state.settings) return;
  $('in-port').value = state.settings.bridgePort;
  $('in-max').value = state.settings.maxSnapshotElements;
  $('in-auto').checked = state.settings.autoConnect !== false;
  renderFoot();
}

function openModal() {
  applySettingsToUI();
  $('modal').hidden = false;
}

function closeModal() {
  $('modal').hidden = true;
}

function saveModal() {
  const patch = {
    bridgePort: Number($('in-port').value) || 47821,
    maxSnapshotElements: Number($('in-max').value) || 120,
    autoConnect: $('in-auto').checked
  };
  post({ type: 'settings:save', patch });
  closeModal();
  toast('设置已保存');
}

// ------------------------------------------------------------------ 接线

$('btn-toggle').addEventListener('click', () => {
  if (state.running) stopBridge();
  else startBridge(true);
});

$('btn-settings').addEventListener('click', openModal);
$('btn-close').addEventListener('click', closeModal);
$('btn-cancel').addEventListener('click', closeModal);
$('btn-save').addEventListener('click', saveModal);

$('modal').addEventListener('click', (e) => {
  if (e.target === $('modal')) closeModal();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('modal').hidden) closeModal();
});

$('btn-clear').addEventListener('click', () => {
  for (const row of Array.from(logEl.querySelectorAll('.log-row'))) row.remove();
  logEmptyEl.hidden = false;
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (!port) connectPort();
  if (state.running && !state.connected) {
    // 从后台回来时立刻恢复轮询，而不是等 25 秒超时
    if (state.controller) state.controller.abort();
  }
});

window.addEventListener('pagehide', stopBridge);

connectPort();
setUi('off');
setTimeout(() => {
  if (!state.settings) {
    post({ type: 'hello' });
  }
}, 400);
