const $ = (id) => document.getElementById(id);
const call = (cmd, extra) => chrome.runtime.sendMessage({ cmd, ...extra });

let tab = null;

async function render() {
  const st = await call('state');
  $('capture').checked = st.settings.captureOn;
  $('intercept').checked = st.settings.interceptOn;
  $('pending').hidden = !st.queue.length;
  $('pending').textContent = `${st.queue.length} held`;
  if (tab && /^https?:/.test(tab.url || '')) {
    const s = await call('site:status', { url: tab.url });
    $('siteRow').hidden = false;
    $('siteHost').textContent = s.hostname;
    $('site').checked = s.inScope;
    $('siteNote').textContent = s.inScope ? 'Interception allowed on this site' : 'Never intercepted (still recorded)';
  }
}

$('capture').onchange = (e) => call('settings:set', { patch: { captureOn: e.target.checked } }).then(render);
$('intercept').onchange = (e) => call('settings:set', { patch: { interceptOn: e.target.checked } }).then(render);
$('site').onchange = (e) => call('site:set', { host: new URL(tab.url).hostname, enabled: e.target.checked }).then(render);
$('openWindow').onclick = () => call('open', { mode: 'window' }).then(() => window.close());
$('openTab').onclick = () => call('open', { mode: 'tab' }).then(() => window.close());
// sidePanel.open must run directly inside the click, so call it here rather than via the background
$('openPanel').onclick = () => chrome.sidePanel.open({ windowId: tab.windowId }).then(() => window.close());

[tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
render();
