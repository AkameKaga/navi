/**
 * Navi 浏览器桥 —— MCP 服务端入口。
 *
 * DSH 通过 MCP（stdio）启动本进程；本进程同时开一个 127.0.0.1 上的 HTTP 通道，
 * 等浏览器扩展（Navi side panel）长轮询上门取命令、回结果。
 *
 * 模型 → MCP tools/call → 本进程 → HTTP 长轮询 → 扩展 → 内容脚本 → 页面
 */

import { pathToFileURL } from 'node:url';
import { createBridge } from './http-bridge.mjs';
import { createMcpServer } from './mcp.mjs';

const stderrLog = (line) => process.stderr.write('[navi-bridge] ' + line + '\n');

export async function start(opts = {}) {
  const log = opts.log || stderrLog;
  const bridge = await createBridge({ ...opts, log });
  const mcp = createMcpServer({
    bridge,
    stdin: opts.stdin || process.stdin,
    stdout: opts.stdout || process.stdout,
    log
  });
  return {
    bridge,
    mcp,
    port: bridge.port,
    async close() {
      mcp.close();
      await bridge.close();
    }
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.NAVI_BRIDGE_PORT || 0) || undefined;
  const hostName = process.env.NAVI_BRIDGE_HOST_NAME || undefined;
  const app = await start({ port, hostName });
  stderrLog('MCP stdio 已就绪' + (hostName ? ' [' + hostName + ']' : '') + '（等待客户端指令）');
  await app.mcp.closed;
  stderrLog('stdin 关闭，退出');
  await app.close();
  process.exit(0);
}
