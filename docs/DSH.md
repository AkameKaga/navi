# 让 DSH 接上 Navi

浏览器里装好扩展只是**一半**。扩展是个客户端，它要连的那个「桥」必须由 DSH 拉起来——桥是一个 MCP 服务端，装进 DSH 的 profile 之后，模型才会看到 `mcp__navi__browser_*` 这些工具。

```
Chrome/Edge 扩展  ──HTTP 长轮询──▶  bridge/（MCP 服务端）◀──stdio──  DSH
     装一次                        装进 DSH profile               每会话可用
```

英文版：[DSH.en.md](./DSH.en.md)

## 一、一键接法（推荐）

```bash
node scripts/connect-dsh.mjs
```

它会探测当前 node、仓库绝对路径，生成 `bridge/cordis.patch.yml`（含本机路径，已被 `.gitignore` 忽略），并告诉你下一步。

然后在 DSH 里：

1. **设置 → 插件 → 添加插件**
2. 选择目录：`<仓库>/bridge`
3. 插件列表出现 **Navi Browser Bridge 2.0.0**，确认开关是开着的
4. **重启 DSH** —— profile 包变了，必须重启才生效（界面上会提示 `restart-required`）
5. 新开一个会话，问模型「先调一下 browser_status」，能看到工具就说明接上了

也可让 DSH 里的 agent 代劳安装：`plugin_manager install_bundle`，`target` 填 `<仓库>/bridge` 的绝对路径。

## 二、手动接法

不想跑脚本，自己写 `bridge/cordis.patch.yml`：

```yaml
- insert:
    - id: navi-browser-bridge
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: navi
        transport: stdio
        command: 'C:\Program Files\nodejs\node.exe'
        args:
          - 'D:\tools\navi\bridge\server\main.mjs'
        toolCallTimeoutMs: 60000
        startupTimeoutMs: 20000
        failOnStartupError: true
        env:
          NAVI_BRIDGE_PORT: '47821'
```

字段说明：

| 字段 | 作用 | 注意 |
| --- | --- | --- |
| `id` | 加载器里的行 id | 沿用 `navi-browser-bridge`，否则旧配置残留 |
| `name` | 用哪个插件模块 | 固定 `@deepseek-ai/dsh-mcp-client` |
| `serverName` | 决定工具名前缀 | `navi` → `mcp__navi__browser_click` |
| `transport` | 传输方式 | 本桥走 `stdio`（另一种是 `streamable-http`） |
| `command` / `args` | 启动命令与入口 | **必须绝对路径**，客户端工作目录不可控 |
| `env.NAVI_BRIDGE_PORT` | 桥监听端口 | 要和扩展设置里的「桥端口」一致 |
| `toolCallTimeoutMs` | 单次工具调用超时 | 60 秒；桥内部单命令 45 秒，留余量 |
| `startupTimeoutMs` | 启动探测超时 | 20 秒 |
| `failOnStartupError` | 起不来就报错 | 设 `true`，别让工具静默消失 |

## 三、不用 DSH 也行

桥是标准 stdio MCP 服务端，其它客户端直接指向入口即可：

```json
{
  "mcpServers": {
    "navi": {
      "command": "node",
      "args": ["/absolute/path/to/navi/bridge/server/main.mjs"],
      "env": { "NAVI_BRIDGE_PORT": "47821" }
    }
  }
}
```

## 四、验证链路

按顺序查，哪一步断了一眼能看出来：

| 检查 | 期望 | 不对怎么办 |
| --- | --- | --- |
| 桥能单独跑 | `node bridge/server/main.mjs` 打印「桥已就绪 http://127.0.0.1:47821」 | 端口被占就换端口，见下 |
| 端口通 | 浏览器打开 `http://127.0.0.1:47821/navi/health` 有 JSON，`connected: false` | 说明桥没起或端口不对 |
| 扩展连上 | 侧边栏状态卡显示「已连上 DSH」，`/navi/health` 里 `connected: true` | 端口不一致、或面板没点「开始接收指令」 |
| 工具可用 | 模型能调 `browser_status`，返回当前标签页 | DSH 没重启 / 插件行没启用 |
| 页面可读 | `browser_observe` 返回带 `e1…` 的 ref 列表 | 页面是 `chrome://`、PDF 或应用商店，浏览器禁止注入 |

## 五、换端口 / 换 node

```bash
node scripts/connect-dsh.mjs --port 50000
node scripts/connect-dsh.mjs --node "C:\Program Files\nodejs\node.exe"
```

两件事必须同时改，否则永远连不上：

1. 重新生成的 `cordis.patch.yml` 里 `NAVI_BRIDGE_PORT`
2. 扩展设置里的「桥端口」

改完重启 DSH（profile 变了）+ 面板里重新连接。

## 六、移除 / 换版本

- **禁用**：设置 → 插件 → 关掉 Navi Browser Bridge 的开关 → 重启 DSH。
- **移除**：同页移除 → 重启。之后扩展侧边栏会一直显示「连不上桥」，属正常。
- **旧版升级**：本仓库早期用 `@local/navi-browser-bridge` 指向 `navi-mcp` 目录。两条 patch 会用同一个 row id `navi-browser-bridge`，**不能同时装**——先移除旧的，再装 `bridge/`，然后重启。

## 七、踩坑清单

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 插件列表里没有新增行 | 选的目录不对 | 要选到含 `package.json` 与 `dsh.bundle.patch` 的 `bridge/` 层，不是仓库根 |
| 报 `cordis.patch.yml` 不存在 | 是新克隆的仓库，还没生成 | 先 `node scripts/connect-dsh.mjs` |
| 装上了但工具不出现 | 没重启 DSH，或行被禁用 | 重启 + 检查开关 |
| 启动立刻失败 | `command` 路径错、或 node 不在该路径 | 用 `--node` 指定真实路径；路径含空格由脚本自动加引号 |
| 工具在，但每次调用报「扩展未连接」 | 面板没开 / 端口不一致 | 开面板看状态卡；两边端口对齐 |
| 两个 navi 抢同一端口 | 旧 bundle 没移除干净 | 移除旧行 → 重启 → 再确认 `/navi/health` 只有一个进程 |
