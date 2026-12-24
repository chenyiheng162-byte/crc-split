import { onWalletChange, sendTransactions, isMiniappMode, onAppData, requestCreateAccount } from '@aboutcircles/miniapp-sdk';
import QRCode from 'qrcode';
import { getAddress, isAddress } from 'viem';
import { splitShare, parseLines, formatCrc, newBillId, encodeBill, decodeBill, shareLink, streamedAmount, trustTx, trustSet, remaining, addPayments, summary, reminder, TRUST_DAYS } from './core.js';
import { buildPayment, payments, profileName, trustExpiry, waitReceipt } from './chain.js';

const $ = (id) => document.getElementById(id);
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
let me = null;
let bill = null;
let busy = false;
let paid = null; // last payments read from the chain; null = not read yet
let waiting = []; // payments sent from this device that have no receipt yet
let reads = 0;
const demo = new URLSearchParams(location.search).has('demo');

function status(text, kind = 'info') {
  $('status').textContent = text;
  $('status').className = text ? `status ${kind}` : 'status hidden';
}

/** Lists in localStorage. It may be blocked inside an iframe; values then live for this visit only. */
const memory = new Map();
const store = {
  get(key) {
    if (memory.has(key)) return memory.get(key);
    try {
      const v = JSON.parse(localStorage.getItem(`crc-split:${key}`));
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`crc-split:${key}`, JSON.stringify(value));
      memory.delete(key);
    } catch {
      memory.set(key, value);
    }
  },
};

// Bills live only in their link, so remember the ones made here.
const recentBills = () => store.get('bills').map((x) => decodeBill(x)).filter(Boolean);
const remember = (b) => store.set('bills', [b, ...recentBills().filter((x) => x.id !== b.id)].slice(0, 10).map(encodeBill));

// Payments sent from this device, kept so that a reload cannot lead to paying twice.
const sentFor = (b) => store.get(`sent:${b.id}`).filter((s) => isAddress(s?.from ?? '') && /^0x[0-9a-f]+$/i.test(s.tx) && (b.lines ? Boolean(b.lines[s.line]) : s.line === null));
const saveSent = (b, list) => store.set(`sent:${b.id}`, list);
function showRecent() {
  const mine = me ? recentBills().filter((b) => b.to === me) : [];
  $('recent').classList.toggle('hidden', !mine.length);
  $('recent-list').replaceChildren(
    ...mine.map((b) => {
      const li = document.createElement('li');
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'link';
      open.textContent = b.title || `Bill ${b.id.slice(0, 6)}`;
      open.addEventListener('click', () => load(b));
      li.append(open);
      return li;
    }),
  );
}

const chosenLine = () => (bill?.lines ? ($('line').value === '' ? null : Number($('line').value)) : null);

/** Amount the signed-in payer still owes, or null while that is unknown. */
function due() {
  if (!bill || !me || !paid || (bill.lines && chosenLine() === null)) return null;
  return remaining(bill, paid, me, chosenLine());
}

function fillLines() {
  const keep = $('line').value;
  const first = new Option('Pick your name', '');
  $('line').replaceChildren(first, ...bill.lines.map((x, i) => {
    const left = paid ? remaining(bill, paid, null, i) : x.amount;
    const o = new Option(left ? `${x.name} · ${formatCrc(left)} CRC` : `${x.name} · paid`, String(i));
    o.disabled = left === 0n;
    return o;
  }));
  $('line').value = keep;
}

async function showBill() {
  $('create').classList.add('hidden');
  $('bill').classList.remove('hidden');
  $('bill-title').textContent = bill.title || 'Shared bill';
  $('bill-share').textContent = bill.lines
    ? `${formatCrc(bill.lines.reduce((s, x) => s + x.amount, 0n))} CRC · ${bill.lines.length} to pay`
    : `${formatCrc(bill.share)} CRC each · ${bill.people - 1} to pay`;
  if (bill.lines) fillLines();
  $('bill-to').textContent = bill.to;
  const shown = bill;
  const name = demo ? 'Olga (invented)' : await profileName(bill.to);
  if (bill !== shown) return; // another bill was opened meanwhile
  if (name) $('bill-to').textContent = `${name} (${bill.to})`;
  const link = shareLink(location.origin + location.pathname, bill);
  $('link').value = link;
  try {
    $('qr').src = await QRCode.toDataURL(link, { width: 240, margin: 1 });
  } catch {
    $('qr').classList.add('hidden'); // link too long for a QR code
  }
  refreshButtons();
  refresh();
}

function refreshButtons() {
  const own = me && bill && me === bill.to;
  $('pay').classList.toggle('hidden', !bill || own);
  $('who').classList.toggle('hidden', !bill?.lines || own);
  const left = due();
  const unconfirmed = !own && waiting.some((s) => s.from === me);
  $('pay').disabled = !me || busy || !(left || unconfirmed);
  $('line').disabled = busy;
  $('pay').textContent = !me ? 'Open in Circles to pay'
    : unconfirmed ? 'Check my last payment'
    : left ? `Pay ${formatCrc(left)} CRC`
    : left === 0n ? 'Paid ✓'
    : paid && bill?.lines ? 'Pick your name first'
    : 'Checking what is paid…';
  $('signup').classList.toggle('hidden', Boolean(me) || !isMiniappMode());
  $('allow').classList.toggle('hidden', !own);
}

const readPayments = async () => (demo ? { list: paid, waiting: [] } : payments(bill, sentFor(bill)));

async function refresh() {
  if (!bill) return;
  const turn = ++reads;
  $('progress').textContent = 'Checking the chain…';
  try {
    const { list, truncated, waiting: open } = await readPayments();
    if (turn !== reads) return; // a newer read is running
    paid = list;
    waiting = open;
    if (bill.lines) fillLines();
    refreshButtons();
    const s = summary(bill, list);
    $('progress').textContent = `${s.paid} of ${s.total} shares paid${truncated ? ' (only recent history checked)' : ''}`;
    $('payers').replaceChildren(
      ...list.map((p) => {
        const li = document.createElement('li');
        const line = p.line === null ? '' : `${bill.lines[p.line].name} · `;
        const label = (who) => `${line}${who} · ${formatCrc(p.amount)} CRC ${p.full ? '✓' : '(partial)'}`;
        const a = document.createElement(demo ? 'span' : 'a');
        a.textContent = label(short(p.from));
        if (!demo) {
          Object.assign(a, { href: `https://gnosisscan.io/tx/${p.tx}`, target: '_blank', rel: 'noreferrer' });
          profileName(p.from).then((name) => { if (name) a.textContent = label(`${name} (${short(p.from)})`); });
        }
        li.append(a);
        return li;
      }),
    );
  } catch (e) {
    if (turn !== reads) return;
    $('progress').textContent = 'Could not read the chain. Try Refresh.';
    console.error(e);
  }
}

$('create-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  try {
    if (!me) throw new Error('Open this app inside Circles so it knows where the money should go.');
    const base = { to: me, id: newBillId(), title: $('title').value.trim().slice(0, 60) };
    const people = Number($('people').value);
    const made = $('mode').value === 'lines'
      ? { ...base, lines: parseLines($('lines').value) }
      : { ...base, share: splitShare($('total').value, people), people };
    remember(made);
    status('');
    load(made);
    $('share').open = true;
  } catch (e) {
    status(e.message, 'error');
  }
});

/** Waits for a payment this device sent and reports what moved. */
async function confirm(b, p) {
  status('Waiting for confirmation…');
  let receipt;
  try {
    receipt = await waitReceipt(p.tx);
  } catch {
    throw new Error('Your payment was sent but is not confirmed yet. Press the button again to check it; it will not be sent twice.');
  }
  // The wallet may have replaced the transaction (for example sped it up), so keep the hash that was mined.
  if (receipt.transactionHash !== p.tx) saveSent(b, sentFor(b).map((s) => (s.tx === p.tx ? { ...s, tx: receipt.transactionHash } : s)));
  // A smart-account bundle can succeed while our own call inside it reverted, so check the Hub event.
  const moved = streamedAmount(receipt, p.from, b.to);
  if (!moved) throw new Error('No CRC moved on chain.');
  status(`Payment of ${formatCrc(moved)} CRC confirmed.`, 'success');
}

$('pay').addEventListener('click', async () => {
  if (!me || !bill || busy) return;
  if (demo) {
    paid = addPayments(bill, paid, [{ from: me, line: chosenLine(), amount: due(), tx: 'demo' }]);
    status('Demo payment done. In Circles, your wallet asks you to confirm the amount and the recipient first.', 'success');
    return refresh();
  }
  // Everything below uses this snapshot: the host can swap the bill or the wallet while we wait.
  const b = bill, from = me, line = chosenLine();
  const check = () => { if (bill !== b || me !== from) throw new Error('The bill or the account changed, so nothing was sent.'); };
  busy = true;
  refreshButtons();
  try {
    // Read again right before paying, so nobody pays a share that was settled a moment ago.
    status('Checking what is already paid…');
    const now = await readPayments();
    check();
    paid = now.list;
    waiting = now.waiting;
    const open = waiting.find((s) => s.from === from);
    if (open) {
      await confirm(b, open);
    } else {
      if (b.lines && line === null) throw new Error('Pick your name first.');
      const amount = remaining(b, paid, from, line);
      if (!amount) throw new Error('This share is already paid.');
      status('Finding a trust path…');
      const txs = await buildPayment(from, b, amount, line);
      check();
      status(`Confirm in your wallet: ${formatCrc(amount)} CRC to ${short(b.to)}${b.lines ? ` for ${b.lines[line].name}` : ''}.`);
      const hashes = await sendTransactions(txs);
      const p = { from, line, tx: hashes?.at(-1), at: Date.now() };
      if (!p.tx) throw new Error('The wallet gave no transaction hash, so this page cannot confirm the payment. It may still arrive');
      saveSent(b, [...sentFor(b), p]);
      await confirm(b, p);
    }
    await refresh();
  } catch (e) {
    const text = e.shortMessage || e.message || String(e);
    const hint = /path/i.test(text) ? ` No trust path yet: ask the organizer to open this bill and allow your address ${from}.` : '';
    status(`${text} — check the list above before paying again.${hint}`, 'error');
    await refresh();
  } finally {
    busy = false;
    refreshButtons();
  }
});

$('refresh').addEventListener('click', refresh);
// The organizer keeps the bill open at the table, so new payments show up without pressing Refresh.
setInterval(() => { if (bill && me === bill.to && !busy && !demo && !document.hidden) refresh(); }, 30_000);
$('line').addEventListener('change', refreshButtons);
$('mode').addEventListener('change', () => {
  const lines = $('mode').value === 'lines';
  $('equal-fields').classList.toggle('hidden', lines);
  $('lines-fields').classList.toggle('hidden', !lines);
});
$('remind').addEventListener('click', async () => {
  if (!paid) return status('Still reading the chain. Try again in a moment.');
  const text = reminder(bill, paid, $('link').value);
  try {
    await navigator.clipboard.writeText(text);
    status('Reminder copied.', 'success');
  } catch {
    status(text);
  }
});
$('signup').addEventListener('click', async () => {
  try {
    await requestCreateAccount();
    status('Signed in.', 'success');
  } catch (e) {
    status(e.message || 'Sign-up was cancelled.', 'error');
  }
});
$('allow-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (!me || busy) return;
  const from = me;
  busy = true;
  $('allow-button').disabled = true;
  try {
    const friend = $('friend').value.trim();
    const tx = trustTx(from, friend);
    // The Hub overwrites the old expiry, so a second call would cut an open-ended trust down to 30 days.
    status('Checking who you already trust…');
    const until = await trustExpiry(from, friend);
    if (until > BigInt(Math.floor(Date.now() / 1000) + (TRUST_DAYS - 1) * 86400)) {
      return status('You already trust this address, so nothing was sent. If the payment still fails, your friend may not have enough CRC.');
    }
    if (me !== from) throw new Error('The account changed, so nothing was sent.');
    status(`Confirm in your wallet: trust ${short(friend)} for ${TRUST_DAYS} days.`);
    const hashes = await sendTransactions([tx]);
    if (!hashes?.length) throw new Error('The wallet gave no transaction hash, so this page cannot confirm the trust.');
    status('Waiting for confirmation…');
    if (!trustSet(await waitReceipt(hashes.at(-1)), from, friend)) throw new Error('The trust was not set on chain.');
    status(`Trust confirmed for ${TRUST_DAYS} days. Ask your friend to try the payment again.`, 'success');
  } catch (e) {
    status(e.shortMessage || e.message || String(e), 'error');
  } finally {
    busy = false;
    $('allow-button').disabled = false;
    refreshButtons();
  }
});
$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('link').value);
    status('Link copied.', 'success');
  } catch {
    $('link').select();
    status('Press and hold the link to copy it.');
  }
});

onWalletChange((address) => {
  if (demo) return;
  me = address ? getAddress(address) : null;
  $('badge').textContent = me ? short(me) : isMiniappMode() ? 'Not signed in' : 'Preview (no wallet)';
  refreshButtons();
  showRecent();
});

function load(b) {
  if (!b) return status('This bill link is not valid.', 'error');
  bill = b;
  paid = null;
  waiting = [];
  $('line').replaceChildren();
  showBill();
}
const fromUrl = new URLSearchParams(location.search).get('data');
if (demo) {
  // Invented people on addresses nobody uses. Nothing is read from or sent to the chain.
  const person = (n) => getAddress(`0x${String(n).padStart(40, '0')}`);
  const crc = (cents) => BigInt(cents) * 10n ** 16n;
  me = person(9);
  bill = { to: person(1), id: newBillId(), title: 'Weekend trip', lines: [{ name: 'Ada', amount: crc(2400) }, { name: 'Bruno', amount: crc(1800) }, { name: 'You', amount: crc(1250) }] };
  paid = addPayments(bill, [], [{ from: person(2), line: 0, amount: crc(2400), tx: 'demo' }, { from: person(3), line: 1, amount: crc(900), tx: 'demo' }]);
  $('badge').textContent = 'Demo';
  $('demo-note').classList.remove('hidden');
  for (const id of ['share', 'refresh']) $(id).classList.add('hidden');
  showBill();
} else {
  if (fromUrl) load(decodeBill(fromUrl));
  onAppData((data) => load(decodeBill(data, true)));
}
