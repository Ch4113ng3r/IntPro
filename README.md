# IntPro: a web intercepting proxy that lives inside your browser

IntPro lets you **intercept, inspect, modify and replay** your browser's HTTP and HTTPS traffic, much
like a desktop intercepting proxy, but with:

* **No proxy settings.** It hooks into Chrome/Edge directly, so nothing in Windows or macOS network
  settings changes.
* **No CA certificate.** HTTPS is already decrypted inside the browser.
* **No admin rights and no installation** (standalone mode).
* **No internet access of its own.** No analytics, no update checks, no remote code.

It works in **Google Chrome** and **Microsoft Edge** (version 125 or newer) on Windows, macOS and Linux.

> **Use IntPro only on websites and applications you own or are explicitly authorised to test.**

---

## Contents

1. [Choose how to run IntPro](#1-choose-how-to-run-intpro)
2. [Option A: Extension (Developer mode available)](#option-a-extension-developer-mode-available)
3. [Option B: Standalone (Developer mode NOT available)](#option-b-standalone-developer-mode-not-available)
4. [Option C: Install without Developer mode via a store or IT policy](#option-c-install-without-developer-mode-via-a-store-or-it-policy)
5. [Using IntPro](#5-using-intpro)
6. [Saving and opening projects](#6-saving-and-opening-projects)
7. [Troubleshooting](#7-troubleshooting)
8. [Security and privacy](#8-security-and-privacy)
9. [Limitations](#9-limitations)
10. [For developers](#10-for-developers)

---

## 1. Choose how to run IntPro

| | **A. Extension** | **B. Standalone** | **C. Store / IT install** |
|---|---|---|---|
| Needs Developer mode | Yes | **No** | **No** |
| Installs anything | Loads the extension | **Nothing** | Extension from a store or by policy |
| Captures | Every tab in your normal browser profile | Every tab in a separate IntPro browser window | Every tab in your normal browser profile |
| Start it with | Toolbar icon | Double-click a launcher script | Toolbar icon |
| Your normal logins | Available | Not shared (separate profile) | Available |

Download or clone this repository first. Keep the folder structure as it is: the standalone page
loads its files from the `extension` folder.

```
IntPro/
├── extension/      ← the browser extension (Option A / C)
├── standalone/     ← launchers for the no-extension mode (Option B)
├── tests/          ← automated tests (developers only)
└── README.md
```

---

## Option A: Extension (Developer mode available)

### Chrome
1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the **`extension`** folder inside IntPro.
4. Click the puzzle-piece icon in the toolbar and **pin** IntPro.

### Edge
1. Open `edge://extensions`.
2. Turn on **Developer mode** (left side).
3. Click **Load unpacked** and select the **`extension`** folder.
4. Click the puzzle-piece icon and choose **Show in toolbar** for IntPro.

### Start using it
Click the IntPro icon. The popup has:
* **Capture traffic**: record traffic from all tabs.
* **Intercept**: hold requests and responses so you can edit them.
* **The current site** (shown by name): switch interception on or off for that website.
* **Open in window** (detached), **Tab**, or **Side panel**: opens the full IntPro interface.

While Capture is on, the browser shows a bar saying **"IntPro started debugging this browser"**.
That is expected: it is how IntPro sees traffic without a proxy. Pressing **Cancel** on that bar
turns Capture off. After changing the extension's files, press the reload icon on its card in the
extensions page.

---

## Option B: Standalone (Developer mode NOT available)

Use this on locked-down machines where you cannot turn on Developer mode or install extensions.
Nothing is installed and no administrator rights are needed. You only need Chrome or Edge already
installed, and most Windows machines have Edge, which ships with Windows 10 and 11.

### Windows
1. Copy the **whole IntPro folder** anywhere you can write to, for example `Documents\IntPro`.
2. Open `IntPro\standalone` and double-click one of these:

| Launcher | Uses |
|---|---|
| `start-intpro-windows.bat` | Chrome if installed, otherwise Edge |
| `start-intpro-edge-windows.bat` | Always Edge |
| `start-intpro-windows-powershell.bat` | Same as the first, but runs through PowerShell (an alternative if the first one misbehaves) |

3. If Windows SmartScreen shows "Windows protected your PC", click **More info → Run anyway**.

### macOS
1. Open `IntPro/standalone` in Finder.
2. Double-click **`start-intpro-mac.command`** (Chrome) or **`start-intpro-edge-mac.command`** (Edge).
3. The first time, macOS may refuse to open it. Right-click the file, choose **Open**, then **Open** again.

You can also run it from Terminal: `./standalone/start-intpro-mac.command`

### Linux
Start the browser yourself, then open the page:
```sh
google-chrome --user-data-dir="$HOME/.intpro-profile" --remote-debugging-port=0 \
  --remote-allow-origins=null --no-first-run about:blank &
sleep 2
PORT=$(sed -n 1p "$HOME/.intpro-profile/DevToolsActivePort")
WS=$(sed -n 2p "$HOME/.intpro-profile/DevToolsActivePort")
google-chrome --user-data-dir="$HOME/.intpro-profile" --new-window \
  "file://$PWD/standalone/IntPro.html#ws=ws://127.0.0.1:$PORT$WS"
```

### What happens
* A **separate browser window** opens with its own IntPro profile. It does not touch your normal
  browser profile, which can stay open at the same time.
* One window shows the **IntPro** tab. Browse in any other tab of that browser; everything appears in IntPro.
* Drag the IntPro tab out of the tab strip to give it its own window.
* You start logged out of every site. Logins you make in this browser are kept for next time.
* Profile folders: Windows `%LOCALAPPDATA%\IntPro\chrome-profile` (or `edge-profile`);
  macOS `~/Library/Application Support/IntPro/chrome-profile` (or `edge-profile`).
  Delete the folder to wipe all cookies and logins it holds.

### Stopping
Close all windows of that IntPro browser (on macOS: Cmd+Q while it is focused). Save your project
first, because history is kept in memory only (see [section 6](#6-saving-and-opening-projects)).

### Standalone-mode notes
* Repeater requests are sent from a background tab titled **"IntPro request sender"**. It closes by
  itself after 45 seconds of inactivity. Leave it alone.
* If you reopen the IntPro page from history or a bookmark, it shows **"Not connected"**. Close the
  IntPro browser and start it again with the launcher.

---

## Option C: Install without Developer mode via a store or IT policy

If you want the **extension** (your normal browser profile, toolbar icon) on machines where
Developer mode is off, the extension has to come from an official store or from your IT department:

| Route | How | Notes |
|---|---|---|
| **Chrome Web Store** | Upload the zipped `extension` folder as an *unlisted* or *private* item, then install it from its store link | Needs a one-time Chrome Web Store developer registration and passes Google's review. Extensions that use the `debugger` permission get closer review. |
| **Microsoft Edge Add-ons** | Upload the same zip in Microsoft Partner Center | Free developer registration. |
| **Company policy** | IT adds the store item ID to `ExtensionInstallForcelist` (Chrome) or the Edge equivalent | Works even when users can't install extensions themselves. |

To create the zip:
```sh
cd extension && zip -r ../IntPro-extension.zip . -x '.*'
```

Things that do **not** work without Developer mode: dragging a `.crx` or `.zip` file onto the
extensions page, and the old `--load-extension` command-line switch (current Chrome versions ignore it).

If none of these options are possible, use **Option B (standalone)**.

### When neither mode can work
Some organisations disable the browser's debugging features by policy (`DeveloperToolsAvailability`,
`RemoteDebuggingAllowed`, or the Edge equivalents). IntPro needs those features in every mode,
so it can't run there. The standalone launcher tells you when the debugging port could not be opened.

---

## 5. Using IntPro

The top bar has **Capture** and **Intercept** switches, the number of held items, and
**Save project / Open project** buttons.

### Proxy → Intercept
1. Turn on **Intercept** (top bar).
2. Choose what to hold: **Requests**, **Responses**, or both. Images, CSS, JavaScript and fonts are
   skipped by default (untick **Skip static files** to hold them too).
3. Load a page. Held items queue up; select one to see its raw text.
4. Edit anything: method, URL, headers, cookies and body, or for responses the status, headers and body.
5. Click **Forward** (Ctrl/Cmd+Enter) to send it on, or **Drop** to block it.
   **Forward all** releases everything. Turning Intercept off also releases everything.
6. **Send to Repeater** copies a held request into Repeater.

### Proxy → HTTP history
Every request with method, host, path, status, size, MIME type and timing.
* **Filter** box: free text, or terms like `status:4`, `method:POST`, `host:api`, `ext:json`.
  Prefix with `-` to exclude, for example `-ext:png`. Terms can be combined.
* **Search** looks inside the full request and response text.
* Click a column header to sort by it. ↑ and ↓ move through rows.
* **Right-click** a row to send it to Repeater or Comparer, copy its URL or a curl command, add a highlight
  colour or comment, or delete it.
* Edited items show both the **original** and the **edited** version.
* **Export** saves the currently filtered rows as JSON.

### Proxy → WebSockets history
Every WebSocket frame sent (→) and received (←), with a filter and a detail view.

### Proxy → Match & replace
Rules that change traffic automatically: request headers, request body, request first line,
response headers and response body. Plain text or regular expressions. Examples:
* Request header, match empty, replace `X-Test: 1`: adds a header to every request.
* Request header, match `^User-Agent:.*$` (regex), replace `User-Agent: IntPro`: replaces a header.

### Target → Site map
A tree of every host and path seen. Click a node to list its requests and view them.

### Target → Scope
Chooses which sites **Intercept** may hold:
* **All sites except those switched off** (default), or **only the sites listed**.
* Add a site such as `example.com` (also covers its subdomains), then switch it on or off.
* The popup's site switch does the same for the current tab.

Traffic from every site is still recorded in history; scope only affects interception.

### Repeater
Edit a request and send it as many times as you like.
1. Send a request here from Intercept, History or the Site map, or type one. Each one opens in its own tab.
2. Set **Target** (for example `https://example.com`), edit the request, and press **Send** (Ctrl/Cmd+Enter).
3. Use **‹** and **›** to step through earlier sends in that tab.
4. Options: **Follow redirects**, **Pretty** JSON view, **Copy as curl**, send to **Comparer**.
5. Double-click a tab to rename it.

Method, headers (including Cookie and Authorization) and body go out exactly as written. The
browser always sets `Host` from the Target field and computes `Content-Length` itself.

### Decoder
Encode, decode and hash text: URL, Base64, Base64url, HTML entities, hex, Unicode escapes,
JWT (header and payload), MD5, SHA-1, SHA-256, SHA-384, SHA-512, upper/lower case, reverse and
JSON pretty-print. **Output → input** lets you chain operations.

### Comparer
Paste or send two items (requests or responses) and compare them **by lines** or **by words**.
Differences are highlighted.

### Settings
Maximum history size, maximum stored body size, the option to reload a new tab once if its first
request left before IntPro was ready, settings-only export, and reset to defaults.

### Keyboard shortcuts
| Keys | Action |
|---|---|
| Ctrl/Cmd+Enter | Forward (Intercept) / Send (Repeater) |
| Ctrl/Cmd+S | Save project |
| Ctrl/Cmd+O | Open project |
| ↑ / ↓ | Move through history rows |
| Esc | Close menus |

---

## 6. Saving and opening projects

IntPro keeps history in memory. It is lost when the browser closes, so **save your project**.

**Save project** (top bar or Ctrl/Cmd+S) downloads one `.json` file containing:
* HTTP history, including request and response bodies, edits with their originals, comments and highlights
* WebSockets history
* every Repeater tab with its send history and responses
* Comparer and Decoder contents
* scope sites, match & replace rules and options

**Open project** (top bar or Ctrl/Cmd+O) loads a project file. If IntPro already has data, you choose:
* **Replace current work**: everything is replaced by the file's contents.
* **Add to current work**: the file's history, WebSocket frames and Repeater tabs are appended,
  and your current settings are kept.

Project files work in both modes and in both browsers. Items held in Intercept are live traffic and
are not saved.

> Project files can contain cookies, session tokens and passwords from the traffic you captured.
> Store them as carefully as passwords and **never commit them to a public repository**.

---

## 7. Troubleshooting

| Problem | Fix |
|---|---|
| No traffic appears | Check that **Capture** is on. Reload tabs that were open before IntPro started. Browser pages such as `chrome://` and the Web Store can't be captured. |
| A page's very first request was not held | Leave *reload a new tab once* on in Settings, or simply reload the page. |
| "Not connected to Chrome" (standalone) | Start IntPro with the launcher, not from a bookmark. Close the IntPro browser and run the launcher again. |
| Launcher says an IntPro window is already open | Switch to it, or close it and run the launcher again. If an IntPro browser is still running, the launcher reuses it and just opens the IntPro tab again. |
| Launcher says the browser is running but its port isn't reachable | On macOS, closing windows doesn't quit the browser. Click the IntPro browser in the Dock, press Cmd+Q, then run the launcher again. |
| Launcher says the debugging port did not open | Close all IntPro browser windows and retry. If it still fails, your organisation blocks remote debugging. |
| Windows: the `.bat` file is blocked or closes straight away | Try `start-intpro-windows-powershell.bat`. If scripts are blocked entirely, ask IT. |
| macOS: "cannot be opened because it is from an unidentified developer" | Right-click the file, choose **Open**, then **Open**. |
| Repeater says "sender detached" | Send again; the sender restarts automatically. |
| "IntPro started debugging this browser" bar | Expected while Capture is on. Turn Capture off to remove it. |
| Side panel option does nothing | Your browser version doesn't support it; use **Open in window** instead. |

---

## 8. Security and privacy

* IntPro makes **no network connections of its own**. Only the pages you browse and the requests you
  send from Repeater go out. It contains no analytics, telemetry, update checks or remote code,
  and it has no external dependencies.
* All captured data stays in your browser's memory until you save a project file.
* Captured content is always displayed as plain text. A malicious page or a hostile project file
  can't run code inside IntPro.
* **Extension mode** opens no network ports.
* **Standalone mode** opens a debugging port on `127.0.0.1` (this computer only; the network
  can't reach it). While the IntPro browser is open, **other programs running on the same
  computer**, including programs run by other users logged in to it, could connect to that port and
  control that browser, including reading its cookies. To stay safe:
  * use the IntPro browser for testing only, not for personal or important accounts;
  * close it when you're done, which closes the port;
  * on shared or Remote Desktop machines, prefer extension mode.

---

## 9. Limitations

These limits come from running inside the browser:
* Only traffic from the browser that IntPro is attached to is captured, not other applications.
* The browser decides `Host`, `Content-Length` and connection headers, and HTTP/1.1 versus HTTP/2.
* Binary request bodies can't be edited as text.
* Automated attack tools (Intruder-style brute forcing or fuzzing) and Sequencer are not included.

---

## 10. For developers

### How it works
IntPro uses the Chrome DevTools Protocol (CDP), the same interface the browser's own developer tools use:
* the **Network** domain records traffic for history;
* the **Fetch** domain pauses requests and responses for interception and match & replace;
* **Target auto-attach** covers iframes and workers;
* Repeater requests are issued from a separate sender page and captured at the response stage,
  so redirects are reported rather than followed.

One engine (`extension/engine/engine.js`) runs on two platform adapters:
* `platform-chrome.js`: extension mode, via the `chrome.debugger` API;
* `platform-cdp.js`: standalone mode, via a WebSocket to the browser's local debugging port.

The UI (`extension/ui/`) is the same in both modes. All scripts are plain JavaScript without a build
step, so the standalone page can load them straight from disk.

### Project layout
```
extension/
  manifest.json        MV3 manifest
  background.js        service worker: engine + message relay
  engine/              engine and platform adapters
  lib/http.js          raw HTTP parsing/building helpers
  ui/                  main IntPro interface
  popup/               toolbar popup
  offscreen/           blank page used to send Repeater requests
  icons/
standalone/
  IntPro.html, standalone.js, sender.html
  start-intpro-*.command / *.bat / *.ps1   launchers
tests/
  cdp.mjs, server.mjs, run.sh, engine.test.mjs, ui.test.mjs
```

### Running the tests
Needs Node.js 18+ and Google Chrome. There are no npm dependencies. The tests use a throwaway browser
profile and a local test server on 127.0.0.1.
```sh
tests/run.sh engine.test.mjs                    # engine (extension mode)
tests/run.sh ui.test.mjs                        # full UI (extension mode)
INTPRO_STANDALONE=1 tests/run.sh ui.test.mjs    # full UI (standalone mode)
```
`tests/cdp.mjs` points at the macOS Chrome location; change `CHROME` there for other systems.
