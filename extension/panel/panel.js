/**
 * 侧边栏：桥的一端。
 *
 * 它向本机 127.0.0.1:<port>/navi/* 长轮询，取到客户端（DSH / 反重力 / Codex 等）下发的浏览器命令，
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
const hostSelectEl = $('host-select');
const hostTriggerEl = $('host-trigger');
const hostMenuEl = $('host-menu');
const profileListEl = $('profile-list');

const FALLBACK_PROFILES = [
  { id: 'dsh', label: 'DSH', port: 47821 },
  { id: 'antigravity', label: '反重力', port: 47822 },
  { id: 'codex', label: 'Codex', port: 47823 }
];

const state = {
  settings: null,
  tab: null,
  version: '',
  running: false,
  connected: false,
  since: 0,
  controller: null,
  pending: new Map(),
  activeCmd: '',
  onlineMap: new Map(),
  draftProfiles: [],
  switching: false
};

let port = null;
let toastTimer = null;
let reconnectTimer = null;
let probeSeq = 0;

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

function profiles() {
  const list = state.settings && Array.isArray(state.settings.profiles) && state.settings.profiles.length
    ? state.settings.profiles
    : FALLBACK_PROFILES;
  return list;
}

function activeProfile() {
  const list = profiles();
  const id = state.settings && state.settings.activeProfile;
  return list.find((p) => p.id === id) || list[0];
}

function hostLabel() {
  return activeProfile().label || 'DSH';
}

function hostPort() {
  return activeProfile().port || (state.settings && state.settings.bridgePort) || 47821;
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
      renderHostBar();
      renderBrandAndEmpty();
      setUi(state.running ? (state.connected ? 'on' : 'connecting') : 'off');
      updateToggle();
      renderPageChip();
      $('foot-version').textContent = 'v' + (state.version || '2.0.0');
      probeAllProfiles();
      if (state.settings && state.settings.autoConnect && !state.running) {
        setTimeout(() => startBridge(false), 120);
      }
      break;
    }
    case 'settings': {
      const prevPort = hostPort();
      const prevId = activeProfile().id;
      state.settings = msg.settings;
      const nextPort = hostPort();
      const nextId = activeProfile().id;
      applySettingsToUI();
      renderHostBar();
      renderBrandAndEmpty();
      renderFoot();
      probeAllProfiles();
      if (!state.switching && (prevPort !== nextPort || prevId !== nextId)) {
        if (state.running) {
          reconnectToActiveProfile();
        } else {
          setUi('off');
          updateToggle();
        }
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

function bridgeBase(p = hostPort()) {
  return 'http://127.0.0.1:' + p;
}

async function bridgeFetch(path, init = {}, p = hostPort()) {
  const res = await fetch(bridgeBase(p) + path, init);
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

async function probeProfile(profile) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 1200);
  try {
    const res = await fetch(bridgeBase(profile.port) + '/navi/health', { signal: ac.signal });
    if (!res.ok) return false;
    const data = await res.json();
    return Boolean(data && data.ok);
  } catch (_) {
    return false;
  } finally {
    clearTimeout(t);
  }
}

async function probeAllProfiles() {
  const seq = ++probeSeq;
  const list = profiles();
  const results = await Promise.all(list.map(async (p) => [p.id, await probeProfile(p)]));
  if (seq !== probeSeq) return;
  for (const [id, ok] of results) {
    state.onlineMap.set(id, ok);
  }
  renderHostBar();
}

async function reconnectToActiveProfile() {
  state.switching = true;
  try {
    stopBridge({ silent: true });
    await sleep(60);
    await startBridge(false);
  } finally {
    state.switching = false;
  }
}

async function switchProfile(targetId) {
  const list = profiles();
  const target = list.find((p) => p.id === targetId);
  if (!target) return;
  const cur = activeProfile();
  if (cur.id === target.id) return;

  const wasRunning = state.running;
  state.switching = true;
  try {
    if (wasRunning) stopBridge({ silent: true });
    state.settings = {
      ...(state.settings || {}),
      activeProfile: target.id,
      bridgePort: target.port
    };
    renderHostBar();
    renderBrandAndEmpty();
    renderFoot();
    post({ type: 'settings:save', patch: { activeProfile: target.id, bridgePort: target.port } });
    addSystemRow('已切换到 ' + target.label + '（' + bridgeBase(target.port) + '）');
    if (wasRunning) {
      await sleep(60);
      await startBridge(false);
    } else {
      setUi('off');
      updateToggle();
    }
  } finally {
    state.switching = false;
  }
}

async function startBridge(manual) {
  if (state.running) return;
  const label = hostLabel();
  const p = hostPort();
  const profileId = activeProfile().id;
  state.running = true;
  state.controller = new AbortController();
  setUi('connecting');
  updateToggle();

  try {
    const health = await bridgeFetch('/navi/health', {}, p);
    state.since = Number(health.seq) || 0;
    await reportHello();
    state.connected = true;
    state.onlineMap.set(profileId, true);
    renderHostBar();
    setUi('on');
    addSystemRow('已连上 ' + label + ' 桥（' + bridgeBase(p) + '），开始接收指令');
    pollLoop();
  } catch (e) {
    state.running = false;
    state.connected = false;
    state.onlineMap.set(profileId, false);
    renderHostBar();
    setUi('error', e);
    updateToggle();
    if (manual) toast('连不上 ' + label + ' 桥：先启动 ' + label + '，再确认端口 ' + p);
  }
}

function stopBridge(opts = {}) {
  if (!state.running) return;
  const prevBase = bridgeBase();
  state.running = false;
  state.connected = false;
  state.activeCmd = '';
  if (state.controller) state.controller.abort();
  state.controller = null;
  setUi('off');
  updateToggle();
  if (!opts.silent) addSystemRow('已暂停接收指令');
  fetch(prevBase + '/navi/bye', { method: 'POST' }).catch(() => {});
}

async function pollLoop() {
  const signal = state.controller && state.controller.signal;
  const myPort = hostPort();
  const myId = activeProfile().id;
  while (state.running && !signal?.aborted) {
    let payload;
    try {
      payload = await bridgeFetch('/navi/poll?since=' + state.since + '&timeout=25000', { signal }, myPort);
    } catch (e) {
      if (!state.running || signal?.aborted) break;
      state.connected = false;
      state.onlineMap.set(myId, false);
      renderHostBar();
      setUi('error', e);
      await sleep(1800);
      if (!state.running || signal?.aborted) break;
      try {
        await reportHello();
        state.connected = true;
        state.onlineMap.set(myId, true);
        renderHostBar();
        if (state.running) setUi('on');
      } catch (_) { /* 继续重试 */ }
      continue;
    }
    if (!state.running || signal?.aborted) break;
    if (!state.connected) {
      state.connected = true;
      state.onlineMap.set(myId, true);
      renderHostBar();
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

function isHostMenuOpen() {
  return hostMenuEl && !hostMenuEl.hidden;
}

function openHostMenu() {
  if (!hostSelectEl || !hostTriggerEl || !hostMenuEl) return;
  renderHostBar();
  hostMenuEl.hidden = false;
  hostSelectEl.classList.add('open');
  hostTriggerEl.setAttribute('aria-expanded', 'true');
  probeAllProfiles();
}

function closeHostMenu() {
  if (!hostSelectEl || !hostTriggerEl || !hostMenuEl) return;
  hostMenuEl.hidden = true;
  hostSelectEl.classList.remove('open');
  hostTriggerEl.setAttribute('aria-expanded', 'false');
}

function toggleHostMenu() {
  if (isHostMenuOpen()) closeHostMenu();
  else openHostMenu();
}

function renderHostBar() {
  const list = profiles();
  const cur = activeProfile();
  const curOnline = state.onlineMap.get(cur.id);

  if (hostTriggerEl) {
    hostTriggerEl.dataset.online = curOnline === true ? 'true' : curOnline === false ? 'false' : '';
    const labelEl = $('host-trigger-label');
    const portEl = $('host-trigger-port');
    const stateEl = $('host-trigger-state');
    if (labelEl) labelEl.textContent = cur.label;
    if (portEl) portEl.textContent = '127.0.0.1:' + cur.port;
    if (stateEl) stateEl.textContent = curOnline === true ? '在线' : curOnline === false ? '未启动' : '检测中';
  }

  if (!hostMenuEl) return;
  const options = list.map((p) => {
    const selected = p.id === cur.id;
    const online = state.onlineMap.get(p.id);
    return h('button', {
      type: 'button',
      role: 'option',
      class: 'host-option' + (selected ? ' active' : ''),
      'aria-selected': selected ? 'true' : 'false',
      'data-online': online === true ? 'true' : online === false ? 'false' : '',
      onClick: () => {
        closeHostMenu();
        switchProfile(p.id);
      }
    },
    h('span', { class: 'host-dot' }),
    h('span', { class: 'host-option-text' },
      h('span', { class: 'host-option-label', text: p.label }),
      h('span', { class: 'host-option-meta', text: '127.0.0.1:' + p.port })
    ),
    h('span', { class: 'host-option-badge', text: online === true ? '在线' : online === false ? '未启动' : '检测中' }),
    h('span', { class: 'host-option-check', text: selected ? '✓' : '' })
    );
  });

  const sep = h('div', { class: 'host-menu-sep' });
  const manageBtn = h('button', {
    type: 'button',
    class: 'host-menu-action',
    text: '+ 添加 / 管理客户端端口…',
    onClick: () => {
      closeHostMenu();
      openModal();
    }
  });

  hostMenuEl.replaceChildren(...options, sep, manageBtn);
}

function renderBrandAndEmpty() {
  const label = hostLabel();
  const tag = $('brand-tag');
  if (tag) tag.textContent = label + ' 浏览器桥';
  if (logEmptyEl) {
    logEmptyEl.textContent = '还没有指令。到 ' + label + ' 对话里说一句，比如「打开这个页面，把搜索框填上关键词然后点搜索」。';
  }
}

function setUi(mode, err) {
  const label = hostLabel();
  const p = hostPort();
  const card = $('status-card');
  const title = $('status-title');
  const sub = $('status-sub');
  card.dataset.state = mode === 'busy' ? 'wait' : mode === 'on' ? 'on' : mode === 'error' ? 'error' : mode === 'connecting' ? 'wait' : 'off';

  if (mode === 'on') {
    title.textContent = '已连上 ' + label;
    sub.textContent = '等待指令 · 关掉面板即停止授权';
  } else if (mode === 'busy') {
    title.textContent = '正在执行 ' + (state.activeCmd || '');
    sub.textContent = '结果会回传给 ' + label;
  } else if (mode === 'connecting') {
    title.textContent = '正在连接 ' + label + ' 桥…';
    sub.textContent = bridgeBase(p);
  } else if (mode === 'error') {
    title.textContent = '连不上 ' + label + ' 桥';
    sub.textContent = (err && err.message ? trunc(err.message, 44) + ' · ' : '') + '确认 ' + label + ' 已启动，端口 ' + p;
  } else {
    title.textContent = '未连接 ' + label;
    sub.textContent = '点下面的按钮开始接收指令';
  }
  renderFoot();
}

function updateToggle() {
  const label = hostLabel();
  const btn = $('btn-toggle');
  if (state.running) {
    btn.textContent = '暂停接收指令';
    btn.classList.remove('primary');
    btn.classList.add('stop');
    $('control-hint').textContent = '正在接收 ' + label + ' 指令。操作会显示在下方日志里。';
  } else {
    btn.textContent = '开始接收 ' + label + ' 指令';
    btn.classList.add('primary');
    btn.classList.remove('stop');
    $('control-hint').textContent = '保持本面板打开。关掉它就等于停止授权。';
  }
}

function renderFoot() {
  $('foot-port').textContent = '127.0.0.1:' + hostPort();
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

function renderProfileEditor() {
  if (!profileListEl) return;
  const rows = state.draftProfiles.map((p, idx) => {
    const canDelete = state.draftProfiles.length > 1;
    const labelIn = h('input', {
      type: 'text',
      class: 'profile-label',
      value: p.label,
      maxlength: 20,
      placeholder: '名称',
      onInput: (e) => { p.label = e.target.value; }
    });
    const portIn = h('input', {
      type: 'number',
      min: 1024,
      max: 65535,
      step: 1,
      value: p.port,
      onInput: (e) => { p.port = Number(e.target.value) || p.port; }
    });
    const delBtn = h('button', {
      type: 'button',
      class: 'profile-del',
      title: canDelete ? '删除' : '至少保留一个客户端',
      disabled: !canDelete,
      text: '×',
      onClick: () => {
        state.draftProfiles.splice(idx, 1);
        renderProfileEditor();
      }
    });
    return h('div', { class: 'profile-row' }, labelIn, portIn, delBtn);
  });
  profileListEl.replaceChildren(...rows);
}

function applySettingsToUI() {
  if (!state.settings) return;
  $('in-max').value = state.settings.maxSnapshotElements;
  $('in-auto').checked = state.settings.autoConnect !== false;
  renderFoot();
}

function openModal() {
  applySettingsToUI();
  state.draftProfiles = profiles().map((p) => ({ id: p.id, label: p.label, port: p.port }));
  renderProfileEditor();
  $('modal').hidden = false;
}

function closeModal() {
  $('modal').hidden = true;
}

function addDraftProfile() {
  const usedPorts = new Set(state.draftProfiles.map((p) => Number(p.port)));
  let nextPort = 47824;
  while (usedPorts.has(nextPort) && nextPort < 65535) nextPort++;
  const n = state.draftProfiles.length + 1;
  state.draftProfiles.push({
    id: 'custom-' + Date.now().toString(36) + '-' + n,
    label: '客户端' + n,
    port: nextPort
  });
  renderProfileEditor();
}

function saveModal() {
  const cleaned = state.draftProfiles
    .map((p, i) => ({
      id: String(p.id || ('custom-' + (i + 1))).trim(),
      label: String(p.label || '').trim() || ('客户端' + (i + 1)),
      port: Math.min(65535, Math.max(1024, Math.round(Number(p.port) || 47821)))
    }));
  const finalProfiles = cleaned.length ? cleaned : FALLBACK_PROFILES.map((p) => ({ ...p }));
  let nextActive = activeProfile().id;
  if (!finalProfiles.some((p) => p.id === nextActive)) {
    nextActive = finalProfiles[0].id;
  }
  const activeObj = finalProfiles.find((p) => p.id === nextActive) || finalProfiles[0];
  const patch = {
    profiles: finalProfiles,
    activeProfile: nextActive,
    bridgePort: activeObj.port,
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
$('btn-add-profile').addEventListener('click', addDraftProfile);
if (hostTriggerEl) hostTriggerEl.addEventListener('click', toggleHostMenu);

document.addEventListener('click', (e) => {
  if (!isHostMenuOpen()) return;
  if (hostSelectEl && !hostSelectEl.contains(e.target)) closeHostMenu();
});

$('modal').addEventListener('click', (e) => {
  if (e.target === $('modal')) closeModal();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (isHostMenuOpen()) closeHostMenu();
    else if (!$('modal').hidden) closeModal();
  }
});

$('btn-clear').addEventListener('click', () => {
  for (const row of Array.from(logEl.querySelectorAll('.log-row'))) row.remove();
  logEmptyEl.hidden = false;
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (!port) connectPort();
  probeAllProfiles();
  if (state.running && !state.connected) {
    // 从后台回来时立刻恢复轮询，而不是等 25 秒超时
    if (state.controller) state.controller.abort();
  }
});

window.addEventListener('pagehide', () => stopBridge({ silent: true }));

connectPort();
renderHostBar();
renderBrandAndEmpty();
setUi('off');
setTimeout(() => {
  if (!state.settings) {
    post({ type: 'hello' });
  }
}, 400);
