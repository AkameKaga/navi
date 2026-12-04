/**
 * Service worker：侧边栏与页面之间的执行层。
 *
 * 真正的决策在 DSH 那边（MCP 工具）。这里只做三件事：
 *   1. 把侧边栏转来的命令交给浏览器运行时执行
 *   2. 汇总当前标签页信息给 UI
 *   3. 保存设置
 */

import { createBrowserRuntime, restrictedReason } from './tools.js';
import { getSettings, saveSettings, publicSettings } from './settings.js';

const ports = new Set();
let runtime = null;
let runtimeKey = '';
let lastTabId = null;

// ---------------------------------------------------------------- 基础设施

function broadcast(msg) {
  for (const port of Array.from(ports)) {
    try {
      port.postMessage(msg);
    } catch (_) {
      ports.delete(port);
    }
  }
}

function reply(port, msg) {
  try {
    port.postMessage(msg);
  } catch (_) { /* 端口已断开 */ }
}

async function activeTabInfo() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab) return null;
    return {
      id: tab.id,
      title: tab.title || '',
      url: tab.url || '',
      favIconUrl: tab.favIconUrl || '',
      windowId: tab.windowId,
      blocked: restrictedReason(tab.url || '')
    };
  } catch (_) {
    return null;
  }
}

async function getRuntime() {
  const settings = await getSettings();
  const key = JSON.stringify(settings);
  if (!runtime || key !== runtimeKey) {
    runtime = createBrowserRuntime({ chromeApi: chrome, settings, tabId: lastTabId });
    runtimeKey = key;
  }
  return runtime;
}

// ---------------------------------------------------------------- 执行命令

async function handleExec(port, msg) {
  const started = Date.now();
  const cmd = String(msg.cmd || '');
  let out;
  try {
    const rt = await getRuntime();
    out = await rt.execute(cmd, msg.args || {});
    if (rt.tabId) lastTabId = rt.tabId;
  } catch (e) {
    out = { ok: false, content: String((e && e.message) || e) };
  }
  const payload = {
    type: 'exec:done',
    id: msg.id,
    ok: out && out.ok !== false,
    content: String((out && out.content) || ''),
    needConfirm: !!(out && out.needConfirm),
    durationMs: Date.now() - started
  };
  reply(port, payload);
  if (/^(navigate|tab)$/.test(cmd)) {
    broadcast({ type: 'tab:changed', tab: await activeTabInfo() });
  }
}

// ---------------------------------------------------------------- 面板消息

async function handlePanelMessage(msg, port) {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'hello' || msg.type === 'state:request') {
    reply(port, {
      type: 'state',
      settings: publicSettings(await getSettings()),
      tab: await activeTabInfo(),
      version: chrome.runtime.getManifest().version
    });
    return;
  }

  if (msg.type === 'ping') {
    reply(port, { type: 'pong', t: Date.now() });
    return;
  }

  if (msg.type === 'exec') {
    await handleExec(port, msg);
    return;
  }

  if (msg.type === 'tab:info') {
    reply(port, { type: 'tab:info', tab: await activeTabInfo() });
    return;
  }

  if (msg.type === 'settings:save') {
    const saved = await saveSettings(msg.patch || {});
    const settings = publicSettings(saved);
    runtime = null; // 让新设置生效
    broadcast({ type: 'settings', settings });
    return;
  }

  if (msg.type === 'settings:get') {
    reply(port, { type: 'settings', settings: publicSettings(await getSettings()) });
    return;
  }
}

// ---------------------------------------------------------------- 接线

chrome.runtime.onInstalled.addListener(async () => {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (_) { /* 旧版本不支持 */ }
});

chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'navi') return;
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
  port.onMessage.addListener((msg) => {
    handlePanelMessage(msg, port).catch((e) => {
      console.error('[navi] 消息处理失败', e);
      reply(port, { type: 'error', message: String((e && e.message) || e) });
    });
  });
});

chrome.tabs.onActivated.addListener(async () => {
  // 用户切换了标签页：后续指令跟随新的当前页，而不是停在旧标签上
  lastTabId = null;
  runtime = null;
  if (!ports.size) return;
  broadcast({ type: 'tab:changed', tab: await activeTabInfo() });
});

chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (!ports.size) return;
  if (info.status !== 'complete' || !tab.active) return;
  broadcast({
    type: 'tab:changed',
    tab: {
      id: tab.id,
      title: tab.title || '',
      url: tab.url || '',
      favIconUrl: tab.favIconUrl || '',
      blocked: restrictedReason(tab.url || '')
    }
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === lastTabId) lastTabId = null;
});

console.log('[navi] service worker ready');
