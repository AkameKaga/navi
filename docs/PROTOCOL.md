# 桥接协议

两段协议：**MCP（模型 ↔ 桥）** 和 **本地 HTTP（桥 ↔ 扩展）**。

## 一、MCP：stdio + 换行分隔 JSON-RPC 2.0

桥从 stdin 读、往 stdout 写，一条消息一行 JSON。日志一律走 stderr，stdout 只放协议消息。

支持的方法：

| 方法 | 说明 |
| --- | --- |
| `initialize` | 返回 `protocolVersion: 2025-06-18`、`capabilities.tools`、`serverInfo` 和一段给模型的 `instructions` |
| `ping` | 空对象 |
| `tools/list` | 返回全部工具定义（见下） |
| `tools/call` | 执行工具，结果是 `{ content: [{ type: 'text', text }], isError? }` |
| `resources/list` / `prompts/list` | 空数组 |
| 其它带 id 的方法 | `-32601 Method not found` |

通知类消息（无 `id`）不认识就忽略，不回错误。

### 工具 → 扩展命令

| MCP 工具 | 命令 | args |
| --- | --- | --- |
| `browser_status` | `status` | — |
| `browser_observe` | `observe` | `{ mode, includeText }` |
| `browser_click` | `click` | `{ ref, allowRisky }` |
| `browser_type` | `type` | `{ ref, text, submit, clear }` |
| `browser_select` | `select` | `{ ref, value }` |
| `browser_key` | `press_key` | `{ key, ref }` |
| `browser_scroll` | `scroll` | `{ direction, amount, ref }` |
| `browser_media` | `media` | `{ op, ref, value }` |
| `browser_read` | `extract` | `{ format, ref, maxChars }` |
| `browser_find` | `find` | `{ text }` |
| `browser_navigate` | `navigate` | `{ action, url }` |
| `browser_tab` | `tab` | `{ action, url, tabId }` |

扩展运行时另外支持 `hover`、`wait` 两个命令（面板内可直接用），桥暂未把它们暴露成工具。

参数校验在桥侧完成，缺必填项直接返回 `isError: true` 的可读错误，不会把半截命令发给浏览器。

## 二、本地 HTTP：`127.0.0.1:47821`

所有响应都是 `application/json; charset=utf-8`，`cache-control: no-store`。
CORS 只对 `chrome-extension://` / `extension://` 来源回显 `Access-Control-Allow-Origin`。

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| `GET` | `/navi/health` | 健康检查，也用于面板初始化 `since` |
| `POST` | `/navi/hello` | 扩展报到：客户端名、版本、当前标签页 |
| `GET` | `/navi/poll?since=N&timeout=25000` | 长轮询取命令，最多挂 30 秒 |
| `POST` | `/navi/reply` | 回传执行结果 |
| `POST` | `/navi/bye` | 主动断开（暂停 / 关面板） |

### `GET /navi/health`

```json
{
  "ok": true,
  "name": "navi-bridge",
  "version": "2.0.0",
  "seq": 42,
  "connected": true,
  "openPolls": 1,
  "lastPollAgeMs": 120,
  "client": { "name": "navi-extension", "version": "1.0.0", "at": 1767225600000 },
  "tab": { "id": 123, "url": "https://example.com/", "title": "Example" },
  "pending": 0
}
```

`seq` 是下一条命令的序号（当前最大已用序号 + 1 的语义见实现），面板拿它当 `since` 起点，避免重放历史命令。

### `POST /navi/hello`

```json
{ "client": "navi-extension", "version": "1.0.0", "tab": { "id": 123, "url": "…", "title": "…" } }
```

回 `{ "ok": true, "seq": 7, "version": "2.0.0" }`。

### `GET /navi/poll`

有命令立刻返回；没有就挂起，直到超时（`timeout` 参数，1–30 秒，默认 25 秒）返回空批。

```json
{
  "ok": true,
  "calls": [
    { "id": "c7", "seq": 7, "cmd": "click", "args": { "ref": "e12", "allowRisky": false } }
  ],
  "seq": 7
}
```

- `id` 是回执时用的键；`seq` 供面板推进 `since`。
- 一批里可能有多条：桥会把排队中的命令一起投递，扩展按 `seq` 顺序串行执行。
- 命令在桥侧保留 60 秒（`CALL_TTL_MS`）。用同一个 `since` 重连能重新拿到"已送达但没回执"的命令。

### `POST /navi/reply`

```json
{ "id": "c7", "ok": true, "content": "已点击「搜索」" }
```

失败时 `{ "id": "c7", "ok": false, "error": "元素 ref 已失效，请重新 observe" }`。
回 `{ "ok": true, "accepted": true }`；`accepted: false` 表示这条命令已经超时或被回收（扩展可忽略）。

### `POST /navi/bye`

面板暂停或关闭时调用，桥立刻把状态标记为离线并清空 `openPolls`，随后任何 `tools/call` 都会返回"扩展未连接"的可读错误。

## 超时

| 层 | 预算 | 说明 |
| --- | --- | --- |
| 桥单条命令 | 默认 45 秒（可传 `timeoutMs`，夹在 2–120 秒） | 超时后 Promise reject，命令从表里删掉 |
| 面板执行 | 50 秒 | service worker 没回就报"后台执行超时" |
| poll 挂起 | 1–30 秒 | 空返回后立刻再挂，形成长轮询 |
| MCP 客户端 | 由客户端决定（DSH 默认 60 秒） | 见 `cordis.patch.yml` 的 `toolCallTimeoutMs` |
