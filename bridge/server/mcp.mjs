/**
 * 极简 MCP 服务端（stdio / newline-delimited JSON-RPC 2.0）。
 *
 * 只实现浏览器桥需要的那部分：initialize、ping、tools/list、tools/call，
 * 以及 resources/list 的空应答。stdout 只写协议消息，日志一律走 stderr。
 */

import readline from 'node:readline';
import { TOOLS, toCommand } from './tools.mjs';

const PROTOCOL_VERSION = '2025-06-18';
const SERVER_INFO = { name: 'navi-browser-bridge', version: '2.0.0' };

const INSTRUCTIONS = `本服务器把用户的 Chrome / Edge 浏览器接到你面前：你可以读取真实页面并操作它。
- 动手前先 browser_observe，用返回的 ref 操作；页面变化后旧 ref 会失效，报错就重新 observe。
- 你看到的是页面结构快照，不是截图。看不全时用 browser_read 读正文/表格/链接，或 browser_scroll 加载懒加载内容。
- 点击支付、下单、删除、发送、提交这类按钮属于不可逆操作：先向用户复述将要发生什么，得到明确同意后再用 allowRisky:true 重试。
- 浏览器操作失败常见原因：扩展侧边栏没打开、标签页是 chrome:// 或 PDF、目标在跨域 iframe 里。用 browser_status 判断是哪一种。
- 输入密码、验证码、支付信息前必须由用户自己提供；不要尝试绕过登录墙、验证码或付费墙。`;

export function createMcpServer({ bridge, stdin = process.stdin, stdout = process.stdout, log = () => {} }) {
  const rl = readline.createInterface({ input: stdin, crlfDelay: Infinity });
  let initialized = false;
  let clientInfo = null;

  function write(msg) {
    try {
      stdout.write(JSON.stringify(msg) + '\n');
    } catch (e) {
      log('写入 stdout 失败：' + (e && e.message));
    }
  }

  function reply(id, result) {
    write({ jsonrpc: '2.0', id, result });
  }

  function fail(id, code, message) {
    write({ jsonrpc: '2.0', id, error: { code, message } });
  }

  function textResult(text, isError = false) {
    return { content: [{ type: 'text', text: String(text == null ? '' : text) }], isError };
  }

  async function statusText() {
    const h = bridge.health();
    if (!h.connected) {
      return [
        '浏览器扩展未连接。',
        '请用户在 Edge/Chrome 里打开 Navi 侧边栏，并确认顶部显示「已连上 DSH」。',
        '（扩展没装或没开时，所有页面操作都会失败。）'
      ].join('\n');
    }
    try {
      const res = await bridge.call({ cmd: 'status', args: {}, timeoutMs: 8000 });
      if (res.ok) return res.content;
    } catch (_) { /* 退回缓存信息 */ }
    const lines = ['浏览器扩展已连接。'];
    if (h.client) lines.push('客户端：' + h.client.name + ' v' + h.client.version);
    if (h.tab) lines.push('当前标签页：' + (h.tab.title || '') + ' — ' + (h.tab.url || ''));
    return lines.join('\n');
  }

  async function callTool(name, args) {
    if (name === 'browser_status') {
      return textResult(await statusText());
    }
    let command;
    try {
      command = toCommand(name, args);
    } catch (e) {
      return textResult('参数错误：' + e.message, true);
    }
    let res;
    try {
      res = await bridge.call({ cmd: command.cmd, args: command.args });
    } catch (e) {
      return textResult(String((e && e.message) || e), true);
    }
    if (res.ok) return textResult(res.content);
    return textResult(res.error || '操作失败', true);
  }

  async function handle(msg) {
    const { id, method, params } = msg;
    const hasId = id !== undefined && id !== null;

    if (method === 'initialize') {
      clientInfo = (params && params.clientInfo) || null;
      initialized = true;
      log('客户端 initialize：' + JSON.stringify(clientInfo) + ' 请求版本 ' + (params && params.protocolVersion));
      reply(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS
      });
      return;
    }

    if (method === 'ping') {
      reply(id, {});
      return;
    }

    if (method === 'tools/list') {
      reply(id, { tools: TOOLS });
      return;
    }

    if (method === 'resources/list') {
      reply(id, { resources: [] });
      return;
    }

    if (method === 'prompts/list') {
      reply(id, { prompts: [] });
      return;
    }

    if (method === 'tools/call') {
      const name = params && params.name;
      const args = (params && params.arguments) || {};
      if (!initialized) log('收到 tools/call 但还没 initialize');
      const result = await callTool(String(name || ''), args);
      reply(id, result);
      return;
    }

    // 通知类消息没有 id，不认识就忽略
    if (!hasId) return;

    fail(id, -32601, 'Method not found: ' + method);
  }

  const closed = new Promise((resolve) => {
    rl.on('close', resolve);
    stdin.on?.('end', resolve);
  });

  rl.on('line', (line) => {
    const text = line.trim();
    if (!text) return;
    let msg;
    try {
      msg = JSON.parse(text);
    } catch (e) {
      log('收到非 JSON 行（忽略）：' + text.slice(0, 120));
      return;
    }
    handle(msg).catch((e) => {
      log('处理消息失败：' + (e && e.stack || e));
      if (msg && msg.id !== undefined) fail(msg.id, -32603, String((e && e.message) || e));
    });
  });

  return {
    closed,
    close() {
      try { rl.close(); } catch (_) { /* noop */ }
    }
  };
}
