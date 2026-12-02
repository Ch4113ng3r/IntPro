// End-to-end test of the background engine against a local server (127.0.0.1 only).
import { launch } from './cdp.mjs';
import { startServer } from './server.mjs';

const srv = await startServer();
const b = await launch({ profile: process.env.INTPRO_PROFILE });
let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  → ' + String(detail).slice(0, 700)}`); };
let reset = async () => {};
const step = async (name, fn) => { try { await reset(); await fn(); } catch (e) { ok(false, name, e.message); } };

try {
  const { id } = await b.send('Extensions.loadUnpacked', { path: process.env.INTPRO_EXT });
  const ext = await b.open(`chrome-extension://${id}/popup/popup.html`);
  const call = (cmd, extra = {}) => ext.eval(`chrome.runtime.sendMessage(${JSON.stringify({ cmd, ...extra })})`);
  const set = (patch) => call('settings:set', { patch });
  const hist = () => call('history:list');
  const queue = async () => (await call('state')).queue;
  const waitQueue = (n = 1) => b.waitFor(async () => { const q = await queue(); return q.length >= n && q; }, { what: `queue >= ${n}` });
  const findHist = (pred, what) => b.waitFor(async () => (await hist()).find(pred), { what });
  const P = srv.port;
  reset = async () => { await set({ interceptOn: false, interceptRequests: true, interceptResponses: false, scopeMode: 'all', sites: [], rules: [] }); };

  let page;
  await step('capture: page load is recorded', async () => {
    page = await b.open(`${srv.base}/page`);
    await b.sleep(300);
    // first load may race the attach; reload to be sure we are attached
    await page.send('Page.reload'); await b.sleep(600);
    const row = await findHist((r) => r.path === '/page' && r.status === 200 && r.done, 'history /page');
    const full = await call('history:get', { id: row.id });
    ok(/^GET \/page HTTP\/1\.1\nHost: 127\.0\.0\.1:\d+/.test(full.reqRaw), 'history: raw request has request line + Host', full.reqRaw);
    ok(full.resRaw.includes('hello ORIGINAL') && full.resRaw.startsWith('HTTP/1.1 200'), 'history: raw response has status + body', full.resRaw);
    ok(/user-agent:/i.test(full.reqRaw), 'history: wire headers captured (User-Agent)', full.reqRaw);
    const st = await call('state');
    ok(st.attachedTabs.length >= 1, 'capture: debugger attached to tabs automatically', JSON.stringify(st.attachedTabs));
  });

  await step('repeater send', async () => {
    const raw = `POST /echo?a=1 HTTP/1.1\nHost: 127.0.0.1:${P}\nCookie: x=1; y=2\nUser-Agent: IntProTest\nX-Foo: bar\nContent-Type: application/json\n\n{"a":1}`;
    const r = await call('send', { raw, scheme: 'http', host: `127.0.0.1:${P}` });
    ok(r.status === 200, 'repeater: got 200', JSON.stringify(r));
    const echo = JSON.parse(r.body);
    ok(echo.method === 'POST' && echo.url === '/echo?a=1', 'repeater: method + url sent as typed', r.body);
    ok(echo.headers.cookie === 'x=1; y=2' && echo.headers['x-foo'] === 'bar' && echo.headers['user-agent'] === 'IntProTest', 'repeater: Cookie / UA / custom headers sent as typed', r.body);
    ok(echo.body === '{"a":1}', 'repeater: body sent as typed', r.body);
    ok(/set-cookie: echoed=1/i.test(r.raw), 'repeater: raw response includes Set-Cookie', r.raw);
    const r2 = await call('send', { raw: `GET /redirect HTTP/1.1\nHost: 127.0.0.1:${P}\n\n`, scheme: 'http', host: '' });
    ok(r2.status === 302 && /location: \/echo\?from=redirect/i.test(r2.raw), 'repeater: 302 shown, not followed', JSON.stringify(r2));
    const r3 = await call('send', { raw: `PUT /echo HTTP/1.1\nHost: 127.0.0.1:${P}\n\nx=1`, scheme: 'http', host: '' });
    ok(r3.status === 200 && JSON.parse(r3.body).method === 'PUT', 'repeater: PUT works', JSON.stringify(r3));
    const r4 = await call('send', { raw: `GET / HTTP/1.1\nHost: 127.0.0.1:1\n\n`, scheme: 'http', host: '' });
    ok(!!r4.error, 'repeater: connection failure reported as error', JSON.stringify(r4));
    const many = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => call('send', { raw: `GET /echo?n=${i} HTTP/1.1\nHost: 127.0.0.1:${P}\n\n`, scheme: 'http', host: '' })));
    ok(many.every((m, i) => m.status === 200 && JSON.parse(m.body).url === `/echo?n=${i + 1}`), 'repeater: concurrent sends are matched to the right response', JSON.stringify(many.map((m) => m.body)));
    const h = await hist();
    ok(!h.some((r) => r.path.startsWith('/echo')), 'repeater: tool traffic stays out of proxy history');
  });

  await step('intercept request: edit + forward', async () => {
    await page.eval(`fetch('/setcookie').then(r => r.text())`);
    await set({ interceptOn: true });
    page.eval(`window.doFetch('/echo?orig=1').catch(e => document.getElementById('out').textContent = 'ERR ' + e.message)`).catch(() => {});
    const [q] = await waitQueue();
    ok(q.kind === 'request' && q.raw.startsWith('GET /echo?orig=1 HTTP/1.1'), 'intercept: request is held', q.raw);
    ok(/Cookie: .*sid=abc123/.test(q.raw), 'intercept: held request shows cookies', q.raw);
    const edited = q.raw.replace('/echo?orig=1', '/echo?edited=1').replace(/sid=abc123/, 'sid=HACKED').replace('\n\n', '\nX-Injected: yes\n\n');
    const fr = await call('queue:forward', { qid: q.qid, raw: edited });
    ok(fr.ok, 'intercept: forward accepted', JSON.stringify(fr));
    const out = await b.waitFor(() => page.eval(`document.getElementById('out').textContent`), { what: 'page output' });
    const echo = JSON.parse(out);
    ok(echo.url === '/echo?edited=1', 'intercept: edited URL reached server', out);
    ok(echo.headers['x-injected'] === 'yes', 'intercept: added header reached server', out);
    ok(/sid=HACKED/.test(echo.headers.cookie || ''), 'intercept: edited Cookie reached server', echo.headers.cookie);
    const row = await findHist((r) => r.path === '/echo?edited=1', 'edited history row');
    ok(row.edited, 'intercept: history marks the request as edited');
    const full = await call('history:get', { id: row.id });
    ok(full.origReqRaw.includes('/echo?orig=1'), 'intercept: original request kept alongside edit', full.origReqRaw);
  });

  await step('intercept request: body edit, forward unmodified, drop', async () => {
    await set({ interceptOn: true });
    await page.eval(`document.getElementById('out').textContent = ''`);
    page.eval(`window.doFetch('/echo', {method:'POST', headers:{'content-type':'application/x-www-form-urlencoded'}, body:'user=bob'})`).catch(() => {});
    let [q] = await waitQueue();
    ok(q.raw.endsWith('\n\nuser=bob'), 'intercept: POST body shown', q.raw);
    await call('queue:forward', { qid: q.qid, raw: q.raw.replace('user=bob', 'user=admin&role=root') });
    let out = await b.waitFor(() => page.eval(`document.getElementById('out').textContent`), { what: 'page output' });
    ok(JSON.parse(out).body === 'user=admin&role=root', 'intercept: edited body reached server', out);

    await page.eval(`document.getElementById('out').textContent = ''`);
    page.eval(`window.doFetch('/echo?plain=1')`).catch(() => {});
    [q] = await waitQueue();
    await call('queue:forward', { qid: q.qid });
    out = await b.waitFor(() => page.eval(`document.getElementById('out').textContent`), { what: 'page output' });
    ok(JSON.parse(out).url === '/echo?plain=1', 'intercept: forward without edits works', out);

    const dropped = page.eval(`fetch('/echo?dropme=1').then(() => 'reached', () => 'blocked')`);
    [q] = await waitQueue();
    await call('queue:drop', { qid: q.qid });
    ok((await dropped) === 'blocked', 'intercept: dropped request never reaches server');
    ok(!srv.seen.some((s) => s.url.includes('dropme')), 'intercept: server did not see dropped request');

    const bad = page.eval(`fetch('/echo?bad=1').then(r => r.status, () => 'blocked')`);
    [q] = await waitQueue();
    const br = await call('queue:forward', { qid: q.qid, raw: 'garbage' });
    ok(!br.ok && (await queue()).length === 1, 'intercept: invalid edit is rejected and message stays held', JSON.stringify(br));
    await call('queue:forward', { qid: q.qid });
    ok((await bad) === 200, 'intercept: message forwarded after invalid edit');
  });

  await step('intercept off releases held messages', async () => {
    await set({ interceptOn: true });
    const pending = page.eval(`fetch('/echo?release=1').then(r => r.status, () => 'blocked')`);
    await waitQueue();
    await set({ interceptOn: false });
    ok((await pending) === 200 && (await queue()).length === 0, 'intercept: turning it off forwards everything held');
  });

  await step('per-site switch', async () => {
    await set({ interceptOn: true });
    await call('site:set', { host: `http://127.0.0.1:${P}/x`, enabled: false });
    const r = await page.eval(`fetch('/echo?siteoff=1').then(r => r.status)`);
    ok(r === 200 && (await queue()).length === 0, 'site: switched-off site is not intercepted');
    ok((await hist()).some((h) => h.path === '/echo?siteoff=1'), 'site: switched-off site is still recorded');
    await call('site:set', { host: '127.0.0.1', remove: true });
    await set({ scopeMode: 'include', sites: [{ pattern: 'localhost', enabled: true }] });
    const r2 = await page.eval(`fetch('/echo?notlisted=1').then(r => r.status)`);
    ok(r2 === 200 && (await queue()).length === 0, 'site: only-listed mode ignores unlisted site');
    const other = await b.send('Target.createTarget', { url: `http://localhost:${P}/page` });
    const [q] = await waitQueue();
    ok(q.host === `localhost:${P}`, 'site: only-listed mode holds listed site', q.host);
    await call('queue:forward', { qid: q.qid });
    await b.send('Target.closeTarget', { targetId: other.targetId });
    await set({ scopeMode: 'all', sites: [], interceptOn: false });
  });

  await step('intercept response', async () => {
    await set({ interceptOn: true, interceptRequests: false, interceptResponses: true });
    page.send('Page.navigate', { url: `${srv.base}/setcookie?fresh=1` }).catch(() => {});
    let [q] = await waitQueue();
    ok(q.kind === 'response' && q.raw.startsWith('HTTP/1.1 200') && q.raw.endsWith('cookie set'), 'response: held with status + body', q.raw);
    ok(/set-cookie: sid=abc123/i.test(q.raw), 'response: held response shows Set-Cookie', q.raw);
    await call('queue:forward', { qid: q.qid, raw: q.raw.replace('cookie set', 'TAMPERED BODY').replace('sid=abc123', 'sid=fromedit') });
    const text = await b.waitFor(() => page.eval(`document.body && document.body.innerText.includes('TAMPERED') && document.body.innerText`, 2000), { what: 'tampered page' });
    ok(text.includes('TAMPERED BODY'), 'response: edited body rendered by the page', text);
    const cookie = await page.eval('document.cookie');
    ok(/sid=fromedit/.test(cookie), 'response: Set-Cookie survives (and can be edited) when a response is modified', cookie + ' RAW: ' + q.raw);
    const row = await findHist((r) => r.path === '/setcookie?fresh=1' && r.done, 'response row');
    const full = await call('history:get', { id: row.id });
    ok(row.edited && full.origResRaw.includes('cookie set') && full.resRaw.includes('TAMPERED BODY'), 'response: history keeps original + edited', JSON.stringify(full).slice(0, 500));
    await set({ interceptOn: false, interceptRequests: true, interceptResponses: false });
  });

  await step('match & replace', async () => {
    await set({ rules: [
      { enabled: true, type: 'reqHeader', match: '', replace: 'X-MR: added', regex: false },
      { enabled: true, type: 'reqHeader', match: '^Accept-Language:.*$', replace: 'Accept-Language: xx-XX', regex: true },
      { enabled: true, type: 'resBody', match: 'ORIGINAL', replace: 'REPLACED', regex: false },
      { enabled: true, type: 'resHeader', match: '', replace: 'X-Res-MR: 1', regex: false },
    ] });
    await page.send('Page.navigate', { url: `${srv.base}/page` });
    const h1 = await b.waitFor(() => page.eval(`document.getElementById('h') && document.getElementById('h').textContent`, 2000), { what: 'h1' });
    ok(h1 === 'hello REPLACED', 'rules: response body replaced', h1);
    const out = JSON.parse(await page.eval(`fetch('/echo?mr=1').then(async r => JSON.stringify({h: r.headers.get('x-res-mr'), b: await r.json()}))`));
    ok(out.b.headers['x-mr'] === 'added', 'rules: request header added', JSON.stringify(out.b.headers));
    ok(out.h === '1', 'rules: response header added', out.h);
    await set({ rules: [] });
    const h2 = await page.eval(`fetch('/page').then(r => r.text())`);
    ok(h2.includes('ORIGINAL'), 'rules: removing rules restores normal traffic');
  });

  await step('cross-origin iframe', async () => {
    await page.send('Page.navigate', { url: `${srv.base}/frame` });
    const row = await findHist((r) => r.host === `localhost:${P}` && r.path === '/page' && r.tabId !== undefined && r.done && r.ts > Date.now() - 5000, 'iframe row');
    ok(!!row, 'iframe: cross-origin frame traffic recorded');
    await set({ interceptOn: true });
    page.send('Page.reload').catch(() => {});
    const q1 = await waitQueue();
    await call('queue:forward', { qid: q1[0].qid });
    const q2 = await b.waitFor(async () => (await queue()).find((x) => x.host === `localhost:${P}`), { what: 'iframe request held' });
    ok(!!q2, 'iframe: cross-origin frame request can be intercepted');
    await set({ interceptOn: false });
  });

  await step('capture off', async () => {
    await set({ captureOn: false });
    const n = (await hist()).length;
    await page.send('Page.navigate', { url: `${srv.base}/page?nocapture=1` });
    await b.sleep(700);
    ok((await hist()).length === n, 'capture off: nothing recorded');
    const st = await call('state');
    ok(st.attachedTabs.length === 0, 'capture off: debugger detached from all tabs');
    await set({ captureOn: true });
    await page.send('Page.navigate', { url: `${srv.base}/page?recapture=1` });
    await findHist((r) => r.path === '/page?recapture=1', 'recapture row');
    ok(true, 'capture on again: recording resumes');
  });

  await step('history tools', async () => {
    const ids = await call('history:search', { q: 'hello ORIGINAL' });
    ok(ids.length > 0, 'history: body search finds responses');
    await call('history:annotate', { id: ids[0], comment: 'note', highlight: 'red' });
    ok((await hist()).find((r) => r.id === ids[0]).comment === 'note', 'history: comment stored');
    await call('history:clear');
    ok((await hist()).length === 0, 'history: clear');
  });
} catch (e) {
  ok(false, 'test run', e.stack);
}
console.log(`\n${pass} passed, ${fail} failed`);
await b.close();
srv.server.close();
process.exit(fail ? 1 : 0);
