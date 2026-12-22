# Navi · AI 浏览器智能体

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](./LICENSE)

> 把**你自己的 Chrome / Edge** 交给大模型操作：读真实 DOM、点按钮、填表单、滚动翻页、控制视频。
> 决策在模型那边，Navi 只负责执行——你能全程看见它在做什么，也能随时按下暂停。

[English](./README.en.md) · [使用说明](./docs/USAGE.md) · [DSH 接入](./docs/DSH.md) · [架构](./docs/ARCHITECTURE.md) · [桥接协议](./docs/PROTOCOL.md)

---

## 这是什么

现在大多数「浏览器 Agent」是云端跑一个 headless 浏览器：没有你的登录态，看不见你的书签，遇到验证码就卡死。

Navi 反过来做——它不打开新浏览器，而是**接管你已经登录好的那个窗口**。两个部件：

| 部件 | 形态 | 干什么 |
| --- | --- | --- |
| `extension/` | Chrome MV3 扩展（侧边栏 + 内容脚本） | 生成页面结构快照、执行原子操作、拦截不可逆点击 |
| `bridge/` | 零依赖 Node 进程（stdio MCP + 本地 HTTP 长轮询） | 把 MCP 工具调用翻译成扩展能执行的命令 |

模型侧可以是 **DeepSeek Harness（DSH）**，也可以是任何支持 stdio MCP 的客户端（Claude Desktop、Cherry Studio、Cline……）。桥只讲标准 MCP，不绑定某一家。

```
┌──────────┐  MCP tools/call   ┌──────────────┐  HTTP 长轮询   ┌───────────────┐  chrome.scripting  ┌────────┐
│  模型    │ ─────────────────▶ │  bridge/     │ ────────────▶ │ 侧边栏 panel  │ ─────────────────▶ │ 页面   │
│ (DSH…)   │ ◀───────────────── │ stdio ⇄ HTTP │ ◀──────────── │ service worker│ ◀───────────────── │ DOM    │
└──────────┘      结果 JSON     └──────────────┘   命令 + 回执  └───────────────┘     快照 / 回执    └────────┘
```

## 特性

- **13 个浏览器工具**：观察 / 点击 / 输入 / 下拉 / 按键 / 滚动 / 读正文 / 读表格 / 找文字 / 跳转 / 标签页 / 视频 / 连接状态。
- **结构化快照而不是截图**：每个可交互元素分配稳定 `ref`（`e12`），模型拿到的是角色、名字、关键属性，省 token 且可精确寻址。
- **ref 生命周期明确**：`ref` 在页面变化后失效就重新 `observe`，不会悄悄点到别的元素上去。
- **不可逆操作二次确认**：支付、删除、发送、提交这类点击默认被挡下，必须带 `allowRisky: true` 重试——通常意味着先问过你。
- **侧边栏就是开关**：长轮询跑在面板里，关掉面板等于拔插头。没有后台偷偷跑的可能。
- **只监听 `127.0.0.1`**，CORS 只放行 `chrome-extension://` 来源，不做任何外联。
- **零依赖**：桥只用 Node 标准库，扩展是纯静态文件，没有构建步骤。

## 快速开始

### 1. 装扩展

```
chrome://extensions  →  打开「开发者模式」  →  「加载已解压的扩展程序」→ 选本仓库的 extension/
```

（Edge 是 `edge://extensions`，步骤相同。）

### 2. 启动桥

任意 MCP 客户端，把 stdio 命令指向桥的入口即可：

```bash
node bridge/server/main.mjs
```

**DSH 用户**：一条命令生成本机补丁，然后在 **设置 → 插件 → 添加插件** 里选 `bridge/`，重启 DSH：

```bash
node scripts/connect-dsh.mjs
```

细到每一步的接法（含验证顺序、踩坑清单）见 [DSH.md](./docs/DSH.md)。其它 MCP 客户端直接写 stdio 配置：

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

### 3. 连上

点浏览器工具栏的 Navi 图标（或 `Ctrl+Shift+Y`）打开侧边栏，顶部显示**已连上 DSH** 就绪。面板留着别关。

### 4. 说话就行

> 「打开这个页面，把搜索框填上关键词然后点搜索」

装、连、用、排错的完整步骤见 [使用说明](./docs/USAGE.md)：设置项含义、工具速查、任务配方、故障排查表都在那儿。

---

## 工具一览

| 工具 | 作用 | 关键参数 |
| --- | --- | --- |
| `browser_status` | 扩展是否连上、当前是哪个标签页 | — |
| `browser_observe` | 页面结构快照（可交互元素 + ref） | `mode: interactive \| full`，`includeText` |
| `browser_click` | 点击元素 | `ref`，`allowRisky` |
| `browser_type` | 输入文字，可顺手回车提交 | `ref`，`text`，`submit`，`clear` |
| `browser_select` | 原生 `<select>` 选项 | `ref`，`value` |
| `browser_key` | 合成按键（Enter / Escape / Tab…） | `key`，`ref?` |
| `browser_scroll` | 滚动页面或内部容器 | `direction`，`amount`，`ref?` |
| `browser_read` | 读正文 / 链接 / 表格 / meta / HTML | `format`，`ref?`，`maxChars` |
| `browser_find` | 按文字找元素，返回 ref | `text` |
| `browser_navigate` | 跳转 / 后退 / 前进 / 刷新 | `action`，`url?` |
| `browser_tab` | 标签页列表 / 打开 / 切换 / 关闭 | `action`，`url?`，`tabId?` |
| `browser_media` | 视频状态 / 播放 / 倍速 / 跳转 | `op`，`value?`，`ref?` |

完整 schema 见 [`bridge/server/tools.mjs`](./bridge/server/tools.mjs)；线协议见 [`docs/PROTOCOL.md`](./docs/PROTOCOL.md)。

## 它明确做不到

- 跨域 iframe 内部、`chrome://` 页面、应用商店页、PDF 阅读器——浏览器本身不许注入，工具会直接报错告诉你原因。
- 登录墙、验证码、滑块——不绕，交给你手动过。
- 支付、下单、删除、发送、提交——默认拦下，需要你点头。

## 安全模型

风险面在于「模型能碰到你的浏览器」。设计上的几道闸：

1. **必须你亲手开着面板**才可能连上，关面板即断开。
2. 桥只绑 `127.0.0.1`，不对外暴露端口；CORS 白名单只认扩展来源。
3. `allowRisky` 是显式参数，不是自动推断；默认 `false`。
4. 快照只描述**看得见**的元素，隐藏的 SEO / 模板节点不进快照。
5. 扩展不读 cookie、不读密码库、不发遥测。

## 开发

```bash
cd bridge
node test/run.mjs     # 15 个用例：MCP 握手、工具路由、CORS、长轮询、超时
```

扩展改完在 `chrome://extensions` 点刷新即可，无需构建。

要打商店包：`node scripts/package.mjs` —— 先做静态校验（清单字段、`_locales` 完整性、被引用文件、MV3 禁止的远程代码迹象），通过后输出 `release/navi-extension-<版本>.zip`。上架流程、文案、权限理由与拒审风险见 [docs/STORE.md](./docs/STORE.md)。

目录：

```
extension/            Chrome MV3 扩展
  manifest.json
  background/         service worker：执行层 + 设置
  content/            agent-content.js：快照与原子操作
  panel/              侧边栏 UI + 长轮询客户端
bridge/               零依赖 MCP 桥
  server/main.mjs     入口：stdio MCP + 本地 HTTP
  server/mcp.mjs      极简 JSON-RPC 2.0
  server/http-bridge.mjs  长轮询通道
  server/tools.mjs    工具定义与参数校验
  test/run.mjs        端到端测试
```

端口默认 `47821`，被占用时桥会重试；要换端口改扩展设置里的「桥端口」，同时用 `NAVI_BRIDGE_PORT` 启动桥。

## 参与

提 issue / PR 前看一眼 [CONTRIBUTING.md](./CONTRIBUTING.md)：分层约定、测试要求、不接受的方向都写在那儿。

## 许可

[MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE)（`LicenseRef-MITNC-1.0`）：允许除 Anthropic, PBC 及其关联方以外的任何人按 MIT 风格自由使用、修改、分发和商用。
