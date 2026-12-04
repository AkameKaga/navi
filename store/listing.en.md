# Store listing · English

Copy-paste into the Chrome Web Store or Partner Center fields. Character limits noted.

## Name (≤ 45 chars)

```
Navi · AI Browser Agent
```

## Short description (≤ 132 chars)

```
Let an AI client drive your browser: read real pages, click, type, scroll, page through. Local only.
```

(100 chars)

## Detailed description (Edge requires 250–10,000 chars)

```
Navi does not spin up "another browser in the cloud". It drives the window you are already logged into.

Classic browser automation launches a fresh browser with no logins, no bookmarks, and a captcha that ends the run. Navi takes the other road: open the side panel in the Chrome / Edge you already use, click connect, and an AI client (DeepSeek Harness, or anything that speaks MCP) can understand the current page and act on it.

What it does
· Reads the page: lists the visible buttons, inputs, links and tables, with their names and capabilities
· Acts on it: click, type, pick from dropdowns, press keys, scroll and paginate, switch tabs, control video playback and speed
· Reads content: body text, link lists, table data — for summarising or extraction
· Stays visible: every step appears in the side panel log — what was typed, what was clicked, how long it took

What it deliberately avoids
· Your credentials: cookies, passwords and captchas are never read; logging in stays manual
· Irreversible actions: pay, order, delete, send and submit targets are blocked by default until you approve
· Outbound reporting: the extension talks only to a local bridge process on your own machine (127.0.0.1). No external servers, no analytics, no ads

How to use
1. Run the open-source local bridge on your computer (one dependency-free node command)
2. Open the side panel until it reads "connected"
3. Just talk: "fill the search box and hit search"

Boundaries
· Built-in browser pages, the PDF viewer and the extension store forbid injection; the tool says so explicitly
· Page content is read only on request, only from the active tab; site access can be narrowed to "on click" or specific sites in chrome://extensions

Navi is open source — code, protocol and data flow are all public: https://github.com/AkameKaga/navi
```

## Category

```
Productivity
```

## Single purpose (CWS, one sentence)

```
Converts the user's current browser page into structured, AI-readable tools and executes the resulting actions only after asking for confirmation on irreversible ones.
```

## Permission justifications (copy each)

**storage**

```
Saves three settings: local bridge port, snapshot element limit, and auto-connect on panel open. No page content or action history is stored.
```

**tabs**

```
Identifies the active tab to show its title and URL in the side panel and to keep the panel in sync when the user switches tabs. Browsing history is not read.
```

**scripting**

```
Injects the content script into the active tab on the user's request, to build a snapshot of interactive elements and perform clicks, typing and scrolling. Only while the side panel is open and connected.
```

**sidePanel**

```
Renders the extension's only UI, the Navi side panel, which also serves as the visible on/off switch: closing it stops all command intake.
```

**Host permission `<all_urls>`**

```
The user may ask Navi to work on any website, so the extension must be able to cover any site. Behaviour is bounded: only the active tab is processed, only while the side panel is open and connected; no background scanning, no crawling, no bulk collection, and no data leaves the device.
```

## Privacy practices questionnaire

| Question | Answer |
| --- | --- |
| PII, health, financial/payment, authentication, personal communications, location, web history, user activity | No |
| Website content | No (processed locally; handed only to a program the user runs on the same machine; never transmitted off device) |
| Remote code | No |
| Selling data to third parties | No |
| Use unrelated to the single purpose | No |

## Test instructions

```
This extension is a client for a local bridge and contains no browsing of its own; it needs the companion open-source program to be functional. Please verify in a test environment with no sensitive data (about 2 minutes):

1) Install Node.js 18+, then:
   git clone https://github.com/AkameKaga/navi
   cd navi/bridge
   node server/main.mjs
   The terminal prints: 桥已就绪 http://127.0.0.1:47821

2) Click the extension icon to open the side panel. The status card changes from "未连接 DSH" (disconnected) to "已连上" (connected).

3) Open any normal web page (e.g. https://example.com); the panel header shows that page's title and URL.

4) To exercise the action path, connect the bridge to any MCP-capable client (stdio command: node /absolute/path/bridge/server/main.mjs) and ask the model to read the page.

Notes:
· Without the bridge running, the panel explicitly shows "cannot reach bridge" — that is intended behaviour, not a malfunction.
· The extension makes no external network requests; confirm in DevTools Network that only 127.0.0.1 appears.
· Cross-origin iframes, chrome:// pages, the PDF viewer and the extension store cannot be injected; they return a readable error, as designed.
```

## Screenshot plan (5 × 1280×800)

| # | Frame | Suggested caption |
| --- | --- | --- |
| 1 | Panel "connected" + current page card + two log rows | Connects instantly; every step visible |
| 2 | Expanded log row with duration and result | What was clicked, how long it took |
| 3 | Page with panel showing "running click" | The model decides, this side executes |
| 4 | Settings modal (port / snapshot limit / auto-connect) | Port and scope stay under your control |
| 5 | Risk gate: model asking to click "Place order" | Irreversible actions ask first |

## Search terms (Edge, up to 7)

```
browser automation, MCP, AI agent, web scraping, side panel, productivity, developer tools
```
