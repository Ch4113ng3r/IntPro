// IntPro user interface. Runs in the extension (talks to the service worker) and in standalone
// mode (talks to an engine running in the same page via window.IntProBackend).
// All traffic data is inserted with textContent / form values, never as HTML.
(function () {
'use strict';
const H = IntPro.http;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids) if (k != null) e.append(k);
  return e;
}

// ---------------------------------------------------------------- backend connection

const backend = window.IntProBackend || (() => {
  const subs = new Set();
  let port;
  const connect = () => {
    port = chrome.runtime.connect({ name: 'ui' });
    port.onMessage.addListener((m) => subs.forEach((f) => f(m)));
    port.onDisconnect.addListener(() => setTimeout(() => { connect(); subs.forEach((f) => f({ ev: 'reconnect' })); }, 400));
  };
  connect();
  setInterval(() => { try { port.postMessage('ping'); } catch { /* reconnecting */ } }, 20000);
  return {
    mode: 'extension',
    call: (cmd, extra) => chrome.runtime.sendMessage({ cmd, ...extra }),
    subscribe: (f) => subs.add(f),
  };
})();
const call = async (cmd, extra) => {
  const r = await backend.call(cmd, extra);
  return r === undefined ? { error: 'No reply from IntPro engine' } : r;
};
const MODE = backend.mode;
const UI_MODE = new URLSearchParams(location.search).get('mode') || (MODE === 'extension' ? 'panel' : 'standalone');

const store = {
  get(k, d) { try { const v = localStorage.getItem('intpro.ui.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('intpro.ui.' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};

// ---------------------------------------------------------------- markup

$('#app').innerHTML = `
<header class="top">
  <div class="brand"><img src="${MODE === 'extension' ? '../icons/icon32.png' : '../extension/icons/icon32.png'}" alt="">IntPro <small id="modeLbl"></small></div>
  <nav class="tabs" id="tabs">
    <button data-tab="proxy" class="on">Proxy</button>
    <button data-tab="target">Target</button>
    <button data-tab="repeater">Repeater</button>
    <button data-tab="decoder">Decoder</button>
    <button data-tab="comparer">Comparer</button>
    <button data-tab="settings">Settings</button>
  </nav>
  <div class="status">
    <label title="Record traffic from all tabs"><input type="checkbox" class="switch" id="capture"><span class="lbl">Capture</span></label>
    <label title="Hold requests/responses for editing"><input type="checkbox" class="switch hot" id="intercept"><span class="lbl">Intercept</span></label>
    <span class="pill" id="held" hidden></span>
    <button id="pSave" title="Save everything (history, WebSockets, Repeater, Comparer, Decoder, settings) to a file. Ctrl/Cmd+S">Save project</button>
    <button id="pOpen" title="Open a saved project file. Ctrl/Cmd+O">Open project</button>
    <input type="file" id="pFile" accept=".json,application/json" hidden>
    <button id="detach" title="Open IntPro in its own window">Detach ⧉</button>
  </div>
</header>
<div class="banner" id="banner" hidden></div>
<main>
<section class="tab on" id="tab-proxy">
  <div class="subnav">
    <button data-sub="intercept" class="on">Intercept</button>
    <button data-sub="history">HTTP history</button>
    <button data-sub="ws">WebSockets history</button>
    <button data-sub="rules">Match &amp; replace</button>
  </div>
  <div class="sub on" id="sub-intercept">
    <div class="toolbar">
      <button id="iForward" class="primary" title="Ctrl/Cmd+Enter">Forward</button>
      <button id="iDrop">Drop</button>
      <button id="iForwardAll">Forward all</button>
      <button id="iRepeater">Send to Repeater</button>
      <span class="sep"></span>
      <label><input type="checkbox" id="iReq"> Requests</label>
      <label><input type="checkbox" id="iRes"> Responses</label>
      <label title="Never hold images, CSS, JS and fonts"><input type="checkbox" id="iStatic"> Skip static files</label>
      <span class="grow"></span><span id="iInfo" class="muted"></span>
    </div>
    <div class="split h stack">
      <div class="list" id="qList" style="flex:0 0 300px"></div>
      <div class="pane fill"><textarea id="qEditor" spellcheck="false" disabled aria-label="Held message"></textarea></div>
    </div>
  </div>
  <div class="sub" id="sub-history">
    <div class="toolbar">
      <input type="search" id="hFilter" placeholder="Filter, e.g. api status:4 method:POST -ext:png">
      <label><input type="checkbox" id="hScope"> In scope only</label>
      <label><input type="checkbox" id="hStatic"> Hide static</label>
      <span class="sep"></span>
      <input type="search" id="hSearch" placeholder="Search in requests &amp; responses">
      <button id="hSearchBtn">Search</button>
      <span class="grow"></span><span id="hCount" class="muted"></span>
      <button id="hExport">Export</button><button id="hClear">Clear</button>
    </div>
    <div class="split v">
      <div class="table" id="hTable" style="flex:0 0 45%">
        <div class="thead" id="hHead"></div>
        <div class="tbody" id="hBody" tabindex="0"><div id="hSpacer"></div></div>
      </div>
      <div class="split h stack fill">
        <div class="pane"><div class="phead"><b>Request</b>
          <span class="seg" id="hReqSeg" hidden><button data-v="edited" class="on">Edited</button><button data-v="orig">Original</button></span>
          <span class="grow"></span><button id="hToRep" disabled>Repeater</button><button id="hCmpReq" disabled>Comparer</button><button id="hCurl" disabled>Copy as curl</button></div>
          <textarea id="hReq" readonly spellcheck="false" aria-label="Request"></textarea></div>
        <div class="pane"><div class="phead"><b>Response</b>
          <span class="seg" id="hResSeg" hidden><button data-v="edited" class="on">Edited</button><button data-v="orig">Original</button></span>
          <span class="grow"></span><span class="stat" id="hResStat"></span><button id="hCmpRes" disabled>Comparer</button></div>
          <textarea id="hRes" readonly spellcheck="false" aria-label="Response"></textarea></div>
      </div>
    </div>
  </div>
  <div class="sub" id="sub-ws">
    <div class="toolbar"><input type="search" id="wsFilter" placeholder="Filter frames"><span class="grow"></span><span id="wsCount" class="muted"></span><button id="wsClear">Clear</button></div>
    <div class="split v">
      <div class="table" id="wsTable" style="flex:0 0 50%">
        <div class="thead" id="wsHead"></div>
        <div class="tbody" id="wsBody" tabindex="0"><div id="wsSpacer"></div></div>
      </div>
      <div class="pane fill"><div class="phead"><b>Frame</b><span class="grow"></span><span class="stat" id="wsStat"></span></div><textarea id="wsData" class="wrap" readonly spellcheck="false" aria-label="Frame data"></textarea></div>
    </div>
  </div>
  <div class="sub" id="sub-rules">
    <div class="form">
      <h3>Match &amp; replace</h3>
      <p>Rules are applied automatically to every request or response as it passes through, whether or not Intercept is on.
      For header rules, an empty <i>Match</i> adds the <i>Replace</i> text as a new header (<code>Name: value</code>); an empty <i>Replace</i> removes matching headers.</p>
      <div class="grid" id="rulesGrid"></div>
      <div class="row"><button id="ruleAdd">Add rule</button><span class="muted" id="ruleNote"></span></div>
    </div>
  </div>
</section>

<section class="tab" id="tab-target">
  <div class="subnav"><button data-sub="sitemap" class="on">Site map</button><button data-sub="scope">Scope</button></div>
  <div class="sub on" id="sub-sitemap">
    <div class="toolbar"><input type="search" id="smFilter" placeholder="Filter hosts"><label><input type="checkbox" id="smScope"> In scope only</label><span class="grow"></span><span class="muted">Built from HTTP history</span></div>
    <div class="split h stack">
      <div class="list tree" id="smTree" style="flex:0 0 320px"></div>
      <div class="split v fill">
        <div class="list" id="smItems" style="flex:0 0 35%"></div>
        <div class="split h stack fill">
          <div class="pane"><div class="phead"><b>Request</b><span class="grow"></span><button id="smToRep" disabled>Repeater</button></div><textarea id="smReq" readonly spellcheck="false" aria-label="Request"></textarea></div>
          <div class="pane"><div class="phead"><b>Response</b></div><textarea id="smRes" readonly spellcheck="false" aria-label="Response"></textarea></div>
        </div>
      </div>
    </div>
  </div>
  <div class="sub" id="sub-scope">
    <div class="form">
      <h3>Which sites can be intercepted</h3>
      <p>Traffic from every site is always recorded in HTTP history. These settings decide which sites Intercept will hold.</p>
      <div class="row"><label><input type="radio" name="scopeMode" value="all"> All sites, except those switched off below</label></div>
      <div class="row"><label><input type="radio" name="scopeMode" value="include"> Only the sites switched on below</label></div>
      <h3>Sites</h3>
      <p>A site entry also covers its subdomains (<code>example.com</code> covers <code>api.example.com</code>). <code>*</code> wildcards work, e.g. <code>*.internal.test</code>.</p>
      <div class="row"><input type="text" id="siteInput" placeholder="example.com" style="width:260px"><button id="siteOn">Intercept on</button><button id="siteOff">Intercept off</button></div>
      <div class="grid" id="sitesGrid"></div>
    </div>
  </div>
</section>

<section class="tab" id="tab-repeater">
  <div class="rtabs" id="rTabs"></div>
  <div class="toolbar">
    <button id="rSend" class="primary" title="Ctrl/Cmd+Enter">Send</button>
    <button id="rBack" title="Previous request in this tab">‹</button><button id="rFwd" title="Next request in this tab">›</button>
    <span class="sep"></span>
    <label for="rTarget">Target</label><input type="text" id="rTarget" placeholder="https://example.com" style="flex:0 1 320px">
    <label title="Follow 3xx responses automatically"><input type="checkbox" id="rFollow"> Follow redirects</label>
    <span class="grow"></span><span class="stat" id="rStat"></span>
  </div>
  <div class="split h stack">
    <div class="pane"><div class="phead"><b>Request</b><span class="grow"></span><button id="rCmpReq">Comparer</button><button id="rCurl">Copy as curl</button></div><textarea id="rReq" spellcheck="false" aria-label="Repeater request"></textarea></div>
    <div class="pane"><div class="phead"><b>Response</b><label><input type="checkbox" id="rPretty"> Pretty</label><span class="grow"></span><button id="rCmpRes">Comparer</button></div><textarea id="rRes" readonly spellcheck="false" aria-label="Repeater response"></textarea></div>
  </div>
</section>

<section class="tab" id="tab-decoder">
  <div class="toolbar">
    <select id="dOp" aria-label="Operation">
      <optgroup label="Encode"><option value="url">URL encode</option><option value="urlall">URL encode all characters</option><option value="b64">Base64 encode</option><option value="b64url">Base64url encode</option><option value="html">HTML encode</option><option value="hex">Hex encode</option><option value="uni">Unicode escape (\\uXXXX)</option></optgroup>
      <optgroup label="Decode"><option value="-url">URL decode</option><option value="-b64">Base64 / Base64url decode</option><option value="-html">HTML decode</option><option value="-hex">Hex decode</option><option value="-uni">Unicode unescape</option><option value="jwt">JWT decode</option></optgroup>
      <optgroup label="Hash"><option value="md5">MD5</option><option value="SHA-1">SHA-1</option><option value="SHA-256">SHA-256</option><option value="SHA-384">SHA-384</option><option value="SHA-512">SHA-512</option></optgroup>
      <optgroup label="Text"><option value="upper">Upper case</option><option value="lower">Lower case</option><option value="rev">Reverse</option><option value="json">Pretty-print JSON</option></optgroup>
    </select>
    <button id="dApply" class="primary">Apply</button>
    <button id="dChain" title="Move the output into the input to apply another step">Output → input</button>
    <span class="grow"></span><span class="stat" id="dStat"></span>
  </div>
  <div class="split v">
    <div class="pane"><div class="phead"><b>Input</b></div><textarea id="dIn" class="wrap" spellcheck="false" aria-label="Decoder input"></textarea></div>
    <div class="pane"><div class="phead"><b>Output</b><span class="grow"></span><button id="dCopy">Copy</button></div><textarea id="dOut" class="wrap" readonly spellcheck="false" aria-label="Decoder output"></textarea></div>
  </div>
</section>

<section class="tab" id="tab-comparer">
  <div class="toolbar">
    <span class="seg" id="cMode"><button data-v="lines" class="on">Lines</button><button data-v="words">Words</button></span>
    <button id="cRun" class="primary">Compare</button><button id="cSwap">Swap</button><button id="cClear">Clear</button>
    <span class="grow"></span><span class="stat" id="cStat"></span>
  </div>
  <div class="split v">
    <div class="split h stack" style="flex:0 0 40%">
      <div class="pane"><div class="phead"><b>Item 1</b><span class="stat" id="cLenA"></span></div><textarea id="cA" spellcheck="false" aria-label="Item 1"></textarea></div>
      <div class="pane"><div class="phead"><b>Item 2</b><span class="stat" id="cLenB"></span></div><textarea id="cB" spellcheck="false" aria-label="Item 2"></textarea></div>
    </div>
    <div class="pane fill"><div class="phead"><b>Differences</b></div><div class="diff" id="cOut"><div class="s muted">Paste or send two items, then press Compare.</div></div></div>
  </div>
</section>

<section class="tab" id="tab-settings">
  <div class="form">
    <h3>Mode</h3>
    <p id="setMode"></p>
    <div class="row" id="openRow"><button data-open="window">Open in window</button><button data-open="tab">Open in tab</button><button data-open="panel">Open in side panel</button></div>
    <h3>Capture</h3>
    <div class="row"><label><input type="checkbox" id="sReload"> When a new tab's first request leaves before IntPro attaches and Intercept is on, reload that tab once so it can be held</label></div>
    <div class="row"><label>Keep at most <input type="number" id="sHist" min="100" max="50000" step="100" style="width:90px"> history items</label></div>
    <div class="row"><label>Store response bodies up to <input type="number" id="sBody" min="64" max="20480" step="64" style="width:90px"> KB each</label></div>
    <h3>Project</h3>
    <p>A project file holds everything: HTTP history (bodies, edits, comments, highlights), WebSockets history, Repeater tabs with their send history, Comparer and Decoder contents, scope, rules and options. Use <b>Save project</b> / <b>Open project</b> at the top at any time (Ctrl/Cmd+S, Ctrl/Cmd+O). Opening a project can replace your current work or be added to it. Held intercept items are live traffic and are not saved.</p>
    <div class="row"><button id="sSave">Save project</button><button id="sImport">Open project…</button><button id="sExport">Export settings only</button><button id="sReset">Reset to defaults</button></div>
    <h3>Privacy</h3>
    <p>IntPro keeps everything in this browser. It sends nothing anywhere except the requests you browse or send yourself, and it loads no remote code.</p>
  </div>
</section>
</main>
<div id="toast" role="status"></div>`;

// ---------------------------------------------------------------- common helpers

let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const t = el('textarea'); t.value = text; document.body.append(t); t.select();
    document.execCommand('copy'); t.remove();
  }
  toast('Copied');
}

function download(name, data) {
  const url = URL.createObjectURL(new Blob(Array.isArray(data) ? data : [data], { type: 'application/json' }));
  const a = el('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// rAF pauses in hidden tabs; a short timer keeps lists current even when IntPro is in the background
const soon = (fn) => setTimeout(fn, 30);
const fmtTime = (ts) => new Date(ts).toLocaleTimeString([], { hour12: false });

function seg(node, onChange) {
  node.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    $$('button', node).forEach((x) => x.classList.toggle('on', x === b));
    onChange(b.dataset.v);
  });
}
const segValue = (node) => $('button.on', node).dataset.v;
function segSet(node, v) { $$('button', node).forEach((x) => x.classList.toggle('on', x.dataset.v === v)); }

// Draggable dividers between the children of every .split
for (const split of $$('.split')) {
  const kids = [...split.children];
  for (let i = 1; i < kids.length; i++) {
    const d = el('div', { class: 'divider', role: 'separator' });
    split.insertBefore(d, kids[i]);
    d.addEventListener('pointerdown', (e) => {
      const first = kids[i - 1];
      const vertical = getComputedStyle(split).flexDirection === 'column';
      const start = vertical ? e.clientY : e.clientX;
      const size = vertical ? first.getBoundingClientRect().height : first.getBoundingClientRect().width;
      const total = vertical ? split.clientHeight : split.clientWidth;
      d.setPointerCapture(e.pointerId);
      const move = (ev) => {
        const next = Math.max(60, Math.min(total - 60, size + (vertical ? ev.clientY : ev.clientX) - start));
        first.style.flex = `0 0 ${next}px`;
      };
      d.addEventListener('pointermove', move);
      d.addEventListener('pointerup', () => d.removeEventListener('pointermove', move), { once: true });
    });
  }
}

// Context menu
let menuEl = null;
function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } }
function openMenu(x, y, items) {
  closeMenu();
  menuEl = el('div', { class: 'menu', role: 'menu' });
  for (const it of items) {
    if (it === '-') { menuEl.append(el('hr')); continue; }
    if (it.swatches) {
      const row = el('div', { class: 'swatches' });
      for (const c of it.swatches) {
        row.append(el('button', { title: c || 'none', style: c ? `background:var(--hl-${c})` : '', onclick: () => { closeMenu(); it.pick(c); } }, c ? null : '×'));
      }
      menuEl.append(row);
      continue;
    }
    menuEl.append(el('button', { role: 'menuitem', text: it.label, onclick: () => { closeMenu(); it.run(); } }));
  }
  document.body.append(menuEl);
  const r = menuEl.getBoundingClientRect();
  menuEl.style.left = Math.min(x, innerWidth - r.width - 6) + 'px';
  menuEl.style.top = Math.min(y, innerHeight - r.height - 6) + 'px';
}
document.addEventListener('pointerdown', (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });

// Tabs
function showTab(name) {
  $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  $$('main > .tab').forEach((t) => t.classList.toggle('on', t.id === 'tab-' + name));
  store.set('tab', name);
  if (name === 'target') renderSiteMap();
  if (name === 'proxy') soon(() => { renderHistory(); renderWs(); });
}
function showSub(section, name) {
  const sec = $('#tab-' + section);
  $$('.subnav button', sec).forEach((b) => b.classList.toggle('on', b.dataset.sub === name));
  $$('.sub', sec).forEach((s) => s.classList.toggle('on', s.id === 'sub-' + name));
  store.set('sub-' + section, name);
  if (name === 'history') soon(renderHistory);
  if (name === 'ws') soon(renderWs);
}
$('#tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); });
for (const sec of $$('main > .tab')) {
  const nav = $('.subnav', sec);
  if (nav) nav.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) showSub(sec.id.slice(4), b.dataset.sub); });
}

// ---------------------------------------------------------------- state

const S = {
  settings: null,
  queue: [], selQ: null,
  rows: [], byId: new Map(), filtered: [], selH: null, detail: null, searchIds: null,
  sort: store.get('sort', { key: 'id', desc: false }),
  ws: [], wsFiltered: [], selWs: null,
};

// ---------------------------------------------------------------- top bar & settings

function applySettings(st) {
  S.settings = st;
  $('#capture').checked = st.captureOn;
  $('#intercept').checked = st.interceptOn;
  $('#iReq').checked = st.interceptRequests;
  $('#iRes').checked = st.interceptResponses;
  $('#iStatic').checked = st.skipStatic;
  $('#sReload').checked = st.reloadMissed;
  if (document.activeElement !== $('#sHist')) $('#sHist').value = st.historyMax;
  if (document.activeElement !== $('#sBody')) $('#sBody').value = Math.round(st.bodyMax / 1024);
  $$('input[name=scopeMode]').forEach((r) => (r.checked = r.value === st.scopeMode));
  renderSites();
  if (!rulesEditing) renderRules();
  updateBanner();
  scheduleHistory();
}

function updateBanner() {
  const b = $('#banner');
  const st = S.settings;
  let text = '';
  if (connState === 'duplicate') text = 'IntPro is already open in another tab of this browser. Use that tab; this one is inactive and can be closed.';
  else if (connState === 'disconnected') text ='Not connected to Chrome. Start IntPro with the launcher script (see README), then reload this page.';
  else if (st && !st.captureOn) text = 'Capture is off: traffic is not being recorded or intercepted.';
  else if (st && st.interceptOn && !st.interceptRequests && !st.interceptResponses) text = 'Intercept is on, but neither requests nor responses are selected.';
  b.hidden = !text;
  b.textContent = text;
}

const setSettings = (patch) => call('settings:set', { patch }).then((r) => { if (r && r.error) toast(r.error); });
$('#capture').onchange = (e) => setSettings({ captureOn: e.target.checked });
$('#intercept').onchange = (e) => setSettings({ interceptOn: e.target.checked });
$('#iReq').onchange = (e) => setSettings({ interceptRequests: e.target.checked });
$('#iRes').onchange = (e) => setSettings({ interceptResponses: e.target.checked });
$('#iStatic').onchange = (e) => setSettings({ skipStatic: e.target.checked });
$('#sReload').onchange = (e) => setSettings({ reloadMissed: e.target.checked });
$('#sHist').onchange = (e) => setSettings({ historyMax: Math.max(100, Math.min(50000, Number(e.target.value) || 5000)) });
$('#sBody').onchange = (e) => setSettings({ bodyMax: Math.max(64, Math.min(20480, Number(e.target.value) || 2048)) * 1024 });
$$('input[name=scopeMode]').forEach((r) => (r.onchange = () => setSettings({ scopeMode: r.value })));

$('#detach').onclick = () => call('open', { mode: 'window' }).then(() => { if (UI_MODE === 'tab') window.close(); });
$('#detach').hidden = MODE !== 'extension' || UI_MODE === 'window';
$('#openRow').hidden = MODE !== 'extension';
$$('#openRow button').forEach((b) => (b.onclick = async () => {
  if (b.dataset.open === 'panel') {
    const w = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
    if (w) await chrome.sidePanel.open({ windowId: w.id }).catch((e) => toast(e.message));
  } else await call('open', { mode: b.dataset.open });
}));
$('#modeLbl').textContent = MODE === 'extension' ? '' : 'standalone';
$('#setMode').textContent = MODE === 'extension'
  ? 'Extension mode: IntPro captures every tab of this Chrome profile through Chrome\'s debugger API. No proxy settings are used. Chrome shows a "started debugging this browser" bar while capture is on; pressing Cancel on it turns capture off.'
  : 'Standalone mode: no extension is installed. IntPro drives the Chrome window that the launcher started, through Chrome\'s local debugging connection (127.0.0.1 only). No proxy settings are used. Settings are kept in this page\'s local storage.';

const PROJECT_KEYS = ['interceptRequests', 'interceptResponses', 'scopeMode', 'sites', 'skipStatic', 'rules', 'historyMax', 'bodyMax', 'reloadMissed'];
function projectSettings() {
  const out = {};
  for (const k of PROJECT_KEYS) out[k] = S.settings[k];
  return out;
}
function cleanSettings(data) {
  const patch = {};
  for (const k of PROJECT_KEYS) if (data && k in data) patch[k] = data[k];
  if (patch.sites && !Array.isArray(patch.sites)) throw new Error('sites must be a list');
  if (patch.rules && !Array.isArray(patch.rules)) throw new Error('rules must be a list');
  if (patch.sites) patch.sites = patch.sites.filter((s) => s && typeof s === 'object').map((s) => ({ pattern: H.normalizeSite(String(s.pattern || '')), enabled: !!s.enabled })).filter((s) => s.pattern);
  if (patch.rules) patch.rules = patch.rules.filter((r) => r && typeof r === 'object').map(cleanRule);
  for (const k of ['interceptRequests', 'interceptResponses', 'skipStatic', 'reloadMissed']) if (k in patch) patch[k] = !!patch[k];
  if ('scopeMode' in patch && !['all', 'include'].includes(patch.scopeMode)) delete patch.scopeMode;
  if ('historyMax' in patch) patch.historyMax = Math.max(100, Math.min(50000, Number(patch.historyMax) || 5000));
  if ('bodyMax' in patch) patch.bodyMax = Math.max(65536, Math.min(20971520, Number(patch.bodyMax) || 2097152));
  return patch;
}
$('#sExport').onclick = () => download('intpro-settings.json', JSON.stringify({ intpro: 1, ...projectSettings() }, null, 2));
$('#sReset').onclick = () => {
  if (!confirm('Reset all settings, sites and rules to defaults?')) return;
  setSettings({ interceptOn: false, interceptRequests: true, interceptResponses: false, scopeMode: 'all', sites: [], skipStatic: true, rules: [], historyMax: 5000, bodyMax: 2097152, reloadMissed: true });
};

// ---------------------------------------------------------------- intercept

function renderQueue() {
  const n = S.queue.length;
  $('#held').hidden = !n;
  $('#held').textContent = `${n} held`;
  $('#tabs [data-tab=proxy]').textContent = n ? `Proxy (${n})` : 'Proxy';
  if (!S.queue.find((q) => q.qid === S.selQ)) selectQ(n ? S.queue[0].qid : null);
  const list = $('#qList');
  list.replaceChildren();
  if (!n) {
    const on = S.settings && S.settings.interceptOn;
    list.append(el('div', { class: 'empty', text: on ? 'Intercept is on. Waiting for traffic…' : 'Intercept is off. Turn it on (top right) to hold requests here.' }));
  }
  for (const q of S.queue) {
    list.append(el('div', { class: 'item' + (q.qid === S.selQ ? ' sel' : ''), onclick: () => { selectQ(q.qid); renderQueue(); } },
      el('span', { class: 'tag ' + (q.kind === 'request' ? 'req' : 'res'), text: q.kind === 'request' ? 'REQ' : 'RES' }),
      el('span', { class: 'u', text: `${q.method} ${q.url}`, title: q.url })));
  }
  const has = !!S.selQ;
  ['#iForward', '#iDrop', '#iRepeater'].forEach((s) => ($(s).disabled = !has));
  $('#iForwardAll').disabled = !n;
}

function selectQ(qid) {
  if (qid === S.selQ) return;
  S.selQ = qid;
  const q = S.queue.find((x) => x.qid === qid);
  const ed = $('#qEditor');
  ed.disabled = !q;
  ed.value = q ? q.raw : '';
  $('#iInfo').textContent = q ? `${q.kind === 'request' ? 'Request to' : 'Response from'} ${q.scheme}://${q.host}${q.noBody ? ' (no editable body)' : ''}` : '';
}

async function forwardSel() {
  const qid = S.selQ;
  if (!qid) return;
  const r = await call('queue:forward', { qid, raw: $('#qEditor').value });
  if (!r.ok) toast(r.error || 'Could not forward');
}
$('#iForward').onclick = forwardSel;
$('#iDrop').onclick = () => S.selQ && call('queue:drop', { qid: S.selQ });
$('#iForwardAll').onclick = () => call('queue:forwardAll');
$('#iRepeater').onclick = () => {
  const q = S.queue.find((x) => x.qid === S.selQ);
  if (!q) return;
  if (q.kind === 'request') toRepeater({ raw: $('#qEditor').value, target: `${q.scheme}://${q.host}` });
  else toast('Only requests can be sent to Repeater');
};
$('#qEditor').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); forwardSel(); } });

// ---------------------------------------------------------------- HTTP history

const ROW = 22;
const H_COLS = [
  ['id', '#', 'num'], ['host', 'Host', ''], ['method', 'Method', ''], ['path', 'URL', ''],
  ['hasParams', 'Params', 'opt'], ['edited', 'Edited', 'opt'], ['status', 'Status', 'num st'],
  ['length', 'Length', 'num'], ['mime', 'MIME', 'opt'], ['ext', 'Ext', 'opt'], ['timeMs', 'Time ms', 'num opt'], ['comment', 'Comment', 'opt'],
];
$('#hHead').replaceChildren(...H_COLS.map(([k, label, cls]) => el('div', { 'data-k': k, class: cls.replace(/\bnum\b|\bst\b/g, '').trim(), text: label, title: 'Sort by ' + label })));
function markSort() { $$('#hHead > div').forEach((d) => { d.classList.toggle('sorted', d.dataset.k === S.sort.key); d.classList.toggle('desc', S.sort.desc); }); }
markSort();
$('#hHead').addEventListener('click', (e) => {
  const d = e.target.closest('[data-k]');
  if (!d) return;
  S.sort = { key: d.dataset.k, desc: S.sort.key === d.dataset.k ? !S.sort.desc : false };
  store.set('sort', S.sort);
  markSort();
  scheduleHistory();
});

function parseFilter(q) {
  const terms = [];
  for (const tok of String(q || '').trim().split(/\s+/).filter(Boolean)) {
    const m = /^(-?)(status|method|host|ext|mime|type|url):(.*)$/i.exec(tok);
    if (m) terms.push({ neg: !!m[1], key: m[2].toLowerCase(), val: m[3].toLowerCase() });
    else if (tok.length > 1 && tok.startsWith('-')) terms.push({ neg: true, key: 'text', val: tok.slice(1).toLowerCase() });
    else terms.push({ neg: false, key: 'text', val: tok.toLowerCase() });
  }
  return terms;
}
function termHit(r, t) {
  switch (t.key) {
    case 'status': return String(r.status ?? (r.error ? 'err' : '')).startsWith(t.val);
    case 'method': return r.method.toLowerCase() === t.val;
    case 'host': return r.host.toLowerCase().includes(t.val);
    case 'ext': return r.ext === t.val;
    case 'mime': return (r.mime || '').toLowerCase().includes(t.val);
    case 'type': return (r.type || '').toLowerCase().includes(t.val);
    case 'url': return (r.host + r.path).toLowerCase().includes(t.val);
    default: return `${r.method} ${r.host}${r.path} ${r.comment} ${r.mime || ''}`.toLowerCase().includes(t.val);
  }
}

let histScheduled = false;
function scheduleHistory() {
  if (histScheduled) return;
  histScheduled = true;
  soon(() => { histScheduled = false; refilter(); renderHistory(); renderSiteMapSoon(); });
}

function refilter() {
  const terms = parseFilter($('#hFilter').value);
  const scope = $('#hScope').checked && S.settings;
  const hideStatic = $('#hStatic').checked;
  const ids = S.searchIds;
  const out = S.rows.filter((r) => {
    if (ids && !ids.has(r.id)) return false;
    if (hideStatic && H.isStaticUrl(r.url)) return false;
    if (scope && !H.siteInScope(S.settings, H.splitUrl(r.url).hostname)) return false;
    return terms.every((t) => termHit(r, t) !== t.neg);
  });
  const { key, desc } = S.sort;
  if (key !== 'id' || desc) {
    const num = ['id', 'status', 'length', 'timeMs'].includes(key);
    out.sort((a, b) => {
      const x = a[key], y = b[key];
      const c = num ? (x ?? -1) - (y ?? -1) : String(x ?? '').localeCompare(String(y ?? ''));
      return (desc ? -c : c) || a.id - b.id;
    });
  }
  S.filtered = out;
  $('#hCount').textContent = `${out.length} of ${S.rows.length}${ids ? ' (search)' : ''}`;
}

function cellText(r, k) {
  switch (k) {
    case 'hasParams': return r.hasParams ? '✓' : '';
    case 'edited': return r.edited ? '✎' : '';
    case 'status': return r.error ? (r.error === 'Dropped by user' ? 'drop' : 'err') : r.status ?? '';
    case 'length': return r.length != null ? H.fmtBytes(r.length) : '';
    case 'timeMs': return r.timeMs ?? '';
    default: return r[k] ?? '';
  }
}

function renderHistory() {
  const body = $('#hBody');
  if (!body.clientHeight) return;
  const total = S.filtered.length;
  const atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - ROW * 1.5;
  $('#hSpacer').style.height = total * ROW + 'px';
  if (atBottom && S.sort.key === 'id' && !S.sort.desc) body.scrollTop = body.scrollHeight;
  const start = Math.max(0, Math.floor(body.scrollTop / ROW) - 4);
  const end = Math.min(total, start + Math.ceil(body.clientHeight / ROW) + 8);
  const frag = [];
  for (let i = start; i < end; i++) {
    const r = S.filtered[i];
    const cls = ['tr'];
    if (r.id === S.selH) cls.push('sel');
    if (r.highlight) cls.push('hl-' + r.highlight);
    if (r.error) cls.push('fail');
    else if (r.status >= 500) cls.push('e5');
    else if (r.status >= 400) cls.push('e4');
    if (!r.done) cls.push('pending');
    const row = el('div', { class: cls.join(' '), style: `top:${i * ROW}px`, 'data-id': r.id });
    for (const [k, , c] of H_COLS) row.append(el('div', { class: c, text: String(cellText(r, k)), title: k === 'path' ? r.url : k === 'status' && r.error ? r.error : null }));
    frag.push(row);
  }
  $$('.tr', body).forEach((x) => x.remove());
  body.append(...frag);
}
$('#hBody').addEventListener('scroll', () => soon(renderHistory));
new ResizeObserver(() => renderHistory()).observe($('#hBody'));
['#hFilter', '#hScope', '#hStatic'].forEach((s) => $(s).addEventListener('input', scheduleHistory));
$('#hFilter').value = store.get('hFilter', '');
$('#hFilter').addEventListener('change', () => store.set('hFilter', $('#hFilter').value));

$('#hBody').addEventListener('click', (e) => { const r = e.target.closest('.tr'); if (r) selectH(Number(r.dataset.id)); });
$('#hBody').addEventListener('contextmenu', (e) => {
  const r = e.target.closest('.tr');
  if (!r) return;
  e.preventDefault();
  const id = Number(r.dataset.id);
  selectH(id);
  historyMenu(e.clientX, e.clientY, id);
});
$('#hBody').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const i = S.filtered.findIndex((r) => r.id === S.selH);
  const next = S.filtered[Math.max(0, Math.min(S.filtered.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
  if (!next) return;
  selectH(next.id);
  const body = $('#hBody');
  const j = S.filtered.indexOf(next);
  if (j * ROW < body.scrollTop) body.scrollTop = j * ROW;
  else if ((j + 1) * ROW > body.scrollTop + body.clientHeight) body.scrollTop = (j + 1) * ROW - body.clientHeight;
});

let detailToken = 0;
async function selectH(id) {
  S.selH = id;
  renderHistory();
  const token = ++detailToken;
  const d = await call('history:get', { id });
  if (token !== detailToken) return;
  S.detail = d && !d.error ? d : null;
  showDetail();
}

function showDetail() {
  const d = S.detail;
  const has = !!d;
  ['#hToRep', '#hCmpReq', '#hCurl'].forEach((s) => ($(s).disabled = !has));
  $('#hCmpRes').disabled = !has || !d.resRaw;
  $('#hReqSeg').hidden = !has || !d.origReqRaw;
  $('#hResSeg').hidden = !has || !d.origResRaw;
  if (!has) { $('#hReq').value = ''; $('#hRes').value = ''; $('#hResStat').textContent = ''; return; }
  $('#hReq').value = d.origReqRaw && segValue($('#hReqSeg')) === 'orig' ? d.origReqRaw : d.reqRaw;
  $('#hRes').value = d.origResRaw && segValue($('#hResSeg')) === 'orig' ? d.origResRaw
    : d.resRaw || (d.error ? `[${d.error}]` : d.done ? '' : '[waiting for response…]');
  $('#hResStat').textContent = [d.ip, d.timeMs != null ? d.timeMs + ' ms' : '', d.length != null ? H.fmtBytes(d.length) + ' B' : ''].filter(Boolean).join(' · ');
}
seg($('#hReqSeg'), showDetail);
seg($('#hResSeg'), showDetail);

const detailTarget = (d) => `${d.scheme}://${d.host}`;
$('#hToRep').onclick = () => S.detail && toRepeater({ raw: S.detail.reqRaw, target: detailTarget(S.detail) });
$('#hCmpReq').onclick = () => S.detail && toComparer($('#hReq').value);
$('#hCmpRes').onclick = () => S.detail && toComparer($('#hRes').value);
$('#hCurl').onclick = () => S.detail && copy(H.toCurl({ method: S.detail.method, url: S.detail.url, headers: S.detail.reqHeaders, body: S.detail.reqBody }));

function historyMenu(x, y, id) {
  const r = S.byId.get(id);
  if (!r) return;
  const host = H.splitUrl(r.url).hostname;
  const full = () => call('history:get', { id });
  openMenu(x, y, [
    { label: 'Send to Repeater', run: async () => { const d = await full(); toRepeater({ raw: d.reqRaw, target: detailTarget(d) }); } },
    { label: 'Send request to Comparer', run: async () => toComparer((await full()).reqRaw) },
    { label: 'Send response to Comparer', run: async () => toComparer((await full()).resRaw) },
    '-',
    { label: 'Copy URL', run: () => copy(r.url) },
    { label: 'Copy as curl command', run: async () => { const d = await full(); copy(H.toCurl({ method: d.method, url: d.url, headers: d.reqHeaders, body: d.reqBody })); } },
    '-',
    { label: `Intercept ${host}`, run: () => call('site:set', { host, enabled: true }).then(() => toast(`${host}: interception on`)) },
    { label: `Never intercept ${host}`, run: () => call('site:set', { host, enabled: false }).then(() => toast(`${host}: interception off`)) },
    '-',
    { swatches: ['', 'red', 'orange', 'yellow', 'green', 'blue', 'purple'], pick: (c) => call('history:annotate', { id, highlight: c }) },
    { label: r.comment ? 'Edit comment…' : 'Add comment…', run: () => { const c = prompt('Comment', r.comment || ''); if (c !== null) call('history:annotate', { id, comment: c }); } },
    { label: 'Delete item', run: () => call('history:delete', { ids: [id] }) },
  ]);
}

async function runSearch() {
  const q = $('#hSearch').value.trim();
  if (!q) { S.searchIds = null; scheduleHistory(); return; }
  const ids = await call('history:search', { q });
  S.searchIds = new Set(Array.isArray(ids) ? ids : []);
  scheduleHistory();
}
$('#hSearchBtn').onclick = runSearch;
$('#hSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') runSearch(); });
$('#hSearch').addEventListener('input', () => { if (!$('#hSearch').value) { S.searchIds = null; scheduleHistory(); } });
$('#hClear').onclick = () => { if (confirm('Clear all HTTP history?')) call('history:clear'); };
$('#hExport').onclick = async () => {
  const all = await call('history:export');
  const ids = new Set(S.filtered.map((r) => r.id));
  const rows = (Array.isArray(all) ? all : []).filter((r) => ids.has(r.id)).map((r) => ({
    id: r.id, time: new Date(r.ts).toISOString(), method: r.method, url: r.url, status: r.status, error: r.error || undefined,
    mime: r.mime, comment: r.comment || undefined, request: r.reqRaw, response: r.resRaw,
    originalRequest: r.origReqRaw || undefined, originalResponse: r.origResRaw || undefined,
  }));
  download(`intpro-history-${new Date().toISOString().slice(0, 19).replace(/:/g, '')}.json`, JSON.stringify(rows, null, 2));
};

async function loadHistory() {
  const rows = await call('history:list');
  S.rows = Array.isArray(rows) ? rows : [];
  S.byId = new Map(S.rows.map((r) => [r.id, r]));
  scheduleHistory();
}

function upsertRow(row, isNew) {
  const old = S.byId.get(row.id);
  if (old) Object.assign(old, row);
  else if (isNew || !old) { S.rows.push(row); S.byId.set(row.id, row); }
  const max = (S.settings && S.settings.historyMax) || 5000;
  while (S.rows.length > max) S.byId.delete(S.rows.shift().id);
  if (row.id === S.selH && (!S.detail || S.detail.done !== row.done || S.detail.edited !== row.edited || S.detail.status !== row.status)) selectH(row.id);
  scheduleHistory();
}

// ---------------------------------------------------------------- WebSockets history

const WS_COLS = [['id', '#', 'num'], ['time', 'Time', 'opt'], ['dir', 'Dir', ''], ['url', 'URL', ''], ['length', 'Length', 'num opt'], ['data', 'Data', '']];
$('#wsHead').replaceChildren(...WS_COLS.map(([, label, cls]) => el('div', { class: cls.replace(/\bnum\b/, '').trim(), text: label })));
function refilterWs() {
  const q = $('#wsFilter').value.toLowerCase();
  S.wsFiltered = q ? S.ws.filter((f) => f.url.toLowerCase().includes(q) || f.data.toLowerCase().includes(q)) : S.ws;
  $('#wsCount').textContent = `${S.wsFiltered.length} frames`;
}
function renderWs() {
  const body = $('#wsBody');
  if (!body.clientHeight) return;
  refilterWs();
  const total = S.wsFiltered.length;
  const atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - ROW * 1.5;
  $('#wsSpacer').style.height = total * ROW + 'px';
  if (atBottom) body.scrollTop = body.scrollHeight;
  const start = Math.max(0, Math.floor(body.scrollTop / ROW) - 4);
  const end = Math.min(total, start + Math.ceil(body.clientHeight / ROW) + 8);
  const rows = [];
  for (let i = start; i < end; i++) {
    const f = S.wsFiltered[i];
    const row = el('div', { class: 'tr' + (f.id === S.selWs ? ' sel' : ''), style: `top:${i * ROW}px`, 'data-id': f.id });
    row.append(
      el('div', { class: 'num', text: String(f.id) }), el('div', { class: 'opt', text: fmtTime(f.ts) }),
      el('div', {}, el('span', { class: 'tag ' + f.dir, text: f.dir === 'out' ? '→' : '←' })),
      el('div', { text: f.url, title: f.url }), el('div', { class: 'num opt', text: String(f.length) }),
      el('div', { text: f.opcode === 2 ? '[binary]' : f.data.slice(0, 300) }));
    rows.push(row);
  }
  $$('.tr', body).forEach((x) => x.remove());
  body.append(...rows);
}
let wsScheduled = false;
const scheduleWs = () => { if (!wsScheduled) { wsScheduled = true; soon(() => { wsScheduled = false; renderWs(); }); } };
$('#wsBody').addEventListener('scroll', scheduleWs);
$('#wsFilter').addEventListener('input', scheduleWs);
new ResizeObserver(scheduleWs).observe($('#wsBody'));
$('#wsBody').addEventListener('click', (e) => {
  const r = e.target.closest('.tr');
  if (!r) return;
  const f = S.ws.find((x) => x.id === Number(r.dataset.id));
  S.selWs = f.id;
  $('#wsData').value = f.opcode === 2 ? `[binary frame, base64]\n${f.data}` : prettyMaybe(f.data);
  $('#wsStat').textContent = `${f.dir === 'out' ? 'Sent' : 'Received'} ${fmtTime(f.ts)} · ${f.length} B`;
  scheduleWs();
});
$('#wsClear').onclick = () => call('ws:clear').then(() => { S.ws = []; S.selWs = null; $('#wsData').value = ''; scheduleWs(); });

function prettyMaybe(text) {
  const t = String(text || '').trim();
  if (!/^[[{]/.test(t)) return text;
  try { return JSON.stringify(JSON.parse(t), null, 2); } catch { return text; }
}

// ---------------------------------------------------------------- match & replace

const RULE_TYPES = [['reqHeader', 'Request header'], ['reqBody', 'Request body'], ['reqLine', 'Request first line'], ['resHeader', 'Response header'], ['resBody', 'Response body']];
let rulesEditing = false;
let rulesTimer;
function cleanRule(r) {
  return { enabled: !!r.enabled, type: RULE_TYPES.some(([t]) => t === r.type) ? r.type : 'reqHeader', match: String(r.match || ''), replace: String(r.replace || ''), regex: !!r.regex };
}
function saveRules(rules) {
  const bad = rules.find((r) => r.regex && r.match && (() => { try { new RegExp(r.match); return false; } catch { return true; } })());
  $('#ruleNote').textContent = bad ? `Invalid regex: ${bad.match} (rule skipped until fixed)` : '';
  clearTimeout(rulesTimer);
  rulesTimer = setTimeout(() => setSettings({ rules }), 300);
}
function renderRules() {
  const rules = (S.settings.rules || []).map(cleanRule);
  const g = $('#rulesGrid');
  g.replaceChildren(el('div', { class: 'gr gh' }, el('span', { text: 'On' }), el('span', { text: 'Type' }), el('span', { text: 'Match' }), el('span', { text: 'Replace' }), el('span', { text: 'Regex' }), el('span')));
  if (!rules.length) g.append(el('div', { class: 'gr muted', text: 'No rules yet.' }));
  rules.forEach((r, i) => {
    const upd = (k) => (e) => { rules[i][k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; saveRules(rules); };
    const type = el('select', { 'aria-label': 'Rule type', onchange: upd('type') }, ...RULE_TYPES.map(([v, l]) => el('option', { value: v, text: l, selected: v === r.type })));
    g.append(el('div', { class: 'gr' },
      el('input', { type: 'checkbox', checked: r.enabled, 'aria-label': 'Enabled', onchange: upd('enabled') }),
      type,
      el('input', { type: 'text', value: r.match, placeholder: '(empty = add header)', 'aria-label': 'Match', oninput: upd('match'), onfocus: () => (rulesEditing = true), onblur: () => (rulesEditing = false) }),
      el('input', { type: 'text', value: r.replace, placeholder: '(empty = remove)', 'aria-label': 'Replace', oninput: upd('replace'), onfocus: () => (rulesEditing = true), onblur: () => (rulesEditing = false) }),
      el('label', {}, el('input', { type: 'checkbox', checked: r.regex, 'aria-label': 'Regex', onchange: upd('regex') })),
      el('button', { title: 'Delete rule', text: '×', onclick: () => { rules.splice(i, 1); setSettings({ rules }); } })));
  });
}
$('#ruleAdd').onclick = () => setSettings({ rules: [...(S.settings.rules || []), { enabled: true, type: 'reqHeader', match: '', replace: '', regex: false }] });

// ---------------------------------------------------------------- scope / sites

function renderSites() {
  const g = $('#sitesGrid');
  const sites = [...(S.settings.sites || [])].sort((a, b) => a.pattern.localeCompare(b.pattern));
  g.replaceChildren(el('div', { class: 'gr gh' }, el('span', { text: 'Site' }), el('span', { text: 'Intercept' }), el('span')));
  if (!sites.length) g.append(el('div', { class: 'gr muted', text: 'No sites listed. Add one above, or right-click a row in HTTP history.' }));
  for (const s of sites) {
    g.append(el('div', { class: 'gr' },
      el('span', { text: s.pattern, style: 'font-family:var(--mono)' }),
      el('label', {}, el('input', { type: 'checkbox', class: 'switch', checked: s.enabled, 'aria-label': `Intercept ${s.pattern}`, onchange: (e) => call('site:set', { host: s.pattern, enabled: e.target.checked }) }), el('span', { text: s.enabled ? 'On' : 'Off' })),
      el('button', { text: '×', title: 'Remove', onclick: () => call('site:set', { host: s.pattern, remove: true }) })));
  }
}
function addSite(enabled) {
  const host = H.normalizeSite($('#siteInput').value);
  if (!host) { toast('Enter a host name such as example.com'); return; }
  call('site:set', { host, enabled }).then(() => { $('#siteInput').value = ''; });
}
$('#siteOn').onclick = () => addSite(true);
$('#siteOff').onclick = () => addSite(false);
$('#siteInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') addSite(true); });

// ---------------------------------------------------------------- site map

let smSel = null; // {host, prefix}
let smTimer;
function renderSiteMapSoon() {
  if (!$('#tab-target').classList.contains('on')) return;
  clearTimeout(smTimer);
  smTimer = setTimeout(renderSiteMap, 400);
}
const smOpen = new Set(store.get('smOpen', []));
function renderSiteMap() {
  const q = $('#smFilter').value.toLowerCase();
  const scope = $('#smScope').checked;
  const hosts = new Map();
  for (const r of S.rows) {
    const key = `${r.scheme || H.splitUrl(r.url).scheme}://${r.host}`;
    if (q && !key.toLowerCase().includes(q)) continue;
    if (scope && !H.siteInScope(S.settings, H.splitUrl(r.url).hostname)) continue;
    if (!hosts.has(key)) hosts.set(key, { count: 0, kids: new Map() });
    const h = hosts.get(key);
    h.count++;
    let node = h;
    for (const part of H.splitUrl(r.url).pathname.split('/').filter(Boolean)) {
      if (!node.kids.has(part)) node.kids.set(part, { count: 0, kids: new Map() });
      node = node.kids.get(part);
      node.count++;
    }
  }
  const tree = $('#smTree');
  const scroll = tree.scrollTop;
  tree.replaceChildren();
  if (!hosts.size) tree.append(el('div', { class: 'empty', text: 'No traffic recorded yet.' }));
  const add = (label, node, host, prefix, depth) => {
    const id = host + prefix;
    const open = smOpen.has(id);
    const sel = smSel && smSel.host === host && smSel.prefix === prefix;
    tree.append(el('div', {
      class: 'node' + (sel ? ' sel' : ''), style: `padding-left:${6 + depth * 14}px`, title: id,
      onclick: (e) => {
        if (node.kids.size && (e.target.classList.contains('tw') || sel)) { open ? smOpen.delete(id) : smOpen.add(id); store.set('smOpen', [...smOpen]); }
        smSel = { host, prefix };
        renderSiteMap();
        renderSmItems();
      },
    }, el('span', { class: 'tw', text: node.kids.size ? (open ? '▾' : '▸') : '' }), label, el('span', { class: 'cnt', text: ` (${node.count})` })));
    if (open) for (const [k, v] of [...node.kids].sort((a, b) => a[0].localeCompare(b[0]))) add('/' + k, v, host, prefix + '/' + k, depth + 1);
  };
  for (const [host, node] of [...hosts].sort((a, b) => a[0].localeCompare(b[0]))) add(host, node, host, '', 0);
  tree.scrollTop = scroll;
  renderSmItems();
}
let smItemSel = null;
function renderSmItems() {
  const list = $('#smItems');
  list.replaceChildren();
  if (!smSel) { list.append(el('div', { class: 'empty', text: 'Select a host or folder.' })); return; }
  const rows = S.rows.filter((r) => {
    if (`${r.scheme || H.splitUrl(r.url).scheme}://${r.host}` !== smSel.host) return false;
    const p = H.splitUrl(r.url).pathname;
    return !smSel.prefix || p === smSel.prefix || p.startsWith(smSel.prefix + '/');
  });
  for (const r of rows.slice(-500)) {
    list.append(el('div', { class: 'item' + (r.id === smItemSel ? ' sel' : ''), onclick: () => showSmItem(r.id) },
      el('span', { class: 'tag req', text: r.method }), el('span', { class: 'u', text: r.path }), el('span', { class: 'grow' }),
      el('span', { class: 'stat', text: String(r.error ? 'err' : r.status ?? '') })));
  }
}
let smDetail = null;
async function showSmItem(id) {
  smItemSel = id;
  renderSmItems();
  smDetail = await call('history:get', { id });
  $('#smReq').value = smDetail ? smDetail.reqRaw : '';
  $('#smRes').value = smDetail ? smDetail.resRaw || smDetail.error || '' : '';
  $('#smToRep').disabled = !smDetail;
}
$('#smToRep').onclick = () => smDetail && toRepeater({ raw: smDetail.reqRaw, target: detailTarget(smDetail) });
$('#smFilter').addEventListener('input', () => { clearTimeout(smTimer); smTimer = setTimeout(renderSiteMap, 150); });
$('#smScope').addEventListener('change', renderSiteMap);

// ---------------------------------------------------------------- repeater

const R = store.get('repeater', null) || { tabs: [], cur: 0, seq: 0 };
function newRepTab(raw, target) {
  const t = { id: ++R.seq, name: String(R.seq), raw, target, hist: [], hi: -1, res: null };
  R.tabs.push(t);
  R.cur = R.tabs.length - 1;
  return t;
}
if (!R.tabs.length) newRepTab('GET / HTTP/1.1\nHost: example.com\n\n', 'https://example.com');
const curTab = () => R.tabs[Math.min(R.cur, R.tabs.length - 1)];
let repSaveTimer;
function saveRepeater() {
  clearTimeout(repSaveTimer);
  repSaveTimer = setTimeout(() => {
    // keep the saved copy small: last 10 entries per tab, response text trimmed
    const slim = { ...R, tabs: R.tabs.map((t) => ({ ...t, hist: t.hist.slice(-10).map((h) => ({ ...h, res: trimRes(h.res) })), hi: Math.min(t.hi, 9), res: trimRes(t.res) })) };
    store.set('repeater', slim);
  }, 400);
}
const trimRes = (r) => (r && r.raw && r.raw.length > 200000 ? { ...r, raw: r.raw.slice(0, 200000) + '\n[trimmed]' } : r);

function renderRepTabs() {
  const bar = $('#rTabs');
  bar.replaceChildren(...R.tabs.map((t, i) => el('div', { class: 'rtab' + (i === R.cur ? ' on' : ''), title: 'Double-click to rename', onclick: () => { stashRep(); R.cur = i; renderRepeater(); }, ondblclick: () => { const n = prompt('Tab name', t.name); if (n) { t.name = n; renderRepTabs(); saveRepeater(); } } },
    el('span', { text: t.name }),
    el('button', { title: 'Close tab', text: '×', onclick: (e) => { e.stopPropagation(); closeRepTab(i); } }))),
  el('button', { title: 'New tab', text: '+', onclick: () => { stashRep(); newRepTab('GET / HTTP/1.1\nHost: \n\n', ''); renderRepeater(); } }));
}
function closeRepTab(i) {
  R.tabs.splice(i, 1);
  if (!R.tabs.length) newRepTab('GET / HTTP/1.1\nHost: example.com\n\n', 'https://example.com');
  R.cur = Math.min(R.cur, R.tabs.length - 1);
  renderRepeater();
}
function stashRep() { const t = curTab(); t.raw = $('#rReq').value; t.target = $('#rTarget').value; saveRepeater(); }
function showRepRes(res) {
  const out = $('#rRes');
  const stat = $('#rStat');
  if (!res) { out.value = ''; stat.textContent = ''; return; }
  if (res.error) { out.value = `[${res.error}]`; stat.textContent = res.timeMs != null ? `${res.timeMs} ms` : ''; return; }
  let raw = res.raw || '';
  if ($('#rPretty').checked) {
    const i = raw.indexOf('\n\n');
    if (i >= 0) raw = raw.slice(0, i + 2) + prettyMaybe(raw.slice(i + 2));
  }
  out.value = raw;
  stat.replaceChildren(el('b', { text: `${res.status} ${res.statusText || ''}` }), ` · ${res.timeMs} ms · ${H.fmtBytes(res.length)} B${res.redirects ? ` · ${res.redirects} redirect(s) followed` : ''}`);
}
function renderRepeater() {
  const t = curTab();
  renderRepTabs();
  $('#rReq').value = t.raw;
  $('#rTarget').value = t.target;
  showRepRes(t.res);
  $('#rBack').disabled = t.hi <= 0;
  $('#rFwd').disabled = t.hi < 0 || t.hi >= t.hist.length - 1;
  saveRepeater();
}

function withHost(raw, host) {
  const t = raw.replace(/\r\n/g, '\n');
  const i = t.indexOf('\n\n');
  const head = i < 0 ? t.replace(/\n+$/, '') : t.slice(0, i);
  const rest = i < 0 ? '\n\n' : t.slice(i);
  const lines = head.split('\n');
  const k = lines.findIndex((l, n) => n > 0 && /^host\s*:/i.test(l));
  if (k > 0) lines[k] = `Host: ${host}`; else lines.splice(1, 0, `Host: ${host}`);
  return lines.join('\n') + rest;
}

// Fill the target from the Host header when the user pastes a request into an empty tab
$('#rReq').addEventListener('input', () => {
  if ($('#rTarget').value.trim()) return;
  try {
    const p = H.parseRequestRaw($('#rReq').value);
    const host = H.getHeader(p.headers, 'host');
    if (host) $('#rTarget').value = (/:80$/.test(host) ? 'http://' : 'https://') + host.replace(/:(80|443)$/, '');
  } catch { /* incomplete request */ }
});

let repBusy = false;
async function repSend() {
  if (repBusy) return;
  stashRep();
  const t = curTab();
  let u;
  try { u = new URL(/^https?:\/\//i.test(t.target) ? t.target : 'https://' + t.target); } catch { toast('Target must look like https://example.com'); return; }
  // Chrome always sends the Host of the target, so keep the editor honest about it
  const raw = withHost(t.raw, u.host);
  t.raw = raw;
  t.target = `${u.protocol}//${u.host}`;
  $('#rReq').value = raw;
  $('#rTarget').value = t.target;
  try { H.parseRequestRaw(raw); } catch (e) { toast(e.message); return; }
  repBusy = true;
  $('#rSend').disabled = true;
  $('#rSend').textContent = 'Sending…';
  try {
    let res = await call('send', { raw, scheme: u.protocol.slice(0, -1), host: u.host });
    let hops = 0;
    let cur = { raw, url: res.url };
    // Optional redirect following: a GET to the new location, same headers minus the body
    while ($('#rFollow').checked && !res.error && res.status >= 300 && res.status < 400 && hops < 10) {
      const loc = H.getHeader(res.headers, 'location');
      if (!loc) break;
      const next = new URL(loc, cur.url);
      const p = H.parseRequestRaw(cur.raw);
      const keep = [307, 308].includes(res.status);
      const headers = p.headers.filter((h) => !/^host$/i.test(h.name) && (keep || !/^content-(type|length)$/i.test(h.name)));
      const nraw = H.buildRequestRaw({ method: keep ? p.method : 'GET', url: next.href, headers, body: keep ? p.body : '' });
      hops++;
      res = await call('send', { raw: nraw, scheme: next.protocol.slice(0, -1), host: next.host });
      cur = { raw: nraw, url: next.href };
    }
    if (hops) res.redirects = hops;
    t.res = res;
    t.hist = t.hist.slice(0, t.hi + 1);
    t.hist.push({ raw, target: t.target, res });
    if (t.hist.length > 50) t.hist.shift();
    t.hi = t.hist.length - 1;
  } finally {
    repBusy = false;
    $('#rSend').disabled = false;
    $('#rSend').textContent = 'Send';
  }
  if (curTab() === t) renderRepeater(); else saveRepeater();
}
$('#rSend').onclick = repSend;
$('#rReq').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); repSend(); } });
$('#rReq').addEventListener('change', stashRep);
$('#rTarget').addEventListener('change', stashRep);
$('#rPretty').onchange = () => { store.set('rPretty', $('#rPretty').checked); showRepRes(curTab().res); };
$('#rPretty').checked = store.get('rPretty', false);
$('#rFollow').onchange = () => store.set('rFollow', $('#rFollow').checked);
$('#rFollow').checked = store.get('rFollow', false);
const repNav = (d) => {
  const t = curTab();
  const h = t.hist[t.hi + d];
  if (!h) return;
  t.hi += d; t.raw = h.raw; t.target = h.target; t.res = h.res;
  renderRepeater();
};
$('#rBack').onclick = () => repNav(-1);
$('#rFwd').onclick = () => repNav(1);
$('#rCmpReq').onclick = () => toComparer($('#rReq').value);
$('#rCmpRes').onclick = () => toComparer($('#rRes').value);
$('#rCurl').onclick = () => {
  try {
    const p = H.parseRequestRaw($('#rReq').value);
    copy(H.toCurl({ method: p.method, url: H.requestUrl(p, H.splitUrl($('#rTarget').value)), headers: p.headers, body: p.body }));
  } catch (e) { toast(e.message); }
};

function toRepeater({ raw, target }) {
  stashRep();
  const t = newRepTab(raw, target);
  try { t.name = H.parseRequestRaw(raw).target.split('?')[0].split('/').filter(Boolean).pop() || t.name; } catch { /* keep number */ }
  t.name = `${R.seq} ${t.name === String(R.seq) ? '' : t.name}`.trim().slice(0, 24);
  renderRepeater();
  showTab('repeater');
}

// ---------------------------------------------------------------- decoder

const enc = new TextEncoder();
const dec = new TextDecoder();
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
function b64decode(s) {
  let t = s.trim().replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  while (t.length % 4) t += '=';
  return dec.decode(H.b64ToBytes(t));
}
function md5(bytes) {
  const K = new Uint32Array(64);
  const SH = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0;
  const len = bytes.length;
  const buf = new Uint8Array((((len + 8) >>> 6) + 1) * 64);
  buf.set(bytes);
  buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(buf.length - 8, (len * 8) >>> 0, true);
  dv.setUint32(buf.length - 4, Math.floor((len * 8) / 2 ** 32), true);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let off = 0; off < buf.length; off += 64) {
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      const s = SH[(i >> 4) * 4 + (i % 4)];
      F = (F + A + K[i] + dv.getUint32(off + g * 4, true)) >>> 0;
      A = D; D = C; C = B;
      B = (B + ((F << s) | (F >>> (32 - s)))) >>> 0;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  const out = new DataView(new ArrayBuffer(16));
  [a0, b0, c0, d0].forEach((v, i) => out.setUint32(i * 4, v, true));
  return hex(new Uint8Array(out.buffer));
}
const HTML_ENT = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' };
async function decode(op, s) {
  switch (op) {
    case 'url': return encodeURIComponent(s);
    case 'urlall': return [...enc.encode(s)].map((b) => '%' + b.toString(16).toUpperCase().padStart(2, '0')).join('');
    case '-url': return decodeURIComponent(s.replace(/\+/g, ' '));
    case 'b64': return H.utf8ToB64(s);
    case 'b64url': return H.utf8ToB64(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    case '-b64': return b64decode(s);
    case 'html': return s.replace(/[&<>"']/g, (c) => HTML_ENT[c]);
    case '-html': return new DOMParser().parseFromString(`<!doctype html><body>${s.replace(/</g, '&lt;')}`, 'text/html').body.textContent;
    case 'hex': return hex(enc.encode(s));
    case '-hex': {
      const t = s.replace(/^0x/i, '').replace(/[\s:]/g, '');
      if (!/^([0-9a-f]{2})*$/i.test(t)) throw new Error('Not valid hex');
      return dec.decode(new Uint8Array(t.match(/../g)?.map((x) => parseInt(x, 16)) || []));
    }
    case 'uni': return [...s].map((c) => { const cp = c.codePointAt(0); return cp < 128 ? c : cp > 0xffff ? c.split('').map((u) => '\\u' + u.charCodeAt(0).toString(16).padStart(4, '0')).join('') : '\\u' + cp.toString(16).padStart(4, '0'); }).join('');
    case '-uni': return s.replace(/\\u\{([0-9a-f]+)\}|\\u([0-9a-f]{4})|\\x([0-9a-f]{2})/gi, (_, a, b, c) => String.fromCodePoint(parseInt(a || b || c, 16)));
    case 'jwt': {
      const parts = s.trim().split('.');
      if (parts.length < 2) throw new Error('A JWT has at least two dot-separated parts');
      const j = (p) => JSON.stringify(JSON.parse(b64decode(p)), null, 2);
      return `// header\n${j(parts[0])}\n\n// payload\n${j(parts[1])}\n\n// signature (not verified)\n${parts[2] || ''}`;
    }
    case 'md5': return md5(enc.encode(s));
    case 'SHA-1': case 'SHA-256': case 'SHA-384': case 'SHA-512':
      return hex(new Uint8Array(await crypto.subtle.digest(op, enc.encode(s))));
    case 'upper': return s.toUpperCase();
    case 'lower': return s.toLowerCase();
    case 'rev': return [...s].reverse().join('');
    case 'json': return JSON.stringify(JSON.parse(s), null, 2);
  }
  return s;
}
$('#dApply').onclick = async () => {
  try {
    const out = await decode($('#dOp').value, $('#dIn').value);
    $('#dOut').value = out;
    $('#dStat').textContent = `${$('#dIn').value.length} → ${out.length} chars`;
  } catch (e) { $('#dOut').value = ''; $('#dStat').textContent = 'Error: ' + e.message; }
};
$('#dChain').onclick = () => { $('#dIn').value = $('#dOut').value; $('#dOut').value = ''; $('#dStat').textContent = ''; };
$('#dCopy').onclick = () => copy($('#dOut').value);
$('#dOp').value = store.get('dOp', 'url');
$('#dOp').onchange = () => store.set('dOp', $('#dOp').value);

// ---------------------------------------------------------------- comparer

seg($('#cMode'), () => runCompare());
let cmpNext = 0;
function toComparer(text) {
  const slot = cmpNext === 0 ? '#cA' : '#cB';
  $(slot).value = text || '';
  cmpNext = 1 - cmpNext;
  updateCmpLens();
  toast(`Sent to Comparer item ${slot === '#cA' ? 1 : 2}`);
  if ($('#cA').value && $('#cB').value) runCompare();
}
function updateCmpLens() {
  $('#cLenA').textContent = `${$('#cA').value.length} chars`;
  $('#cLenB').textContent = `${$('#cB').value.length} chars`;
}
['#cA', '#cB'].forEach((s) => $(s).addEventListener('input', updateCmpLens));

// Longest-common-subsequence diff; returns [[op, item]] with op one of ' ', '-', '+'
function lcsDiff(a, b) {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let ea = a.length, eb = b.length;
  while (ea > p && eb > p && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const A = a.slice(p, ea), B = b.slice(p, eb);
  const n = A.length, m = B.length;
  const mid = [];
  if (n * m > 4e6) {
    A.forEach((x) => mid.push(['-', x]));
    B.forEach((x) => mid.push(['+', x]));
  } else {
    const dp = new Uint32Array((n + 1) * (m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      dp[i * (m + 1) + j] = A[i] === B[j] ? dp[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(dp[(i + 1) * (m + 1) + j], dp[i * (m + 1) + j + 1]);
    }
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && A[i] === B[j]) { mid.push([' ', A[i]]); i++; j++; }
      else if (j < m && (i >= n || dp[i * (m + 1) + j + 1] >= dp[(i + 1) * (m + 1) + j])) mid.push(['+', B[j++]]);
      else mid.push(['-', A[i++]]);
    }
  }
  return [...a.slice(0, p).map((x) => [' ', x]), ...mid, ...a.slice(ea).map((x) => [' ', x])];
}

function runCompare() {
  const a = $('#cA').value, b = $('#cB').value;
  const out = $('#cOut');
  out.replaceChildren();
  if (!a && !b) { out.append(el('div', { class: 's muted', text: 'Paste or send two items, then press Compare.' })); $('#cStat').textContent = ''; return; }
  let changes = 0;
  if (segValue($('#cMode')) === 'lines') {
    const d = lcsDiff(a.split('\n'), b.split('\n'));
    for (const [op, line] of d) {
      if (op !== ' ') changes++;
      out.append(el('div', { class: op === '+' ? 'a' : op === '-' ? 'd' : 's', text: line || ' ' }));
    }
    $('#cStat').textContent = a === b ? 'Identical' : `${changes} line(s) differ`;
  } else {
    const d = lcsDiff(a.split(/(\s+)/), b.split(/(\s+)/));
    const box = el('div', { class: 's' });
    for (const [op, w] of d) {
      if (op !== ' ' && w.trim()) changes++;
      box.append(op === '+' ? el('ins', { text: w }) : op === '-' ? el('del', { text: w }) : w);
    }
    out.append(box);
    $('#cStat').textContent = a === b ? 'Identical' : `${changes} word(s) differ`;
  }
}
$('#cRun').onclick = runCompare;
$('#cSwap').onclick = () => { const t = $('#cA').value; $('#cA').value = $('#cB').value; $('#cB').value = t; updateCmpLens(); runCompare(); };
$('#cClear').onclick = () => { $('#cA').value = ''; $('#cB').value = ''; cmpNext = 0; updateCmpLens(); runCompare(); };

// ---------------------------------------------------------------- whole-project save / open

const stamp = () => new Date().toISOString().slice(0, 19).replace(/:/g, '').replace('T', '-');
const pStr = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const pNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const pHeaders = (v) => (Array.isArray(v) ? v.filter((h) => h && typeof h.name === 'string').map((h) => ({ name: h.name, value: pStr(h.value) })) : undefined);
let projBusy = false;

async function fetchAll(cmd) {
  const items = [];
  let after = 0;
  for (;;) {
    const r = await call(cmd, { after });
    if (!r || r.error || !Array.isArray(r.items)) throw new Error((r && r.error) || 'no reply from engine');
    for (const x of r.items) items.push(x);
    if (r.next == null) return items;
    after = r.next;
  }
}

async function saveProject() {
  if (projBusy) return;
  projBusy = true;
  toast('Saving project…');
  try {
    stashRep();
    const [hist, ws] = await Promise.all([fetchAll('project:exportHistory'), fetchAll('project:exportWs')]);
    const head = JSON.stringify({
      intpro: 'project', version: 2, savedAt: new Date().toISOString(), settings: projectSettings(),
      repeater: { cur: R.cur, tabs: R.tabs.map((t) => ({ name: t.name, raw: t.raw, target: t.target, hist: t.hist, hi: t.hi, res: t.res })) },
      comparer: { a: $('#cA').value, b: $('#cB').value, mode: segValue($('#cMode')) },
      decoder: { input: $('#dIn').value, op: $('#dOp').value },
    });
    // built as many small strings so a large history never has to become one giant string
    const parts = [head.slice(0, -1), ',"history":['];
    hist.forEach((x, i) => parts.push((i ? ',\n' : '\n') + JSON.stringify(x)));
    parts.push('],"ws":[');
    ws.forEach((x, i) => parts.push((i ? ',\n' : '\n') + JSON.stringify(x)));
    parts.push(']}\n');
    download(`intpro-project-${stamp()}.json`, parts);
    toast(`Project saved: ${hist.length} history items, ${ws.length} WebSocket frames, ${R.tabs.length} Repeater tabs`);
  } catch (e) { toast('Save failed: ' + e.message); }
  finally { projBusy = false; }
}

function cleanRes(r) {
  if (!r || typeof r !== 'object') return null;
  const out = { raw: pStr(r.raw), status: pNum(r.status), statusText: pStr(r.statusText), timeMs: pNum(r.timeMs), length: pNum(r.length) ?? 0, url: pStr(r.url) };
  if (r.error) out.error = pStr(r.error);
  if (pNum(r.redirects)) out.redirects = r.redirects;
  const hs = pHeaders(r.headers);
  if (hs) out.headers = hs;
  return out;
}
function cleanRepTab(t) {
  if (!t || typeof t !== 'object') return null;
  const hist = (Array.isArray(t.hist) ? t.hist : []).filter((h) => h && typeof h === 'object').slice(-50)
    .map((h) => ({ raw: pStr(h.raw), target: pStr(h.target), res: cleanRes(h.res) }));
  const hi = Math.max(-1, Math.min(hist.length - 1, Math.floor(pNum(t.hi) ?? hist.length - 1)));
  return { id: ++R.seq, name: pStr(t.name).slice(0, 40) || String(R.seq), raw: pStr(t.raw), target: pStr(t.target), hist, hi, res: cleanRes(t.res) };
}

async function sendChunks(part, items, replace) {
  let chunk = [], chars = 0, first = true, added = 0;
  const flush = async () => {
    const r = await call('project:import', { part, items: chunk, replace: replace && first });
    if (!r || r.error) throw new Error((r && r.error) || 'no reply from engine');
    added += r.added; first = false; chunk = []; chars = 0;
  };
  for (const x of items) {
    chunk.push(x);
    chars += JSON.stringify(x).length;
    if (chars >= 8 * 1024 * 1024) await flush();
  }
  if (chunk.length || (first && replace)) await flush();
  return added;
}

async function openProject(file, replace) {
  if (projBusy) return;
  projBusy = true;
  toast('Opening project…');
  try {
    let data;
    try { data = JSON.parse(await file.text()); } catch { throw new Error('not a JSON file'); }
    if (data && data.intpro === 1) { // settings-only file
      await setSettings(cleanSettings(data));
      toast('Settings imported');
      return;
    }
    if (!data || data.intpro !== 'project') throw new Error('not an IntPro project file');
    if (replace && data.settings) await setSettings(cleanSettings(data.settings));
    const nh = await sendChunks('history', Array.isArray(data.history) ? data.history : [], replace);
    const nw = await sendChunks('ws', Array.isArray(data.ws) ? data.ws : [], replace);
    await call('project:import', { part: 'done' });
    const tabs = (data.repeater && Array.isArray(data.repeater.tabs) ? data.repeater.tabs : []).map(cleanRepTab).filter(Boolean);
    stashRep();
    if (replace) {
      if (tabs.length) { R.tabs = tabs; R.cur = Math.max(0, Math.min(tabs.length - 1, Math.floor(pNum(data.repeater.cur) ?? 0))); }
      const c = data.comparer || {};
      $('#cA').value = pStr(c.a); $('#cB').value = pStr(c.b);
      if (['lines', 'words'].includes(c.mode)) segSet($('#cMode'), c.mode);
      updateCmpLens();
      const d = data.decoder || {};
      $('#dIn').value = pStr(d.input); $('#dOut').value = ''; $('#dStat').textContent = '';
      if (typeof d.op === 'string' && [...$('#dOp').options].some((o) => o.value === d.op)) { $('#dOp').value = d.op; store.set('dOp', d.op); }
    } else if (tabs.length) { R.tabs.push(...tabs); R.cur = R.tabs.length - 1; }
    renderRepeater();
    document.title = `IntPro · ${file.name.replace(/\.json$/i, '')}`;
    toast(`Project ${replace ? 'opened' : 'added'}: ${nh} history items, ${nw} WebSocket frames, ${tabs.length} Repeater tabs`);
  } catch (e) { toast('Open failed: ' + e.message); }
  finally { projBusy = false; }
}

let openReplace = true;
function chooseOpen(anchor) {
  const pick = (replace) => { openReplace = replace; $('#pFile').click(); };
  if (!S.rows.length && !S.ws.length) { pick(true); return; }
  const r = anchor ? anchor.getBoundingClientRect() : { left: innerWidth / 2 - 120, bottom: 60 };
  openMenu(r.left, r.bottom + 4, [
    { label: 'Replace current work with the project', run: () => pick(true) },
    { label: 'Add the project to current work', run: () => pick(false) },
  ]);
}
$('#pSave').onclick = saveProject;
$('#sSave').onclick = saveProject;
$('#pOpen').onclick = (e) => chooseOpen(e.currentTarget);
$('#sImport').onclick = (e) => chooseOpen(e.currentTarget);
$('#pFile').onchange = (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) openProject(f, openReplace);
};
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
  const k = e.key.toLowerCase();
  if (k === 's') { e.preventDefault(); saveProject(); }
  else if (k === 'o') { e.preventDefault(); chooseOpen($('#pOpen')); }
});

// ---------------------------------------------------------------- events & startup

let connState = 'connected';
backend.subscribe((m) => {
  switch (m.ev) {
    case 'settings': applySettings(m.settings); renderQueue(); break;
    case 'queue': S.queue = m.queue; renderQueue(); break;
    case 'history': upsertRow(m.row, true); break;
    case 'historyUpdate': upsertRow(m.row, false); break;
    case 'historyCleared': S.rows = []; S.byId.clear(); S.selH = null; S.detail = null; showDetail(); scheduleHistory(); break;
    case 'historyReload': loadHistory(); break;
    case 'wsReload': call('ws:list').then((ws) => { S.ws = Array.isArray(ws) ? ws : []; S.selWs = null; scheduleWs(); }); break;
    case 'ws': S.ws.push(m.frame); if (S.ws.length > 5000) S.ws.shift(); scheduleWs(); break;
    case 'conn': connState = m.state; updateBanner(); if (m.state === 'connected') start(); break;
    case 'reconnect': start(); break;
  }
});

async function start() {
  const st = await call('state');
  if (!st || st.error) { connState = 'disconnected'; updateBanner(); return; }
  applySettings(st.settings);
  S.queue = st.queue;
  renderQueue();
  await loadHistory();
  const ws = await call('ws:list');
  S.ws = Array.isArray(ws) ? ws : [];
  scheduleWs();
}

showTab(store.get('tab', 'proxy'));
showSub('proxy', store.get('sub-proxy', 'intercept'));
showSub('target', store.get('sub-target', 'sitemap'));
renderRepeater();
updateCmpLens();
start();
})();
