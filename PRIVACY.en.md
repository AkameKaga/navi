# Privacy Policy

**Navi · AI Browser Agent** (Chrome / Edge extension)
Last updated: 2026-12-04 · Applies to version 2.0.0 and later

中文版：[PRIVACY.md](./PRIVACY.md)

## In one line

The extension **has no outbound network access, collects nothing, reports nothing**. Its only conversation partner is the bridge process you start yourself, on `127.0.0.1`.

## What it reads

Only while you have the Navi side panel open and receiving commands, and only for the **active tab**:

- Page structure: role, accessible name and key attributes of visible interactive elements (buttons, inputs, links, tables)
- Page text: only when you or your AI client asks for it (`browser_read`)
- Tab metadata: title, URL, favicon (shown in the panel and reported to the local bridge on connect)

It does **not** read: cookies, credentials in `localStorage`, password manager contents, clipboard, downloads, browsing history (only the current tab), other tabs' contents, or your extension list.

## Where the data goes

| Hop | Destination | Notes |
| --- | --- | --- |
| Extension → bridge | `http://127.0.0.1:<port>` (default 47821) | Loopback only; never leaves your machine |
| Bridge → AI client | Local stdio pipe | Received by the client you launched (e.g. DeepSeek Harness) |
| AI client → model provider | Determined by your client | **This hop is your client's decision, not this extension's** |

The extension contains no code that contacts an external server, no analytics SDK, no ads, no telemetry, and it never executes remotely delivered code.

## What is stored

Settings only, in `chrome.storage.local`:

- Bridge port (default 47821)
- Snapshot element limit (default 120)
- Whether to auto-connect when the panel opens

No page content and no action history are stored. The panel's activity log lives in memory only: it disappears when the panel closes, and 「清空」 clears it immediately.

## Permissions and why

| Permission | Reason |
| --- | --- |
| `tabs` | Know which tab is active, its title and URL; keep the panel in sync when you switch |
| `scripting` | Inject the content script into the active page to build snapshots and perform clicks/typing |
| `storage` | Persist the three settings above |
| `sidePanel` | Render the side panel UI |
| Host `<all_urls>` | You can point it at any site, so it must be able to cover any site. It reads only the current page, only while you are driving it — no background scanning, no bulk collection |

## Your controls

- **Close the panel or press 「暂停接收指令」**: the bridge immediately treats the extension as offline; every later command fails.
- **Narrow the scope without changing any setting**: `chrome://extensions` → Navi → Details → change "Site access" to "On click" or specific sites.
- **Delete data**: removing the extension wipes `chrome.storage.local`; in-memory logs vanish when the panel closes.

## Third parties

No third-party analytics, advertising or tracking code is bundled. No data is sold, rented or shared with third parties. Data handling between your AI client and its model provider is governed by their policies.

## Children

Intended for developers and office users, not for children under 13. No data is knowingly collected from them.

## Changes

Policy updates are committed to this repository with a new date above; material changes to data handling are called out in the extension's release notes.

## Contact

Questions, concerns, data requests: <https://github.com/AkameKaga/navi/issues>
