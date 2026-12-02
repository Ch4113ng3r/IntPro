// Standalone platform: no extension. Talks to Chrome's local debugging port (127.0.0.1 only) over a
// WebSocket, for machines where extensions cannot be side-loaded. Still no proxy settings involved.
(function () {
'use strict';

IntPro.createCdpPlatform = function ({ wsUrl, selfUrl, senderUrl, onStatus }) {
  let ws = null, nextId = 0, cb = null;
  const pending = new Map();
  const roots = new Map();        // page targetId -> sessionId
  const sessions = new Map();     // sessionId -> { tabId, root } | { sender: targetId }
  const senders = new Map();      // sender targetId -> sessionId
  let creatingSender = false;
  const held = [];                // page attaches that arrived while the sender page was being created
  let opened;

  function raw(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      if (!ws || ws.readyState !== 1) return reject(new Error('Not connected to Chrome'));
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }
  const release = (sessionId) => {
    raw('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {});
    raw('Target.detachFromTarget', { sessionId }).catch(() => {});
  };

  function pageAttached(p) {
    const info = p.targetInfo;
    if (senders.get(info.targetId) === p.sessionId) return; // our own attach to the sender page
    // never capture IntPro's own page or its sender page
    if (senders.has(info.targetId) || (selfUrl && info.url.split('#')[0] === selfUrl) || info.type !== 'page') return release(p.sessionId);
    roots.set(info.targetId, p.sessionId);
    sessions.set(p.sessionId, { tabId: info.targetId, root: true });
    cb.tabAttached(info.targetId);
  }

  function onMessage(msg) {
    if (msg.id) {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      return msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
    }
    const { method, params, sessionId } = msg;
    if (!sessionId) {
      if (method === 'Target.attachedToTarget') { creatingSender ? held.push(params) : pageAttached(params); }
      else if (method === 'Target.detachedFromTarget') sessionGone(params.sessionId);
      return;
    }
    const s = sessions.get(sessionId);
    if (!s) return;
    if (s.sender) return cb.event({ targetId: s.sender }, method, params);
    if (method === 'Target.attachedToTarget') sessions.set(params.sessionId, { tabId: s.tabId, root: false });
    if (method === 'Target.detachedFromTarget') sessions.delete(params.sessionId);
    cb.event(s.root ? { tabId: s.tabId } : { tabId: s.tabId, sessionId }, method, params);
  }

  function sessionGone(sessionId) {
    const s = sessions.get(sessionId);
    if (!s) return;
    sessions.delete(sessionId);
    if (s.sender) { senders.delete(s.sender); cb.senderGone(); return; }
    if (s.root) {
      roots.delete(s.tabId);
      for (const [sid, v] of sessions) if (v.tabId === s.tabId) sessions.delete(sid);
      cb.tabGone(s.tabId, 'target_closed');
    }
  }

  function connect() {
    opened = new Promise((resolve, reject) => {
      ws = new WebSocket(wsUrl);
      ws.onopen = () => { onStatus('connected'); resolve(); };
      ws.onmessage = (m) => onMessage(JSON.parse(m.data));
      ws.onerror = () => reject(new Error('Could not connect to Chrome'));
      ws.onclose = () => {
        onStatus('disconnected');
        for (const p of pending.values()) p.reject(new Error('Disconnected from Chrome'));
        pending.clear();
      };
    });
    opened.catch(() => {});
    return opened;
  }

  return {
    mode: 'standalone',
    // no-cors replies to a file page get their body stripped by Chrome; the sender reads the body
    // before any CORS check and then replaces the reply, so cors mode loses nothing.
    senderFetchMode: 'cors',
    connect,
    init(callbacks) { cb = callbacks; },
    send(src, method, params) {
      const sessionId = src.targetId ? senders.get(src.targetId) : src.sessionId || roots.get(src.tabId);
      if (!sessionId) return Promise.reject(new Error('No debugging session for target'));
      return raw(method, params, sessionId);
    },
    async loadSettings() { try { return JSON.parse(localStorage.getItem('intpro.settings') || 'null'); } catch { return null; } },
    async saveSettings(settings) { try { localStorage.setItem('intpro.settings', JSON.stringify(settings)); } catch { /* storage unavailable */ } },
    badge({ text }) { document.title = (text && text !== 'ON' ? `(${text}) ` : '') + 'IntPro'; },
    async startCapture() {
      await opened;
      // Browser-level auto-attach: every tab, present and future, starts paused until we are listening.
      await raw('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'page' }] });
    },
    async stopCapture() {
      await raw('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }).catch(() => {});
      for (const [tabId, sessionId] of [...roots]) {
        await raw('Target.detachFromTarget', { sessionId }).catch(() => {});
        sessionGone(sessionId);
        roots.delete(tabId);
      }
    },
    // Hidden blank page that Repeater/Intruder requests are issued from.
    async senderOpen() {
      await opened;
      creatingSender = true;
      let targetId;
      try {
        // A local page (not about:blank) so Chrome lets it reach local/intranet addresses too.
        // It has to be a real (background) tab: Chrome's hidden targets cannot use the network.
        const url = senderUrl || 'about:blank';
        ({ targetId } = await raw('Target.createTarget', { url, background: true }));
        const { sessionId } = await raw('Target.attachToTarget', { targetId, flatten: true });
        senders.set(targetId, sessionId);
        sessions.set(sessionId, { sender: targetId });
        for (let i = 0; i < 50; i++) {
          const r = await raw('Runtime.evaluate', { expression: 'location.href + " " + document.readyState', returnByValue: true }, sessionId).catch(() => null);
          const v = r && r.result && r.result.value;
          if (v && v.startsWith(url) && v.endsWith('complete')) break;
          await new Promise((res) => setTimeout(res, 50));
        }
      } finally {
        creatingSender = false;
        for (const p of held.splice(0)) pageAttached(p);
      }
      return targetId;
    },
    async senderClose(targetId) {
      const sessionId = senders.get(targetId);
      senders.delete(targetId);
      if (sessionId) sessions.delete(sessionId);
      await raw('Target.closeTarget', { targetId }).catch(() => {});
    },
    async openUi() { return { error: 'Not available in standalone mode' }; },
  };
};
})();
