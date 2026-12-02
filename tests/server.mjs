// Local-only test target (binds to 127.0.0.1). No dependencies.
import http from 'node:http';

export function startServer() {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const u = new URL(req.url, 'http://x');
      const rec = { method: req.method, url: req.url, headers: req.headers, body };
      seen.push(rec);
      if (u.pathname === '/echo') {
        res.writeHead(200, { 'content-type': 'application/json', 'x-test': 'echo', 'set-cookie': 'echoed=1; Path=/' });
        return res.end(JSON.stringify(rec));
      }
      if (u.pathname === '/redirect') {
        res.writeHead(302, { location: '/echo?from=redirect', 'set-cookie': 'redir=yes; Path=/' });
        return res.end();
      }
      if (u.pathname === '/setcookie') {
        res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': 'sid=abc123; Path=/' });
        return res.end('cookie set');
      }
      if (u.pathname === '/token') {
        const t = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
        res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': `session=${t}; Path=/` });
        return res.end('token=' + t);
      }
      if (u.pathname === '/login') {
        const ok = /pass=letmein/.test(body) || u.searchParams.get('pass') === 'letmein';
        res.writeHead(ok ? 200 : 401, { 'content-type': 'text/plain' });
        return res.end(ok ? 'Welcome admin, login OK' : 'Invalid credentials');
      }
      if (u.pathname === '/page') {
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end(`<!doctype html><title>IntPro test page</title><h1 id="h">hello ORIGINAL</h1>
<form method="post" action="/echo"><input name="user" value="bob"><button id="go">go</button></form>
<pre id="out"></pre>
<script>
window.doFetch = async (path, opts) => { const r = await fetch(path, opts); const t = await r.text(); document.getElementById('out').textContent = t; return t; };
</script>`);
      }
      if (u.pathname === '/frame') {
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end(`<!doctype html><title>frame host</title><iframe src="http://localhost:${server.address().port}/page"></iframe>`);
      }
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, port: server.address().port, base: `http://127.0.0.1:${server.address().port}` })));
}
