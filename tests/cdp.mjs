// Minimal Chrome DevTools Protocol client over --remote-debugging-pipe.
// No dependencies. Used only by the local test scripts.
import { spawn } from 'node:child_process';

export const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export async function launch({ profile, extra = [] }) {
  const args = [
    `--user-data-dir=${profile}`,
    '--remote-debugging-pipe',
    '--enable-unsafe-extension-debugging',
    '--no-first-run', '--no-default-browser-check',
    // keep the throwaway test browser from talking to the internet
    '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--disable-domain-reliability', '--no-pings', '--disable-client-side-phishing-detection',
    '--disable-default-apps', '--use-mock-keychain', '--password-store=basic',
    '--window-size=1300,900',
    ...extra,
    'about:blank',
  ];
  const proc = spawn(CHROME, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const w = proc.stdio[3], r = proc.stdio[4];
  let id = 0, buf = Buffer.alloc(0);
  const pending = new Map(), listeners = new Set();
  r.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    let i;
    while ((i = buf.indexOf(0)) >= 0) {
      const msg = JSON.parse(buf.subarray(0, i).toString('utf8'));
      buf = buf.subarray(i + 1);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id); pending.delete(msg.id);
        msg.error ? p.reject(new Error(`${p.method}: ${msg.error.message}`)) : p.resolve(msg.result);
      } else for (const l of listeners) l(msg);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const m = { id: ++id, method, params }; if (sessionId) m.sessionId = sessionId;
    pending.set(m.id, { resolve, reject, method });
    w.write(JSON.stringify(m) + '\0');
  });
  const on = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function attach(targetId) {
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    return session(sessionId, targetId);
  }
  function session(sessionId, targetId) {
    return {
      sessionId, targetId,
      send: (m, p) => send(m, p, sessionId),
      async eval(expression, timeout = 15000) {
        // a command can be silently dropped if the target swaps renderer process mid-navigation, so always race a timer
        const r = await Promise.race([
          send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId),
          sleep(timeout).then(() => { throw new Error('eval timed out: ' + expression.slice(0, 120)); }),
        ]);
        if (r.exceptionDetails) throw new Error('eval: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text) + '\n in: ' + expression.slice(0, 200));
        return r.result.value;
      },
    };
  }
  async function open(url) {
    const { targetId } = await send('Target.createTarget', { url });
    const s = await attach(targetId);
    // wait until the navigation has actually committed and loaded
    await waitFor(() => s.eval(`document.readyState === 'complete' && location.href !== 'about:blank' && location.href`, 1500), { what: 'load of ' + url, timeout: 15000 });
    return s;
  }
  async function waitFor(fn, { timeout = 8000, step = 100, what = 'condition' } = {}) {
    const t0 = Date.now();
    for (;;) {
      let v; try { v = await fn(); } catch { v = null; }
      if (v) return v;
      if (Date.now() - t0 > timeout) throw new Error('timeout waiting for ' + what);
      await sleep(step);
    }
  }
  const close = async () => { try { await send('Browser.close'); } catch {} await sleep(300); try { proc.kill(); } catch {} };
  return { send, on, attach, open, waitFor, sleep, close, proc };
}
