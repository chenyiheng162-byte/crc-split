// Walks through the built app in headless Chrome at 375 px, without network: the demo from start to end,
// a link made by the first version, and awkward input. Run after `npm run build`.
import assert from 'node:assert/strict';
import { openChrome, problems, serve } from './chrome.mjs';

const server = await serve(`<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"><iframe id="f" style="width:100%;height:100vh;border:0;display:block"></iframe><script>
  // A Circles host with a signed-in payer, or with nobody signed in (?out).
  const q = new URLSearchParams(location.search);
  addEventListener('message', (e) => { if (e.data.type === 'request_address') e.source.postMessage(q.has('out') ? { type: 'wallet_disconnected' } : { type: 'wallet_connected', address: '0x1111111111111111111111111111111111111111' }, '*'); });
  document.getElementById('f').src = '/' + (q.get('data') ? '?data=' + encodeURIComponent(q.get('data')) : '');
</script>`);
const base = `${server.base}/`;
const chrome = await openChrome();
const { cdp, run } = chrome;
const text = (id) => run(`document.getElementById('${id}').textContent`);
const click = (id) => run(`document.getElementById('${id}').click()`);
const until = async (expr, label) => {
  for (let i = 0; i < 100; i++) { if (await run(expr).catch(() => false)) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error(`timeout: ${label} | ${await text('status')}`);
};
const look = async (name) => {
  await run(`document.activeElement?.blur(); scrollTo(0, 0)`);
  assert.deepEqual(await run(`(${problems})(window)`), [], `layout of ${name}`);
  await chrome.shot(name);
  console.log('ok screen', name);
};
const open = async (query) => {
  await cdp('Page.navigate', { url: base + query });
  await until(`document.readyState === 'complete' && document.getElementById('badge')?.textContent !== '…'`, 'page load');
};
const requests = () => chrome.events.filter((e) => e.method === 'Network.requestWillBeSent').map((e) => e.params.request.url).filter((u) => /^https?:/.test(u) && !u.startsWith(base) && !u.startsWith('http://127.0.0.1'));

try {
  await cdp('Network.enable');
  await cdp('Page.enable');
  // Everything outside this computer is refused, so a pass proves the demo needs no server.
  await cdp('Network.setBlockedURLs', { urls: ['https://*'] });

  await open('');
  assert.equal(await run(`!document.getElementById('try').classList.contains('hidden')`), true);
  assert.match(await text('tested'), /Not yet tested with a real wallet payment/);
  await look('1-start');
  await run(`document.querySelector('#try a').click()`);
  await until(`location.search === '?demo=1' && document.getElementById('badge')?.textContent === 'You are Mia'`, 'demo opens');
  chrome.events.length = 0;
  const started = Date.now();
  await look('2-demo-create');
  await run(`document.getElementById('create-form').requestSubmit()`);
  await until(`document.getElementById('progress').textContent === '0 of 2 shares paid'`, 'bill');
  await look('3-demo-bill-ready');
  await click('demo-next');
  await until(`document.getElementById('pay').textContent === 'Pay 12.5 CRC' && !document.getElementById('pay').disabled`, 'Ana');
  assert.equal(await run(`document.getElementById('untested').classList.contains('hidden')`), true); // nothing is paid in the demo
  await look('4-demo-ana');
  await click('pay');
  await until(`document.getElementById('wallet').open`, 'pretend wallet');
  await look('5-demo-pretend-wallet');
  await click('wallet-yes');
  await until(`document.getElementById('pay').textContent === 'Paid ✓'`, 'Ana paid');
  assert.equal(await text('open-shares'), 'Still open: Ben 20 CRC');
  assert.match(await text('payers'), /Ben · 0xde30…0003 · 10 CRC \(partial\)/i);
  await look('6-demo-ana-paid');
  await click('demo-next');
  await until(`document.getElementById('pay').textContent === 'Pay 20 CRC' && !document.getElementById('pay').disabled`, 'Ben pays only the rest');
  await look('7-demo-ben-rest');
  await click('pay');
  await until(`document.getElementById('wallet').open`, 'pretend wallet again');
  await click('wallet-yes');
  await until(`document.getElementById('demo-next').textContent === 'Back to Mia' && !document.getElementById('home').disabled`, 'Ben paid');
  await click('demo-next');
  await until(`document.getElementById('progress').textContent === '2 of 2 shares paid' && document.getElementById('badge').textContent === 'You are Mia'`, 'settled');
  assert.equal(await text('open-shares'), 'Everyone has paid. This bill is settled.');
  await look('8-demo-settled');
  await run(`document.querySelectorAll('details').forEach((d) => { if (!d.classList.contains('hidden')) d.open = true; })`);
  await look('9-demo-qr');
  console.log(`ok demo finished in ${((Date.now() - started) / 1000).toFixed(1)} s by script`);
  // The web font is the only outside request of the whole demo.
  assert.deepEqual(requests().filter((u) => !u.startsWith('https://fonts.googleapis.com/')), []);
  assert.equal(await run(`Object.keys(localStorage).length`), 0);
  console.log('ok demo made no wallet or chain request and stored nothing');

  // Link payload made by version 0.1 (commit b7f5d5e).
  const old = 'eyJ2IjoxLCJ0byI6IjB4MDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwZEVhRCIsImEiOiIzMzM0MDAwMDAwMDAwMDAwMDAwMCIsIm4iOjMsImlkIjoiMDEyMzQ1Njc4OWFiY2RlZiIsInQiOiLmmZrppa0gcGl6emEifQ==';
  await open(`?data=${encodeURIComponent(old)}`);
  assert.equal(await text('bill-title'), '晚饭 pizza');
  assert.equal(await text('bill-share'), '33.34 CRC each · 2 to pay');
  assert.equal(await run(`document.getElementById('open').href.startsWith('https://circles.gnosis.io/playground?url=')`), true);
  await until(`/Could not read/.test(document.getElementById('progress').textContent)`, 'blocked chain');
  assert.equal(await run(`document.getElementById('pay').disabled`), true);
  assert.equal(await run(`!document.getElementById('untested').classList.contains('hidden')`), true); // payers skip the start page
  await look('10-old-link-without-wallet');

  // The longest names and title the app accepts, without a space to break at.
  const wide = { v: 2, to: '0x000000000000000000000000000000000000dEaD', id: '00000000000000ff', t: 'W'.repeat(60), l: Array.from({ length: 12 }, (_, i) => [`${'W'.repeat(18)}${10 + i}`, '999999990000000000000000']) };
  await open(`?data=${encodeURIComponent(Buffer.from(JSON.stringify(wide)).toString('base64'))}`);
  await look('11-longest-title');
  await cdp('Page.navigate', { url: `${base}host?${new URLSearchParams({ data: Buffer.from(JSON.stringify(wide)).toString('base64') })}` });
  const el = (id) => `document.getElementById('f').contentDocument.getElementById('${id}')`;
  await until(`${el('line')}?.options.length === 13 && !${el('who')}.classList.contains('hidden')`, 'names in the host');
  await run(`${el('line')}.value = '11'`);
  assert.deepEqual(await run(`(${problems})(document.getElementById('f').contentWindow)`), []);
  await chrome.shot('12-longest-names-payer');
  console.log('ok screen 12-longest-names-payer');

  // Signed out inside Circles: the form points at the sign-in button of the host.
  await cdp('Page.navigate', { url: `${base}host?out=1` });
  await until(`${el('badge')}?.textContent === 'Not signed in' && !${el('create-signin')}.classList.contains('hidden')`, 'signed out in the host');
  assert.deepEqual(await run(`(${problems})(document.getElementById('f').contentWindow)`), []);
  await run(`${el('total')}.value = '40'; ${el('create-form')}.requestSubmit()`);
  await until(`${el('status')}.textContent.startsWith('Sign in to Circles first')`, 'sign-in message');
  assert.deepEqual(await run(`(${problems})(document.getElementById('f').contentWindow)`), []);
  await chrome.shot('12b-signed-out-create');
  console.log('ok screen 12b-signed-out-create');
  await open('?demo=1');
  await run(`document.getElementById('lines').value = '${'W'.repeat(20)} 999999.99\\n${'M'.repeat(20)} 999999.99'; document.getElementById('create-form').requestSubmit()`);
  await until(`document.getElementById('demo-next').textContent.startsWith('Open it as W')`, 'long demo bill');
  await click('demo-next');
  await until(`!document.getElementById('pay').disabled`, 'long name can pay');
  await click('pay');
  await until(`document.getElementById('wallet').open`, 'pretend wallet for the long name');
  await click('wallet-yes');
  await until(`document.getElementById('demo-next').textContent.startsWith('Open it as M') && !document.getElementById('home').disabled`, 'long name paid');
  await look('13-longest-names-paid');

  const demoBill = { ...wide, to: '0xde30000000000000000000000000000000000001' };
  await open(`?data=${encodeURIComponent(Buffer.from(JSON.stringify(demoBill)).toString('base64'))}`);
  assert.match(await text('status'), /made in the demo, so it cannot be paid/);
  await open('?demo'); // the address of the demo in 0.2
  assert.equal(await text('badge'), 'You are Mia');
  await open('?data=broken');
  assert.match(await text('status'), /not valid/);
  await look('14-broken-link');
  console.log('ok demo bills and broken links are refused');
} finally {
  await chrome.close();
  server.close();
}
