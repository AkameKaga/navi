# Navi User Guide

The complete guide for users: install, connect, use, troubleshoot. For internals see [ARCHITECTURE.md](./ARCHITECTURE.md); to wire up your own client see [PROTOCOL.md](./PROTOCOL.md).

中文: [USAGE.md](./USAGE.md)

> The side panel UI is currently Chinese-only, so the on-screen strings are quoted in Chinese below with an English gloss.

---

## 1. What it does for you

Navi does not launch a browser. It drives **the window you are already logged into**:

- Reads the current page: which buttons, inputs, links and tables exist, and what they are called.
- Acts on them: click, type, pick from a dropdown, scroll, paginate, switch tabs, control video.
- Stops and asks before anything irreversible (pay, order, delete, send, submit).

What it will not do: log in for you, solve captchas, break paywalls, or touch a browser without the extension installed.

## 2. Requirements

| Item | Requirement |
| --- | --- |
| Browser | Chrome / Edge 116 or newer (needs the Side Panel API) |
| Node | 18 or newer (the bridge is standard-library only, no `npm install`) |
| Model side | Any client that speaks **stdio MCP**; DSH users have the easiest path |

## 3. Install the extension

1. Open `chrome://extensions` (`edge://extensions` on Edge).
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the `extension/` folder of this repo — the level that contains `manifest.json`.
4. Pin the Navi icon to the toolbar if you like; after that `Ctrl+Shift+Y` (`Command+Shift+Y` on macOS) opens the panel.

It asks for four permissions, all functional: `storage` (port and snapshot limit), `tabs` (which tab is active), `scripting` (inject the content script), `sidePanel` (open the panel). `host_permissions` is `<all_urls>` because it must read the DOM of whatever page you are on — it does not read cookies, does not touch your password store, and sends no telemetry.

## 4. Connect a model

The bridge is a standard stdio MCP server; the entry point is `bridge/server/main.mjs`. Pick either route.

### 4A. DSH (bundle)

One command generates the machine-local patch, then install the directory from DSH:

```bash
node scripts/connect-dsh.mjs
```

It detects Node and the repo path and writes `bridge/cordis.patch.yml`. Then **Settings → Plugins → Add plugin → choose `<repo>/bridge` → restart DSH**. Tools appear as `mcp__navi__browser_click` and friends.

Full steps, field reference, verification order and pitfalls: [DSH.en.md](./DSH.en.md).

### 4B. Any MCP client

Add an entry to your client's MCP config (on Windows, escape backslashes or use forward slashes):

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

> The path must be **absolute**. The client's working directory is not yours, so a relative path will not resolve.

### Match the port

The bridge listens on `127.0.0.1:47821` by default, and the extension's "桥端口" (bridge port) setting must match. To move it, change both: update the panel setting, and start the bridge with `NAVI_BRIDGE_PORT=50000 node bridge/server/main.mjs`.

## 5. First connection

1. Start the model side (DSH or your client) — this spawns the bridge.
2. Open the Navi panel (icon or `Ctrl+Shift+Y`).
3. The status card reads **已连上 DSH** (*connected*), subtitle 「等待指令 · 关掉面板即停止授权」 (*waiting for commands; closing the panel revokes authorization*).
4. The "当前页面" (current page) row shows the title and URL of the tab you are looking at.

Auto-connect on panel open is on by default, so step 3 normally happens by itself. Turn it off in settings if you prefer a manual click every time.

## 6. Reading the side panel

| Area | What it shows |
| --- | --- |
| Status card | `未连接 DSH` (disconnected) · `正在连接桥…` (connecting) · `已连上 DSH` (connected) · `正在执行 <cmd>` (running) · `连不上 DSH 桥` (cannot reach bridge) |
| Current page | Tab title, URL, favicon; for `chrome://`, PDFs and the Web Store it states why the page is not operable |
| Main button | 「开始接收 DSH 指令」 when idle, 「暂停接收指令」 once connected |
| Activity log | One row per command: time · tool/command name · argument summary · duration in ms · output |
| Footer | Bridge address (`127.0.0.1:47821`) and extension version |

Click a log row to expand the full output or error. 「清空」 (clear) only wipes the UI, not the connection.

## 7. Settings

Gear icon in the top right:

| Setting | Default | Meaning |
| --- | --- | --- |
| 桥端口 (bridge port) | `47821` | Must match the model side; changing it reconnects automatically |
| 快照元素上限 (snapshot element limit) | `120` | Max interactive elements per `observe`, 20–400. Raise it when the model says "I can't find the button" on busy pages; lower it to save tokens |
| 打开面板自动连接 (auto-connect on open) | on | When off, you click 「开始接收 DSH 指令」 each time |

## 8. What a run looks like

You say:

> Open this page, put "navi" in the search box, then hit search.

What the model actually does (every row visible in the panel log):

| Step | Tool | What happens |
| --- | --- | --- |
| 1 | `browser_status` | Confirm the extension is connected and which page is active |
| 2 | `browser_observe` | Snapshot the page; search box becomes `e5`, button becomes `e9` |
| 3 | `browser_type` | Type `navi` into `e5` |
| 4 | `browser_click` | Click `e9` |
| 5 | `browser_read` | Read the result list and report the top hits |

If the step-4 button reads 「提交订单」 (*place order*), the tool refuses to click and returns "this is irreversible, needs your confirmation" — the model has to ask you first and retry with `allowRisky: true` only after you agree.

## 9. Tool cheat sheet

| Tool | When to use it | How to ask in plain words |
| --- | --- | --- |
| `browser_status` | First thing after any failure or when state is unclear | "check whether the browser is connected" |
| `browser_observe` | Before acting; this is where `ref`s come from | "what can I click on this page" |
| `browser_click` | Buttons, links, checkboxes, menu items | "click search" |
| `browser_type` | Inputs, textareas, rich text editors | "type navi into the search box" |
| `browser_select` | Native `<select>` dropdowns | "set the filter to the last week" |
| `browser_key` | Send keys (Enter / Escape / Tab / ↓) | "press enter" |
| `browser_scroll` | Trigger lazy loading, go further down, endless lists | "scroll to the bottom" |
| `browser_read` | Text / links / tables / meta / HTML | "read me this table" |
| `browser_find` | You know the text, not the location | "is there a Submit button" |
| `browser_navigate` | Goto / back / forward / reload | "open example.com" |
| `browser_tab` | List / open / switch / close tabs | "open this in a new tab" |
| `browser_media` | Video transport control | "2x this lecture, jump to 10:00" |

Two things worth remembering:

- **`ref`s expire.** Any page change (navigation, Ajax render, even your own click) invalidates them; the tool errors and asks for a fresh `observe`. That is deliberate — better one extra look than clicking the wrong thing.
- **`browser_key` sends synthetic events.** Page JS receives them (shortcuts, keyboard navigation in menus work), but no native browser behavior follows (focus does not move, forms are not submitted). To submit, use `browser_type` with `submit`, or click the button.

## 10. Recipes

**Fill a whole form**: `observe` → `type` each field → the submit button usually trips the risk gate, so confirm first, then click.
**Scrape a paginated list**: `read format=table` for the page → `click` next page (or `scroll bottom` for infinite lists) → `read` again.
**Long articles and big tables**: skip `observe`; use `read format=text maxChars=8000` or `format=table`.
**Video lectures**: `media op=state` to confirm a `<video>` exists → `op=rate value=2` → `op=seek value=600`. It operates on the largest video on the page by default.
**Cannot find a button**: `find text=Submit` returns matching `ref`s with surrounding context.
**Several tabs at once**: `tab action=list` to see what is there → `tab action=open` → `tab action=switch`. Switching invalidates every old ref.

## 11. What stays in your hands

| Situation | Why |
| --- | --- |
| Login, 2FA, SMS codes | The model should not hold your credentials |
| Captchas and sliders | Not bypassed, by design |
| Pay, order, delete, send, submit | Blocked by default until you approve on the spot |
| Cross-origin iframes | The browser forbids injection; the tool says so |

**Panel open = you are authorizing.** Close the panel or hit 「暂停接收指令」 and the bridge immediately treats the extension as offline — every later call just returns "extension not connected".

## 12. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| Tool says "extension not connected" (浏览器扩展未连接) | Panel closed, paused, or port mismatch | Open the panel and read the status card; make sure both sides use the same port |
| Status card: 「连不上 DSH 桥」 | Model side is not running, bridge never started | Start the client; verify `node server/main.mjs` runs on its own |
| Stuck on 「正在连接桥…」 | Port taken by something else | Pick another port and change it on both sides |
| Clicks do nothing / "ref expired" | The page changed | `observe` again, then act |
| "Built-in page / PDF / Web Store" | Injection is forbidden there | Use a normal web page; open the HTML version of PDFs |
| Model says it cannot find the element | Element is off-screen or collapsed | `scroll` it into view, or raise the snapshot element limit |
| Command timed out | Page hung or the tab was closed | The bridge (45 s) and panel (50 s) both report a readable error; reload the page |
| Extension installed but inert | Wrong folder level, or not reloaded | Check `chrome://extensions` for errors; hit the reload icon after code changes |
| Client cannot spawn the bridge on Windows | Relative path, or spaces without proper quoting | Put an absolute path in `args`; keep the JSON string intact |

## 13. Uninstall

1. `chrome://extensions` → Navi → Remove (settings in `chrome.storage.local` go with it).
2. Quit the model client; the bridge exits with it. If one lingers, end that `node` process.
3. Delete the local repo folder. No system-level leftovers, no registry entries, no background service.
