// IntPro engine: traffic history, intercept queue, match & replace, and the request sender.
// It speaks the Chrome DevTools Protocol through a small "platform" object, so the same engine runs
//   - inside the extension (platform-chrome.js, via the extension debugger API), and
//   - standalone, without any extension (platform-cdp.js, via Chrome's local debugging port).
// It never contacts any server other than the sites the user browses or tests.
(function () {
'use strict';
const {
  headersToArray, getHeader, splitUrl, buildRequestRaw, parseRequestRaw, requestUrl,
  buildResponseRaw, parseResponseRaw, isTextual, isStaticUrl, urlExt, utf8ToB64, b64ToUtf8,
  b64ToBytes, normalizeSite, findSite, siteInScope,
} = IntPro.http;

IntPro.createEngine = function (platform) {

const DEFAULTS = {
  captureOn: true,            // attach to tabs and record traffic
  interceptOn: false,         // hold messages for manual review
  interceptRequests: true,
  interceptResponses: false,
  scopeMode: 'all',           // 'all' = every site unless switched off; 'include' = only sites switched on
  sites: [],                  // [{pattern, enabled}]
  skipStatic: true,           // never hold images/css/js/fonts
  reloadMissed: true,         // extension mode: reload a just-opened tab if its first request got out before we attached
  rules: [],                  // match & replace: [{enabled, type, match, replace, regex}]
  historyMax: 5000,
  bodyMax: 2 * 1024 * 1024,
};

let settings = structuredClone(DEFAULTS);
const history = [];
const byId = new Map();
let nextId = 1;
const reqMap = new Map();        // tabId:requestId -> history entry
const pendReqExtra = new Map();  // key -> [headers]
const pendResExtra = new Map();  // key -> [{statusCode, headers}]
const pendEdits = new Map();     // key -> patch applied when the entry appears
const queue = [];                // intercepted messages waiting for the user
let nextQid = 1;
const attachedTabs = new Set();
const childSessions = new Map(); // tabId -> Set(sessionId)
const docSeen = new Set();       // tabs whose main document request we have observed
const listeners = new Set();
const wsConns = new Map();
const wsFrames = [];
let nextWs = 1;

const dbg = (src, method, params) => platform.send(src, method, params);
const quiet = (p) => p.catch(() => null);
const keyOf = (src, requestId) => `${src.tabId}:${requestId}`;
const srcOf = (src) => (src.sessionId ? { tabId: src.tabId, sessionId: src.sessionId } : { tabId: src.tabId });

function broadcast(msg) {
  for (const l of listeners) { try { l(msg); } catch { /* listener gone */ } }
}

// ---------------------------------------------------------------- settings

const loaded = (async () => { settings = { ...DEFAULTS, ...((await platform.loadSettings()) || {}) }; })();
const ready = loaded.then(async () => {
  if (settings.captureOn) await quiet(platform.startCapture());
  updateBadge();
});

async function setSettings(patch) {
  const before = settings;
  settings = { ...settings, ...patch };
  await platform.saveSettings(settings);
  if (before.interceptOn && !settings.interceptOn) await releaseAll();
  if (before.captureOn !== settings.captureOn) {
    if (settings.captureOn) await quiet(platform.startCapture());
    else {
      await quiet(platform.stopCapture());
      attachedTabs.clear(); childSessions.clear();
      await releaseAll(true);
    }
  } else await reapplyFetch();
  updateBadge();
  broadcast({ ev: 'settings', settings });
  return settings;
}

function updateBadge() {
  const n = queue.length;
  platform.badge({
    text: n ? String(n) : settings.interceptOn ? 'ON' : '',
    color: n ? '#d9480f' : '#2b8a3e',
    title: `IntPro — capture ${settings.captureOn ? 'on' : 'off'}, intercept ${settings.interceptOn ? 'on' : 'off'}`,
  });
}

// ---------------------------------------------------------------- sessions

async function setupSession(src) {
  await quiet(dbg(src, 'Network.enable', { maxPostDataSize: 1048576 }));
  await applyFetchTo(src);
  // Follow out-of-process iframes and workers. They start paused so no request is missed.
  await quiet(dbg(src, 'Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }));
  await quiet(dbg(src, 'Runtime.runIfWaitingForDebugger'));
}

function fetchPatterns() {
  const rules = (settings.rules || []).filter((r) => r.enabled);
  const stages = [
    ['Request', settings.interceptOn && settings.interceptRequests, rules.some((r) => r.type.startsWith('req'))],
    ['Response', settings.interceptOn && settings.interceptResponses, rules.some((r) => r.type.startsWith('res'))],
  ];
  const pats = [];
  for (const [requestStage, intercept, hasRules] of stages) {
    if (!intercept && !hasRules) continue;
    if (hasRules || settings.scopeMode === 'all') { pats.push({ urlPattern: 'http*', requestStage }); continue; }
    // only-listed-sites mode: pause nothing else, so other sites keep full speed
    for (const s of settings.sites) {
      if (!s.enabled) continue;
      pats.push({ urlPattern: `*://${s.pattern}*`, requestStage });
      if (!s.pattern.includes('*')) pats.push({ urlPattern: `*://*.${s.pattern}*`, requestStage });
    }
  }
  return pats;
}

async function applyFetchTo(src) {
  const patterns = fetchPatterns();
  if (patterns.length) await quiet(dbg(src, 'Fetch.enable', { patterns }));
  else await quiet(dbg(src, 'Fetch.disable'));
}

async function reapplyFetch() {
  const jobs = [];
  for (const tabId of attachedTabs) {
    jobs.push(applyFetchTo({ tabId }));
    for (const sessionId of childSessions.get(tabId) || []) jobs.push(applyFetchTo({ tabId, sessionId }));
  }
  await Promise.all(jobs);
}

function forgetTab(tabId) {
  attachedTabs.delete(tabId);
  childSessions.delete(tabId);
  docSeen.delete(tabId);
  let changed = false;
  for (let i = queue.length - 1; i >= 0; i--) if (queue[i].src.tabId === tabId) { queue.splice(i, 1); changed = true; }
  if (changed) queueChanged();
}


// ---------------------------------------------------------------- history (Network domain)

function summary(e) {
  return {
    id: e.id, ts: e.ts, tabId: e.tabId, method: e.method, url: e.url, host: e.host, path: e.path,
    hasParams: e.hasParams, edited: !!(e.origReqRaw || e.origResRaw), status: e.status, length: e.length,
    mime: e.mime, ext: e.ext, timeMs: e.timeMs, type: e.type, comment: e.comment || '', highlight: e.highlight || '',
    error: e.error || '', ip: e.ip || '', done: !!e.done,
  };
}

function setRequestFields(e, method, url, body) {
  const u = splitUrl(url);
  e.method = method; e.url = url; e.host = u.host; e.hostname = u.hostname; e.path = u.path; e.scheme = u.scheme;
  e.ext = urlExt(url);
  e.reqBody = body || '';
  e.hasParams = !!u.search || !!e.reqBody;
}

function newEntry(src, p) {
  const e = { id: nextId++, ts: Date.now(), tabId: src.tabId, type: p.type || '', reqHeaders: headersToArray(p.request.headers), t0: p.timestamp };
  setRequestFields(e, p.request.method, p.request.url, p.request.postData);
  history.push(e);
  byId.set(e.id, e);
  while (history.length > settings.historyMax) byId.delete(history.shift().id);
  return e;
}

function touch(e) { if (byId.has(e.id)) broadcast({ ev: 'historyUpdate', row: summary(e) }); }

function cleanRawHeaders(obj) {
  const hs = headersToArray(obj);
  const authority = hs.find((x) => x.name === ':authority');
  const out = hs.filter((x) => !x.name.startsWith(':'));
  if (authority && getHeader(out, 'host') === undefined) out.unshift({ name: 'Host', value: authority.value });
  return out;
}

function takeResExtra(key, status) {
  const q = pendResExtra.get(key);
  if (!q) return null;
  const i = q.findIndex((x) => x.statusCode === status);
  if (i < 0) return null;
  const [x] = q.splice(i, 1);
  if (!q.length) pendResExtra.delete(key);
  return x.headers;
}

function setResponse(e, key, r) {
  e.status = r.status;
  e.statusText = r.statusText || '';
  e.mime = r.mimeType || (getHeader(headersToArray(r.headers), 'content-type') || '').split(';')[0];
  e.ip = r.remoteIPAddress || '';
  const raw = takeResExtra(key, r.status);
  e.resHeaders = raw ? cleanRawHeaders(raw) : headersToArray(r.headers);
  e.resRaw = !!raw;
}

function applyPendingEdit(e, key) {
  const patch = pendEdits.get(key);
  if (!patch) return;
  pendEdits.delete(key);
  applyEdit(e, patch);
}

function applyEdit(e, patch) {
  if (patch.request) {
    e.origReqRaw = patch.origReqRaw;
    setRequestFields(e, patch.request.method, patch.request.url, patch.request.body);
    e.reqHeaders = patch.request.headers;
    e.reqLocked = true; // keep what the user sent visible even if the wire copy differs slightly
  }
  if (patch.origResRaw) e.origResRaw = patch.origResRaw;
  if (patch.dropped) e.dropped = true;
}

function recordEdit(src, networkId, patch) {
  if (!networkId) return;
  const key = keyOf(src, networkId);
  const e = reqMap.get(key);
  if (e) { applyEdit(e, patch); touch(e); } else pendEdits.set(key, { ...(pendEdits.get(key) || {}), ...patch });
}

async function onNetwork(src, method, p) {
  const key = keyOf(src, p.requestId);
  switch (method) {
    case 'Network.requestWillBeSent': {
      if (!/^https?:/i.test(p.request.url)) return;
      const prev = reqMap.get(key);
      if (prev && p.redirectResponse) {
        setResponse(prev, key, p.redirectResponse);
        prev.timeMs = Math.round((p.timestamp - prev.t0) * 1000);
        prev.length = 0; prev.done = true;
        touch(prev);
      }
      if (p.type === 'Document' && !src.sessionId) docSeen.add(src.tabId);
      const e = newEntry(src, p);
      reqMap.set(key, e);
      const extra = pendReqExtra.get(key);
      if (extra && extra.length) { e.reqHeaders = cleanRawHeaders(extra.shift()); e.reqRaw = true; }
      applyPendingEdit(e, key);
      broadcast({ ev: 'history', row: summary(e) });
      if (p.request.hasPostData && p.request.postData === undefined) {
        const r = await quiet(dbg(srcOf(src), 'Network.getRequestPostData', { requestId: p.requestId }));
        if (r && r.postData && !e.reqLocked) { e.reqBody = r.postData; e.hasParams = true; touch(e); }
      }
      return;
    }
    case 'Network.requestWillBeSentExtraInfo': {
      const e = reqMap.get(key);
      if (e && !e.reqRaw && !e.done) {
        e.reqRaw = true;
        if (!e.reqLocked) e.reqHeaders = cleanRawHeaders(p.headers);
        else {
          // user-edited request: still surface headers the browser added on the wire (cookies etc.)
          for (const x of cleanRawHeaders(p.headers)) if (getHeader(e.reqHeaders, x.name) === undefined) e.reqHeaders.push(x);
        }
      } else {
        if (!pendReqExtra.has(key)) pendReqExtra.set(key, []);
        pendReqExtra.get(key).push(p.headers);
      }
      return;
    }
    case 'Network.responseReceivedExtraInfo': {
      const e = reqMap.get(key);
      if (e && e.status === p.statusCode && !e.resRaw) { e.resHeaders = cleanRawHeaders(p.headers); e.resRaw = true; return; }
      if (!pendResExtra.has(key)) pendResExtra.set(key, []);
      pendResExtra.get(key).push({ statusCode: p.statusCode, headers: p.headers });
      return;
    }
    case 'Network.responseReceived': {
      const e = reqMap.get(key);
      if (!e) return;
      setResponse(e, key, p.response);
      if (p.type) e.type = p.type;
      touch(e);
      return;
    }
    case 'Network.loadingFinished': {
      const e = reqMap.get(key);
      if (!e) return;
      finish(key);
      e.timeMs = Math.round((p.timestamp - e.t0) * 1000);
      e.length = p.encodedDataLength;
      const r = await quiet(dbg(srcOf(src), 'Network.getResponseBody', { requestId: p.requestId }));
      if (r) storeBody(e, r.body, r.base64Encoded);
      e.done = true;
      touch(e);
      return;
    }
    case 'Network.loadingFailed': {
      const e = reqMap.get(key);
      if (!e) return;
      finish(key);
      e.error = e.dropped ? 'Dropped by user' : p.canceled ? 'Cancelled' : p.errorText || 'Failed';
      e.timeMs = Math.round((p.timestamp - e.t0) * 1000);
      e.done = true;
      touch(e);
      return;
    }
    case 'Network.webSocketCreated':
      wsConns.set(key, p.url);
      return;
    case 'Network.webSocketFrameSent':
    case 'Network.webSocketFrameReceived': {
      const f = {
        id: nextWs++, ts: Date.now(), tabId: src.tabId, url: wsConns.get(key) || '',
        dir: method.endsWith('Sent') ? 'out' : 'in', opcode: p.response.opcode,
        data: String(p.response.payloadData || '').slice(0, 262144), length: (p.response.payloadData || '').length,
      };
      wsFrames.push(f);
      if (wsFrames.length > 5000) wsFrames.shift();
      broadcast({ ev: 'ws', frame: f });
      return;
    }
    case 'Network.webSocketClosed':
      wsConns.delete(key);
      return;
  }
}

function finish(key) {
  reqMap.delete(key);
  pendReqExtra.delete(key);
  pendResExtra.delete(key);
  pendEdits.delete(key);
}

function storeBody(e, body, base64) {
  let text = body, b64 = false;
  if (base64) {
    if (isTextual(e.mime)) { try { text = b64ToUtf8(body); } catch { b64 = true; } } else b64 = true;
  }
  if (text.length > settings.bodyMax) { text = text.slice(0, settings.bodyMax - (b64 ? settings.bodyMax % 4 : 0)); e.resTruncated = true; }
  e.resBody = text;
  e.resB64 = b64;
  if (!e.length) e.length = b64 ? Math.floor(text.length * 0.75) : text.length;
}

function fullEntry(e) {
  const reqModel = { method: e.method, url: e.url, headers: e.reqHeaders, body: e.reqBody };
  let resRaw = '';
  if (e.status !== undefined) {
    const body = e.resB64 ? `[binary body, ${e.length} bytes — not shown]` : e.resBody || '';
    resRaw = buildResponseRaw({ status: e.status, statusText: e.statusText, headers: e.resHeaders, body });
    if (e.resTruncated) resRaw += '\n\n[IntPro: body truncated in history]';
  }
  return {
    ...summary(e), scheme: e.scheme, reqRaw: buildRequestRaw(reqModel), resRaw,
    origReqRaw: e.origReqRaw || '', origResRaw: e.origResRaw || '',
    reqHeaders: e.reqHeaders, reqBody: e.reqBody, resB64: e.resB64 ? e.resBody : '',
  };
}

// ---------------------------------------------------------------- match & replace

function replaceIn(text, rule) {
  if (!rule.match) return text;
  if (rule.regex) {
    try { return text.replace(new RegExp(rule.match, 'g'), rule.replace || ''); } catch { return text; }
  }
  return text.split(rule.match).join(rule.replace || '');
}

function applyHeaderRule(headers, rule) {
  if (!rule.match) {
    // empty match = add a header
    const i = (rule.replace || '').indexOf(':');
    return i > 0 ? [...headers, { name: rule.replace.slice(0, i).trim(), value: rule.replace.slice(i + 1).trim() }] : headers;
  }
  const out = [];
  for (const x of headers) {
    const line = replaceIn(`${x.name}: ${x.value}`, rule);
    const i = line.indexOf(':');
    if (line.trim() && i > 0) out.push({ name: line.slice(0, i).trim(), value: line.slice(i + 1).trim() });
  }
  return out;
}

function applyRequestRules(m) {
  let out = { ...m, headers: m.headers.map((x) => ({ ...x })) };
  for (const r of settings.rules || []) {
    if (!r.enabled) continue;
    if (r.type === 'reqHeader') out.headers = applyHeaderRule(out.headers, r);
    else if (r.type === 'reqBody' && out.body) out.body = replaceIn(out.body, r);
    else if (r.type === 'reqLine') {
      const u = splitUrl(out.url);
      const line = replaceIn(`${out.method} ${u.path} HTTP/1.1`, r);
      const mm = /^(\S+)\s+(\S+)/.exec(line);
      if (mm) { out.method = mm[1].toUpperCase(); out.url = /^https?:/i.test(mm[2]) ? mm[2] : `${u.scheme}://${u.host}${mm[2].startsWith('/') ? '' : '/'}${mm[2]}`; }
    }
  }
  return out;
}

function applyResponseRules(m) {
  const out = { ...m, headers: m.headers.map((x) => ({ ...x })) };
  for (const r of settings.rules || []) {
    if (!r.enabled) continue;
    if (r.type === 'resHeader') out.headers = applyHeaderRule(out.headers, r);
    else if (r.type === 'resBody' && out.body != null) out.body = replaceIn(out.body, r);
  }
  return out;
}

// ---------------------------------------------------------------- interception (Fetch domain)

const sameHeaders = (a, b) => a.length === b.length && a.every((x, i) => x.name === b[i].name && x.value === b[i].value);
const wireHeaders = (hs) => hs.filter((x) => !/^(host|content-length)$/i.test(x.name) && !x.name.startsWith(':'));

function shouldIntercept(url, stageFlag) {
  if (!settings.interceptOn || !stageFlag) return false;
  if (settings.skipStatic && isStaticUrl(url)) return false;
  return siteInScope(settings, splitUrl(url).hostname);
}

async function onPaused(src, p) {
  const cont = () => dbg(src, 'Fetch.continueRequest', { requestId: p.requestId });
  try {
    if (!/^https?:/i.test(p.request.url)) return await cont();
    if (p.responseErrorReason) return await cont();
    if (p.responseStatusCode !== undefined) return await pausedResponse(src, p, cont);
    return await pausedRequest(src, p, cont);
  } catch (e) {
    console.warn('IntPro: pause handling failed', e);
    await quiet(cont());
  }
}

async function pausedRequest(src, p, cont) {
  const req = p.request;
  let body = req.postData;
  if (body === undefined && req.hasPostData && p.networkId) {
    const r = await quiet(dbg(src, 'Network.getRequestPostData', { requestId: p.networkId }));
    body = r ? r.postData : '';
  }
  const orig = { method: req.method, url: req.url, headers: headersToArray(req.headers), body: body || '' };
  const model = applyRequestRules(orig);
  if (!shouldIntercept(req.url, settings.interceptRequests)) return continueRequest(src, p, orig, model, null);

  // Chrome adds cookies after this point; show them so the user sees (and can edit) the real request.
  let cookie = null;
  if (getHeader(model.headers, 'cookie') === undefined) {
    const r = await quiet(dbg(src, 'Network.getCookies', { urls: [req.url] }));
    if (r && r.cookies && r.cookies.length) {
      cookie = r.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
      model.headers.push({ name: 'Cookie', value: cookie });
    }
  }
  const u = splitUrl(req.url);
  enqueue({
    kind: 'request', src: srcOf(src), requestId: p.requestId, networkId: p.networkId, url: req.url, method: req.method,
    host: u.host, scheme: u.scheme, type: p.resourceType, raw: buildRequestRaw(model), orig, model, cookie,
  });
}

// Continue a paused request, overriding only what differs from what the browser was going to send.
async function continueRequest(src, p, orig, model, cookie) {
  let headers = wireHeaders(model.headers);
  if (cookie !== null && getHeader(headers, 'cookie') === cookie) headers = headers.filter((x) => x.name.toLowerCase() !== 'cookie');
  const params = { requestId: p.requestId };
  if (model.url !== orig.url) params.url = model.url;
  if (model.method !== orig.method) params.method = model.method;
  if (!sameHeaders(headers, wireHeaders(orig.headers))) params.headers = headers;
  if ((model.body || '') !== (orig.body || '')) {
    params.postData = utf8ToB64(model.body || '');
    params.headers = params.headers || headers;
  }
  const changed = Object.keys(params).length > 1;
  for (;;) {
    try { await dbg(src, 'Fetch.continueRequest', params); break; } catch (e) {
      // Chrome refuses a few headers (e.g. Host); drop the offender and retry
      const m = /Unsafe header: ([^"}]+)/.exec(String(e.message));
      if (!m || !params.headers) throw e;
      const bad = m[1].trim().toLowerCase();
      const next = params.headers.filter((x) => x.name.toLowerCase() !== bad);
      if (next.length === params.headers.length) throw e;
      params.headers = next;
    }
  }
  if (changed) recordEdit(src, p.networkId, { request: { method: model.method, url: model.url, headers: model.headers, body: model.body }, origReqRaw: buildRequestRaw(orig) });
}

async function pausedResponse(src, p, cont) {
  const url = p.request.url;
  const headers = headersToArray(p.responseHeaders);
  const ctype = (getHeader(headers, 'content-type') || '').split(';')[0].trim();
  const isRedirect = p.responseStatusCode >= 300 && p.responseStatusCode < 400;
  const hasRules = (settings.rules || []).some((r) => r.enabled && r.type.startsWith('res'));
  const want = shouldIntercept(url, settings.interceptResponses) && isTextual(ctype);
  if (!want && !(hasRules && isTextual(ctype))) return cont();

  let body = null;
  if (!isRedirect) {
    const r = await quiet(dbg(src, 'Fetch.getResponseBody', { requestId: p.requestId }));
    if (r) { try { body = r.base64Encoded ? b64ToUtf8(r.body) : r.body; } catch { body = null; } }
  }
  // Chrome leaves Set-Cookie out of the paused response; recover it from the raw header stream so it can be seen and edited.
  if (want && getHeader(headers, 'set-cookie') === undefined) headers.push(...(await rawSetCookies(src, p.networkId, p.responseStatusCode)));
  const orig = { status: p.responseStatusCode, statusText: p.responseStatusText || '', headers, body };
  const model = applyResponseRules(orig);
  if (!want) return finishResponse(src, p, orig, model);
  const u = splitUrl(url);
  enqueue({
    kind: 'response', src: srcOf(src), requestId: p.requestId, networkId: p.networkId, url, method: p.request.method,
    host: u.host, scheme: u.scheme, type: p.resourceType, raw: buildResponseRaw(model), orig, model, noBody: body === null,
  });
}

async function rawSetCookies(src, networkId, status) {
  if (!networkId) return [];
  const key = keyOf(src, networkId);
  for (let i = 0; i < 6; i++) {
    const queued = (pendResExtra.get(key) || []).find((x) => x.statusCode === status);
    const e = reqMap.get(key);
    const raw = queued ? cleanRawHeaders(queued.headers) : e && e.resRaw && e.status === status ? e.resHeaders : null;
    if (raw) return raw.filter((x) => x.name.toLowerCase() === 'set-cookie').map((x) => ({ ...x }));
    await new Promise((r) => setTimeout(r, 20));
  }
  return [];
}

async function finishResponse(src, p, orig, model) {
  const same = model.status === orig.status && model.statusText === orig.statusText && sameHeaders(model.headers, orig.headers) && (model.body ?? null) === (orig.body ?? null);
  if (same) return dbg(src, 'Fetch.continueRequest', { requestId: p.requestId });
  const origResRaw = buildResponseRaw(orig);
  if (orig.body === null) {
    // no body available (redirects, binary): only status/headers can change
    await dbg(src, 'Fetch.continueResponse', { requestId: p.requestId, responseCode: model.status, responsePhrase: model.statusText || undefined, responseHeaders: model.headers });
  } else {
    const body = model.body || '';
    const headers = model.headers.filter((x) => !/^(content-length|content-encoding|transfer-encoding)$/i.test(x.name));
    headers.push({ name: 'Content-Length', value: String(new TextEncoder().encode(body).length) });
    await dbg(src, 'Fetch.fulfillRequest', { requestId: p.requestId, responseCode: model.status, responsePhrase: model.statusText || undefined, responseHeaders: headers, body: utf8ToB64(body) });
  }
  recordEdit(src, p.networkId, { origResRaw });
}

function queueView() {
  return queue.map((q) => ({ qid: q.qid, kind: q.kind, tabId: q.src.tabId, url: q.url, method: q.method, host: q.host, scheme: q.scheme, type: q.type, raw: q.raw, noBody: !!q.noBody, ts: q.ts }));
}
function queueChanged() { updateBadge(); broadcast({ ev: 'queue', queue: queueView() }); }
function enqueue(item) { item.qid = nextQid++; item.ts = Date.now(); queue.push(item); queueChanged(); }
function takeItem(qid) {
  const i = queue.findIndex((q) => q.qid === qid);
  return i < 0 ? null : queue.splice(i, 1)[0];
}

async function forwardItem(item, raw) {
  const p = { requestId: item.requestId, networkId: item.networkId };
  if (raw === undefined || raw === null) raw = item.raw;
  if (item.kind === 'request') {
    let model = item.model;
    if (raw !== item.raw) {
      const parsed = parseRequestRaw(raw);
      model = { method: parsed.method, url: requestUrl(parsed, { scheme: item.scheme, host: item.host }), headers: parsed.headers, body: parsed.body };
    }
    await continueRequest(item.src, p, item.orig, model, item.cookie);
  } else {
    let model = item.model;
    if (raw !== item.raw) {
      const parsed = parseResponseRaw(raw);
      model = { status: parsed.status, statusText: parsed.statusText, headers: parsed.headers, body: item.noBody ? null : parsed.body };
    }
    await finishResponse(item.src, p, item.orig, model);
  }
}

async function forward(qid, raw) {
  const item = queue.find((q) => q.qid === qid);
  if (!item) return { ok: false, error: 'Message is no longer pending' };
  // validate edits before removing from the queue so a typo does not lose the message
  try {
    if (raw != null && raw !== item.raw) item.kind === 'request' ? requestUrl(parseRequestRaw(raw), { scheme: item.scheme, host: item.host }) : parseResponseRaw(raw);
  } catch (e) { return { ok: false, error: e.message }; }
  takeItem(qid);
  queueChanged();
  try { await forwardItem(item, raw); return { ok: true }; } catch (e) {
    await quiet(dbg(item.src, 'Fetch.continueRequest', { requestId: item.requestId }));
    return { ok: false, error: 'Forwarded unmodified — Chrome rejected the edit: ' + e.message };
  }
}

async function drop(qid) {
  const item = takeItem(qid);
  if (!item) return { ok: false };
  queueChanged();
  recordEdit(item.src, item.networkId, { dropped: true });
  await quiet(dbg(item.src, 'Fetch.failRequest', { requestId: item.requestId, errorReason: 'BlockedByClient' }));
  return { ok: true };
}

async function releaseAll(silent) {
  const items = queue.splice(0);
  if (!items.length) return;
  queueChanged();
  if (silent) return;
  await Promise.all(items.map((item) => forwardItem(item).catch(() => quiet(dbg(item.src, 'Fetch.continueRequest', { requestId: item.requestId })))));
}

// ---------------------------------------------------------------- request sender (Repeater / Intruder / Sequencer)
// Requests are issued from a hidden extension page; the debugger rewrites them on the way out so the
// method, headers (including Cookie) and body are exactly what the user typed, and reads the raw reply.

const sender = { targetId: null, ready: null, jobs: new Map(), extra: new Map(), seq: 0, idle: null };

function senderReset(reason) {
  sender.targetId = null; sender.ready = null;
  for (const j of sender.jobs.values()) j.done({ error: reason });
  sender.jobs.clear(); sender.extra.clear();
}

function ensureSender() {
  if (sender.ready) return sender.ready;
  sender.ready = (async () => {
    const targetId = await platform.senderOpen();
    sender.targetId = targetId;
    const src = { targetId };
    await dbg(src, 'Network.enable');
    await dbg(src, 'Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }, { urlPattern: '*', requestStage: 'Response' }] });
  })().catch((e) => { sender.ready = null; sender.targetId = null; throw e; });
  return sender.ready;
}

function senderIdle() {
  clearTimeout(sender.idle);
  // release the debugger (and Chrome's banner) when nothing else needs it
  sender.idle = setTimeout(async () => {
    if (sender.jobs.size || !sender.targetId) return;
    const targetId = sender.targetId;
    senderReset('idle');
    await quiet(platform.senderClose(targetId));
  }, 45000);
}

async function sendRaw({ raw, scheme, host, timeout = 30000 }) {
  let parsed, url;
  try { parsed = parseRequestRaw(raw); url = requestUrl(parsed, { scheme, host }).split('#')[0]; new URL(url); } catch (e) { return { error: e.message }; }
  try { await ensureSender(); } catch (e) { return { error: e.message }; }
  clearTimeout(sender.idle);
  const id = ++sender.seq;
  const src = { targetId: sender.targetId };
  return new Promise((resolve) => {
    const timer = setTimeout(() => job.done({ error: `Timed out after ${timeout / 1000}s` }), timeout);
    const job = {
      id, parsed, url, t0: performance.now(),
      done(result) {
        if (!sender.jobs.delete(id)) return;
        clearTimeout(timer);
        senderIdle();
        resolve({ ...result, url, timeMs: Math.round(performance.now() - job.t0) });
      },
    };
    sender.jobs.set(id, job);
    // No redirect:'manual' here (file pages may not use it); the reply is captured and then replaced
    // with an empty one in onSenderEvent, so redirects are never followed and nothing loads twice.
    const init = `{mode:'${platform.senderFetchMode || 'no-cors'}',credentials:'omit',cache:'no-store'${parsed.body ? ",method:'POST',body:'x'" : ''}}`;
    const expression = `fetch(${JSON.stringify(url + '#intpro-' + id)}, ${init}).then(() => '', (e) => String(e && e.message || e))`;
    dbg(src, 'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }).then((r) => {
      const err = r && r.result && r.result.value;
      // network-level failures normally arrive through Fetch.requestPaused; this is the safety net
      if (err) setTimeout(() => job.done({ error: err }), 400);
    }, (e) => job.done({ error: e.message }));
  });
}

async function onSenderEvent(method, p) {
  const src = { targetId: sender.targetId };
  if (method === 'Network.responseReceivedExtraInfo') {
    sender.extra.set(p.requestId, p);
    if (sender.extra.size > 200) sender.extra.delete(sender.extra.keys().next().value);
    return;
  }
  if (method !== 'Fetch.requestPaused') return;
  const m = /#intpro-(\d+)$/.exec(p.request.urlFragment || '');
  const job = m && sender.jobs.get(Number(m[1]));
  if (!job) return quiet(dbg(src, 'Fetch.continueRequest', { requestId: p.requestId }));
  try {
    if (p.responseErrorReason) {
      await quiet(dbg(src, 'Fetch.continueRequest', { requestId: p.requestId }));
      return job.done({ error: 'Request failed: ' + p.responseErrorReason });
    }
    if (p.responseStatusCode === undefined) {
      const params = { requestId: p.requestId, method: job.parsed.method, headers: wireHeaders(job.parsed.headers) };
      if (job.parsed.body) params.postData = utf8ToB64(job.parsed.body);
      job.t0 = performance.now();
      for (;;) {
        try { await dbg(src, 'Fetch.continueRequest', params); break; } catch (e) {
          const mm = /Unsafe header: ([^"}]+)/.exec(String(e.message));
          const bad = mm && mm[1].trim().toLowerCase();
          const next = bad ? params.headers.filter((x) => x.name.toLowerCase() !== bad) : params.headers;
          if (next.length === params.headers.length) throw e;
          params.headers = next;
        }
      }
      return;
    }
    const timeMs = Math.round(performance.now() - job.t0);
    let headers = headersToArray(p.responseHeaders);
    // the raw header block (with Set-Cookie) arrives on a separate event; give it a moment
    for (let i = 0; i < 10 && p.networkId && !sender.extra.has(p.networkId); i++) await new Promise((r) => setTimeout(r, 20));
    const extra = p.networkId && sender.extra.get(p.networkId);
    if (extra) { headers = cleanRawHeaders(extra.headers); sender.extra.delete(p.networkId); }
    let bodyB64 = '';
    let bodyErr = '';
    const r = await dbg(src, 'Fetch.getResponseBody', { requestId: p.requestId }).catch((e) => { bodyErr = String(e.message || e); return null; });
    if (r) bodyB64 = r.base64Encoded ? r.body : utf8ToB64(r.body);
    await quiet(dbg(src, 'Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 204, responseHeaders: [] }));
    const bytes = bodyB64 ? b64ToBytes(bodyB64) : new Uint8Array(0);
    const mime = (getHeader(headers, 'content-type') || '').split(';')[0].trim();
    let body = '';
    let binary = false;
    if (isTextual(mime)) body = new TextDecoder().decode(bytes); else { binary = bytes.length > 0; body = binary ? `[binary body, ${bytes.length} bytes]` : ''; }
    if (bodyErr && ![204, 304].includes(p.responseStatusCode) && !(p.responseStatusCode >= 300 && p.responseStatusCode < 400)) body = `[IntPro could not read the body: ${bodyErr}]`;
    const res = { status: p.responseStatusCode, statusText: p.responseStatusText || '', headers };
    job.done({ ...res, body, binary, length: bytes.length, raw: buildResponseRaw({ ...res, body }) });
    job.t0 = performance.now() - timeMs;
  } catch (e) {
    await quiet(dbg(src, 'Fetch.continueRequest', { requestId: p.requestId }));
    job.done({ error: e.message });
  }
}


// ---------------------------------------------------------------- platform callbacks

platform.init({
  // `late` = the tab was already navigating when we attached (only possible in extension mode).
  tabAttached(tabId, late) {
    attachedTabs.add(tabId);
    return loaded.then(async () => {
      await setupSession({ tabId });
      if (!late || !late.url || !settings.reloadMissed) return;
      if (!shouldIntercept(late.url, settings.interceptRequests)) return;
      await new Promise((r) => setTimeout(r, 250));
      // the page's own request beat us: load it again so it can be held like any other
      if (!docSeen.has(tabId) && attachedTabs.has(tabId)) await quiet(dbg({ tabId }, 'Page.reload'));
    });
  },
  tabGone(tabId, reason) {
    forgetTab(tabId);
    // The user pressed "Cancel" on Chrome's debugging banner: respect that and stop capturing.
    if (reason === 'canceled_by_user' && settings.captureOn) setSettings({ captureOn: false });
  },
  senderGone() { senderReset('sender detached'); },
  event(src, method, params) {
    if (src.targetId) { if (src.targetId === sender.targetId) onSenderEvent(method, params); return; }
    if (src.tabId === undefined) return;
    if (method === 'Fetch.requestPaused') { onPaused(srcOf(src), params); return; }
    if (method === 'Target.attachedToTarget') {
      if (!childSessions.has(src.tabId)) childSessions.set(src.tabId, new Set());
      childSessions.get(src.tabId).add(params.sessionId);
      setupSession({ tabId: src.tabId, sessionId: params.sessionId });
      return;
    }
    if (method === 'Target.detachedFromTarget') { childSessions.get(src.tabId)?.delete(params.sessionId); return; }
    if (method.startsWith('Network.')) onNetwork(src, method, params);
  },
});

// ---------------------------------------------------------------- project save / open
// History and WebSocket frames move in chunks (by id cursor) so big projects stay under the
// extension message-size limit. Imported data is untrusted: every field is type-checked.

const PROJECT_FIELDS = ['ts', 'type', 'method', 'url', 'reqHeaders', 'reqBody', 'status', 'statusText', 'mime', 'ip',
  'resHeaders', 'resRaw', 'resBody', 'resB64', 'resTruncated', 'length', 'timeMs', 'error', 'done', 'comment',
  'highlight', 'origReqRaw', 'origResRaw', 'dropped'];
const HIGHLIGHTS = new Set(['', 'red', 'orange', 'yellow', 'green', 'blue', 'purple']);
const CHUNK_CHARS = 8 * 1024 * 1024;
const pStr = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const pNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const pHeaders = (v) => (Array.isArray(v) ? v.filter((h) => h && typeof h.name === 'string' && h.name).map((h) => ({ name: h.name, value: pStr(h.value) })) : []);

function exportEntry(e) {
  const out = { id: e.id };
  for (const k of PROJECT_FIELDS) if (e[k] !== undefined && e[k] !== '') out[k] = e[k];
  return out;
}
const entryChars = (e) => 2000 + (e.reqBody || '').length + (e.resBody || '').length + (e.origReqRaw || '').length + (e.origResRaw || '').length;

function exportChunk(list, after, toJson, size) {
  const out = [];
  let chars = 0, last = after;
  for (const x of list) {
    if (x.id <= after) continue;
    out.push(toJson(x)); chars += size(x); last = x.id;
    if (chars >= CHUNK_CHARS) return { items: out, next: last };
  }
  return { items: out, next: null };
}

function importEntry(x) {
  if (!x || typeof x !== 'object' || typeof x.url !== 'string' || !x.url) return null;
  const e = { id: nextId++, ts: pNum(x.ts) ?? Date.now(), tabId: -1, type: pStr(x.type), reqHeaders: pHeaders(x.reqHeaders), done: true, imported: true };
  setRequestFields(e, pStr(x.method).replace(/[^A-Za-z-]/g, '').toUpperCase() || 'GET', x.url, pStr(x.reqBody));
  const status = pNum(x.status);
  if (status !== undefined) {
    e.status = status; e.statusText = pStr(x.statusText); e.mime = pStr(x.mime);
    e.resHeaders = pHeaders(x.resHeaders); e.resRaw = !!x.resRaw;
    e.resBody = pStr(x.resBody); e.resB64 = !!x.resB64; e.resTruncated = !!x.resTruncated;
  }
  e.length = pNum(x.length) ?? (e.resBody || '').length;
  e.timeMs = pNum(x.timeMs);
  for (const k of ['ip', 'error', 'comment']) e[k] = pStr(x[k]);
  e.highlight = HIGHLIGHTS.has(x.highlight) ? x.highlight : '';
  if (x.origReqRaw) e.origReqRaw = pStr(x.origReqRaw);
  if (x.origResRaw) e.origResRaw = pStr(x.origResRaw);
  if (x.dropped) e.dropped = true;
  e.reqLocked = true;
  return e;
}

function importFrame(x) {
  if (!x || typeof x !== 'object') return null;
  const data = pStr(x.data).slice(0, 262144);
  return { id: nextWs++, ts: pNum(x.ts) ?? Date.now(), tabId: -1, url: pStr(x.url), dir: x.dir === 'out' ? 'out' : 'in', opcode: pNum(x.opcode) ?? 1, data, length: pNum(x.length) ?? data.length };
}

function projectImport(msg) {
  if (msg.part === 'history') {
    if (msg.replace) { history.length = 0; byId.clear(); nextId = 1; }
    let n = 0;
    for (const x of Array.isArray(msg.items) ? msg.items : []) {
      const e = importEntry(x);
      if (!e) continue;
      history.push(e); byId.set(e.id, e); n++;
    }
    return { ok: true, added: n };
  }
  if (msg.part === 'ws') {
    if (msg.replace) { wsFrames.length = 0; nextWs = 1; }
    let n = 0;
    for (const x of Array.isArray(msg.items) ? msg.items : []) { const f = importFrame(x); if (f) { wsFrames.push(f); n++; } }
    return { ok: true, added: n };
  }
  if (msg.part === 'done') {
    while (history.length > settings.historyMax) byId.delete(history.shift().id);
    while (wsFrames.length > 5000) wsFrames.shift();
    broadcast({ ev: 'historyReload' });
    broadcast({ ev: 'wsReload' });
    return { ok: true, history: history.length, ws: wsFrames.length };
  }
  return { error: 'unknown import part' };
}

// ---------------------------------------------------------------- messages from the UI

async function handle(msg) {
  await ready;
  switch (msg.cmd) {
    case 'state': return { mode: platform.mode, settings, queue: queueView(), attachedTabs: [...attachedTabs], historyCount: history.length };
    case 'settings:set': return setSettings(msg.patch);
    case 'site:set': {
      const pattern = normalizeSite(msg.host);
      if (!pattern) return settings;
      const sites = settings.sites.filter((s) => s.pattern !== pattern);
      if (!msg.remove) sites.push({ pattern, enabled: !!msg.enabled });
      return setSettings({ sites });
    }
    case 'site:status': {
      const hostname = splitUrl(msg.url || '').hostname;
      return { hostname, inScope: siteInScope(settings, hostname), entry: findSite(settings.sites, hostname) };
    }
    case 'history:list': return history.map(summary);
    case 'history:get': { const e = byId.get(msg.id); return e ? fullEntry(e) : null; }
    case 'history:clear': history.length = 0; byId.clear(); broadcast({ ev: 'historyCleared' }); return true;
    case 'history:delete':
      for (const id of msg.ids) { const e = byId.get(id); if (e) { byId.delete(id); history.splice(history.indexOf(e), 1); } }
      broadcast({ ev: 'historyReload' });
      return true;
    case 'history:annotate': {
      const e = byId.get(msg.id);
      if (!e) return false;
      if (msg.comment !== undefined) e.comment = msg.comment;
      if (msg.highlight !== undefined) e.highlight = msg.highlight;
      touch(e);
      return true;
    }
    case 'history:search': {
      const q = String(msg.q || '').toLowerCase();
      const ids = [];
      for (const e of history) {
        const f = fullEntry(e);
        if (f.reqRaw.toLowerCase().includes(q) || f.resRaw.toLowerCase().includes(q)) ids.push(e.id);
      }
      return ids;
    }
    case 'history:export': return history.map(fullEntry);
    case 'queue:forward': return forward(msg.qid, msg.raw);
    case 'queue:drop': return drop(msg.qid);
    case 'queue:forwardAll': await releaseAll(); return { ok: true };
    case 'ws:list': return wsFrames;
    case 'ws:clear': wsFrames.length = 0; return true;
    case 'project:exportHistory': return { ...exportChunk(history, Number(msg.after) || 0, exportEntry, entryChars), total: history.length };
    case 'project:exportWs': return { ...exportChunk(wsFrames, Number(msg.after) || 0, (f) => ({ ...f }), (f) => 300 + f.data.length), total: wsFrames.length };
    case 'project:import': return projectImport(msg);
    case 'send': return sendRaw(msg);
    case 'open': return platform.openUi(msg.mode, msg.windowId);
  }
  return { error: 'unknown command ' + msg.cmd };
}


return {
  handle: (msg) => handle(msg).catch((e) => ({ error: String((e && e.message) || e) })),
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
};
};
})();
