/**
 * 浏览器工具运行时：把 DSH 下发的指令翻译成 chrome.* 操作 / 内容脚本指令。
 * chromeApi 可注入，方便在 Node 里跑单测。
 */

import { sleep, truncate } from './util.js';

const RESTRICTED_SCHEME = /^(chrome|chrome-untrusted|edge|about|devtools|view-source|chrome-extension|moz-extension|opera):/i;
const RESTRICTED_HOST = /^(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/i;

/** 会产生不可逆外部影响的点击目标 */
export const RISKY_TARGET = new RegExp(
  [
    '支付', '付款', '下单', '购买', '立即购买', '结算', '提交订单', '确认支付', '确认购买',
    '删除', '移除', '注销', '清空', '发送', '发布', '转账', '提现', '退订', '取消订阅', '解绑',
    '同意并', '签署', '确认提交', '清空购物车',
    'pay now', 'checkout', 'place order', 'purchase', 'confirm payment',
    '\\bdelete\\b', '\\bremove\\b', '\\bsend\\b', '\\bpublish\\b', '\\bunsubscribe\\b'
  ].join('|'),
  'i'
);

export function restrictedReason(url) {
  const u = String(url || '');
  if (!u) return '标签页没有可访问的地址';
  if (RESTRICTED_SCHEME.test(u)) return '这是浏览器的内置页面（' + u.split(':')[0] + '://），扩展无法读取或操作，请切换到普通网页';
  const hostPath = u.replace(/^https?:\/\//i, '');
  if (RESTRICTED_HOST.test(hostPath)) return 'Chrome 应用商店页面禁止扩展注入脚本，请换一个网页';
  if (/\.pdf(\?|#|$)/i.test(u)) return '这是 PDF 文件，浏览器内置阅读器无法直接操作，请打开对应的网页版';
  return '';
}

export function resolveUrl(raw, currentUrl) {
  let u = String(raw == null ? '' : raw).trim();
  if (!u) throw new Error('url 不能为空');
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) {
    // 已经是绝对地址
  } else if (u.startsWith('//')) {
    u = 'https:' + u;
  } else if (/^[\/?#]/.test(u)) {
    try {
      u = new URL(u, currentUrl || 'https://example.com').href;
    } catch (_) {
      throw new Error('无法解析相对地址：' + raw);
    }
  } else {
    u = 'https://' + u;
  }
  let parsed;
  try {
    parsed = new URL(u);
  } catch (_) {
    throw new Error('无效网址：' + raw);
  }
  if (!/^https?:$/.test(parsed.protocol)) {
    throw new Error('只支持 http / https 网址，收到：' + parsed.protocol);
  }
  return parsed.href;
}

export function createBrowserRuntime({ chromeApi, tabId, settings = {} } = {}) {
  const api = chromeApi || (typeof chrome !== 'undefined' ? chrome : null);
  if (!api) throw new Error('createBrowserRuntime 需要 chrome API');
  const state = { tabId: tabId || null };
  let restrictWarned = false;

  async function currentTab() {
    if (!state.tabId) {
      const [tab] = await api.tabs.query({ active: true, lastFocusedWindow: true });
      if (!tab) throw new Error('找不到可操作的标签页，请先打开一个网页');
      state.tabId = tab.id;
    }
    let tab;
    try {
      tab = await api.tabs.get(state.tabId);
    } catch (_) {
      throw new Error('标签页已关闭');
    }
    if (!tab) throw new Error('标签页已关闭');
    const reason = restrictedReason(tab.url);
    if (reason) throw new Error(reason);
    return tab;
  }

  async function rawSend(tid, payload) {
    return api.tabs.sendMessage(tid, { __navi: true, ...payload });
  }

  async function send(payload) {
    const tab = await currentTab();
    if (!restrictWarned && /^http:/i.test(tab.url || '')) restrictWarned = true;
    try {
      return await rawSend(tab.id, payload);
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (!/Receiving end does not exist|Could not establish connection|message port closed/i.test(msg)) throw e;
      // 扩展刚安装 / 页面在安装前就打开了 —— 主动注入一次
      try {
        await api.scripting.executeScript({ target: { tabId: tab.id }, files: ['content/agent-content.js'] });
      } catch (injectErr) {
        throw new Error('无法在这个页面注入脚本：' + String((injectErr && injectErr.message) || injectErr));
      }
      await sleep(150);
      return rawSend(tab.id, payload);
    }
  }

  async function act(name, args) {
    const res = await send({ cmd: 'act', name, args: args || {} });
    if (!res) return { ok: false, content: '页面没有返回结果' };
    if (!res.ok) return { ok: false, content: '操作失败：' + (res.error || '未知错误') };
    const d = res.data || {};
    if (d.ok === false) return { ok: false, content: '操作失败：' + (d.error || '未知错误') };
    return { ok: true, content: String(d.content == null ? '' : d.content), raw: d };
  }

  async function snapshot(opts = {}) {
    const res = await send({ cmd: 'snapshot', opts });
    if (!res || !res.ok) throw new Error((res && res.error) || '读取页面失败');
    return res.data;
  }

  async function waitForLoad(tid, timeoutMs = 25000) {
    const start = Date.now();
    let sawLoading = false;
    for (;;) {
      if (Date.now() - start > timeoutMs) return false;
      let tab = null;
      try {
        tab = await api.tabs.get(tid);
      } catch (_) {
        return false;
      }
      if (!tab) return false;
      if (tab.status === 'loading') sawLoading = true;
      if (tab.status === 'complete' && (sawLoading || Date.now() - start > 700)) return true;
      await sleep(120);
    }
  }

  async function afterNavigate(tid, note) {
    await waitForLoad(tid);
    await sleep(Math.min(1500, 200 + (settings.settleMs || 0)));
    let title = '';
    try {
      const [t] = await api.tabs.query({ active: true, currentWindow: true });
      title = (t && t.title) || '';
    } catch (_) { /* noop */ }
    return { ok: true, content: (note || '页面已更新') + (title ? '，当前标题：' + truncate(title, 80) : '') };
  }

  async function doNavigate(args) {
    const tab = await currentTab();
    const target = resolveUrl(args.url, tab.url);
    await api.tabs.update(tab.id, { url: target });
    return afterNavigate(tab.id, '已跳转到 ' + truncate(target, 120));
  }

  async function doHistory(args) {
    const tab = await currentTab();
    const action = String(args.action || 'back');
    if (action === 'reload') {
      await api.tabs.reload(tab.id);
      return afterNavigate(tab.id, '已刷新页面');
    }
    try {
      if (action === 'back') {
        if (typeof api.tabs.goBack === 'function') await api.tabs.goBack(tab.id);
        else await api.scripting.executeScript({ target: { tabId: tab.id }, func: () => history.back() });
      } else {
        if (typeof api.tabs.goForward === 'function') await api.tabs.goForward(tab.id);
        else await api.scripting.executeScript({ target: { tabId: tab.id }, func: () => history.forward() });
      }
    } catch (e) {
      throw new Error(action === 'back' ? '没有可后退的历史记录' : '没有可前进的历史记录');
    }
    return afterNavigate(tab.id, action === 'back' ? '已后退' : '已前进');
  }

  function fmtTab(t, currentId) {
    const mark = t.id === currentId ? '▶ ' : '  ';
    return mark + '[tab ' + t.id + '] ' + truncate(t.title || '(无标题)', 70) + ' — ' + truncate(t.url || '', 100);
  }

  async function doTab(args) {
    const action = String(args.action || 'list');
    const tab = await currentTab().catch(() => null);
    const currentId = tab ? tab.id : state.tabId;

    if (action === 'list') {
      const tabs = await api.tabs.query({});
      const list = tabs.filter((t) => !restrictedReason(t.url)).slice(0, 30);
      const text = list.length ? list.map((t) => fmtTab(t, currentId)).join('\n') : '(没有可操作的标签页)';
      return { ok: true, content: text };
    }

    if (action === 'open') {
      const url = args.url ? resolveUrl(args.url, tab && tab.url) : 'https://www.bing.com';
      const created = await api.tabs.create({ url, active: true });
      state.tabId = created.id;
      await waitForLoad(created.id);
      await sleep(200);
      return { ok: true, content: '已打开新标签页 [tab ' + created.id + '] ' + url + '，后续操作都在这个标签页上' };
    }

    if (action === 'switch') {
      let targetId = Number(args.tabId);
      if (!targetId) {
        if (!args.url) throw new Error('switch 需要 tabId（可先用 action=list 查看）');
        const tabs = await api.tabs.query({});
        const hit = tabs.find((t) => (t.url || '').includes(String(args.url)) || (t.title || '').includes(String(args.url)));
        if (!hit) throw new Error('没有找到匹配 "' + args.url + '" 的标签页');
        targetId = hit.id;
      }
      const target = await api.tabs.get(targetId).catch(() => null);
      if (!target) throw new Error('标签页 ' + targetId + ' 不存在');
      const reason = restrictedReason(target.url);
      if (reason) throw new Error(reason);
      await api.tabs.update(targetId, { active: true });
      try {
        await api.windows.update(target.windowId, { focused: true });
      } catch (_) { /* noop */ }
      state.tabId = targetId;
      await sleep(150);
      return { ok: true, content: '已切换到 [tab ' + targetId + '] ' + truncate(target.title || target.url || '', 80) };
    }

    if (action === 'close') {
      let targetId = Number(args.tabId);
      if (!targetId) targetId = currentId;
      if (!targetId) throw new Error('没有可关闭的标签页');
      if (targetId === currentId) {
        const all = await api.tabs.query({});
        if (all.length <= 1) throw new Error('这是最后一个标签页，不能关闭');
      }
      await api.tabs.remove(targetId);
      const [next] = await api.tabs.query({ active: true, lastFocusedWindow: true });
      state.tabId = next ? next.id : null;
      return {
        ok: true,
        content: '已关闭标签页 ' + targetId + (next ? '，当前标签页是 [tab ' + next.id + '] ' + truncate(next.title || '', 60) : '')
      };
    }

    throw new Error('不支持的 tab action: ' + action);
  }

  async function doClick(args) {
    if (!args.ref) throw new Error('click 需要 ref 参数');
    const desc = await act('describe', { ref: args.ref }).catch(() => null);
    const target = desc && desc.ok ? desc.content : '';
    // 拿不到目标描述时按"危险"处理（fail-closed）
    const risky = !target || RISKY_TARGET.test(target);
    if (risky && args.allowRisky !== true) {
      const what = target
        ? '「' + target + '」'
        : 'ref ' + args.ref + '（读不到元素描述，页面可能正在变化）';
      return {
        ok: false,
        needConfirm: true,
        content:
          '需要用户确认：即将点击' + what + '，这类操作可能不可逆。' +
          '请先在对话里告诉用户将要发生什么并取得明确同意；用户同意后，用 allowRisky:true 重新调用本工具。' +
          '如果用户不同意，就停下来不要换别的方式重试。'
      };
    }
    return act('click', { ref: args.ref });
  }

  async function statusText() {
    const tab = await currentTab();
    const lines = ['标签页 [tab ' + tab.id + '] ' + (tab.title || '(无标题)')];
    lines.push('URL: ' + tab.url);
    try {
      const pong = await send({ cmd: 'ping' });
      lines.push(pong && pong.pong ? '内容脚本已注入，可以操作页面' : '内容脚本没有响应');
    } catch (e) {
      lines.push('内容脚本不可用：' + String((e && e.message) || e));
    }
    return lines.join('\n');
  }

  async function execute(name, args = {}) {
    try {
      return await executeInner(name, args);
    } catch (e) {
      return { ok: false, content: String((e && e.message) || e) };
    }
  }

  async function executeInner(name, args = {}) {
    switch (name) {
      case 'status':
        return { ok: true, content: await statusText() };
      case 'observe': {
        const snap = await snapshot({
          mode: args.mode === 'full' ? 'full' : 'interactive',
          includeText: args.includeText === true,
          maxElements: settings.maxSnapshotElements || 120
        });
        return { ok: true, content: snap.text_rendered, meta: { url: snap.url, title: snap.title } };
      }
      case 'click':
        return doClick(args);
      case 'type':
      case 'select':
      case 'press_key':
      case 'hover':
      case 'scroll':
      case 'extract':
      case 'find':
      case 'wait':
      case 'media':
        return act(name, args);
      case 'navigate': {
        const action = String(args.action || 'goto');
        if (action === 'goto') return doNavigate(args);
        if (action === 'back' || action === 'forward' || action === 'reload') return doHistory({ action });
        return { ok: false, content: '不支持的 navigate action: ' + action };
      }
      case 'tab':
        return doTab(args);
      default:
        return { ok: false, content: '未知指令：' + name };
    }
  }

  return {
    execute,
    snapshot,
    statusText,
    get tabId() { return state.tabId; },
    setTabId(id) { state.tabId = id ? Number(id) : null; },
    currentTab
  };
}
