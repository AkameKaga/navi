# Connecting Navi to DSH

Installing the browser extension is only **half** the setup. The extension is a client; the "bridge" it talks to must be launched by DSH. The bridge is an MCP server, and only after it is installed into the DSH profile do the model's `mcp__navi__browser_*` tools exist.

```
Chrome/Edge extension  ──HTTP long-poll──▶  bridge/ (MCP server)  ◀──stdio──  DSH
     install once                          install into the profile         every session
```

中文版：[DSH.md](./DSH.md)

## 1. One command (recommended)

```bash
node scripts/connect-dsh.mjs
```

It detects the current Node and the repo's absolute path, writes `bridge/cordis.patch.yml` (machine paths inside, already git-ignored), and prints the next step.

Then in DSH:

1. **Settings → Plugins → Add plugin**
2. Choose the directory `<repo>/bridge`
3. The list shows **Navi Browser Bridge 2.0.0** — confirm its switch is on
4. **Restart DSH** — the profile packages changed, so this is required (`restart-required` is reported)
5. Open a new session and ask the model to call `browser_status`; if the tool is there, you are connected

You can also let the DSH agent do it: `plugin_manager install_bundle` with `target` set to the absolute path of `<repo>/bridge`.

## 2. Manual route

Write `bridge/cordis.patch.yml` yourself:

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

| Field | Purpose | Note |
| --- | --- | --- |
| `id` | Loader row id | Keep `navi-browser-bridge`; otherwise stale rows linger |
| `name` | Plugin module | Always `@deepseek-ai/dsh-mcp-client` |
| `serverName` | Tool name prefix | `navi` → `mcp__navi__browser_click` |
| `transport` | Transport | `stdio` here (the other option is `streamable-http`) |
| `command` / `args` | Launch command and entry | **Absolute paths required**; the working directory is not yours |
| `env.NAVI_BRIDGE_PORT` | Bridge port | Must equal the panel's "bridge port" setting |
| `toolCallTimeoutMs` | Per-call timeout | 60 s; the bridge allows 45 s internally, leaving headroom |
| `startupTimeoutMs` | Startup probe timeout | 20 s |
| `failOnStartupError` | Fail loudly | Keep `true` so tools never vanish silently |

## 3. Any MCP client works

The bridge is a standard stdio MCP server; other clients just point at the entry:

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

## 4. Verifying the chain

Check in this order — the broken link is obvious:

| Check | Expected | If not |
| --- | --- | --- |
| Bridge runs alone | `node bridge/server/main.mjs` prints "桥已就绪 http://127.0.0.1:47821" | Port busy: change it, see below |
| Port answers | Open `http://127.0.0.1:47821/navi/health`; JSON with `connected: false` | Bridge not running or wrong port |
| Extension connected | Panel shows connected; `/navi/health` reports `connected: true` | Port mismatch, or the panel never started listening |
| Tools available | Model can call `browser_status` and gets the active tab | DSH not restarted / plugin row disabled |
| Page readable | `browser_observe` returns a `ref` list (`e1…`) | `chrome://`, PDF or the extension store — injection is forbidden there |

## 5. Change port or Node

```bash
node scripts/connect-dsh.mjs --port 50000
node scripts/connect-dsh.mjs --node "C:\Program Files\nodejs\node.exe"
```

Two things must change together, or it will never connect:

1. `NAVI_BRIDGE_PORT` in the regenerated `cordis.patch.yml`
2. The panel's "bridge port" setting

Then restart DSH (profile changed) and reconnect from the panel.

## 6. Remove or upgrade

- **Disable**: Settings → Plugins → toggle Navi Browser Bridge off → restart DSH.
- **Remove**: same page → remove → restart. The panel will then keep showing "cannot reach bridge", which is expected.
- **Upgrading from the old layout**: early versions installed `@local/navi-browser-bridge` pointing at a `navi-mcp` directory. Both patches use the same row id `navi-browser-bridge`, so **they cannot coexist** — remove the old one, install `bridge/`, restart.

## 7. Pitfalls

| Symptom | Cause | Fix |
| --- | --- | --- |
| No new row in the plugin list | Wrong folder | Select the `bridge/` level (contains `package.json` and `dsh.bundle.patch`), not the repo root |
| "cordis.patch.yml not found" | Fresh clone, patch not generated yet | Run `node scripts/connect-dsh.mjs` first |
| Installed but no tools | DSH not restarted, or row disabled | Restart and check the switch |
| Fails instantly on startup | Wrong `command` path, or Node isn't there | Use `--node` with the real path; the script quotes paths with spaces |
| Tools exist but every call says "extension not connected" | Panel closed / port mismatch | Open the panel and read the status card; align both ports |
| Two navi instances fighting for the port | Old bundle not fully removed | Remove the old row → restart → confirm only one process serves `/navi/health` |
