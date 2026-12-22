/**
 * 本地桥：MCP 进程与浏览器扩展之间的长轮询通道。
 *
 *   扩展 → GET  /navi/poll?since=N   挂起等待新命令（25s 超时）
 *   扩展 → POST /navi/reply          回传执行结果
 *   扩展 → POST /navi/hello          报告自身与当前标签页
 *   任意 → GET  /navi/health         健康检查（也用于面板初始化 since）
 *
 * 只监听 127.0.0.1；不返回通配 CORS 头，只放行 chrome-extension:// 页面。
 */

import http from 'node:http';

const VERSION = '2.1.1';
const DEFAULT_PORT = 47821;
const CALL_TTL_MS = 60000;
const CONNECTED_WINDOW_MS = 5000;

function send(res, status, body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  });
  res.end(text);
}

function applyCors(req, res) {
  const origin = String(req.headers.origin || '');
  if (origin.startsWith('chrome-extension://') || origin.startsWith('extension://')) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'content-type');
    res.setHeader('Access-Control-Max-Age', '600');
    res.setHeader('Vary', 'Origin');
    return true;
  }
  return false;
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('请求体不是合法 JSON：' + e.message));
      }
    });
    req.on('error', reject);
  });
}

/**
 * @param {object} opts
 * @param {number} [opts.port] 0 = 随机端口（测试用）
 * @param {string} [opts.host]
 * @param {(line:string)=>void} [opts.log]
 * @param {number} [opts.callTimeoutMs]
 * @param {number} [opts.listenRetryMs] 端口被占用时的重试窗口（MCP 探测进程会短暂占用）
 */
export async function createBridge(opts = {}) {
  const host = opts.host || '127.0.0.1';
  const port = opts.port == null ? DEFAULT_PORT : opts.port;
  const hostName = opts.hostName ? String(opts.hostName).trim() : '';
  const log = opts.log || (() => {});
  const callTimeoutMs = opts.callTimeoutMs || 45000;
  const listenRetryMs = opts.listenRetryMs == null ? 20000 : opts.listenRetryMs;

  const state = {
    calls: new Map(),
    nextSeq: 1,
    waiters: new Set(),
    openPolls: 0,
    lastPollAt: 0,
    byeAt: 0,
    lastHello: null,
    client: null,
    tab: null
  };

  const isConnected = () =>
    state.openPolls > 0 ||
    (Date.now() - state.lastPollAt < CONNECTED_WINDOW_MS && state.byeAt < state.lastPollAt);

  function pruneCalls() {
    const cutoff = Date.now() - CALL_TTL_MS;
    for (const [id, call] of state.calls) {
      if (call.createdAt < cutoff) state.calls.delete(id);
    }
  }

  function deliverable(since) {
    const cutoff = Date.now() - CALL_TTL_MS;
    return [...state.calls.values()]
      .filter((c) => c.seq > since && c.createdAt > cutoff)
      .sort((a, b) => a.seq - b.seq)
      .map((c) => ({ id: c.id, seq: c.seq, cmd: c.cmd, args: c.args }));
  }

  function flushWaiters() {
    for (const waiter of [...state.waiters]) {
      const batch = deliverable(waiter.since);
      if (!batch.length) continue;
      clearTimeout(waiter.timer);
      state.waiters.delete(waiter);
      state.openPolls = Math.max(0, state.openPolls - 1);
      waiter.resolve(batch);
    }
  }

  function settle(id, ok, content, error) {
    const call = state.calls.get(String(id));
    if (!call) return false;
    state.calls.delete(String(id));
    clearTimeout(call.timer);
    call.resolve(ok ? { ok: true, content } : { ok: false, error: error || content || '执行失败' });
    return true;
  }

  /**
   * 发送一条命令给浏览器并等待结果。
   * @returns {Promise<{ok:boolean, content?:string, error?:string}>}
   */
  function call({ cmd, args = {}, timeoutMs }) {
    if (!isConnected()) {
      return Promise.reject(
        new Error('浏览器扩展未连接：请在 Edge/Chrome 里打开 Navi 侧边栏，切换到对应客户端并确认顶部显示"已连上"')
      );
    }
    pruneCalls();
    const seq = state.nextSeq++;
    const id = 'c' + seq;
    const budget = Math.min(120000, Math.max(2000, timeoutMs || callTimeoutMs));

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        state.calls.delete(id);
        reject(new Error('浏览器没有在 ' + Math.round(budget / 1000) + ' 秒内返回结果（页面可能卡住或标签页已关闭）'));
      }, budget);
      timer.unref?.();
      state.calls.set(id, { id, seq, cmd, args, createdAt: Date.now(), resolve, timer });
      flushWaiters();
    });
  }

  function handle(req, res) {
    const corsOk = applyCors(req, res);
    if (req.method === 'OPTIONS') {
      res.writeHead(corsOk ? 204 : 403);
      res.end();
      return;
    }
    const url = new URL(req.url, 'http://' + host);
    const path = url.pathname;

    if (req.method === 'GET' && path === '/navi/health') {
      send(res, 200, {
        ok: true,
        name: 'navi-bridge',
        version: VERSION,
        hostName: hostName || undefined,
        seq: state.nextSeq - 1,
        connected: isConnected(),
        openPolls: state.openPolls,
        lastPollAgeMs: state.lastPollAt ? Date.now() - state.lastPollAt : null,
        client: state.client,
        tab: state.tab,
        pending: state.calls.size
      });
      return;
    }

    if (req.method === 'POST' && path === '/navi/hello') {
      readBody(req).then((body) => {
        state.client = { name: String(body.client || 'unknown'), version: String(body.version || ''), at: Date.now() };
        if (body.tab && typeof body.tab === 'object') state.tab = body.tab;
        state.lastPollAt = Date.now();
        state.byeAt = 0;
        log('扩展已接入：' + state.client.name + ' v' + state.client.version + ' · 当前页 ' + (state.tab && state.tab.url ? state.tab.url : '(未知)'));
        send(res, 200, { ok: true, seq: state.nextSeq - 1, version: VERSION });
      }).catch((e) => send(res, 400, { ok: false, error: e.message }));
      return;
    }

    // 面板主动断开（暂停 / 关闭）时立刻标记离线，不用等超时窗口
    if (req.method === 'POST' && path === '/navi/bye') {
      state.byeAt = Date.now();
      state.openPolls = 0;
      send(res, 200, { ok: true });
      log('扩展已主动断开');
      return;
    }

    if (req.method === 'GET' && path === '/navi/poll') {
      const since = Number(url.searchParams.get('since') || 0);
      const timeout = Math.min(30000, Math.max(1000, Number(url.searchParams.get('timeout') || 25000)));
      state.lastPollAt = Date.now();

      const batch = deliverable(since);
      if (batch.length) {
        send(res, 200, { ok: true, calls: batch, seq: state.nextSeq - 1 });
        return;
      }
      const waiter = { since, resolve: null, timer: null };
      waiter.resolve = (calls) => send(res, 200, { ok: true, calls, seq: state.nextSeq - 1 });
      waiter.timer = setTimeout(() => {
        state.waiters.delete(waiter);
        state.openPolls = Math.max(0, state.openPolls - 1);
        send(res, 200, { ok: true, calls: [], seq: state.nextSeq - 1 });
      }, timeout);
      waiter.timer.unref?.();
      state.waiters.add(waiter);
      state.openPolls++;
      res.on('close', () => {
        if (!state.waiters.delete(waiter)) return;
        clearTimeout(waiter.timer);
        state.openPolls = Math.max(0, state.openPolls - 1);
      });
      return;
    }

    if (req.method === 'POST' && path === '/navi/reply') {
      readBody(req).then((body) => {
        state.lastPollAt = Date.now();
        const found = settle(body.id, body.ok !== false, body.content, body.error);
        send(res, 200, { ok: true, accepted: found });
      }).catch((e) => send(res, 400, { ok: false, error: e.message }));
      return;
    }

    send(res, 404, { ok: false, error: 'not found' });
  }

  const server = http.createServer((req, res) => {
    try {
      handle(req, res);
    } catch (e) {
      send(res, 500, { ok: false, error: String((e && e.message) || e) });
    }
  });

  await new Promise((resolve, reject) => {
    const deadline = Date.now() + listenRetryMs;
    let attempt = 0;
    const tryListen = () => {
      attempt++;
      server.once('error', (err) => {
        if (err && err.code === 'EADDRINUSE' && Date.now() < deadline) {
          if (attempt === 1) log('端口 ' + port + ' 被占用（可能是 MCP 探测进程），等待重试…');
          setTimeout(tryListen, 500);
          return;
        }
        reject(err);
      });
      server.listen(port, host, () => {
        server.removeAllListeners('error');
        server.on('error', (e) => log('HTTP 服务错误：' + (e && e.message)));
        resolve();
      });
    };
    tryListen();
  });

  const actualPort = server.address().port;
  log('桥已就绪 http://' + host + ':' + actualPort + ' （扩展连这个地址）');

  return {
    port: actualPort,
    host,
    call,
    isConnected,
    health() {
      return {
        connected: isConnected(),
        seq: state.nextSeq - 1,
        tab: state.tab,
        client: state.client,
        pending: state.calls.size
      };
    },
    /** 关掉所有挂起的轮询，让进程能干净退出 */
    close() {
      for (const waiter of state.waiters) {
        clearTimeout(waiter.timer);
        try { waiter.resolve([]); } catch (_) { /* noop */ }
      }
      state.waiters.clear();
      for (const call of state.calls.values()) {
        clearTimeout(call.timer);
        call.resolve({ ok: false, error: '桥已关闭' });
      }
      state.calls.clear();
      return new Promise((resolve) => server.close(() => resolve()));
    }
  };
}
