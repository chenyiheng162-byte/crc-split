// Page logic in a simulated DOM, with the wallet and the chain replaced by fakes. No browser, no network.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { addPayments, decodeBill } from '../src/core.js';

const ORG = '0x000000000000000000000000000000000000dEaD';
const BEN = '0x1111111111111111111111111111111111111111';
const E18 = 10n ** 18n;
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/<script.*?<\/script>|<link .*?>/gs, '');
const window = new Window({ url: 'https://app.example/' });
window.document.write(html);
// happy-dom has no Option constructor.
function Option(text, value) {
  return Object.assign(window.document.createElement('option'), { textContent: text, value });
}
const copied = [];
for (const [k, value] of Object.entries({ window, document: window.document, location: window.location, localStorage: window.localStorage, Option, navigator: { clipboard: { writeText: async (t) => copied.push(t) } } }))
  Object.defineProperty(globalThis, k, { value, configurable: true });

let setWallet, openLink, chainRows = [], chainDown = false, moved = 0n, onRead = null, slow = false, unclear = [], known = true, inHost = true;
const sent = [];
mock.module('@aboutcircles/miniapp-sdk', { namedExports: {
  onWalletChange: (f) => { setWallet = f; }, onAppData: (f) => { openLink = f; }, isMiniappMode: () => inHost,
  requestCreateAccount: async () => {}, sendTransactions: async (txs) => { sent.push(txs[0]); return ['0xaa']; } } });
mock.module('../src/chain.js', { namedExports: {
  profileName: async () => null,
  payments: async (b) => { if (chainDown) throw new Error('down'); onRead?.(); return { list: addPayments(b, [], chainRows), truncated: false, unclear }; },
  buildPayment: async (from, b, amount, line) => { moved = amount; return [{ from, amount, line }]; },
  waitReceipt: async () => { if (slow) throw new Error('Timed out'); return { transactionHash: '0xaa' }; },
  txKnown: async () => known } });
const core = await import('../src/core.js');
mock.module('../src/core.js', { namedExports: { ...core, streamedAmount: () => moved } });
console.error = () => {};
await import('../src/main.js');

const $ = (id) => document.getElementById(id);
const settle = () => new Promise((r) => setTimeout(r, 60));
const fire = (el, type) => el.dispatchEvent(new window.Event(type, { bubbles: true, cancelable: true }));
const dataOf = (link) => new URL(new URL(link).searchParams.get('url')).searchParams.get('data');
let uneven, equal;

test('organizer makes both kinds of bill and finds them again', async () => {
  setWallet(ORG);
  $('title').value = 'Pizza'; $('total').value = '40'; $('people').value = '4';
  fire($('create-form'), 'submit'); await settle();
  equal = dataOf($('link').value);
  assert.equal($('bill-share').textContent, '10 CRC each · 3 to pay');
  assert.ok($('pay').classList.contains('hidden'));
  $('title').value = 'Trip'; $('mode').value = 'lines'; fire($('mode'), 'change');
  assert.ok($('equal-fields').classList.contains('hidden'));
  $('lines').value = 'Ana 12.50\nBen 30';
  fire($('create-form'), 'submit'); await settle();
  uneven = dataOf($('link').value);
  assert.deepEqual(decodeBill(uneven).lines.map((x) => x.name), ['Ana', 'Ben']);
  assert.equal($('progress').textContent, '0 of 2 shares paid');
  setWallet(ORG);
  assert.equal($('recent-list').textContent, 'TripPizza');
  $('remind').click(); await settle();
  assert.match(copied.at(-1), /^Trip: 0 of 2 paid\. Still open: Ana 12\.5 CRC, Ben 30 CRC\.\nhttps:/);
  setWallet(BEN);
  assert.ok($('recent').classList.contains('hidden'));
});
test('payer picks a name, pays that line once, and cannot pay it again before the indexer catches up', async () => {
  setWallet(BEN); openLink(atob(uneven)); await settle();
  assert.equal($('pay').textContent, 'Pick your name first');
  assert.equal($('pay').disabled, true);
  $('line').value = '1'; fire($('line'), 'change');
  assert.equal($('pay').textContent, 'Pay 30 CRC');
  $('pay').click(); await settle();
  assert.deepEqual(sent.at(-1), { from: BEN, amount: 30n * E18, line: 1 });
  assert.equal($('progress').textContent, '1 of 2 shares paid');
  assert.equal($('pay').disabled, true);
  assert.equal($('line').options[2].disabled, true);
});
test('equal bill asks only for the rest, and stays closed while the chain cannot be read', async () => {
  chainRows = [{ from: BEN, line: null, amount: 4n * E18, tx: '0x01' }];
  openLink(atob(equal)); await settle();
  assert.equal($('pay').textContent, 'Pay 6 CRC');
  const before = sent.length;
  chainRows = [{ from: BEN, line: null, amount: 10n * E18, tx: '0x02' }];
  $('pay').click(); await settle();
  assert.equal(sent.length, before);
  assert.match($('status').textContent, /already paid/);
  assert.equal($('pay').textContent, 'Paid ✓');
  chainDown = true; openLink(atob(equal)); await settle();
  assert.equal($('pay').disabled, true);
  assert.match($('progress').textContent, /Could not read the chain/);
  assert.equal($('pay').textContent, 'Press Refresh before you pay');
});
test('changing the name or the bill while a payment is prepared never mixes up amounts', async () => {
  chainDown = false; chainRows = [];
  const fresh = (id) => atob(core.encodeBill({ ...decodeBill(uneven), id }));
  openLink(fresh('00000000000000a1')); await settle();
  $('line').value = '0'; fire($('line'), 'change');
  onRead = () => { onRead = null; $('line').value = '1'; };
  $('pay').click(); await settle();
  assert.deepEqual(sent.at(-1), { from: BEN, amount: 125n * E18 / 10n, line: 0 });
  openLink(fresh('00000000000000a2')); await settle();
  $('line').value = '0'; fire($('line'), 'change');
  const before = sent.length;
  onRead = () => { onRead = null; openLink(atob(equal)); };
  $('pay').click(); await settle();
  assert.equal(sent.length, before);
  assert.match($('status').textContent, /changed/);
});
test('a payment whose confirmation timed out is checked again, not sent again', async () => {
  chainRows = []; slow = true;
  openLink(atob(core.encodeBill({ ...decodeBill(equal), id: '00000000000000b1' }))); await settle();
  const before = sent.length;
  $('pay').click(); await settle();
  assert.equal(sent.length, before + 1);
  assert.match($('status').textContent, /not confirmed yet/);
  $('pay').click(); await settle();
  assert.equal(sent.length, before + 1);
  slow = false;
  $('pay').click(); await settle();
  assert.equal(sent.length, before + 1);
  assert.equal($('pay').textContent, 'Paid ✓');
});
test('an unconfirmed payment is remembered on the device, and given up only when the network never saw it', async () => {
  chainRows = []; slow = true;
  openLink(atob(core.encodeBill({ ...decodeBill(equal), id: '00000000000000b2' }))); await settle();
  $('pay').click(); await settle();
  const before = sent.length;
  const kept = JSON.parse(localStorage.getItem('crc-split:pending'));
  assert.deepEqual(kept.map((p) => [p.bill, p.from, p.hash]), [['00000000000000b2', BEN, '0xaa']]);
  assert.equal($('pay').textContent, 'Check my last payment');
  const now = Date.now;
  known = false;
  $('pay').click(); await settle();
  assert.match($('status').textContent, /not confirmed yet/); // unknown, but too early to give up
  Date.now = () => now() + 31 * 60_000;
  known = null;
  $('pay').click(); await settle();
  assert.match($('status').textContent, /not confirmed yet/); // the node could not be asked
  known = false;
  $('pay').click(); await settle();
  Date.now = now;
  assert.match($('status').textContent, /does not know your last payment/);
  assert.equal(sent.length, before);
  assert.equal($('pay').textContent, 'Pay 10 CRC');
  assert.equal(localStorage.getItem('crc-split:pending'), '[]');
  slow = false; known = true;
});
test('when the open amount changes after the button was shown, nothing is sent until the payer agrees', async () => {
  openLink(atob(core.encodeBill({ ...decodeBill(equal), id: '00000000000000b3' }))); await settle();
  assert.equal($('pay').textContent, 'Pay 10 CRC');
  const before = sent.length;
  chainRows = [{ from: BEN, line: null, amount: 4n * E18, tx: '0x03' }];
  $('pay').click(); await settle();
  assert.equal(sent.length, before);
  assert.match($('status').textContent, /now 6 CRC\. Nothing was sent/);
  $('pay').click(); await settle();
  assert.equal(sent.at(-1).amount, 6n * E18);
  chainRows = [];
});
test('a transaction with several notes is shown as not counted', async () => {
  unclear = [{ from: BEN, tx: '0x09' }];
  openLink(atob(core.encodeBill({ ...decodeBill(equal), id: '00000000000000b4' }))); await settle();
  assert.match($('payers').textContent, /Not counted: 0x1111…1111/);
  assert.equal($('pay').textContent, 'Pay 10 CRC');
  unclear = [];
});
test('opening your own bill from its link lists it, and you can go back and start another', async () => {
  openLink(atob(equal)); await settle();
  localStorage.clear();
  setWallet(ORG); await settle();
  assert.equal($('share').classList.contains('hidden'), false);
  $('home').click();
  assert.ok($('bill').classList.contains('hidden'));
  assert.equal($('recent-list').textContent, 'Pizza');
  $('mode').value = 'equal'; $('total').value = '10'; $('people').value = '3'; fire($('create-form'), 'input');
  assert.equal($('preview').textContent, '2 to pay, 3.34 CRC each, rounded up to 0.01.');
  $('total').value = '9'; fire($('create-form'), 'input');
  assert.equal($('preview').textContent, '2 to pay, 3 CRC each.');
});
test('demo bills and broken links are refused, and a plain browser tab gets a way into Circles', async () => {
  openLink(atob(core.encodeBill({ ...decodeBill(equal), to: '0xde30000000000000000000000000000000000001' })));
  assert.match($('status').textContent, /made in the demo/);
  openLink('junk');
  assert.match($('status').textContent, /not valid/);
  assert.ok($('bill').classList.contains('hidden'));
  inHost = false; setWallet(null); openLink(atob(equal)); await settle();
  assert.ok($('pay').classList.contains('hidden'));
  assert.equal($('open').classList.contains('hidden'), false);
  assert.match($('open').href, /^https:\/\/circles\.gnosis\.io\/playground\?url=/);
  assert.equal($('try').classList.contains('hidden'), false);
  assert.ok($('create-form').classList.contains('hidden'));
  assert.equal($('enter').href, 'https://circles.gnosis.io/playground?url=https%3A%2F%2Fapp.example%2F');
  inHost = true;
});
