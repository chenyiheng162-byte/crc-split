// Browser test against a mock Circles host (same postMessage protocol). Headless Chrome, nothing is signed or sent.
// Run after `npm run build`. Needs Google Chrome; override the path with CHROME=...
import assert from 'node:assert/strict';
import { createPublicClient, http, parseAbiItem } from 'viem';
import { gnosis } from 'viem/chains';
import { HUB, decodeBill, encodeBill, formatCrc, streamedAmount } from '../src/core.js';
import { CirclesRpc } from '@aboutcircles/sdk-rpc';
import { buildPayment } from '../src/chain.js';
import { openChrome, problems, serve } from './chrome.mjs';

const server = await serve(`<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"><iframe id="f" style="width:100%;height:100vh;border:0;display:block"></iframe><script>
  const q = new URLSearchParams(location.search); window.sent = [];
  const f = document.getElementById('f');
  addEventListener('message', (e) => {
    const d = e.data, post = (m) => e.source.postMessage(m, '*');
    if (d.type === 'request_address') post(q.get('me') ? { type: 'wallet_connected', address: q.get('me') } : { type: 'wallet_disconnected' });
    if (d.type === 'send_transactions') { sent.push(d.transactions); post(q.get('hash') ? { type: 'tx_success', hashes: [q.get('hash')], requestId: d.requestId } : { type: 'tx_rejected', reason: 'mock host: rejected', requestId: d.requestId }); }
    if (d.type === 'request_create_account') { window.signupAsked = true; post({ type: 'auth_rejected', reason: 'mock host: closed', requestId: d.requestId }); }
  });
  f.src = '/' + (q.get('data') ? '?data=' + encodeURIComponent(q.get('data')) : '');
</script>`);
const { base } = server;

// Pick a real payer/payee pair that the pathfinder can currently serve.
const client = createPublicClient({ chain: gnosis, transport: http('https://rpc.aboutcircles.com/') });
const head = await client.getBlockNumber();
const logs = await client.getLogs({ address: HUB, fromBlock: head - 17000n, toBlock: head,
  event: parseAbiItem('event StreamCompleted(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] amounts)') });
let pair;
// One log per payer/payee pair, newest first, over the whole window: a bot paying itself can fill the last hundred events.
const pairs = new Map(logs.map((l) => [`${l.args.from}>${l.args.to}`, l]));
for (const l of [...pairs.values()].reverse().slice(0, 80)) {
  if (l.args.from === l.args.to) continue;
  try { await buildPayment(l.args.from, { to: l.args.to, share: 10n ** 16n, id: 'feedfacecafebeef' });
    if (streamedAmount(await client.getTransactionReceipt({ hash: l.transactionHash }), l.args.from, l.args.to) < 10n ** 16n) continue;
    pair = { ...l.args, tx: l.transactionHash }; break; } catch {}
}
assert.ok(pair, 'no live payer/payee pair found');

const chrome = await openChrome();
const { cdp, run } = chrome;
try {
  const app = (body) => run(`(() => { const d = document.getElementById('f').contentDocument; const $ = (i) => d.getElementById(i); ${body} })()`);
  const until = async (body, label) => {
    for (let i = 0; i < 150; i++) { if (await app(body).catch(() => false)) return; await new Promise((r) => setTimeout(r, 200)); }
    throw new Error(`timeout: ${label} | status: ${await app(`return $('status')?.textContent`)}`);
  };
  const open = async (q) => {
    await cdp('Page.navigate', { url: `${base}/host?${new URLSearchParams(q)}` });
    await new Promise((r) => setTimeout(r, 800));
  };
  // Screenshots are published, so hide the real account behind the test pair.
  const shot = async (name) => {
    await app(`$('bill-name').textContent = 'Organizer'; $('bill-name').classList.remove('hidden'); $('bill-to').textContent = '0x1234000000000000000000000000000000abcdef';
      if ($('badge').textContent.startsWith('0x')) $('badge').textContent = '0x1234…cdef'; $('status').textContent = $('status').textContent.replace(/0x[0-9a-fA-F]{40}/g, '0x1234000000000000000000000000000000abcdef').replace(/0x[0-9a-fA-F]{4}…[0-9a-fA-F]{4}/g, '0x1234…cdef');`);
    assert.equal(await run(`document.getElementById('f').contentWindow.innerWidth`), 375);
    assert.deepEqual(await run(`(${problems})(document.getElementById('f').contentWindow)`), [], `layout of ${name}`);
    await chrome.shot(name);
  };

  await open({ me: pair.to });
  await until(`return !$('badge').textContent.includes('…') || $('badge').textContent.startsWith('0x')`, 'wallet');
  await app(`$('title').value = 'Friday pizza'; $('total').value = '0.04'; $('people').value = '4'; $('create-form').requestSubmit();`);
  await until(`return $('link').value.includes('playground') && $('progress').textContent.includes('shares paid')`, 'bill created');
  assert.equal(await app(`return $('bill-share').textContent`), '0.01 CRC each · 3 to pay');
  assert.equal(await app(`return $('pay').classList.contains('hidden') && !$('allow').classList.contains('hidden')`), true);
  console.log('ok organizer creates a bill and sees the allow-a-friend panel');
  await shot('host-1-organizer');
  const link = await app(`return $('link').value`);
  // An address nobody trusts: the app sends nothing when the organizer already trusts the friend.
  const stranger = '0x000000000000000000000000000000000000bEEF';
  await app(`$('friend').value = '${stranger}'; $('allow-form').requestSubmit();`);
  await until(`return $('status').textContent.includes('mock host: rejected')`, 'trust request');
  const trust = await run('window.sent.at(-1)');
  assert.equal(trust.length, 1);
  assert.equal(trust[0].to, HUB);
  console.log('ok trust button sends one Hub call');
  // The check reads the live trust graph: a payer who has paid this organizer before, and an address nobody trusts.
  for (const [who, says, shotName] of [[pair.from, 'can pay a full share now', 'host-1b-friend-can-pay'], [stranger, 'cannot pay you yet', 'host-1c-friend-cannot-pay']]) {
    await app(`$('status').textContent = ''; $('status').className = 'status hidden'; $('allow').open = false; $('check').open = true; $('check-name').value = '${who}'; $('check-form').requestSubmit();`);
    await until(`return $('check-list').textContent.includes('${says}')`, `check says "${says}"`);
    await app(`$('check-name').value = '0x1234000000000000000000000000000000abcdef'; for (const p of $('check-list').querySelectorAll('p')) p.textContent = p.className ? '0x1234000000000000000000000000000000abcdef' : p.textContent.replace(/^.*?(?= can)/, 'Friend');`);
    await shot(shotName);
  }
  await app(`$('check-name').value = 'martin'; $('check-form').requestSubmit();`);
  await until(`return $('check-list').children.length > 0 && !$('check-list').textContent.includes('checking…')`, 'search by name');
  assert.ok(await app(`return [...$('check-list').querySelectorAll('.mono')].every((p) => /^0x[0-9a-fA-F]{40}$/.test(p.textContent))`));
  assert.equal(await app(`return $('check-list').textContent.includes('could not be checked')`), false);
  console.log('ok the organizer can check whether a friend can pay, by address and by name');

  const data = new URL(new URL(link).searchParams.get('url')).searchParams.get('data');
  await open({ me: pair.from, data });
  await until(`return $('pay').textContent === 'Pay 0.01 CRC' && !$('pay').disabled`, 'payer view');
  await until(`return $('progress').textContent.includes('shares paid')`, 'payments read');
  await shot('host-2-payer');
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
  await shot('host-3-pick-a-name');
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
  await until(`return $('pay').textContent === 'Cannot pay yet' && $('pay').disabled`, 'stranger view');
  assert.match(await app(`return $('reach').textContent`), /finds no way to move your CRC/);
  assert.equal(await app(`return $('ask').classList.contains('hidden')`), false);
  await shot('host-4-no-trust-path');
  console.log('ok a payer without a trust path is told what to do');

  // A share bigger than what Circles can move between this pair right now: the page offers the part that works.
  const most = await new CirclesRpc('https://rpc.aboutcircles.com/').pathfinder.findMaxFlow({ from: pair.from, to: pair.to, useWrappedBalances: true });
  const large = most + 100n * 10n ** 18n;
  if (most > 0n && large < 10n ** 24n) {
    const big = encodeBill({ to: pair.to, share: large - (large % 10n ** 16n), people: 2, id: '00000000000000c1', title: 'Cabin weekend' });
    await open({ me: pair.from, data: big });
    await until(`return / of /.test($('pay').textContent) && !$('pay').disabled`, 'part payment offered');
    console.log('ok button:', await app(`return $('pay').textContent`), '| all paths together:', formatCrc(most));
    await app(`$('pay').click()`);
    await until(`return $('status').textContent.includes('mock host: rejected')`, 'part payment request');
    const part = await run('window.sent.at(-1)');
    assert.ok(part.some((t) => t.to.toLowerCase() === HUB.toLowerCase()));
    // Without a limit on the path this was over 160,000 bytes and needed more gas than a block holds.
    const bytes = part.reduce((n, t) => n + t.data.length / 2 - 1, 0);
    assert.ok(bytes < 40_000, `part payment is ${bytes} bytes`);
    await until(`return !$('home').disabled && $('progress').textContent.includes('shares paid')`, 'idle again');
    await app(`$('status').textContent = ''; $('status').className = 'status hidden'`);
    await shot('host-6-part-payment');
    console.log('ok a payer Circles can only partly reach can pay that part');
  } else console.log('skipped part payment: this pair can move', formatCrc(most), 'CRC');

  await open({ data });
  await until(`return !$('signup').classList.contains('hidden') && !$('signin-hint').classList.contains('hidden')`, 'signup button');
  await shot('host-5-signed-out');
  await app(`$('signup').click()`);
  await until(`return $('status').textContent.includes('mock host: closed')`, 'signup request');
  assert.equal(await run('window.signupAsked'), true);
  console.log('ok signed-out visitor can ask the host to create an account');
} finally {
  await chrome.close();
  server.close();
}
