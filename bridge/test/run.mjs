/**
 * 桥的端到端测试：真实 stdin/stdout 走 MCP 协议，真实 HTTP 走扩展侧。
 * 运行：node test/run.mjs
 */

import { PassThrough } from 'node:stream';
import { start } from '../server/main.mjs';
import { toCommand, TOOLS } from '../server/tools.mjs';

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (e) {
    results.push({ name, ok: false, error: e });
  }
}
function ok(v, m) { if (!v) throw new Error(m || '断言失败'); }
function eq(a, b, m) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || '不相等') + `\n  实际: ${JSON.stringify(a)}\n  期望: ${JSON.stringify(b)}`);
}
function includes(s, n, m) {
  if (!String(s).includes(n)) throw new Error((m || '缺少内容') + `\n  期望包含: ${n}\n  实际: ${String(s).slice(0, 400)}`);
}

/** 把 MCP stdout 变成可 await 的消息流 */
function reader(stream) {
  let buf = '';
  const queue = [];
  let notify = null;
  stream.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      queue.push(JSON.parse(line));
    }
    if (notify) { const n = notify; notify = null; n(); }
  });
  return function next(timeout = 4000) {
    return new Promise((resolve, reject) => {
      const check = () => {
        if (queue.length) { clearTimeout(timer); resolve(queue.shift()); return true; }
        return false;
      };
      const timer = setTimeout(() => reject(new Error('等待 MCP 消息超时，队列：' + JSON.stringify(queue))), timeout);
      if (check()) return;
      notify = () => { if (check()) return; notify = check; };
    });
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ 纯函数

await test('工具定义完整（名字唯一、schema 合法）', () => {
  const names = TOOLS.map((t) => t.name);
  eq(new Set(names).size, names.length, '工具重名');
  ok(names.length >= 10, '工具太少：' + names.length);
  for (const t of TOOLS) {
    eq(t.inputSchema.type, 'object', t.name + ' 的 inputSchema 必须是 object');
    ok(t.description && t.description.length > 10, t.name + ' 缺描述');
    for (const [key, prop] of Object.entries(t.inputSchema.properties || {})) {
      ok(prop.type || prop.enum, t.name + '.' + key + ' 缺 type');
    }
  }
});

await test('toCommand 会做参数校验', () => {
  eq(toCommand('browser_click', { ref: 'e3' }), { cmd: 'click', args: { ref: 'e3', allowRisky: false } });
  eq(toCommand('browser_click', { ref: 'e3', allowRisky: true }).args.allowRisky, true);
  eq(toCommand('browser_navigate', { action: 'reload' }).cmd, 'navigate');
  let threw = '';
  try { toCommand('browser_click', {}); } catch (e) { threw = e.message; }
  includes(threw, 'ref');
  threw = '';
  try { toCommand('browser_navigate', { action: 'goto' }); } catch (e) { threw = e.message; }
  includes(threw, 'url');
});

// ------------------------------------------------------------------ 端到端

const input = new PassThrough();
const output = new PassThrough();
const next = reader(output);
const app = await start({ port: 0, stdin: input, stdout: output, log: () => {} });
const base = 'http://127.0.0.1:' + app.port;
const rpc = (obj) => input.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');

const post = (path, body) =>
  fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
const get = (path) => fetch(base + path).then((r) => r.json());

await test('MCP initialize 握手', async () => {
  rpc({ id: 1, method: 'initialize', params: { protocolVersion: '2026-07-28', capabilities: {}, clientInfo: { name: 'test-client', version: '0.1' } } });
  const msg = await next();
  eq(msg.id, 1);
  ok(msg.result.protocolVersion, '没有返回协议版本');
  eq(msg.result.capabilities.tools !== undefined, true);
  includes(msg.result.instructions, 'browser_observe');
  rpc({ method: 'notifications/initialized' });
});

await test('tools/list 返回全部工具', async () => {
  rpc({ id: 2, method: 'tools/list' });
  const msg = await next();
  eq(msg.id, 2);
  const names = msg.result.tools.map((t) => t.name);
  ok(names.includes('browser_observe'), '缺 browser_observe');
  ok(names.includes('browser_click'), '缺 browser_click');
  eq(names.length, TOOLS.length);
});

await test('未连接时 tools/call 会明确报错', async () => {
  rpc({ id: 3, method: 'tools/call', params: { name: 'browser_observe', arguments: {} } });
  const msg = await next();
  eq(msg.id, 3);
  eq(msg.result.isError, true, '应该是错误结果');
  includes(msg.result.content[0].text, '未连接');
});

await test('browser_status 在未连接时给出可操作指引', async () => {
  rpc({ id: 4, method: 'tools/call', params: { name: 'browser_status', arguments: {} } });
  const msg = await next();
  includes(msg.result.content[0].text, 'Navi 侧边栏');
});

await test('扩展接入后，命令能送达并拿回结果', async () => {
  const hello = await post('/navi/hello', { client: 'navi-extension', version: '2.0.0', tab: { id: 7, url: 'https://example.com/', title: '示例' } });
  eq(hello.ok, true);
  ok(hello.seq >= 0, 'hello 应返回 seq');

  const poll = get('/navi/poll?since=' + hello.seq + '&timeout=5000');
  rpc({ id: 5, method: 'tools/call', params: { name: 'browser_observe', arguments: { mode: 'interactive' } } });
  const batch = await poll;
  eq(batch.calls.length, 1, '应收到一条命令');
  eq(batch.calls[0].cmd, 'observe');
  eq(batch.calls[0].args.mode, 'interactive');

  await post('/navi/reply', { id: batch.calls[0].id, ok: true, content: 'URL: https://example.com/\n[e1] button "搜索"' });
  const msg = await next();
  eq(msg.id, 5);
  eq(msg.result.isError, false);
  includes(msg.result.content[0].text, '[e1] button "搜索"');
});

await test('扩展报错时 MCP 结果标记 isError', async () => {
  const health = await get('/navi/health');
  const poll = get('/navi/poll?since=' + health.seq + '&timeout=5000');
  rpc({ id: 6, method: 'tools/call', params: { name: 'browser_click', arguments: { ref: 'e9' } } });
  const batch = await poll;
  eq(batch.calls[0].cmd, 'click');
  eq(batch.calls[0].args.allowRisky, false);
  await post('/navi/reply', { id: batch.calls[0].id, ok: false, error: 'ref e9 不存在或已失效' });
  const msg = await next();
  eq(msg.result.isError, true);
  includes(msg.result.content[0].text, 'ref e9');
});

await test('危险点击的 allowRisky 会传给扩展', async () => {
  const health = await get('/navi/health');
  const poll = get('/navi/poll?since=' + health.seq + '&timeout=5000');
  rpc({ id: 7, method: 'tools/call', params: { name: 'browser_click', arguments: { ref: 'e2', allowRisky: true } } });
  const batch = await poll;
  eq(batch.calls[0].args.allowRisky, true);
  await post('/navi/reply', { id: batch.calls[0].id, ok: true, content: '已点击' });
  await next();
});

await test('browser_status 会真的去问浏览器', async () => {
  const health = await get('/navi/health');
  const poll = get('/navi/poll?since=' + health.seq + '&timeout=5000');
  rpc({ id: 8, method: 'tools/call', params: { name: 'browser_status', arguments: {} } });
  const batch = await poll;
  eq(batch.calls[0].cmd, 'status');
  await post('/navi/reply', { id: batch.calls[0].id, ok: true, content: '当前标签页：示例 — https://example.com/' });
  const msg = await next();
  includes(msg.result.content[0].text, 'https://example.com/');
});

await test('多条命令并行时一起投递', async () => {
  const health = await get('/navi/health');
  const poll = get('/navi/poll?since=' + health.seq + '&timeout=5000');
  rpc({ id: 9, method: 'tools/call', params: { name: 'browser_find', arguments: { text: '甲' } } });
  rpc({ id: 10, method: 'tools/call', params: { name: 'browser_find', arguments: { text: '乙' } } });
  const batch = await poll;
  eq(batch.calls.length, 2, '两条命令应一次取走');
  for (const c of batch.calls) await post('/navi/reply', { id: c.id, ok: true, content: 'ok ' + c.args.text });
  const a = await next();
  const b = await next();
  eq([a.id, b.id].sort((x, y) => x - y), [9, 10]);
});

await test('同一个 since 重连能重新拿到未确认的命令', async () => {
  const health = await get('/navi/health');
  const since = health.seq;
  const poll1 = get('/navi/poll?since=' + since + '&timeout=3000');
  rpc({ id: 11, method: 'tools/call', params: { name: 'browser_find', arguments: { text: '重投递' } } });
  const batch1 = await poll1;
  eq(batch1.calls.length, 1);
  // 不回复，直接用同一个 since 再来一次
  const batch2 = await get('/navi/poll?since=' + since + '&timeout=1000');
  eq(batch2.calls.length, 1, '未回复的命令应该还能取到');
  eq(batch2.calls[0].id, batch1.calls[0].id);
  await post('/navi/reply', { id: batch2.calls[0].id, ok: true, content: 'ok' });
  const msg = await next();
  eq(msg.id, 11);
});

await test('未知方法返回 -32601', async () => {
  rpc({ id: 12, method: 'no/such/method' });
  const msg = await next();
  eq(msg.error.code, -32601);
});

await test('只放行 chrome-extension 来源的 CORS 预检', async () => {
  const good = await fetch(base + '/navi/poll', {
    method: 'OPTIONS',
    headers: { origin: 'chrome-extension://abcdefghijklmnop' }
  });
  eq(good.status, 204);
  eq(good.headers.get('access-control-allow-origin'), 'chrome-extension://abcdefghijklmnop');

  const bad = await fetch(base + '/navi/health', { headers: { origin: 'https://evil.example' } });
  eq(bad.status, 200, '普通 GET 仍然要能读到健康信息');
  eq(bad.headers.get('access-control-allow-origin'), null, '不该给网站放行');
});

await test('调用超时会给出可读错误', async () => {
  const app2 = await start({ port: 0, stdin: new PassThrough(), stdout: new PassThrough(), log: () => {}, callTimeoutMs: 1500 });
  const b2 = 'http://127.0.0.1:' + app2.port;
  await fetch(b2 + '/navi/hello', { method: 'POST', body: '{}' });
  const poll = fetch(b2 + '/navi/poll?since=0&timeout=5000').then((r) => r.json());
  const pending = app2.bridge.call({ cmd: 'observe', args: {} });
  await poll; // 假装扩展取走了命令但不回复
  let err = '';
  try { await pending; } catch (e) { err = e.message; }
  includes(err, '没有在');
  await app2.close();
});

await app.close();

// ------------------------------------------------------------------ 汇总

let failed = 0;
for (const r of results) {
  if (r.ok) console.log('  ✓ ' + r.name);
  else {
    failed++;
    console.log('  ✗ ' + r.name);
    console.log('    ' + String((r.error && r.error.message) || r.error).replace(/\n/g, '\n    '));
  }
}
console.log('');
console.log(failed ? '✗ ' + failed + ' 个失败 / 共 ' + results.length : '✓ 全部通过 / 共 ' + results.length);
process.exit(failed ? 1 : 0);
