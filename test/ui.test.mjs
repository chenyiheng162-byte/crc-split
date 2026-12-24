// Page logic in a simulated DOM, with the wallet and the chain replaced by fakes. No browser, no network.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { encodeAbiParameters, encodeEventTopics, parseAbi } from 'viem';
import { addPayments, decodeBill, HUB } from '../src/core.js';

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

let setWallet, openLink, chainRows = [], chainDown = false, onRead = null, slow = false, noHash = false;
let trustedUntil = 0n, trustLogs = [];
const sent = [];
const amounts = new Map(); // tx hash -> amount moved
mock.module('@aboutcircles/miniapp-sdk', { namedExports: {
  onWalletChange: (f) => { setWallet = f; }, onAppData: (f) => { openLink = f; }, isMiniappMode: () => true,
  requestCreateAccount: async () => {}, sendTransactions: async (txs) => { sent.push(txs[0]); if (noHash) return []; const tx = `0x${sent.length.toString(16).padStart(4, '0')}`; amounts.set(tx, txs[0].amount); return [tx]; } } });
mock.module('../src/chain.js', { namedExports: {
  profileName: async () => null,
  payments: async (b, own) => {
    if (chainDown) throw new Error('down');
    onRead?.();
    const mined = slow ? [] : own.map((s) => ({ ...s, amount: amounts.get(s.tx) }));
    return { list: addPayments(b, [], [...chainRows, ...mined]), truncated: false, waiting: slow ? own : [] };
  },
  buildPayment: async (from, b, amount, line) => [{ from, amount, line }],
  waitReceipt: async (tx) => { if (slow) throw new Error('Timed out'); return { transactionHash: tx, status: 'success', logs: trustLogs }; },
  trustExpiry: async () => trustedUntil } });
const core = await import('../src/core.js');
mock.module('../src/core.js', { namedExports: { ...core, streamedAmount: (receipt) => amounts.get(receipt.transactionHash) } });
console.error = () => {};
let tick;
globalThis.setInterval = (f) => { tick = f; };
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
test('the organizer view picks up a new payment by itself; a payer view is left alone', async () => {
  setWallet(ORG); openLink(atob(equal)); await settle();
  assert.equal($('progress').textContent, '0 of 3 shares paid');
  chainRows = [{ from: BEN, line: null, amount: 10n * E18, tx: '0x0a' }];
  tick(); await settle();
  assert.equal($('progress').textContent, '1 of 3 shares paid');
  setWallet(BEN); chainRows = [];
  tick(); await settle();
  assert.equal($('progress').textContent, '1 of 3 shares paid');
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
  assert.equal($('pay').textContent, 'Check my last payment');
  $('pay').click(); await settle();
  assert.equal(sent.length, before + 1);
  // Opening the link again forgets everything in memory; the stored payment still blocks a second send.
  openLink(atob(core.encodeBill({ ...decodeBill(equal), id: '00000000000000b1' }))); await settle();
  assert.equal($('pay').textContent, 'Check my last payment');
  assert.match(window.localStorage.getItem('crc-split:sent:00000000000000b1'), /"tx":"0x/);
  slow = false;
  $('pay').click(); await settle();
  assert.equal(sent.length, before + 1);
  assert.equal($('pay').textContent, 'Paid ✓');
});
test('a wallet that returns no hash is reported, not shown as paid', async () => {
  noHash = true;
  openLink(atob(core.encodeBill({ ...decodeBill(equal), id: '00000000000000c1' }))); await settle();
  $('pay').click(); await settle();
  noHash = false;
  assert.match($('status').textContent, /no transaction hash.*check the list above/);
  assert.equal($('progress').textContent, '0 of 3 shares paid');
  assert.equal(window.localStorage.getItem('crc-split:sent:00000000000000c1'), null);
});
test('allowing a friend never shortens a longer trust, and success is read from the Hub event', async () => {
  chainRows = []; setWallet(ORG); openLink(atob(equal)); await settle();
  const before = sent.length;
  const allow = async (friend) => { $('friend').value = friend; fire($('allow-form'), 'submit'); await settle(); };
  trustedUntil = 2n ** 96n - 1n;
  await allow(BEN);
  assert.equal(sent.length, before);
  assert.match($('status').textContent, /already trust this address, so nothing was sent/);
  trustedUntil = 0n;
  await allow(BEN);
  assert.equal(sent.length, before + 1);
  assert.equal(sent.at(-1).to, HUB);
  assert.match($('status').textContent, /not set on chain/);
  const log = (trustee) => ({ address: HUB, data: encodeAbiParameters([{ type: 'uint256' }], [2000000000n]),
    topics: encodeEventTopics({ abi: parseAbi(['event Trust(address indexed truster, address indexed trustee, uint256 expiryTime)']), args: { truster: ORG, trustee } }) });
  trustLogs = [log(ORG)];
  await allow(BEN);
  assert.match($('status').textContent, /not set on chain/);
  trustLogs = [log(BEN)];
  await allow(BEN);
  assert.match($('status').textContent, /Trust confirmed for 30 days/);
  assert.equal($('allow-button').disabled, false);
});
