// Extension platform: drives the engine through chrome.debugger. No proxy settings are touched.
(function () {
'use strict';

IntPro.createChromePlatform = function () {
  const attached = new Set();
  const attaching = new Set();
  const SENDER_URL = chrome.runtime.getURL('offscreen/sender.html');
  const APP_URL = chrome.runtime.getURL('ui/app.html');
  let cb = null;
  let capturing = false;
  let senderTargetId = null;

  const attachable = (url) => !url || url === 'about:blank' || /^(https?|file):/i.test(url);

  async function attachTab(tabId, fromEvent) {
    if (!capturing || attached.has(tabId) || attaching.has(tabId)) return;
    let tab;
    try { tab = await chrome.tabs.get(tabId); } catch { return; }
    if (!attachable(tab.url || tab.pendingUrl || '')) return;
    attaching.add(tabId);
    try {
      await chrome.debugger.attach({ tabId }, '1.3');
    } catch (e) {
      // "already attached" happens after a service-worker restart: our session is still alive
      if (!/already attached/i.test(String(e.message))) { attaching.delete(tabId); return; }
    }
    attaching.delete(tabId);
    if (!capturing) { chrome.debugger.detach({ tabId }).catch(() => {}); return; }
    attached.add(tabId);
    const url = tab.pendingUrl || tab.url || '';
    cb.tabAttached(tabId, fromEvent && /^https?:/i.test(url) ? { url } : null);
  }

  // Listeners are registered synchronously so the service worker wakes up for them.
  chrome.tabs.onCreated.addListener((tab) => attachTab(tab.id, true));
  chrome.tabs.onUpdated.addListener((tabId, info) => { if (info.url || info.status === 'loading') attachTab(tabId, true); });
  chrome.tabs.onReplaced.addListener((added) => attachTab(added));
  chrome.tabs.onRemoved.addListener((tabId) => { attached.delete(tabId); if (cb) cb.tabGone(tabId, 'target_closed'); });
  chrome.debugger.onDetach.addListener((src, reason) => {
    if (!cb) return;
    if (src.targetId) { if (src.targetId === senderTargetId) { senderTargetId = null; cb.senderGone(); } return; }
    if (src.tabId === undefined) return;
    attached.delete(src.tabId);
    cb.tabGone(src.tabId, reason);
  });
  chrome.debugger.onEvent.addListener((src, method, params) => { if (cb) cb.event(src, method, params); });

  return {
    mode: 'extension',
    init(callbacks) { cb = callbacks; },
    send: (src, method, params) => chrome.debugger.sendCommand(src, method, params),
    async loadSettings() { return (await chrome.storage.local.get('settings')).settings; },
    saveSettings: (settings) => chrome.storage.local.set({ settings }),
    badge({ text, color, title }) {
      chrome.action.setBadgeText({ text });
      chrome.action.setBadgeBackgroundColor({ color });
      chrome.action.setTitle({ title });
    },
    async startCapture() {
      capturing = true;
      const tabs = await chrome.tabs.query({});
      await Promise.all(tabs.map((t) => attachTab(t.id)));
    },
    async stopCapture() {
      capturing = false;
      const tabs = await chrome.tabs.query({});
      // includes sessions left over from an earlier service-worker lifetime
      await Promise.all(tabs.map((t) => chrome.debugger.detach({ tabId: t.id }).catch(() => {})));
      attached.clear();
    },
    // Hidden extension page that Repeater/Intruder requests are issued from.
    async senderOpen() {
      if (!(await chrome.offscreen.hasDocument())) {
        await chrome.offscreen.createDocument({ url: 'offscreen/sender.html', reasons: ['WORKERS'], justification: 'Issues requests for the Repeater and Intruder tools' });
      }
      let t;
      for (let i = 0; i < 20 && !t; i++) {
        t = (await chrome.debugger.getTargets()).find((x) => x.url === SENDER_URL);
        if (!t) await new Promise((r) => setTimeout(r, 50));
      }
      if (!t) throw new Error('Could not start the request sender');
      try { await chrome.debugger.attach({ targetId: t.id }, '1.3'); } catch (e) { if (!/already attached/i.test(String(e.message))) throw e; }
      senderTargetId = t.id;
      return t.id;
    },
    async senderClose(targetId) {
      senderTargetId = null;
      await chrome.debugger.detach({ targetId }).catch(() => {});
      await chrome.offscreen.closeDocument().catch(() => {});
    },
    async openUi(mode, windowId) {
      if (mode === 'panel') { await chrome.sidePanel.open({ windowId }); return { ok: true }; }
      const existing = (await chrome.tabs.query({})).filter((t) => (t.url || t.pendingUrl || '').startsWith(APP_URL));
      for (const t of existing) {
        const w = await chrome.windows.get(t.windowId);
        if ((mode === 'window') === (w.type === 'popup')) {
          await chrome.windows.update(t.windowId, { focused: true });
          await chrome.tabs.update(t.id, { active: true });
          return { ok: true };
        }
      }
      if (mode === 'tab') await chrome.tabs.create({ url: APP_URL + '?mode=tab' });
      else await chrome.windows.create({ url: APP_URL + '?mode=window', type: 'popup', width: 1320, height: 860 });
      return { ok: true };
    },
  };
};
})();
