// The demo flow in a simulated DOM. The real wallet and the real chain are replaced by traps that fail the test.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/<script.*?<\/script>|<link .*?>/gs, '');
const window = new Window({ url: 'https://app.example/?demo=1' });
window.document.write(html);
function Option(text, value) {
  return Object.assign(window.document.createElement('option'), { textContent: text, value });
}
for (const [k, value] of Object.entries({ window, document: window.document, location: window.location, history: window.history, localStorage: window.localStorage, Option, navigator: { clipboard: { writeText: async () => {} } } }))
  Object.defineProperty(globalThis, k, { value, configurable: true });

const touched = [];
const trap = (name) => () => { touched.push(name); throw new Error(`demo reached ${name}`); };
mock.module('@aboutcircles/miniapp-sdk', { namedExports: Object.fromEntries(['onWalletChange', 'onAppData', 'isMiniappMode', 'requestCreateAccount', 'sendTransactions', 'signMessage'].map((n) => [n, trap(n)])) });
mock.module('../src/chain.js', { namedExports: Object.fromEntries(['profileName', 'payments', 'buildPayment', 'waitReceipt', 'trustExpiry'].map((n) => [n, trap(n)])) });
globalThis.setInterval = () => {};
await import('../src/main.js');

const $ = (id) => document.getElementById(id);
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const box = $('wallet');
box.showModal = () => { box.shown = true; };
const answer = (v) => { box.shown = false; box.returnValue = v; box.dispatchEvent(new window.Event('close')); };
const step = () => $('demo-text').textContent;
const next = async (label) => { assert.equal($('demo-next').textContent, label); $('demo-next').click(); await settle(); };
const payAndAnswer = async (v) => {
  $('pay').click(); await settle(900);
  assert.equal(box.shown, true);
  const shown = [$('wallet-amount').textContent, $('wallet-to').textContent];
  answer(v); await settle(900);
  return shown;
};

test('demo: create, pay, decline, pay the rest, settle, start again', async () => {
  assert.match(step(), /^Step 1 of 6\. You are Mia/);
  assert.equal($('badge').textContent, 'You are Mia');
  assert.equal($('demo').classList.contains('hidden'), false);
  $('create-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await settle();
  assert.equal($('progress').textContent, '0 of 2 shares paid');
  assert.match($('link').value, /^https:\/\/app\.example\/\?demo=1&data=/); // never a link into the real host
  assert.match(step(), /^Step 2 of 6/);

  await next('Open it as Ana');
  assert.equal($('badge').textContent, 'You are Ana');
  assert.equal($('pay').textContent, 'Pay 12.5 CRC');
  // Ben's part payment is on the list, and explained, before anyone gets to Ben.
  assert.match(step(), /^Step 3 of 6\. You are Ana\. Ben already paid 10 of 30 CRC, see the list\./);
  assert.match($('payers').textContent, /^Ben · 0xDe30…0003 · 10 CRC \(partial\)$/i);
  assert.equal($('open-shares').textContent, 'Still open: Ana 12.5 CRC, Ben 20 CRC');
  await payAndAnswer('no');
  assert.match($('status').textContent, /declined/);
  assert.equal($('pay').textContent, 'Pay 12.5 CRC');
  const [amount, to] = await payAndAnswer('yes');
  assert.equal(amount, '12.5 CRC');
  assert.match(to, /^Mia · 0xde300{30}/i);
  assert.equal($('pay').textContent, 'Paid ✓');
  assert.equal($('progress').textContent, '1 of 2 shares paid');

  assert.equal(step(), "Step 4 of 6. Ana's share is now marked as paid. Next is Ben, who paid 10 of 30 CRC earlier.");
  assert.equal($('open-shares').textContent, 'Still open: Ben 20 CRC');

  await next('Open it as Ben');
  assert.match(step(), /^Step 5 of 6\. You are Ben\. In this demo you paid 10 of 30 CRC earlier, so the page asks for the remaining 20\./);
  assert.equal((await payAndAnswer('yes'))[0], '20 CRC');
  await next('Back to Mia');
  assert.equal($('progress').textContent, '2 of 2 shares paid');
  assert.match(step(), /settled/);
  assert.equal(document.querySelectorAll('#payers a').length, 0); // no explorer links for made-up payments
  await next('Start again');
  assert.match(step(), /^Step 1 of 6/);
});
test('demo: an equal bill for more people ends with an honest count', async () => {
  $('mode').value = 'equal'; $('mode').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('create-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await settle();
  assert.equal($('bill-share').textContent, '30 CRC each · 3 to pay');
  await next('Open it as Ana');
  assert.match($('payers').textContent, /^Ben \(0xDe30…0003\) · 10 CRC \(partial\)$/i); // the guide calls him Ben, so the list does too
  await payAndAnswer('yes');
  await next('Open it as Ben'); await payAndAnswer('yes');
  await next('Back to Mia');
  assert.match(step(), /2 of 3 have paid/);
});
test('demo: a share too small for a part payment is not said to be partly paid', async () => {
  await next('Start again');
  $('mode').value = 'lines'; $('mode').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('lines').value = 'Ana 5\nBen 0.02';
  $('create-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await settle();
  await next('Open it as Ana');
  assert.equal(step(), 'Step 3 of 6. You are Ana. Check your amount and who gets it, then press Pay.');
  await payAndAnswer('yes');
  assert.equal(step(), "Step 4 of 6. Ana's share is now marked as paid. Next is Ben.");
  await next('Open it as Ben');
  assert.equal(step(), 'Step 5 of 6. You are Ben. Check your amount and who gets it, then press Pay.');
});
test('demo: the real wallet, the real chain and the device storage were never used', () => {
  assert.deepEqual(touched, []);
  assert.equal(localStorage.length, 0);
});
