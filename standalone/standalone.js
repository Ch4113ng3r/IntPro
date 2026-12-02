// Standalone bootstrap: runs the IntPro engine inside this page and connects it to the Chrome
// instance started by the launcher, over Chrome's local debugging WebSocket (127.0.0.1 only).
(function () {
  'use strict';
  // The launcher passes the browser's debugging URL in the fragment. Move it out of the address
  // bar straight away; it is kept only in this tab's session storage.
  const params = new URLSearchParams(location.hash.slice(1));
  let wsUrl = params.get('ws');
  try {
    if (wsUrl) sessionStorage.setItem('intpro.ws', wsUrl);
    else wsUrl = sessionStorage.getItem('intpro.ws');
  } catch { /* storage unavailable */ }
  if (location.hash) history.replaceState(null, '', location.pathname);
  if (wsUrl && !/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[0-9a-f-]+$/i.test(wsUrl)) wsUrl = null; // local only

  const subs = new Set();
  const emit = (m) => subs.forEach((f) => { try { f(m); } catch (e) { console.error(e); } });
  const selfUrl = location.href.split('#')[0];
  const senderUrl = new URL('sender.html', selfUrl).href;

  let resolveEngine;
  const engineReady = new Promise((r) => { resolveEngine = r; });
  window.IntProBackend = {
    mode: 'standalone',
    call: async (cmd, extra) => (await engineReady).handle({ cmd, ...extra }),
    subscribe: (f) => subs.add(f),
  };

  function startEngine() {
    const platform = IntPro.createCdpPlatform({ wsUrl: wsUrl || 'ws://127.0.0.1:1/devtools/browser/none', selfUrl, senderUrl, onStatus: (state) => emit({ ev: 'conn', state }) });
    platform.connect().catch(() => emit({ ev: 'conn', state: 'disconnected' }));
    const engine = IntPro.createEngine(platform);
    engine.subscribe(emit);
    resolveEngine(engine);
  }

  // Only one IntPro tab may run the engine: two would both capture, hold and rewrite the same traffic.
  // A second tab (for example from running the launcher again) brings the first one to the front and
  // closes itself, so nothing that the first tab holds in memory is lost.
  async function handOff() {
    emit({ ev: 'conn', state: 'duplicate' });
    if (!wsUrl) return;
    const token = 'intpro-' + Math.random().toString(36).slice(2);
    document.title = token;
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      pending.set(++id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      const p = m.id && pending.get(m.id);
      if (p) { pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
    };
    try {
      await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
      const { targetInfos } = await send('Target.getTargets');
      const pages = targetInfos.filter((t) => t.type === 'page' && t.url.split('#')[0] === selfUrl);
      const me = pages.find((t) => t.title === token);
      const other = pages.find((t) => t !== me);
      if (other) await send('Target.activateTarget', { targetId: other.targetId });
      if (me && other) await send('Target.closeTarget', { targetId: me.targetId });
    } catch { /* keep this tab open with its notice */ }
    finally { document.title = 'IntPro'; try { ws.close(); } catch { /* closing anyway */ } }
  }

  if (navigator.locks) {
    navigator.locks.request('intpro-standalone-engine', { ifAvailable: true }, (lock) => {
      if (!lock) { handOff(); return null; }
      startEngine();
      return new Promise(() => {}); // hold the lock for the life of this tab
    }).catch(startEngine);
  } else startEngine();
})();
