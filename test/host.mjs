// Browser test against a mock Circles host (same postMessage protocol). Headless Chrome, nothing is signed or sent.
// Run after `npm run build`. Needs Google Chrome; override the path with CHROME=...
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { createPublicClient, http, parseAbiItem } from 'viem';
import { gnosis } from 'viem/chains';
import { HUB, decodeBill, streamedAmount } from '../src/core.js';
import { buildPayment } from '../src/chain.js';

const dist = new URL('../dist/', import.meta.url).pathname;
const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' };
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  try {
    if (path === '/host') {
      res.setHeader('content-type', 'text/html');
      return res.end(`<!doctype html><body style="margin:0"><iframe id="f" style="width:100%;height:100vh;border:0"></iframe><script>
        const q = new URLSearchParams(location.search); window.sent = [];
        const f = document.getElementById('f');
        addEventListener('message', (e) => {
          const d = e.data, post = (m) => e.source.postMessage(m, '*');
          if (d.type === 'request_address') post(q.get('me') ? { type: 'wallet_connected', address: q.get('me') } : { type: 'wallet_disconnected' });
          if (d.type === 'send_transactions') { sent.push(d.transactions); post(q.get('hash') ? { type: 'tx_success', hashes: [q.get('hash')], requestId: d.requestId } : { type: 'tx_rejected', reason: 'mock host: rejected', requestId: d.requestId }); }
          if (d.type === 'request_create_account') { window.signupAsked = true; post({ type: 'auth_rejected', reason: 'mock host: closed', requestId: d.requestId }); }
        });
        f.src = '/' + (q.has('demo') ? '?demo' : '') + (q.get('data') ? '?data=' + encodeURIComponent(q.get('data')) : '');
      </script>`);
    }
    const file = join(dist, path === '/' ? 'index.html' : path);
    if (!file.startsWith(dist)) throw new Error('outside dist');
    const body = readFileSync(file);
    res.setHeader('content-type', types[extname(file)] || 'application/octet-stream');
    res.end(body);
  } catch {
    res.statusCode = 404;
    res.end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

// Pick a real payer/payee pair that the pathfinder can currently serve.
const client = createPublicClient({ chain: gnosis, transport: http('https://rpc.aboutcircles.com/') });
const head = await client.getBlockNumber();
const logs = await client.getLogs({ address: HUB, fromBlock: head - 60000n, toBlock: head,
  event: parseAbiItem('event StreamCompleted(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] amounts)') });
let pair;
for (const l of logs.slice(-80).reverse()) {
  if (l.args.from === l.args.to) continue;
  try { await buildPayment(l.args.from, { to: l.args.to, share: 10n ** 16n, id: 'feedfacecafebeef' });
    if (streamedAmount(await client.getTransactionReceipt({ hash: l.transactionHash }), l.args.from, l.args.to) < 10n ** 16n) continue;
    pair = { ...l.args, tx: l.transactionHash }; break; } catch {}
}
assert.ok(pair, 'no live payer/payee pair found');

const profile = mkdtempSync(join(tmpdir(), 'crc-split-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ['--headless=new', '--disable-gpu', '--mute-audio', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=420,900', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
let ws;
try {
  const port = await new Promise((resolve, reject) => {
    let err = '';
    chrome.stderr.on('data', (d) => { err += d; const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(err); if (m) resolve(m[1]); });
    chrome.on('exit', () => reject(new Error(err)));
  });
  const [target] = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((t) => t.type === 'page');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m); };
  const cdp = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const run = async (expr) => (await cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result.result.value;
  const app = (body) => run(`(() => { const d = document.getElementById('f').contentDocument; const $ = (i) => d.getElementById(i); ${body} })()`);
  const until = async (body, label) => {
    for (let i = 0; i < 150; i++) { if (await app(body).catch(() => false)) return; await new Promise((r) => setTimeout(r, 200)); }
    throw new Error(`timeout: ${label} | status: ${await app(`return $('status')?.textContent`)}`);
  };
  await cdp('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 2, mobile: false });
  const open = async (q) => {
    await cdp('Page.navigate', { url: `${base}/host?${new URLSearchParams(q)}` });
    await new Promise((r) => setTimeout(r, 800));
  };
  // Screenshots are published, so hide the real account behind the test pair.
  const shot = async (name) => app(`$('bill-to').textContent = 'Organizer (example account)'; $('badge').textContent = '0x1234…abcd'; $('share').open = false;`).then(() => snap(name));
  const snap = async (name) => {
    const height = await app(`return Math.min(900, Math.ceil(d.querySelector('main').getBoundingClientRect().bottom))`);
    const { result } = await cdp('Page.captureScreenshot', { clip: { x: 0, y: 0, width: 420, height, scale: 1 } });
    writeFileSync(new URL(`../screenshots/${name}.png`, import.meta.url), Buffer.from(result.data, 'base64'));
  };

  await open({ me: pair.to });
  await until(`return !$('badge').textContent.includes('…') || $('badge').textContent.startsWith('0x')`, 'wallet');
  await app(`$('title').value = 'Friday pizza'; $('total').value = '0.04'; $('people').value = '4'; $('create-form').requestSubmit();`);
  await until(`return $('link').value.includes('playground') && $('progress').textContent.includes('shares paid')`, 'bill created');
  assert.equal(await app(`return $('bill-share').textContent`), '0.01 CRC each · 3 to pay');
  assert.equal(await app(`return $('pay').classList.contains('hidden') && !$('allow').classList.contains('hidden')`), true);
  console.log('ok organizer creates a bill and sees the allow-a-friend panel');
  await shot('home');
  const link = await app(`return $('link').value`);
  // An address nobody trusts: the app sends nothing when the organizer already trusts the friend.
  const stranger = '0x000000000000000000000000000000000000bEEF';
  await app(`$('friend').value = '${stranger}'; $('allow-form').requestSubmit();`);
  await until(`return $('status').textContent.includes('mock host: rejected')`, 'trust request');
  const trust = await run('window.sent.at(-1)');
  assert.equal(trust.length, 1);
  assert.equal(trust[0].to, HUB);
  console.log('ok trust button sends one Hub call');

  const data = new URL(new URL(link).searchParams.get('url')).searchParams.get('data');
  await open({ me: pair.from, data });
  await until(`return $('pay').textContent === 'Pay 0.01 CRC' && !$('pay').disabled`, 'payer view');
  await until(`return $('progress').textContent.includes('shares paid')`, 'payments read');
  await shot('bill');
  await app(`$('pay').click()`);
  await until(`return $('status').textContent.includes('mock host: rejected')`, 'payment request');
  const pay = await run('window.sent.at(-1)');
  assert.ok(pay.some((t) => t.to.toLowerCase() === HUB.toLowerCase() && t.data.includes(Buffer.from('split:').toString('hex'))));
  console.log('ok pay button sends an annotated Hub transfer,', pay.length, 'call(s)');

  await open({ me: pair.to });
  await until(`return $('badge').textContent.startsWith('0x') && !$('recent').classList.contains('hidden')`, 'recent bills');
  assert.equal(await app(`return $('recent-list').textContent`), 'Friday pizza');
  console.log('ok organizer finds an earlier bill again');
  await app(`$('title').value = 'Weekend trip'; $('mode').value = 'lines'; $('mode').dispatchEvent(new Event('change')); $('lines').value = 'Ana 0.01\\nBen 0.02'; $('create-form').requestSubmit();`);
  await until(`return $('progress').textContent === '0 of 2 shares paid'`, 'uneven bill created');
  assert.equal(await app(`return $('bill-share').textContent`), '0.03 CRC · 2 to pay');
  const unevenLink = await app(`return $('link').value`);
  const uneven = new URL(new URL(unevenLink).searchParams.get('url')).searchParams.get('data');
  await open({ me: pair.from, data: uneven });
  await until(`return $('pay').textContent === 'Pick your name first' && $('pay').disabled`, 'name needed');
  await app(`$('line').value = '0'; $('line').dispatchEvent(new Event('change'));`);
  assert.equal(await app(`return $('pay').textContent`), 'Pay 0.01 CRC');
  await shot('uneven');
  await app(`$('pay').click()`);
  await until(`return $('status').textContent.includes('mock host: rejected')`, 'uneven payment request');
  const pay2 = await run('window.sent.at(-1)');
  const note = Buffer.from(`split:${decodeBill(uneven).id}:0`).toString('hex');
  assert.ok(pay2.some((t) => t.to.toLowerCase() === HUB.toLowerCase() && t.data.includes(note)));
  console.log('ok uneven bill: payer picks a name and the payment carries that line');

  // The host answers with an old real transfer between the same two people. The indexer never lists it for this bill,
  // so this is the "indexer is behind" case: the receipt alone must settle the share and keep the button locked.
  const settled = `return $('pay').textContent === 'Paid ✓' && $('pay').disabled && $('progress').textContent === '1 of 3 shares paid'`;
  await open({ me: pair.from, data, hash: pair.tx });
  await until(`return $('pay').textContent === 'Pay 0.01 CRC' && !$('pay').disabled`, 'payer view before paying');
  await app(`$('pay').click()`);
  await until(settled, 'settled from the receipt');
  await open({ me: pair.from, data });
  await until(settled, 'still settled after a reload');
  console.log('ok a confirmed payment locks the button while the indexer is behind, also after a reload');
  await run(`(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('crc-split:sent:')) localStorage.setItem(k, JSON.stringify([{ from: '${pair.from}', line: null, tx: '0x${'ab'.repeat(32)}', at: Date.now() }])); })()`);
  await open({ me: pair.from, data });
  await until(`return $('pay').textContent === 'Check my last payment'`, 'unmined payment');
  await run('localStorage.clear()');
  console.log('ok an unmined payment is offered for checking, not for paying again');

  await open({ me: stranger, data });
  await until(`return $('pay').textContent === 'Pay 0.01 CRC' && !$('pay').disabled`, 'stranger view');
  await app(`$('pay').click()`);
  await until(`return $('status').className.includes('error')`, 'no-path error');
  console.log('stranger error:', await app(`return $('status').textContent`));
  assert.ok((await app(`return $('status').textContent`)).includes('allow your address'));
  console.log('ok a payer without a trust path is told what to do');

  await open({ data });
  await until(`return !$('signup').classList.contains('hidden')`, 'signup button');
  await app(`$('signup').click()`);
  await until(`return $('status').textContent.includes('mock host: closed')`, 'signup request');
  assert.equal(await run('window.signupAsked'), true);
  console.log('ok signed-out visitor can ask the host to create an account');

  await open({ demo: '' });
  await until(`return $('pay').textContent === 'Pick your name first' && $('progress').textContent === '1 of 3 shares paid'`, 'demo bill');
  await app(`$('line').value = '2'; $('line').dispatchEvent(new Event('change'));`);
  assert.equal(await app(`return $('pay').textContent`), 'Pay 12.5 CRC');
  await snap('demo');
  await app(`$('pay').click()`);
  await until(`return $('pay').textContent === 'Paid ✓' && $('pay').disabled && $('progress').textContent === '2 of 3 shares paid'`, 'demo payment');
  assert.ok(await app(`return $('share').classList.contains('hidden')`), 'the demo must not offer a real payment link');
  assert.equal(await run('window.sent.length'), 0);
  console.log('ok demo needs no wallet, sends nothing, and a paid share cannot be paid twice');
} finally {
  ws?.close();
  chrome.kill();
  server.close();
  await new Promise((r) => setTimeout(r, 500));
  rmSync(profile, { recursive: true, force: true });
}
