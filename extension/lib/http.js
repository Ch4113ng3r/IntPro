// Shared helpers for turning browser request/response data into editable raw HTTP text and back.
// Classic script (no ES modules) so the same file loads in the extension and from a local file.
(function () {
'use strict';

function headersToArray(h) {
  if (!h) return [];
  if (Array.isArray(h)) return h.map((x) => ({ name: String(x.name), value: String(x.value) }));
  const out = [];
  for (const [name, value] of Object.entries(h)) {
    // CDP joins repeated headers (e.g. Set-Cookie) with newlines
    for (const v of String(value).split('\n')) out.push({ name, value: v });
  }
  return out;
}

function getHeader(headers, name) {
  const n = name.toLowerCase();
  const f = (headers || []).find((x) => x.name.toLowerCase() === n);
  return f ? f.value : undefined;
}

function splitUrl(url) {
  try {
    const u = new URL(url);
    return { scheme: u.protocol.replace(':', ''), host: u.host, hostname: u.hostname, path: u.pathname + u.search, pathname: u.pathname, search: u.search };
  } catch {
    return { scheme: 'http', host: '', hostname: '', path: url, pathname: url, search: '' };
  }
}

function buildRequestRaw({ method, url, headers, body }) {
  const u = splitUrl(url);
  const hs = (headers || []).filter((x) => !x.name.startsWith(':'));
  const lines = [`${method} ${u.path || '/'} HTTP/1.1`, `Host: ${getHeader(hs, 'host') ?? u.host}`];
  for (const x of hs) if (x.name.toLowerCase() !== 'host') lines.push(`${x.name}: ${x.value}`);
  return lines.join('\n') + '\n\n' + (body || '');
}

function splitHead(text) {
  const t = String(text).replace(/\r\n/g, '\n');
  const i = t.indexOf('\n\n');
  return i < 0 ? [t.replace(/\n+$/, ''), ''] : [t.slice(0, i), t.slice(i + 2)];
}

function parseHeaderLines(lines) {
  const headers = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const i = line.indexOf(':');
    if (i <= 0) continue;
    headers.push({ name: line.slice(0, i).trim(), value: line.slice(i + 1).trim() });
  }
  return headers;
}

function parseRequestRaw(text) {
  const [head, body] = splitHead(text);
  const lines = head.split('\n');
  const first = (lines.shift() || '').trim();
  const m = /^(\S+)\s+(.*?)(?:\s+(HTTP\/[\d.]+))?$/.exec(first);
  if (!m) throw new Error('Bad request line: ' + first);
  return { method: m[1].toUpperCase(), target: m[2] || '/', version: m[3] || 'HTTP/1.1', headers: parseHeaderLines(lines), body };
}

// Resolve the full URL for a parsed raw request. `base` supplies scheme (and host when no Host header is present).
function requestUrl(parsed, base) {
  if (/^https?:\/\//i.test(parsed.target)) return parsed.target;
  const host = getHeader(parsed.headers, 'host') || base.host;
  if (!host) throw new Error('No Host header and no target host');
  const target = parsed.target.startsWith('/') ? parsed.target : '/' + parsed.target;
  return `${base.scheme || 'https'}://${host}${target}`;
}

function buildResponseRaw({ status, statusText, headers, body }) {
  const lines = [`HTTP/1.1 ${status}${statusText ? ' ' + statusText : ''}`];
  for (const x of headers || []) if (!x.name.startsWith(':')) lines.push(`${x.name}: ${x.value}`);
  return lines.join('\n') + '\n\n' + (body ?? '');
}

function parseResponseRaw(text) {
  const [head, body] = splitHead(text);
  const lines = head.split('\n');
  const first = (lines.shift() || '').trim();
  const m = /^HTTP\/[\d.]+\s+(\d{3})\s*(.*)$/.exec(first);
  if (!m) throw new Error('Bad status line: ' + first);
  return { status: Number(m[1]), statusText: m[2] || '', headers: parseHeaderLines(lines), body };
}

function isTextual(mime) {
  const m = (mime || '').toLowerCase();
  return !m || /^text\//.test(m) || /(json|xml|javascript|ecmascript|x-www-form-urlencoded|html|csv|yaml|graphql)/.test(m);
}

const STATIC_EXT = /\.(js|mjs|css|png|jpe?g|gif|svg|ico|webp|avif|bmp|woff2?|ttf|otf|eot|mp4|webm|mp3|ogg|wav|map)$/i;
function isStaticUrl(url) {
  return STATIC_EXT.test(splitUrl(url).pathname);
}
function urlExt(url) {
  const m = /\.([a-z0-9]{1,6})$/i.exec(splitUrl(url).pathname);
  return m ? m[1].toLowerCase() : '';
}

function utf8ToB64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function b64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
function b64ToUtf8(b64) {
  return new TextDecoder('utf-8').decode(b64ToBytes(b64));
}

// Site patterns: "example.com" also covers its subdomains; "*" globs are supported.
function normalizeSite(input) {
  let s = String(input || '').trim().toLowerCase();
  if (!s) return '';
  s = s.replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '');
  if (!s.startsWith('[')) s = s.replace(/:\d+$/, '');
  return s.replace(/^\*\./, '');
}
function hostMatches(hostname, pattern) {
  const h = (hostname || '').toLowerCase();
  const p = (pattern || '').toLowerCase();
  if (!p) return false;
  if (p.includes('*')) {
    const re = new RegExp('^' + p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
    return re.test(h);
  }
  return h === p || h.endsWith('.' + p);
}
// Returns the most specific matching site entry, or null.
function findSite(sites, hostname) {
  let best = null;
  for (const s of sites || []) {
    if (hostMatches(hostname, s.pattern) && (!best || s.pattern.length > best.pattern.length)) best = s;
  }
  return best;
}
function siteInScope(settings, hostname) {
  const e = findSite(settings.sites, hostname);
  return e ? !!e.enabled : settings.scopeMode === 'all';
}

function toCurl({ method, url, headers, body }) {
  const q = (s) => "'" + String(s).replace(/'/g, `'\\''`) + "'";
  const parts = ['curl', '-i', '-X', method, q(url)];
  for (const x of headers || []) {
    if (/^(host|content-length)$/i.test(x.name) || x.name.startsWith(':')) continue;
    parts.push('-H', q(`${x.name}: ${x.value}`));
  }
  if (body) parts.push('--data-raw', q(body));
  return parts.join(' ');
}

function fmtBytes(n) {
  if (n == null) return '';
  if (n < 1024) return String(n);
  if (n < 1048576) return (n / 1024).toFixed(1) + 'k';
  return (n / 1048576).toFixed(1) + 'M';
}

globalThis.IntPro = globalThis.IntPro || {};
globalThis.IntPro.http = { headersToArray, getHeader, splitUrl, buildRequestRaw, parseRequestRaw, requestUrl, buildResponseRaw, parseResponseRaw, isTextual, isStaticUrl, urlExt, utf8ToB64, b64ToBytes, b64ToUtf8, normalizeSite, hostMatches, findSite, siteInScope, toCurl, fmtBytes };
})();
