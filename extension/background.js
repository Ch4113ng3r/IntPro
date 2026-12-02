// IntPro service worker: hosts the engine for the extension build and relays messages to the UI.
importScripts('lib/http.js', 'engine/engine.js', 'engine/platform-chrome.js');

const engine = IntPro.createEngine(IntPro.createChromePlatform());
const ports = new Set();
engine.subscribe((msg) => {
  for (const p of ports) { try { p.postMessage(msg); } catch { ports.delete(p); } }
});

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (!msg || !msg.cmd) return false;
  engine.handle(msg).then(reply);
  return true;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'ui') return;
  ports.add(port);
  port.onMessage.addListener(() => {}); // keep-alive pings from the UI
  port.onDisconnect.addListener(() => ports.delete(port));
});

// Wake up on browser start / install so capture begins without opening the UI.
chrome.runtime.onStartup.addListener(() => {});
chrome.runtime.onInstalled.addListener(() => {});
