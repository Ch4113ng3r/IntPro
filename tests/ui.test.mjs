// Drives the real IntPro UI in Chrome: extension mode by default, standalone with INTPRO_STANDALONE=1.
import { launch } from './cdp.mjs';
import { startServer } from './server.mjs';
import fs from 'node:fs';
import path from 'node:path';

const standalone = !!process.env.INTPRO_STANDALONE;
const srv = await startServer();
const profile = process.env.INTPRO_PROFILE;
const b = await launch({ profile, extra: standalone ? ['--remote-debugging-port=0', '--remote-allow-origins=null'] : [] });
let pass = 0, fail = 0;
const ok = (c, name, d = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${name}${c ? '' : '  → ' + String(d).slice(0, 600)}`); };
const step = async (name, fn) => { try { await fn(); } catch (e) { ok(false, name, e.message); } };
const P = srv.port;

try {
  let ui;
  if (standalone) {
    const pf = path.join(profile, 'DevToolsActivePort');
    await b.waitFor(() => fs.existsSync(pf) && fs.readFileSync(pf, 'utf8').trim().includes('\n'), { what: 'DevToolsActivePort' });
    const [port, ws] = fs.readFileSync(pf, 'utf8').trim().split('\n');
    const page = new URL('../standalone/IntPro.html', import.meta.url).href;
    ui = await b.open(`${page}#ws=ws://127.0.0.1:${port}${ws}`);
    await b.waitFor(() => ui.eval(`!!document.querySelector('#capture') && document.querySelector('#banner').hidden`, 2000), { what: 'standalone UI connected', timeout: 10000 });
    ok(!(await ui.eval('location.hash')), 'standalone: debugging id removed from the address bar');
    ok((await ui.eval(`document.querySelector('#modeLbl').textContent`)) === 'standalone', 'standalone: mode shown');
  } else {
    const { id } = await b.send('Extensions.loadUnpacked', { path: process.env.INTPRO_EXT });
    ui = await b.open(`chrome-extension://${id}/ui/app.html?mode=tab`);
  }
  const q = (expr) => ui.eval(expr);
  const click = (sel) => q(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ${sel}'); e.click(); return true; })()`);
  const val = (sel) => q(`document.querySelector(${JSON.stringify(sel)}).value`);
  const setVal = (sel, v) => q(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', {bubbles:true})); e.dispatchEvent(new Event('change', {bubbles:true})); return true; })()`);
  const text = (sel) => q(`document.querySelector(${JSON.stringify(sel)}).textContent`);
  const backend = (cmd, extra = {}) => q(standalone ? `window.IntProBackend.call(${JSON.stringify(cmd)}, ${JSON.stringify(extra)})` : `chrome.runtime.sendMessage(${JSON.stringify({ cmd, ...extra })})`);

  await step('ui loads', async () => {
    await b.waitFor(() => q(`document.querySelector('#capture').checked`), { what: 'capture toggle on' });
    ok(true, 'ui: renders with capture on');
  });

  if (standalone) await step('second IntPro tab hands over', async () => {
    const pf = path.join(profile, 'DevToolsActivePort');
    const [port, wsPath] = fs.readFileSync(pf, 'utf8').trim().split('\n');
    const pageUrl = new URL('../standalone/IntPro.html', import.meta.url).href;
    await b.send('Target.createTarget', { url: `${pageUrl}#ws=ws://127.0.0.1:${port}${wsPath}` });
    const intproPages = async () => (await b.send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page' && t.url.startsWith(pageUrl));
    await b.sleep(1000);
    const left = await b.waitFor(async () => { const p = await intproPages(); return p.length === 1 ? p : null; }, { what: 'duplicate tab closed', timeout: 10000 });
    ok(left[0].targetId === ui.targetId, 'standalone: a second IntPro tab closes itself and keeps the first one');
    ok(await q(`document.querySelector('#banner').hidden && document.title === 'IntPro'`), 'standalone: the first IntPro tab keeps working');
  });

  let page;
  await step('history view', async () => {
    page = await b.open(`${srv.base}/page`);
    await page.send('Page.reload');
    await b.send('Target.activateTarget', { targetId: ui.targetId }); // keep IntPro in front, like a real user
    await click('#tabs [data-tab=proxy]');
    await click('[data-sub=history]');
    const n = await b.waitFor(() => q(`[...document.querySelectorAll('#hBody .tr')].find(r => r.children[3].textContent === '/page' && r.children[6].textContent === '200') ? 1 : 0`), { what: 'history row' });
    ok(n, 'history: row for /page with status 200 shown');
    await q(`[...document.querySelectorAll('#hBody .tr')].find(r => r.children[3].textContent === '/page').click()`);
    const req = await b.waitFor(() => val('#hReq'), { what: 'request pane' });
    ok(req.startsWith('GET /page HTTP/1.1\nHost: 127.0.0.1:'), 'history: request pane shows raw request', req);
    const res = await b.waitFor(() => val('#hRes'), { what: 'response pane' });
    ok(res.includes('hello ORIGINAL'), 'history: response pane shows body', res.slice(0, 200));
    await setVal('#hFilter', 'status:5');
    await b.sleep(150);
    ok((await q(`document.querySelectorAll('#hBody .tr').length`)) === 0, 'history: status filter hides non-matching rows', await text('#hCount'));
    await setVal('#hFilter', 'status:2 method:GET');
    await b.sleep(150);
    ok((await q(`[...document.querySelectorAll('#hBody .tr')].every(r => r.children[6].textContent === '200')`)), 'history: combined filter');
    await setVal('#hFilter', '');
    await setVal('#hSearch', 'hello ORIGINAL');
    await click('#hSearchBtn');
    await b.sleep(400);
    ok(/search/.test(await text('#hCount')), 'history: body search narrows list', await text('#hCount'));
    await setVal('#hSearch', '');
  });

  await step('intercept via UI', async () => {
    await click('[data-sub=intercept]');
    await click('#intercept');
    await b.waitFor(() => backend('state').then((s) => s.settings.interceptOn), { what: 'intercept on' });
    page.eval(`window.doFetch('/echo?ui=1')`).catch(() => {});
    const raw = await b.waitFor(() => q(`!document.querySelector('#qEditor').disabled && document.querySelector('#qEditor').value`), { what: 'held request in editor' });
    ok(raw.startsWith('GET /echo?ui=1 HTTP/1.1'), 'intercept: held request appears in editor', raw);
    ok(/1 held/.test(await text('#held')), 'intercept: held counter shown');
    await setVal('#qEditor', raw.replace('/echo?ui=1', '/echo?ui=edited').replace('\n\n', '\nX-From-Ui: 1\n\n'));
    await click('#iForward');
    const out = JSON.parse(await b.waitFor(() => page.eval(`document.getElementById('out').textContent`), { what: 'page got response' }));
    ok(out.url === '/echo?ui=edited' && out.headers['x-from-ui'] === '1', 'intercept: edits made in the UI reach the server', JSON.stringify(out));
    page.eval(`fetch('/echo?ui=drop').then(() => 'reached', () => 'blocked').then(t => document.getElementById('out').textContent = t)`).catch(() => {});
    await b.waitFor(() => q(`document.querySelector('#qEditor').value.includes('ui=drop')`), { what: 'second held request' });
    await click('#iDrop');
    ok((await b.waitFor(() => page.eval(`document.getElementById('out').textContent === 'blocked'`), { what: 'drop' })), 'intercept: Drop button blocks the request');
    page.eval(`fetch('/echo?ui=rep')`).catch(() => {});
    await b.waitFor(() => q(`document.querySelector('#qEditor').value.includes('ui=rep')`), { what: 'third held request' });
    await click('#iRepeater');
    ok((await q(`document.querySelector('#tab-repeater').classList.contains('on') && document.querySelector('#rReq').value.includes('ui=rep')`)), 'intercept: Send to Repeater opens it in Repeater');
    await click('#tabs [data-tab=proxy]');
    await click('#iForwardAll');
    await click('#intercept');
    await b.waitFor(() => backend('state').then((s) => !s.settings.interceptOn && !s.queue.length), { what: 'intercept off' });
  });

  await step('repeater via UI', async () => {
    await click('#tabs [data-tab=repeater]');
    await setVal('#rTarget', `http://127.0.0.1:${P}`);
    await setVal('#rReq', `POST /echo?rep=1 HTTP/1.1\nHost: wrong.example\nX-Rep: yes\nContent-Type: text/plain\n\nhello`);
    await click('#rSend');
    const res = await b.waitFor(() => q(`document.querySelector('#rRes').value`), { what: 'repeater response' });
    ok(res.startsWith('HTTP/1.1 200'), 'repeater: response shown', res.slice(0, 200));
    let echo = {};
    try { echo = JSON.parse(res.slice(res.indexOf('\n\n') + 2)); } catch { console.log('RAW RESPONSE:', JSON.stringify(res)); }
    ok(echo.method === 'POST' && echo.body === 'hello' && echo.headers['x-rep'] === 'yes', 'repeater: request sent as edited', JSON.stringify(echo));
    ok((await val('#rReq')).includes(`Host: 127.0.0.1:${P}`), 'repeater: Host header synced to target');
    ok(/200/.test(await text('#rStat')), 'repeater: status line shows code and time', await text('#rStat'));
    await setVal('#rReq', `PUT /echo?put=1 HTTP/1.1\nHost: x\nAuthorization: Bearer abc\nCookie: s=1\n\n{}`);
    await q(`document.querySelector('#rRes').value = ''`);
    await click('#rSend');
    const rp = await b.waitFor(() => q(`document.querySelector('#rRes').value`), { what: 'put response' });
    const pe = JSON.parse(rp.slice(rp.indexOf('\n\n') + 2));
    ok(pe.method === 'PUT' && pe.headers.authorization === 'Bearer abc' && pe.headers.cookie === 's=1', 'repeater: PUT with Authorization and Cookie', rp.slice(0, 400));
    ok(!srv.seen.some((x) => x.method === 'OPTIONS'), 'repeater: no CORS preflight requests sent');
    await click('#rFollow');
    await setVal('#rReq', `GET /redirect HTTP/1.1\nHost: x\n\n`);
    await q(`document.querySelector('#rRes').value = ''`);
    await click('#rSend');
    const r2 = await b.waitFor(() => q(`document.querySelector('#rRes').value`), { what: 'redirect response' });
    ok(r2.startsWith('HTTP/1.1 200') && r2.includes('from=redirect'), 'repeater: follow redirects', r2.slice(0, 300));
    await click('#rFollow');
    await click('#rBack');
    ok((await val('#rReq')).includes('/echo?put=1'), 'repeater: back button restores previous request');
  });

  await step('decoder', async () => {
    await click('#tabs [data-tab=decoder]');
    const run = async (op, input) => { await setVal('#dIn', input); await setVal('#dOp', op); await click('#dApply'); await b.sleep(50); return val('#dOut'); };
    ok((await run('md5', 'abc')) === '900150983cd24fb0d6963f7d28e17f72', 'decoder: MD5');
    ok((await run('SHA-256', 'abc')) === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 'decoder: SHA-256');
    ok((await run('b64', 'héllo <x>')) === 'aMOpbGxvIDx4Pg==', 'decoder: Base64 encode (UTF-8)');
    ok((await run('-b64', 'aMOpbGxvIDx4Pg')) === 'héllo <x>', 'decoder: Base64 decode without padding');
    ok((await run('url', 'a b&c')) === 'a%20b%26c', 'decoder: URL encode');
    ok((await run('-html', '&lt;img src=x onerror=alert(1)&gt;&amp;')) === '<img src=x onerror=alert(1)>&', 'decoder: HTML decode is inert text');
    ok((await run('-hex', '6869')) === 'hi', 'decoder: hex decode');
    const jwt = await run('jwt', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig');
    ok(jwt.includes('"sub": "123"'), 'decoder: JWT decode', jwt);
  });

  await step('comparer', async () => {
    await click('#tabs [data-tab=comparer]');
    await setVal('#cA', 'line1\nsame\nold');
    await setVal('#cB', 'line1\nsame\nnew');
    await click('#cRun');
    ok((await text('#cStat')) === '2 line(s) differ', 'comparer: line diff', await text('#cStat'));
    ok((await q(`document.querySelector('#cOut .d').textContent`)) === 'old', 'comparer: removed line marked');
  });

  await step('rules & scope via UI', async () => {
    await click('#tabs [data-tab=proxy]');
    await click('[data-sub=rules]');
    await click('#ruleAdd');
    await b.waitFor(() => q(`document.querySelectorAll('#rulesGrid .gr input[aria-label=Replace]').length === 1`), { what: 'rule row' });
    await setVal('#rulesGrid input[aria-label=Replace]', 'X-Rule-Ui: on');
    await b.waitFor(() => backend('state').then((s) => s.settings.rules[0] && s.settings.rules[0].replace === 'X-Rule-Ui: on'), { what: 'rule saved' });
    const out = JSON.parse(await page.eval(`fetch('/echo?rule=1').then(r => r.text())`));
    ok(out.headers['x-rule-ui'] === 'on', 'rules: rule added in the UI is applied', JSON.stringify(out.headers));
    await click('#rulesGrid button[title="Delete rule"]');
    await click('#tabs [data-tab=target]');
    await click('[data-sub=scope]');
    await setVal('#siteInput', 'https://Example.COM/path');
    await click('#siteOff');
    await b.waitFor(() => q(`document.querySelector('#sitesGrid').textContent.includes('example.com')`), { what: 'site row' });
    ok((await backend('state')).settings.sites.some((s) => s.pattern === 'example.com' && !s.enabled), 'scope: site added from UI (normalised)');
    await click('#sitesGrid button[title=Remove]');
  });

  await step('site map', async () => {
    await click('[data-sub=sitemap]');
    await b.waitFor(() => q(`[...document.querySelectorAll('#smTree .node')].some(n => n.title === 'http://127.0.0.1:${P}')`), { what: 'host node' });
    await q(`[...document.querySelectorAll('#smTree .node')].find(n => n.title === 'http://127.0.0.1:${P}').click()`);
    ok((await q(`document.querySelectorAll('#smItems .item').length`)) > 0, 'site map: host lists its requests');
  });

  await step('websocket-free pages and XSS safety', async () => {
    await page.eval(`fetch('/echo?<img src=x onerror="window.top.__pwned=1">')`);
    await click('#tabs [data-tab=proxy]');
    await click('[data-sub=history]');
    await b.sleep(400);
    ok(!(await q('window.__pwned')) && (await q(`document.querySelectorAll('#hBody img').length`)) === 0, 'safety: traffic content is never rendered as HTML');
  });
  await step('project save / open / merge', async () => {
    // capture the downloaded file instead of writing to ~/Downloads, and never pop a real file chooser
    await q(`(() => { window.__blobs = []; const o = URL.createObjectURL; URL.createObjectURL = (x) => { window.__blobs.push(x); return o.call(URL, x); };
      document.querySelector('#pFile').click = () => {}; return true; })()`);
    const list = await backend('history:list');
    const target = list.find((r) => r.path === '/page' && r.status === 200);
    await backend('history:annotate', { id: target.id, comment: 'proj-note', highlight: 'red' });
    await click('#tabs [data-tab=comparer]');
    await setVal('#cA', 'cmpA-proj');
    const repTabs = await q(`document.querySelectorAll('#rTabs .rtab').length`);
    await click('#pSave');
    const txt = await b.waitFor(() => q(`window.__blobs.length ? window.__blobs[0].text() : null`), { what: 'project blob' });
    const proj = JSON.parse(txt);
    ok(proj.intpro === 'project' && proj.history.length === list.length, 'project: save includes every history item', `${proj.history.length} vs ${list.length}`);
    const saved = proj.history.find((x) => x.url.endsWith('/page') && x.status === 200);
    ok(saved && saved.resBody.includes('hello ORIGINAL') && saved.comment === 'proj-note', 'project: bodies and comments saved');
    ok(proj.repeater.tabs.length === repTabs && proj.comparer.a === 'cmpA-proj' && typeof proj.decoder.input === 'string', 'project: Repeater, Comparer and Decoder saved');
    ok(Array.isArray(proj.ws) && proj.settings && Array.isArray(proj.settings.rules), 'project: WebSockets and settings saved');
    const file = path.join(profile, 'proj.json');
    fs.writeFileSync(file, txt);
    const setFile = async (f) => {
      const { result } = await ui.send('Runtime.evaluate', { expression: `document.querySelector('#pFile')` });
      await ui.send('DOM.setFileInputFiles', { files: [f], objectId: result.objectId });
    };

    // wipe, then open (replace)
    await backend('history:clear');
    await backend('ws:clear');
    await q(`(() => { document.querySelectorAll('#rTabs .rtab button').forEach((x) => x.click()); return true; })()`);
    await setVal('#cA', '');
    await b.waitFor(() => q(`!document.querySelectorAll('#hBody .tr').length`), { what: 'history emptied' }).catch(() => {});
    await click('#pOpen');
    if (await q(`!!document.querySelector('.menu')`)) await q(`document.querySelectorAll('.menu button')[0].click()`);
    await setFile(file);
    await b.waitFor(() => backend('history:list').then((l) => l.length === list.length), { what: 'history restored' });
    const back = (await backend('history:list')).find((r) => r.path === '/page' && r.status === 200 && r.comment === 'proj-note');
    ok(back && back.highlight === 'red', 'project: open restores history with comments and highlights');
    const full = await backend('history:get', { id: back.id });
    ok(full.resRaw.includes('hello ORIGINAL') && full.reqRaw.startsWith('GET /page HTTP/1.1'), 'project: restored item has request and response');
    await b.waitFor(() => q(`document.querySelector('#cA').value === 'cmpA-proj' && document.querySelectorAll('#rTabs .rtab').length === ${repTabs}`), { what: 'workspace restored' });
    ok(true, 'project: Repeater tabs and Comparer restored');
    await click('#tabs [data-tab=proxy]');
    await click('[data-sub=history]');
    await b.waitFor(() => q(`document.querySelectorAll('#hBody .tr').length > 0`), { what: 'history rows shown' });
    ok(true, 'project: restored history is shown in the UI');

    // open again as "add to current work"
    await click('#pOpen');
    await b.waitFor(() => q(`!!document.querySelector('.menu')`), { what: 'replace/add menu' });
    await q(`document.querySelectorAll('.menu button')[1].click()`);
    await setFile(file);
    await b.waitFor(() => backend('history:list').then((l) => l.length === list.length * 2), { what: 'history merged' });
    ok((await q(`document.querySelectorAll('#rTabs .rtab').length`)) === repTabs * 2, 'project: merge adds history and Repeater tabs');

    // a hostile project file must not inject markup or break the engine
    const evil = path.join(profile, 'evil.json');
    fs.writeFileSync(evil, JSON.stringify({ intpro: 'project', version: 2,
      settings: { historyMax: 'x', scopeMode: 'bogus', rules: [null, 5], sites: [{ pattern: '<b>x' }] },
      history: [null, 7, { url: 'javascript:window.top.__pwned2=1', method: '<img src=x onerror="window.top.__pwned2=1">', comment: '<img src=x onerror="window.top.__pwned2=1">', highlight: 'red" onclick="x', status: 200, resHeaders: 'nope', reqHeaders: [{ name: 'A', value: { o: 1 } }] }],
      ws: [{ data: '<img src=x onerror="window.top.__pwned2=1">', dir: 'sideways' }],
      repeater: { tabs: [{ name: '<img src=x onerror="window.top.__pwned2=1">', raw: 5, hist: 'x', res: { raw: '<script>window.top.__pwned2=1</script>' } }] } }));
    await click('#pOpen');
    if (await q(`!!document.querySelector('.menu')`)) await q(`document.querySelectorAll('.menu button')[0].click()`);
    await setFile(evil);
    await b.waitFor(() => backend('history:list').then((l) => l.length === 1), { what: 'hostile project loaded' });
    await b.sleep(400);
    const st = (await backend('state')).settings;
    const row = (await backend('history:list'))[0];
    ok(!(await q('window.__pwned2')) && (await q(`document.querySelectorAll('#hBody img, #rTabs img').length`)) === 0, 'project: hostile file content is never rendered as HTML');
    ok(row.highlight === '' && st.scopeMode !== 'bogus' && Number.isFinite(st.historyMax), 'project: hostile values are sanitised');
  });
} catch (e) { ok(false, 'test run', e.stack); }
console.log(`\n${pass} passed, ${fail} failed`);
await b.close();
srv.server.close();
process.exit(fail ? 1 : 0);
