import { onWalletChange, sendTransactions, isMiniappMode, onAppData, requestCreateAccount } from '@aboutcircles/miniapp-sdk';
import QRCode from 'qrcode';
import { getAddress } from 'viem';
import { splitShare, formatCrc, newBillId, decodeBill, shareLink, streamedAmount, trustTx, TRUST_DAYS } from './core.js';
import { buildPayment, payments, profileName, waitReceipt } from './chain.js';

const $ = (id) => document.getElementById(id);
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
let me = null;
let bill = null;
let busy = false;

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
  const name = await profileName(bill.to);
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
  $('pay').disabled = !me || busy;
  $('pay').textContent = !me ? 'Open in Circles to pay' : bill ? `Pay ${formatCrc(bill.share)} CRC` : 'Pay';
  $('signup').classList.toggle('hidden', Boolean(me) || !isMiniappMode());
  $('allow').classList.toggle('hidden', !own);
}

async function refresh() {
  if (!bill) return;
  $('progress').textContent = 'Checking the chain…';
  try {
    const { list, truncated } = await payments(bill);
    const full = list.filter((p) => p.full).length;
    $('progress').textContent = `${full} of ${bill.people - 1} shares paid${truncated ? ' (only recent history checked)' : ''}`;
    $('payers').replaceChildren(
      ...list.map((p) => {
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.href = `https://gnosisscan.io/tx/${p.tx}`;
        a.target = '_blank';
        a.rel = 'noreferrer';
        a.textContent = `${short(p.from)} · ${formatCrc(p.amount)} CRC ${p.full ? '✓' : '(partial)'}`;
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
    status('');
    showBill();
  } catch (e) {
    status(e.message, 'error');
  }
});

$('pay').addEventListener('click', async () => {
  if (!me || !bill || busy) return;
  busy = true;
  refreshButtons();
  try {
    status('Finding a trust path…');
    const txs = await buildPayment(me, bill);
    status('Confirm in your wallet…');
    const hashes = await sendTransactions(txs);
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
  me = address ? getAddress(address) : null;
  $('badge').textContent = me ? short(me) : isMiniappMode() ? 'Not signed in' : 'Preview (no wallet)';
  refreshButtons();
});

function load(b) {
  if (!b) return status('This bill link is not valid.', 'error');
  bill = b;
  showBill();
}
const fromUrl = new URLSearchParams(location.search).get('data');
if (fromUrl) load(decodeBill(fromUrl));
onAppData((data) => load(decodeBill(data, true)));
