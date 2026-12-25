// Page logic in a simulated DOM, with the wallet and the chain replaced by fakes. No browser, no network.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { encodeAbiParameters, encodeEventTopics, parseAbi } from 'viem';
import { decodeBill, HUB } from '../src/core.js';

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

let setWallet, openLink, chainRows = [], chainDown = false, onRead = null, slow = false, pathless = false, noHash = false, unclear = [], known = true, inHost = true, names = {}, reachable = null, people = [];
let trustedUntil = 0n, trustLogs = [];
const sent = [];
const amounts = new Map(); // tx hash -> amount moved
mock.module('@aboutcircles/miniapp-sdk', { namedExports: {
  onWalletChange: (f) => { setWallet = f; }, onAppData: (f) => { openLink = f; }, isMiniappMode: () => inHost,
  requestCreateAccount: async () => {}, sendTransactions: async (txs) => { sent.push(txs[0]); if (noHash) return []; const tx = `0x${sent.length.toString(16).padStart(4, '0')}`; amounts.set(tx, txs[0].amount); return [tx]; } } });
const core = await import('../src/core.js');
mock.module('../src/chain.js', { namedExports: {
  profileName: async (a) => names[a] ?? null,
  payments: async (b, payer, own) => {
    if (chainDown) throw new Error('down');
    onRead?.();
    const late = (s) => Date.now() - s.at >= 3600_000 && known === false;
    const mined = slow ? [] : own.filter((s) => amounts.get(s.tx)).map((s) => ({ ...s, amount: amounts.get(s.tx) }));
    return { list: core.addPayments(b, [], [...chainRows, ...mined]), truncated: false, unclear, waiting: slow ? own.filter((s) => !late(s)) : [], lost: slow ? own.filter(late) : [] };
  },
  buildPayment: async (from, b, amount, line) => { if (pathless) throw new Error('No valid transfer path found'); return [{ from, amount, line }]; },
  waitReceipt: async (tx) => { if (slow) throw new Error('Timed out'); return { transactionHash: tx, status: 'success', logs: trustLogs }; },
  trustExpiry: async () => trustedUntil,
  reach: async () => { if (reachable instanceof Error) throw reachable; return reachable; },
  findPeople: async () => people } });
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
  assert.equal($('open-shares').textContent, 'Still open: Ana 12.5 CRC, Ben 30 CRC');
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
test('a sent payment is given up only after an hour, and only when the network never saw it', async () => {
  chainRows = []; slow = true;
  const link = atob(core.encodeBill({ ...decodeBill(equal), id: '00000000000000b2' }));
  openLink(link); await settle();
  $('pay').click(); await settle();
  const before = sent.length;
  const now = Date.now;
  Date.now = () => now() + 61 * 60_000;
  known = null; // the node could not be asked
  $('pay').click(); await settle();
  assert.match($('status').textContent, /not confirmed yet/);
  known = false;
  $('pay').click(); await settle();
  Date.now = now;
  assert.match($('status').textContent, /does not know a payment you sent/);
  assert.equal(sent.length, before);
  assert.equal($('pay').textContent, 'Pay 10 CRC');
  assert.equal(localStorage.getItem('crc-split:sent:00000000000000b2'), '[]');
  slow = false; known = true;
});
test('the check button never sends, even when the old payment confirms at that moment and another name is chosen', async () => {
  slow = true;
  const link = (id) => atob(core.encodeBill({ ...decodeBill(uneven), id }));
  openLink(link('00000000000000d1')); await settle();
  $('line').value = '0'; fire($('line'), 'change');
  $('pay').click(); await settle();
  $('line').value = '1'; fire($('line'), 'change');
  assert.equal($('pay').textContent, 'Check my last payment');
  const before = sent.length;
  slow = false;
  $('pay').click(); await settle();
  assert.equal(sent.length, before);
  assert.match($('status').textContent, /last payment is confirmed/);
  // The same, when the old payment failed on chain.
  slow = true; openLink(link('00000000000000d2')); await settle();
  $('line').value = '0'; fire($('line'), 'change');
  $('pay').click(); await settle();
  amounts.set(`0x${sent.length.toString(16).padStart(4, '0')}`, 0n);
  slow = false;
  $('pay').click(); await settle();
  assert.equal(sent.length, before + 1);
  assert.match($('status').textContent, /did not go through/);
  assert.equal($('pay').textContent, 'Pay 12.5 CRC');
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
test('a wallet that returns no hash is reported, not shown as paid', async () => {
  noHash = true;
  openLink(atob(core.encodeBill({ ...decodeBill(equal), id: '00000000000000c1' }))); await settle();
  $('pay').click(); await settle();
  noHash = false;
  assert.match($('status').textContent, /did not return a transaction id.*check the list/);
  assert.equal($('progress').textContent, '0 of 3 shares paid');
  assert.equal(window.localStorage.getItem('crc-split:sent:00000000000000c1'), null);
});
test('payers are listed with their Circles name when they have one', async () => {
  names = { [BEN]: 'Benedikt' }; chainRows = [{ from: BEN, line: null, amount: 10n * E18, tx: '0x0b' }];
  openLink(atob(core.encodeBill({ ...decodeBill(equal), id: '00000000000000e1' }))); await settle();
  assert.equal($('payers').textContent, 'Benedikt (0x1111…1111) · 10 CRC ✓');
  names = {}; chainRows = [];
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
test('opening your own bill from its link lists it, and you can go back and start another', async () => {
  setWallet(BEN);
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
test('a payer without a trust path can copy a message with the full address, and only for that bill and account', async () => {
  chainRows = []; inHost = true; pathless = true;
  setWallet(BEN); openLink(atob(equal)); await settle();
  assert.ok($('ask').classList.contains('hidden'));
  const before = sent.length;
  $('pay').click(); await settle();
  assert.equal(sent.length, before);
  assert.match($('status').textContent, /No trust path/);
  assert.equal($('ask').classList.contains('hidden'), false);
  $('ask').click(); await settle();
  assert.ok(copied.at(-1).includes(`\n${BEN}\nhttps://circles.gnosis.io/playground?url=`));
  assert.match(copied.at(-1), /"Pizza".*If you know me/);
  const works = navigator.clipboard.writeText;
  navigator.clipboard.writeText = async () => { throw new Error('blocked'); };
  $('ask').click(); await settle();
  navigator.clipboard.writeText = works;
  assert.equal($('ask-text').classList.contains('hidden'), false);
  assert.ok($('ask-text').value.includes(BEN));
  setWallet(ORG);
  assert.ok($('ask').classList.contains('hidden') && $('ask-text').classList.contains('hidden'));
  setWallet(BEN); openLink(atob(uneven)); await settle();
  assert.ok($('ask').classList.contains('hidden'));
  pathless = false;
});
test('signed out inside Circles, the form says where to sign in, and the note goes away after signing in', async () => {
  $('home').click();
  inHost = true; setWallet(null);
  assert.equal($('create-form').classList.contains('hidden'), false);
  assert.equal($('create-signin').classList.contains('hidden'), false);
  assert.ok($('how').classList.contains('hidden'));
  $('mode').value = 'equal'; $('total').value = '40'; $('people').value = '4';
  fire($('create-form'), 'submit'); await settle();
  assert.equal($('status').textContent, 'Sign in to Circles first, so the app knows where the CRC should go. Use the sign-in button above this app.');
  assert.ok($('bill').classList.contains('hidden'));
  setWallet(ORG);
  assert.ok($('create-signin').classList.contains('hidden'));
  assert.equal($('status').textContent, '');
  assert.equal($('total').value, '40'); // what was typed is still there
  fire($('create-form'), 'submit'); await settle();
  assert.equal($('bill-share').textContent, '10 CRC each · 3 to pay');
  // In a plain browser tab there is no such button, so the page must not point at one.
  $('home').click();
  inHost = false; setWallet(null);
  assert.ok($('create-signin').classList.contains('hidden'));
  assert.equal($('how').classList.contains('hidden'), false);
  assert.match($('tested').textContent, /Not yet tested with a real wallet payment/);
  inHost = true;
});
test('a payer who comes straight from a link is told the app is untested; the organizer and a settled payer are not', async () => {
  const hidden = () => $('untested').classList.contains('hidden');
  chainRows = []; localStorage.clear();
  inHost = false; setWallet(null);
  openLink(atob(core.encodeBill({ ...decodeBill(equal), id: '00000000000000f1' }))); await settle();
  assert.equal(hidden(), false); // plain browser tab, before going into Circles
  assert.match($('untested').textContent, /not yet tested with a real wallet payment/);
  inHost = true; setWallet(BEN); await settle();
  assert.equal($('pay').textContent, 'Pay 10 CRC');
  assert.equal(hidden(), false);
  setWallet(ORG);
  assert.equal(hidden(), true);
  setWallet(BEN);
  $('pay').click(); await settle(); await settle();
  assert.equal($('pay').textContent, 'Paid ✓');
  assert.equal(hidden(), true);
  $('home').click();
  assert.equal(hidden(), true);
});
test('a payer Circles can only partly reach is offered that part, then the rest', async () => {
  chainRows = []; pathless = false; reachable = 4n * E18 + 5n * 10n ** 15n;
  setWallet(BEN); openLink(atob(core.encodeBill({ ...decodeBill(equal), id: '00000000000000b1' }))); await settle();
  assert.equal($('pay').textContent, 'Pay 4 of 10 CRC');
  assert.match($('reach').textContent, /can move 4 of your 10 CRC/);
  $('ask').click(); await settle();
  assert.match(copied.at(-1), /could pay only 4 CRC/);
  $('pay').click(); await settle();
  assert.equal(sent.at(-1).amount, 4n * E18);
  assert.equal($('pay').textContent, 'Pay 4 of 6 CRC');
  reachable = 50n * E18;
  $('refresh').click(); await settle();
  assert.equal($('pay').textContent, 'Pay 6 CRC');
  assert.ok($('reach').classList.contains('hidden') && $('ask').classList.contains('hidden'));
  // Less can move than the button said: nothing is sent until the payer has seen the new amount.
  reachable = 2n * E18;
  const before = sent.length;
  $('pay').click(); await settle();
  assert.equal(sent.length, before);
  assert.match($('status').textContent, /can move 2 CRC.*Nothing was sent/);
  assert.equal($('pay').textContent, 'Pay 2 of 6 CRC');
  // More can move than the button said: the amount on the button is what goes out.
  reachable = 50n * E18;
  $('pay').click(); await settle();
  assert.equal(sent.at(-1).amount, 2n * E18);
});
test('without any path the button is off before the wallet opens; a failed check does not block paying', async () => {
  reachable = 0n;
  openLink(atob(core.encodeBill({ ...decodeBill(uneven), id: '00000000000000b2' }))); await settle();
  assert.equal($('pay').textContent, 'Pick your name first');
  $('line').value = '0'; fire($('line'), 'change'); await settle();
  assert.equal($('pay').textContent, 'Cannot pay yet');
  assert.equal($('pay').disabled, true);
  assert.equal($('ask').classList.contains('hidden'), false);
  reachable = new Error('down');
  $('refresh').click(); await settle();
  assert.equal($('pay').textContent, 'Pay 12.5 CRC');
  assert.equal($('pay').disabled, false);
  reachable = null;
});
test('the organizer checks a friend by name; the trust form is only filled in, never sent', async () => {
  setWallet(ORG); openLink(atob(equal)); await settle();
  assert.equal($('check').classList.contains('hidden'), false);
  const before = sent.length;
  people = [{ address: BEN, name: '<b>Ben</b>' }, { address: ORG, name: 'Me' }]; reachable = 3n * E18;
  $('check-name').value = 'ben'; fire($('check-form'), 'submit'); await settle();
  assert.equal($('check-list').children.length, 1); // not the organizer
  assert.equal($('check-list').querySelector('b'), null); // a profile name is text, not HTML
  assert.match($('check-list').textContent, /up to 3 CRC/);
  assert.ok($('check-list').textContent.includes(BEN));
  $('check-list').querySelector('button').click();
  assert.equal($('friend').value, BEN);
  assert.equal(sent.length, before);
  reachable = 10n * E18; fire($('check-form'), 'submit'); await settle();
  assert.match($('check-list').textContent, /can pay a full share now/);
  assert.equal($('check-list').querySelector('button'), null);
  people = []; fire($('check-form'), 'submit'); await settle();
  assert.match($('check-note').textContent, /No Circles account found/);
  setWallet(BEN);
  assert.ok($('check').classList.contains('hidden'));
  reachable = null;
});
test('a friend who signs in after opening the bill gets the trust check before pressing Pay', async () => {
  const CARL = '0x3333333333333333333333333333333333333333';
  chainRows = []; reachable = 4n * E18;
  setWallet(null); openLink(atob(core.encodeBill({ ...decodeBill(equal), id: '00000000000000b3' }))); await settle();
  assert.equal($('pay').disabled, true);
  setWallet(BEN); await settle();
  assert.equal($('pay').textContent, 'Pay 4 of 10 CRC');
  reachable = 0n;
  setWallet(CARL); await settle();
  assert.equal($('pay').textContent, 'Cannot pay yet');
  reachable = null;
});
