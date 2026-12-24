// Starts headless Chrome with a phone-sized page (375 px) and talks to it over the DevTools protocol.
// SHOTS=<folder> saves screenshots there. CHROME=<path> picks another browser.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';

const dist = new URL('../dist/', import.meta.url).pathname;
const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' };

/** Serves dist/ plus a mock host page at /host. DEV=<url of `npm run dev`> serves the sources instead. */
export async function serve(hostPage) {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    try {
      if (path === '/host') return res.setHeader('content-type', 'text/html').end(hostPage);
      if (process.env.DEV) {
        const r = await fetch(new URL(req.url, process.env.DEV), { headers: { accept: req.headers.accept || '*/*' } });
        res.statusCode = r.status;
        return res.setHeader('content-type', r.headers.get('content-type') || 'text/plain').end(Buffer.from(await r.arrayBuffer()));
      }
      const file = join(dist, path === '/' ? 'index.html' : path);
      if (!file.startsWith(dist)) throw new Error('outside dist');
      const body = readFileSync(file);
      res.setHeader('content-type', types[extname(file)] || 'application/octet-stream').end(body);
    } catch {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

export async function openChrome({ width = 375, height = 812 } = {}) {
  const profile = mkdtempSync(join(tmpdir(), 'crc-split-'));
  const child = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ['--headless=new', '--disable-gpu', '--mute-audio', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const port = await new Promise((resolve, reject) => {
    let err = '';
    child.stderr.on('data', (d) => { err += d; const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(err); if (m) resolve(m[1]); });
    child.on('exit', () => reject(new Error(err)));
  });
  const [target] = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((t) => t.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const waiting = new Map();
  const events = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id); } else events.push(m); };
  const cdp = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
  return {
    cdp,
    events,
    run: async (expression) => {
      const { result } = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    },
    async shot(name, { full = false } = {}) {
      if (!process.env.SHOTS) return;
      mkdirSync(process.env.SHOTS, { recursive: true });
      const { result } = await cdp('Page.captureScreenshot', { captureBeyondViewport: full });
      writeFileSync(join(process.env.SHOTS, `${name}.png`), Buffer.from(result.data, 'base64'));
    },
    async close() {
      ws.close();
      child.kill();
      await new Promise((r) => setTimeout(r, 500));
      rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

/** Runs inside the page: lists visible things that overflow, are hard to tap, too small to read or too pale. */
export function problems(win) {
  const out = [];
  const doc = win.document;
  const name = (el) => `${el.tagName.toLowerCase()}#${el.id || ''} "${(el.textContent || '').trim().slice(0, 30)}"`;
  if (doc.documentElement.scrollWidth > win.innerWidth) out.push(`page is ${doc.documentElement.scrollWidth}px wide`);
  const rgb = (c) => (c.match(/[\d.]+/g) || []).map(Number);
  const lum = ([r, g, b]) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const back = (el) => { for (let e = el; e; e = e.parentElement) { const c = rgb(win.getComputedStyle(e).backgroundColor); if (c.length === 3 || c[3] === 1) return c; } return [255, 255, 255]; };
  for (const el of doc.querySelectorAll('body *')) {
    if (!el.checkVisibility() || el.tagName === 'OPTION') continue;
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    if (box.right > win.innerWidth + 0.5 || box.left < -0.5) out.push(`${name(el)} leaves the screen (${Math.round(box.left)}..${Math.round(box.right)})`);
    if (!/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && el.scrollWidth > el.clientWidth + 1 && el.clientWidth) out.push(`${name(el)} text is cut or overflows`);
    if (/^(BUTTON|INPUT|SELECT)$/.test(el.tagName) && box.height < (el.className.includes('link') ? 24 : 44)) out.push(`${name(el)} is only ${Math.round(box.height)}px high`);
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!own) continue;
    const style = win.getComputedStyle(el);
    if (parseFloat(style.fontSize) < 12) out.push(`${name(el)} font is ${style.fontSize}`);
    const [a, b] = [lum(rgb(style.color)), lum(back(el))].sort((x, y) => y - x);
    if ((a + 0.05) / (b + 0.05) < 4.5) out.push(`${name(el)} contrast is ${((a + 0.05) / (b + 0.05)).toFixed(2)}`);
  }
  return out;
}
