# Navi 浏览器桥

把**本机的 Chrome / Edge** 接成模型可以直接调用的工具。装上之后，模型读到的不是网页摘要，而是真实 DOM 结构；它能点按钮、填表单、翻页，再把结果告诉你。

零依赖：只用 Node 标准库，无需 `npm install`。

## 工作原理

```
模型（MCP 客户端）→ tools/call → 本进程 stdio 服务 → 127.0.0.1:47821 长轮询
                                                              ↓
                                              Navi 扩展侧边栏 → service worker → 内容脚本 → 页面
```

- 本进程既是 MCP 服务端（stdio），也开一条只监听 `127.0.0.1` 的 HTTP 通道；扩展侧边栏长轮询取命令、回结果。
- 工具名在 DSH 里是 `mcp__navi__browser_observe`、`mcp__navi__browser_click` 这一类；其它客户端按各自的命名规则显示。
- 详细设计见仓库的 [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md) 和 [`docs/PROTOCOL.md`](../../docs/PROTOCOL.md)。

## 用法

1. 在 Chrome / Edge 里加载本仓库的 `extension/`（见根目录 README 与 [`docs/USAGE.md`](../../docs/USAGE.md)）。
2. 打开 Navi 侧边栏，确认顶部显示「已连上 DSH」，并保持它开着。
3. 在对话里直接说：「打开这个页面，帮我把搜索框填上关键词然后点搜索」。

侧边栏**必须保持打开**：长轮询在面板里跑，关掉面板等于拔掉插头。这是刻意的设计——你随时能看到模型正在做什么，也能一键暂停。

## 能不做什么

- 跨域 iframe 内部、`chrome://` 页面、应用商店页面、PDF 阅读器：浏览器不允许扩展注入，工具会明确报错。
- 登录墙、验证码、滑块：一律交给你手动处理。
- 支付、删除、发送、提交这类不可逆点击：默认被拦下，必须先问过你，再带 `allowRisky` 重试。

## 端口冲突

默认使用 `127.0.0.1:47821`。被占用时桥会等待重试（MCP 启动时的探测进程会短暂占用同一端口）。要换端口：

- 修改扩展设置里的「桥端口」
- 同时用 `NAVI_BRIDGE_PORT` 环境变量启动桥，或在 `cordis.patch.yml` 的 `env` 里加上它

## 测试

```bash
npm test          # 等价于 node test/run.mjs
```

15 个用例覆盖 MCP 握手、工具路由与参数校验、CORS 白名单、长轮询投递、断线重取、超时报错，全部走真实 stdin/stdout 与真实 HTTP。
