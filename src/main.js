import { onWalletChange, sendTransactions, isMiniappMode, onAppData, requestCreateAccount } from '@aboutcircles/miniapp-sdk';
import QRCode from 'qrcode';
import { getAddress } from 'viem';
import { splitShare, parseLines, formatCrc, newBillId, encodeBill, decodeBill, shareLink, streamedAmount, trustTx, remaining, addPayments, summary, reminder, TRUST_DAYS } from './core.js';
import { buildPayment, payments, profileName, waitReceipt } from './chain.js';

const $ = (id) => document.getElementById(id);
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
let me = null;
let bill = null;
let busy = false;
let paid = null; // last payments read from the chain; null = not read yet
let reads = 0;
const confirmed = []; // payments confirmed here that the indexer may not list yet
const pending = new Set(); // payments sent from here whose receipt has not been seen

function status(text, kind = 'info') {
  $('status').textContent = text;
  $('status').className = text ? `status ${kind}` : 'status hidden';
}

// Bills live only in their link, so remember the ones made here. Storage may be blocked inside an iframe.
const STORE = 'crc-split:bills';
function recentBills() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) || '[]');
    return Array.isArray(raw) ? raw.map((x) => decodeBill(x)).filter(Boolean) : [];
  } catch {
    return [];
  }
}
function remember(b) {
  try {
    localStorage.setItem(STORE, JSON.stringify([b, ...recentBills().filter((x) => x.id !== b.id)].slice(0, 10).map(encodeBill)));
  } catch { /* the link still works */ }
}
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
  const name = await profileName(bill.to);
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
  $('pay').disabled = !me || busy || !left;
  $('line').disabled = busy;
  $('pay').textContent = !me ? 'Open in Circles to pay'
    : left ? `Pay ${formatCrc(left)} CRC`
    : left === 0n ? 'Paid ✓'
    : paid && bill?.lines ? 'Pick your name first'
    : 'Checking what is paid…';
  $('signup').classList.toggle('hidden', Boolean(me) || !isMiniappMode());
  $('allow').classList.toggle('hidden', !own);
}

async function readPayments() {
  const b = bill;
  const { list, truncated } = await payments(b);
  const extra = confirmed.filter((c) => c.bill === b.id && !list.some((p) => p.txs.includes(c.tx)));
  return { list: extra.length ? addPayments(b, list, extra) : list, truncated };
}

async function refresh() {
  if (!bill) return;
  const turn = ++reads;
  $('progress').textContent = 'Checking the chain…';
  try {
    const { list, truncated } = await readPayments();
    if (turn !== reads) return; // a newer read is running
    paid = list;
    if (bill.lines) fillLines();
    refreshButtons();
    const s = summary(bill, list);
    $('progress').textContent = `${s.paid} of ${s.total} shares paid${truncated ? ' (only recent history checked)' : ''}`;
    $('payers').replaceChildren(
      ...list.map((p) => {
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.href = `https://gnosisscan.io/tx/${p.tx}`;
        a.target = '_blank';
        a.rel = 'noreferrer';
        a.textContent = `${p.line === null ? '' : `${bill.lines[p.line].name} · `}${short(p.from)} · ${formatCrc(p.amount)} CRC ${p.full ? '✓' : '(partial)'}`;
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
  } catch (e) {
    status(e.message, 'error');
  }
});

/** Waits for a sent payment and records what moved. Clears it once the chain has given an answer. */
async function confirm(p) {
  status('Waiting for confirmation…');
  let receipt;
  try {
    receipt = await waitReceipt(p.hash);
  } catch {
    throw new Error('Your payment was sent but is not confirmed yet. Press the button again to check it; it will not be sent twice.');
  }
  pending.delete(p);
  // A smart-account bundle can succeed while our own call inside it reverted, so check the Hub event.
  const moved = streamedAmount(receipt, p.from, p.to);
  if (!moved) throw new Error('No CRC moved on chain.');
  confirmed.push({ bill: p.bill, from: p.from, line: p.line, amount: moved, tx: receipt.transactionHash });
  status(`Payment of ${formatCrc(moved)} CRC confirmed.`, 'success');
}

$('pay').addEventListener('click', async () => {
  if (!me || !bill || busy) return;
  // Everything below uses this snapshot: the host can swap the bill or the wallet while we wait.
  const b = bill, from = me, line = chosenLine();
  const check = () => { if (bill !== b || me !== from) throw new Error('The bill or the account changed, so nothing was sent.'); };
  busy = true;
  refreshButtons();
  try {
    const sent = [...pending].find((p) => p.bill === b.id && p.from === from);
    if (sent) {
      await confirm(sent);
    } else {
      // Read again right before paying, so nobody pays a share that was settled a moment ago.
      status('Checking what is already paid…');
      const { list } = await readPayments();
      check();
      paid = list;
      if (b.lines && line === null) throw new Error('Pick your name first.');
      const amount = remaining(b, list, from, line);
      if (!amount) throw new Error('This share is already paid.');
      status('Finding a trust path…');
      const txs = await buildPayment(from, b, amount, line);
      check();
      status(`Confirm in your wallet: ${formatCrc(amount)} CRC to ${short(b.to)}${b.lines ? ` for ${b.lines[line].name}` : ''}.`);
      const hashes = await sendTransactions(txs);
      const p = { bill: b.id, from, to: b.to, line, hash: hashes.at(-1) };
      pending.add(p);
      await confirm(p);
    }
    await refresh();
  } catch (e) {
    const text = e.shortMessage || e.message || String(e);
    const hint = /path/i.test(text) ? ` No trust path yet: ask the organizer to open this bill and allow your address ${from}.` : '';
    status(`${text} — check the list below before paying again.${hint}`, 'error');
    await refresh();
  } finally {
    busy = false;
    refreshButtons();
  }
});

$('refresh').addEventListener('click', refresh);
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
  busy = true;
  $('allow-button').disabled = true;
  try {
    const tx = trustTx(me, $('friend').value);
    status('Confirm in your wallet…');
    const hashes = await sendTransactions([tx]);
    await waitReceipt(hashes.at(-1));
    status(`Trust sent for ${TRUST_DAYS} days. Once it confirms, your friend can pay.`, 'success');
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
  me = address ? getAddress(address) : null;
  $('badge').textContent = me ? short(me) : isMiniappMode() ? 'Not signed in' : 'Preview (no wallet)';
  refreshButtons();
  showRecent();
});

function load(b) {
  if (!b) return status('This bill link is not valid.', 'error');
  bill = b;
  paid = null;
  $('line').replaceChildren();
  showBill();
}
const fromUrl = new URLSearchParams(location.search).get('data');
if (fromUrl) load(decodeBill(fromUrl));
onAppData((data) => load(decodeBill(data, true)));
