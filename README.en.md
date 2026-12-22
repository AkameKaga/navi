# Navi · AI Browser Agent

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](./LICENSE)

> Give **your own Chrome / Edge** to an LLM: read the real DOM, click, fill forms, scroll, page through, control video.
> The model decides, Navi executes — and you can watch every step from the side panel.

[中文](./README.md) · [User guide](./docs/USAGE.en.md) · [DSH setup](./docs/DSH.en.md) · [Architecture](./docs/ARCHITECTURE.md) · [Bridge protocol](./docs/PROTOCOL.md)

---

## Why

Most "browser agents" spin up a headless browser in the cloud. No cookies, no logins, no bookmarks, and a captcha ends the run.

Navi goes the other way: it does not launch a browser, it **drives the one you are already logged into**. Two parts:

| Part | Form | Job |
| --- | --- | --- |
| `extension/` | Chrome MV3 extension (side panel + content script) | Builds page snapshots, runs atomic actions, gates irreversible clicks |
| `bridge/` | Dependency-free Node process (stdio MCP + local HTTP long-poll) | Translates MCP tool calls into commands the extension executes |

The model side can be **DeepSeek Harness (DSH)** or any MCP client that speaks stdio — Claude Desktop, Cline, Cherry Studio. The bridge only speaks standard MCP.

```
┌──────────┐  MCP tools/call   ┌──────────────┐  HTTP long-poll  ┌───────────────┐  chrome.scripting  ┌────────┐
│  model   │ ─────────────────▶ │  bridge/     │ ───────────────▶ │ side panel    │ ─────────────────▶ │  page  │
│ (DSH…)   │ ◀───────────────── │ stdio ⇄ HTTP │ ◀─────────────── │ service worker│ ◀───────────────── │  DOM   │
└──────────┘       JSON         └──────────────┘  cmd + reply     └───────────────┘  snapshot / reply  └────────┘
```

## Features

- **13 browser tools** — observe, click, type, select, press keys, scroll, read text/tables, find by text, navigate, tabs, video, status.
- **Structured snapshots, not screenshots** — every interactive element gets a stable `ref` (`e12`) with role, name and key attributes. Token-cheap and precisely addressable.
- **Honest `ref` lifetime** — a stale ref fails loudly instead of silently clicking the wrong element.
- **Irreversible clicks gated** — pay / delete / send / submit targets are blocked unless the caller passes `allowRisky: true`, which in practice means the user said yes first.
- **The side panel is the switch** — the long poll lives in the panel. Close it and the agent is unplugged. Nothing runs headless in the background.
- **Loopback only** — binds `127.0.0.1`, CORS whitelists `chrome-extension://` origins, no outbound traffic.
- **Zero dependencies** — bridge uses only the Node standard library; the extension is plain static files with no build step.

## Quick start

### 1. Load the extension

```
chrome://extensions  →  enable Developer mode  →  Load unpacked  →  pick extension/
```

(`edge://extensions` works the same way.)

### 2. Start the bridge

Point any MCP client's stdio command at the bridge entry:

```bash
node bridge/server/main.mjs
```

**DSH users**: one command generates the machine-local patch, then **Settings → Plugins → Add plugin**, choose `bridge/`, restart DSH:

```bash
node scripts/connect-dsh.mjs
```

Step-by-step wiring, verification order and pitfalls: [docs/DSH.en.md](./docs/DSH.en.md). Any other MCP client just needs a stdio entry:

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

### 3. Connect

Click the Navi toolbar icon (or `Ctrl+Shift+Y`). When the panel header reads **已连上 DSH** / *connected*, you are live. Keep the panel open.

### 4. Just ask

> "Open this page, fill the search box with X, then hit search."

The full install → connect → use → troubleshoot walkthrough lives in the [User guide](./docs/USAGE.en.md): every setting, the tool cheat sheet, recipes, and a troubleshooting table.

---

## Tools

| Tool | Purpose | Key args |
| --- | --- | --- |
| `browser_status` | Is the extension connected, which tab is active | — |
| `browser_observe` | Page snapshot (interactive elements + refs) | `mode`, `includeText` |
| `browser_click` | Click an element | `ref`, `allowRisky` |
| `browser_type` | Type into a field, optionally submit | `ref`, `text`, `submit`, `clear` |
| `browser_select` | Pick from a native `<select>` | `ref`, `value` |
| `browser_key` | Synthetic key events | `key`, `ref?` |
| `browser_scroll` | Scroll page or inner container | `direction`, `amount`, `ref?` |
| `browser_read` | Text / links / tables / meta / HTML | `format`, `ref?`, `maxChars` |
| `browser_find` | Locate elements by text | `text` |
| `browser_navigate` | Goto / back / forward / reload | `action`, `url?` |
| `browser_tab` | List / open / switch / close tabs | `action`, `url?`, `tabId?` |
| `browser_media` | Video state / play / rate / seek | `op`, `value?`, `ref?` |

Full schemas: [`bridge/server/tools.mjs`](./bridge/server/tools.mjs). Wire protocol: [`docs/PROTOCOL.md`](./docs/PROTOCOL.md).

## What it will not do

- Cross-origin iframes, `chrome://` pages, the Web Store, PDF viewer — the browser forbids injection; the tool says so explicitly.
- Logins, captchas, sliders — never bypassed, always handed back to you.
- Pay / order / delete / send / submit — blocked by default until you approve.

## Security model

1. **You must have the panel open** for the bridge to consider itself connected; closing it drops the session.
2. Bridge binds `127.0.0.1` only and whitelists `chrome-extension://` for CORS.
3. `allowRisky` is an explicit argument, never inferred; it defaults to `false`.
4. Snapshots only describe **visible** elements — hidden SEO/template nodes never reach the model.
5. The extension reads no cookies, no password store, and sends no telemetry.

## Development

```bash
cd bridge
node test/run.mjs     # 15 cases: MCP handshake, routing, CORS, long-poll, timeouts
```

Extension changes need only a reload from `chrome://extensions` — no build step.

To produce a store package: `node scripts/package.mjs`. It runs static checks first (manifest fields, `_locales` completeness, referenced files, MV3-forbidden remote-code patterns) and then writes `release/navi-extension-<version>.zip`. Submission steps, listing copy, permission justifications and rejection risks: [docs/STORE.md](./docs/STORE.md).

```
extension/            Chrome MV3 extension
  background/         service worker: executor + settings
  content/            agent-content.js: snapshot + atomic actions
  panel/              side panel UI + long-poll client
bridge/               dependency-free MCP bridge
  server/main.mjs     entry: stdio MCP + local HTTP
  server/mcp.mjs      minimal JSON-RPC 2.0
  server/http-bridge.mjs  long-poll channel
  server/tools.mjs    tool definitions + validation
  test/run.mjs        end-to-end tests
```

Default port is `47821`; the bridge retries while it is occupied. To change it, set the port in the panel settings and start the bridge with `NAVI_BRIDGE_PORT`.

## Contributing

Read [CONTRIBUTING.md](./CONTRIBUTING.md) first — layering rules, test expectations, and the directions this project will not take.

## License

[MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE) (`LicenseRef-MITNC-1.0`) — permissive MIT-style terms for everyone except Anthropic, PBC and its affiliates.
