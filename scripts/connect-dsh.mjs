#!/usr/bin/env node
/**
 * 生成 DSH 用的 cordis.patch.yml —— 把本仓库的桥挂成 MCP 服务端。
 *
 *   node scripts/connect-dsh.mjs            # 探测 node 与路径，写入 bridge/cordis.patch.yml
 *   node scripts/connect-dsh.mjs --print    # 只打印，不写文件
 *   node scripts/connect-dsh.mjs --node "C:\Program Files\nodejs\node.exe"
 *   node scripts/connect-dsh.mjs --port 50000
 *
 * 生成的文件含本机绝对路径，已在 .gitignore 里忽略，不要提交。
 * 生成之后：DSH 的「插件 → 添加插件 → 选本仓库 bridge 目录」即可装上。
 */

import { writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConnection } from 'node:net';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BRIDGE = join(ROOT, 'bridge');
const ENTRY = join(BRIDGE, 'server', 'main.mjs');
const OUT = join(BRIDGE, 'cordis.patch.yml');

const args = process.argv.slice(2);
const getFlag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const PRINT_ONLY = args.includes('--print');
const NODE_PATH = getFlag('--node', process.execPath);
const PORT = Number(getFlag('--port', '47821'));

function die(msg) {
  console.error('✗ ' + msg);
  process.exit(1);
}

// ---------------------------------------------------------------- 前置检查

if (!existsSync(ENTRY)) die('找不到 ' + ENTRY + '，请在仓库根目录运行本脚本');
if (!existsSync(NODE_PATH)) die('node 可执行文件不存在：' + NODE_PATH);
if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535) die('端口必须是 1024–65535 的整数，当前是 ' + PORT);

const pkgRaw = readFileSync(join(BRIDGE, 'package.json'), 'utf8');
let pkg;
try {
  pkg = JSON.parse(pkgRaw);
} catch (e) {
  die('bridge/package.json 不是合法 JSON：' + e.message);
}
if (!pkg.dsh || !pkg.dsh.bundle || !pkg.dsh.bundle.patch) {
  die('bridge/package.json 缺少 dsh.bundle.patch，不是合法的 DSH bundle');
}

// ---------------------------------------------------------------- 探测旧安装

function probePort(port) {
  return new Promise((done) => {
    const sock = createConnection({ host: '127.0.0.1', port });
    const finish = (busy) => { sock.destroy(); done(busy); };
    sock.setTimeout(600, () => finish(false));
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
  });
}

// ---------------------------------------------------------------- 生成补丁

/** YAML 单引号标量：内部的单引号要写成两个 */
const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";

const patch = `# 由 scripts/connect-dsh.mjs 生成 —— 含本机绝对路径，不要提交到 Git。
#
# 用途：把本仓库的 Navi 桥挂成 DSH 的 MCP 服务端（serverName: navi）。
# 工具会以 mcp__navi__browser_* 的形式出现。
#
# 重新生成：node scripts/connect-dsh.mjs

- insert:
    - id: navi-browser-bridge
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: navi
        transport: stdio
        command: ${q(NODE_PATH)}
        args:
          - ${q(ENTRY)}
        toolCallTimeoutMs: 60000
        startupTimeoutMs: 20000
        failOnStartupError: true
        env:
          NAVI_BRIDGE_PORT: ${q(String(PORT))}
`;

// ---------------------------------------------------------------- 输出

console.log('仓库：' + ROOT);
console.log('桥入口：' + ENTRY);
console.log('Node：' + NODE_PATH + '（' + process.version + '）');
console.log('端口：' + PORT);

if (PRINT_ONLY) {
  console.log('\n' + patch);
} else {
  writeFileSync(OUT, patch, 'utf8');
  console.log('✓ 已写入 ' + OUT);
}

probePort(PORT).then((busy) => {
  if (busy) {
    console.log('\n! 端口 ' + PORT + ' 现在被占用——如果那是你正在用的旧桥，装新 bundle 前先停掉它（或在 DSH 里移除旧的那条 navi）。');
  }
  console.log('\n下一步（任选其一）：');
  console.log('  A. DSH 界面：设置 → 插件 → 添加插件 → 选择目录 ' + BRIDGE);
  console.log('  B. 让 DSH 里的 agent 执行：plugin_manager install_bundle，target=' + BRIDGE);
  console.log('\n若之前装过旧版本的 navi（比如指向 navi-mcp 目录），先移除那一条，再装这个，避免两条 patch 抢同一个 row id。');
});
