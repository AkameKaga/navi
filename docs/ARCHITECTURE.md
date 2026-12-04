# 架构

Navi 由两个进程/上下文组成，中间用一条只走本机回环的 HTTP 长轮询连接。

```
模型 / MCP 客户端
      │  stdio JSON-RPC 2.0
      ▼
bridge/server/main.mjs ──┬── mcp.mjs          MCP 协议层（initialize / tools/list / tools/call）
                         ├── tools.mjs        工具 schema + 参数校验 + 命令翻译
                         └── http-bridge.mjs  127.0.0.1:47821 长轮询 + seq 投递
      ▲                                                  │
      │                                                  │ GET /navi/poll
      │                                                  ▼
      └────────────────────────────  extension/panel/panel.js（侧边栏）
                                             │ chrome.runtime port
                                             ▼
                                     extension/background/service-worker.js
                                             │ chrome.tabs / chrome.scripting
                                             ▼
                                     extension/content/agent-content.js
                                             │ DOM
                                             ▼
                                           页面
```

## 职责边界

**模型侧**只做决策：先 `observe` 拿快照，再按 `ref` 下原子操作。桥和扩展都不做任何"智能"，不猜意图、不自动重试点击。

**桥（bridge/）** 负责三件事：

1. 讲 MCP：stdio + 换行分隔的 JSON-RPC 2.0，只实现 `initialize`、`ping`、`tools/list`、`tools/call` 和空的 `resources/list`/`prompts/list`。
2. 把工具调用翻译成扩展认识的命令（`{ cmd, args }`），并在这一层做参数校验（缺 `ref`、缺 `url` 直接报错，不往下发）。
3. 维护一条有序投递队列：每条命令有单调递增的 `seq`，扩展用 `since` 取增量。**同一批命令一起送达**，扩展按 `seq` 顺序执行。

**扩展（extension/）** 负责执行：

- `panel/panel.js`：长轮询客户端 + 可视化日志。它是连接的所有者——面板关掉，`pollLoop` 停止，桥立刻判定离线。这是刻意的：用户随时能看到正在发生什么，也能一键暂停。
- `background/service-worker.js`：接收面板转来的命令，转成 `chrome.tabs` / `chrome.scripting` 调用，或把 DOM 层的活派给内容脚本。
- `content/agent-content.js`：真正和页面打交道的地方——生成快照、分配 `ref`、执行点击/输入/滚动/提取。它不依赖 `chrome.*` 也能跑（方便 jsdom 单测）。

## 连接生命周期

| 阶段 | 发生什么 |
| --- | --- |
| 面板打开 | `GET /navi/health` 拿当前 `seq` 作为起点，避免重放历史命令 |
| 声明身份 | `POST /navi/hello` 带上客户端名、版本、当前标签页 |
| 收命令 | `GET /navi/poll?since=N&timeout=25000` 挂起；无命令则 25 秒后空返回，立刻再挂 |
| 执行 | 浏览器运行时执行，`exec:done` 回面板，日志行当场落 UI |
| 回执 | `POST /navi/reply` 交回 `{ id, ok, content, error }`，桥把 Promise settle |
| 断开 | 面板暂停/关闭时 `POST /navi/bye`，桥立即置离线，不必等 5 秒心跳窗口 |

判定"已连接"的条件：有挂起的 poll，或最近 5 秒内 poll 过且没有收到 `bye`。所以拔网线/关标签页都会自然掉线，不会假装还连着。

## ref 与快照

- 快照只描述**看得见**的元素（计算样式、尺寸、可见性都过关），隐藏节点不进快照——避免把 SEO 填充、模板残骸喂给模型。
- `ref` 形如 `e12`，一旦分配给某元素就长期稳定，不随每次快照重置；元素失效后 `ref` 会被回收，**不会复用给新元素**，所以过期 ref 只会失败，不会误击。
- 单次快照元素上限默认 120（设置项，范围 20–400），超出按可交互性优先级截断。
- 页面结构变化（SPA 路由、Ajax 渲染）后旧 ref 可能失效，模型需要重新 `observe`。这是有意的保守设计：宁可让模型多看一眼，也不让它点到错的地方。

## 不可逆操作闸门

`background/tools.js` 里有一份 `RISKY_TARGET` 正则（支付、下单、删除、发送、提交、确认支付、checkout、place order…）。`click` 会同时检查目标元素的可见文本、`aria-label`、`title`、value：

- 命中且 `allowRisky !== true` → 不执行，返回 `needConfirm: true` 和一句给模型的话："先告诉用户将要发生什么并取得同意"。
- 带 `allowRisky: true` 才真的点下去。

闸门在扩展侧，不在桥侧——即使模型被提示词带偏，也必须显式越过这个参数。

## 端点与网络

- 只监听 `127.0.0.1`，默认端口 `47821`（`NAVI_BRIDGE_PORT` 可改）。
- CORS：只回显 `chrome-extension://` / `extension://` 来源，其余不返回 `Access-Control-Allow-Origin`。浏览器的同源策略会挡住第三方页面读 `/navi/health` 的响应内容。
- 不向任何外部地址发起请求，无遥测。

## 失败模式

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 工具报"扩展未连接" | 面板没开 / 没点连接 | 打开侧边栏确认顶部状态 |
| 点击无反应 | ref 已失效 | 重新 `observe` |
| 报"内置页面/PDF/应用商店" | 浏览器禁止注入 | 换普通网页 |
| 命令超时 | 页面卡住或标签页被关 | 桥 45s、面板 50s 双层超时，报可读错误 |
| 端口被占 | MCP 启动探测进程短暂占用 | 桥在 20 秒窗口内每 500ms 重试 |

## 为什么不用 WebSocket

`node:http` 长轮询在这条链路里够用：命令量小、延迟要求不苛刻（一次往返几十毫秒），而且免掉了扩展侧 WebSocket 权限、心跳、重连状态机。副作用是 `since` 游标天然给了"断线不丢命令"的能力——桥侧命令保留 60 秒，重连用同一个 `since` 就能重新取到没回执的那条。
