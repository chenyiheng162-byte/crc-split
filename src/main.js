import { onWalletChange, sendTransactions, isMiniappMode, onAppData, requestCreateAccount } from '@aboutcircles/miniapp-sdk';
import QRCode from 'qrcode';
import { getAddress } from 'viem';
import { splitShare, formatCrc, newBillId, decodeBill, encodeBill, shareLink, streamedAmount, trustTx, remaining, TRUST_DAYS } from './core.js';
import { buildPayment, payments, profileName, waitReceipt } from './chain.js';

const $ = (id) => document.getElementById(id);
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
let me = null;
let bill = null;
let busy = false;
let paid = []; // payments found on chain for this bill
let waiting = []; // accounts whose payment from this device has no receipt yet
const demo = new URLSearchParams(location.search).has('demo');

/** localStorage that survives being blocked: values then live for this visit only. */
const memory = new Map();
const store = {
  get(key) {
    try { return memory.get(key) ?? JSON.parse(localStorage.getItem(`crc-split:${key}`)) ?? []; } catch { return memory.get(key) ?? []; }
  },
  set(key, value) {
    memory.set(key, value);
    try { localStorage.setItem(`crc-split:${key}`, JSON.stringify(value)); } catch { /* kept in memory */ }
  },
};
const sentFor = (b) => store.get(`sent:${b.id}`);

/** Bills created on this device, so the organizer can come back to them. */
function showMine() {
  const mine = store.get('bills').map((raw) => [raw, decodeBill(raw)]).filter(([, b]) => b);
  $('mine').classList.toggle('hidden', !mine.length);
  $('mine-list').replaceChildren(...mine.map(([raw, b]) => {
    const li = document.createElement('li');
    li.append(Object.assign(document.createElement('a'), { href: `?data=${encodeURIComponent(raw)}`, textContent: `${b.title || 'Shared bill'} · ${formatCrc(b.share)} CRC each` }));
    return li;
  }));
}

function status(text, kind = 'info') {
  $('status').textContent = text;
  $('status').className = text ? `status ${kind}` : 'status hidden';
}

async function showBill() {
  $('create').classList.add('hidden');
  $('bill').classList.remove('hidden');
  $('bill-title').textContent = bill.title || 'Shared bill';
  $('bill-share').textContent = `${formatCrc(bill.share)} CRC each · ${bill.people - 1} to pay`;
  $('bill-to').textContent = bill.to;
  const name = demo ? 'Olga (invented)' : await profileName(bill.to);
  if (name) $('bill-to').textContent = `${name} (${bill.to})`;
  const link = shareLink(location.origin + location.pathname, bill);
  $('link').value = link;
  $('qr').src = await QRCode.toDataURL(link, { width: 240, margin: 1 });
  refreshButtons();
  refresh();
}

function refreshButtons() {
  const own = me && bill && me === bill.to;
  $('pay').classList.toggle('hidden', !bill || own);
  const due = bill && me ? remaining(bill, paid, me) : 0n;
  const settled = Boolean(bill && me && !own && due === 0n);
  const confirming = waiting.includes(me);
  $('pay').disabled = !me || busy || settled || confirming;
  $('pay').textContent = !me ? 'Open in Circles to pay' : settled ? 'You paid your share ✓' : confirming ? 'Your payment is confirming…' : bill ? `Pay ${bill.share === due ? '' : 'the remaining '}${formatCrc(due)} CRC` : 'Pay';
  $('signup').classList.toggle('hidden', Boolean(me) || !isMiniappMode());
  $('allow').classList.toggle('hidden', !own);
}

async function refresh() {
  if (!bill) return;
  if (!demo) $('progress').textContent = 'Checking the chain…';
  try {
    const read = demo ? { list: paid } : await payments(bill, sentFor(bill));
    const { list, truncated } = read;
    paid = list;
    waiting = read.waiting ?? [];
    refreshButtons();
    const full = list.filter((p) => p.full).length;
    $('progress').textContent = `${full} of ${bill.people - 1} shares paid${truncated ? ' (only recent history checked)' : ''}`;
    $('payers').replaceChildren(
      ...list.map((p) => {
        const li = document.createElement('li');
        const label = (who) => `${who} · ${formatCrc(p.amount)} CRC ${p.full ? '✓' : '(partial)'}`;
        const a = document.createElement(p.tx ? 'a' : 'span');
        if (p.tx) Object.assign(a, { href: `https://gnosisscan.io/tx/${p.tx}`, target: '_blank', rel: 'noreferrer' });
        a.textContent = label(p.name ?? short(p.from));
        if (!demo) profileName(p.from).then((name) => { if (name) a.textContent = label(`${name} (${short(p.from)})`); });
        li.append(a);
        return li;
      }),
    );
  } catch (e) {
    $('progress').textContent = 'Could not read the chain. Try Refresh.';
    console.error(e);
  }
}

$('create-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  try {
    if (!me) throw new Error('Open this app inside Circles so it knows where the money should go.');
    const people = Number($('people').value);
    bill = { to: me, share: splitShare($('total').value, people), people, id: newBillId(), title: $('title').value.trim().slice(0, 60) };
    store.set('bills', [encodeBill(bill), ...store.get('bills')].slice(0, 30));
    status('');
    $('share').open = true;
    showBill();
  } catch (e) {
    status(e.message, 'error');
  }
});

$('pay').addEventListener('click', async () => {
  if (!me || !bill || busy) return;
  if (demo) {
    paid = [...paid, { from: me, amount: bill.share, full: true, name: 'You' }];
    status('Demo payment done. In Circles, your wallet asks you to confirm the amount and the recipient first.', 'success');
    return refresh();
  }
  busy = true;
  refreshButtons();
  try {
    // Read the chain again first, so nobody pays the same share twice from an old page.
    const now = await payments(bill, sentFor(bill));
    paid = now.list;
    waiting = now.waiting;
    if (waiting.includes(me)) { status('Your last payment is still confirming. Nothing new was sent.'); return; }
    const due = remaining(bill, paid, me);
    if (due === 0n) { status('You already paid your share.', 'success'); return; }
    status('Finding a trust path…');
    const txs = await buildPayment(me, { ...bill, share: due });
    status(`Confirm in your wallet: ${formatCrc(due)} CRC to ${$('bill-to').textContent}.`);
    const hashes = await sendTransactions(txs);
    store.set(`sent:${bill.id}`, [...sentFor(bill), { from: me, tx: hashes.at(-1), at: Date.now() }]);
    status('Waiting for confirmation…');
    const receipt = await waitReceipt(hashes.at(-1));
    // A smart-account bundle can succeed while our own call inside it reverted, so check the Hub event.
    if (!streamedAmount(receipt, me, bill.to)) throw new Error('No CRC moved on chain.');
    status('Payment confirmed.', 'success');
    await refresh();
  } catch (e) {
    const text = e.shortMessage || e.message || String(e);
    const hint = /path/i.test(text) ? ` No trust path yet: ask the organizer to open this bill and allow your address ${me}.` : '';
    status(`${text} — check the list below before paying again.${hint}`, 'error');
    await refresh();
  } finally {
    busy = false;
    refreshButtons();
  }
});

$('refresh').addEventListener('click', refresh);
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
  if (demo) return;
  me = address ? getAddress(address) : null;
  $('badge').textContent = me ? short(me) : isMiniappMode() ? 'Not signed in' : 'Preview (no wallet)';
  refreshButtons();
});

function load(b) {
  paid = [];
  waiting = [];
  if (!b) return status('This bill link is not valid.', 'error');
  bill = b;
  showBill();
}
const fromUrl = new URLSearchParams(location.search).get('data');
if (demo) {
  const person = (n) => getAddress(`0x${String(n).padStart(40, '0')}`);
  me = person(9);
  bill = { to: person(1), share: 30n * 10n ** 18n, people: 4, id: newBillId(), title: 'Friday pizza' };
  paid = [{ from: person(2), amount: bill.share, full: true, name: 'Ada (invented)' }, { from: person(3), amount: bill.share / 2n, full: false, name: 'Bruno (invented)' }];
  $('badge').textContent = 'Demo';
  $('demo-note').classList.remove('hidden');
  for (const id of ['share', 'refresh']) $(id).classList.add('hidden');
  showBill();
} else {
  if (fromUrl) load(decodeBill(fromUrl));
  else showMine();
  onAppData((data) => load(decodeBill(data, true)));
}
