import * as sdk from '@aboutcircles/miniapp-sdk';
import QRCode from 'qrcode';
import { getAddress, isAddress } from 'viem';
import { splitShare, parseLines, formatCrc, newBillId, encodeBill, decodeBill, shareLink, streamedAmount, trustTx, trustSet, remaining, summary, reminder, openShares, pathRequest, payable, canPayText, largestOpen, isDemoAddress, TRUST_DAYS } from './core.js';
import * as chain from './chain.js';
import { demoWallet, guideStep, friends, ORGANIZER, SAMPLE } from './demo.js';

const $ = (id) => document.getElementById(id);
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const query = new URLSearchParams(location.search);
const appUrl = location.origin + location.pathname;
const DEMO = query.has('demo');
// In the demo the real wallet and the real chain are never reachable from this object.
const io = DEMO ? demoWallet(askPretendWallet) : { ...sdk, ...chain, movedAmount: streamedAmount };

let me = null;
let bill = null;
let busy = false;
let paid = null; // last payments read from the chain; null = not read yet
let failed = false; // the last read of the chain did not work
let reads = 0;
let noPath = null; // the bill and payer for which no trust path was found
let reach = null; // { bill, from, want, most }: how much of `want` one payment can move from this payer to the organizer
let waiting = []; // payments sent from this device that have no receipt yet

/** Lists in localStorage. It may be blocked inside an iframe; values then live for this visit only, as in the demo. */
const memory = new Map();
const store = {
  get(key) {
    if (DEMO || memory.has(key)) return memory.get(key) ?? [];
    try {
      const v = JSON.parse(localStorage.getItem(`crc-split:${key}`));
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  },
  set(key, value) {
    if (DEMO) return memory.set(key, value);
    try {
      localStorage.setItem(`crc-split:${key}`, JSON.stringify(value));
      memory.delete(key);
    } catch {
      memory.set(key, value);
    }
  },
};

// Payments sent from this device, kept so that a reload cannot lead to paying twice.
const sentFor = (b) => store.get(`sent:${b.id}`).filter((s) => isAddress(s?.from ?? '') && /^0x[0-9a-f]+$/i.test(s.tx) && (b.lines ? Boolean(b.lines[s.line]) : s.line === null));
const saveSent = (b, list) => store.set(`sent:${b.id}`, list);
const myWaiting = () => waiting.find((s) => s.from === me);
const SIGN_IN = 'Sign in to Circles first, so the app knows where the CRC should go. Use the sign-in button above this app.';
const LOST = 'The network does not know a payment you sent from here over an hour ago. Check your wallet history. If nothing left your account, you can pay again.';

function status(text, kind = 'info') {
  $('status').textContent = text;
  $('status').className = text ? `status ${kind}` : 'status hidden';
}

// Bills live only in their link, so remember the ones made here.
const recentBills = () => store.get('bills').map((x) => decodeBill(x)).filter(Boolean);
const remember = (b) => store.set('bills', [b, ...recentBills().filter((x) => x.id !== b.id)].slice(0, 10).map(encodeBill));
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

/** How much of the open amount can move for the bill and payer on screen, or null while unknown. */
const reachNow = () => (reach && reach.bill === bill && reach.from === me && reach.want === due() ? reach.most : null);

/** Asks the pathfinder before the payer presses Pay. If it cannot be read, paying works as it would without it. */
async function readReach() {
  const b = bill, from = me, want = due();
  if (!want || from === b.to) return;
  const most = await io.reach(from, b.to, want).catch(() => null);
  if (bill !== b || me !== from || due() !== want) return;
  reach = { bill: b, from, want, most };
  refreshButtons();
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
  const b = bill;
  $('create').classList.add('hidden');
  $('bill').classList.remove('hidden');
  $('bill-title').textContent = b.title || 'Shared bill';
  $('bill-share').textContent = b.lines
    ? `${formatCrc(b.lines.reduce((s, x) => s + x.amount, 0n))} CRC · ${b.lines.length} to pay`
    : `${formatCrc(b.share)} CRC each · ${b.people - 1} to pay`;
  if (b.lines) fillLines();
  $('bill-name').classList.add('hidden');
  $('bill-to').textContent = b.to;
  const link = DEMO ? `${appUrl}?demo=1&data=${encodeURIComponent(encodeBill(b))}` : shareLink(appUrl, b);
  $('link').value = link;
  $('open').href = link;
  $('remind-text').classList.add('hidden');
  refreshButtons();
  refresh();
  const name = await io.profileName(b.to);
  if (bill !== b) return;
  $('bill-name').textContent = name || '';
  $('bill-name').classList.toggle('hidden', !name);
  try {
    const qr = await QRCode.toDataURL(link, { width: 240, margin: 1 });
    if (bill !== b) return;
    $('qr').src = qr;
    $('qr').classList.remove('hidden');
  } catch {
    if (bill === b) $('qr').classList.add('hidden'); // link too long for a QR code
  }
}

function refreshButtons() {
  const own = Boolean(me && bill && me === bill.to);
  const outside = !me && !io.isMiniappMode(); // a plain browser tab has no wallet: offer the way in
  $('pay').classList.toggle('hidden', !bill || own || outside);
  $('open').classList.toggle('hidden', !bill || !outside);
  $('who').classList.toggle('hidden', !bill?.lines || own || !me);
  $('share').classList.toggle('hidden', !own);
  for (const id of ['allow', 'check']) $(id).classList.toggle('hidden', !own || DEMO);
  for (const id of ['signup', 'signin-hint']) $(id).classList.toggle('hidden', Boolean(me) || outside);
  // Payers arrive straight from a link and never see the start page, so they get its warning here.
  $('untested').classList.toggle('hidden', !bill || own || DEMO || due() === 0n);
  $('try').classList.toggle('hidden', Boolean(me));
  $('enter').classList.toggle('hidden', !outside);
  $('create-form').classList.toggle('hidden', outside);
  $('how').classList.toggle('hidden', !outside);
  $('create-signin').classList.toggle('hidden', Boolean(me) || outside);
  $('home').disabled = busy;
  const left = due();
  const now = left ? payable(left, reachNow()) : left;
  const partial = Boolean(left && now < left);
  const stuck = Boolean(partial || (noPath && noPath.bill === bill && noPath.from === me && left !== 0n));
  $('ask').classList.toggle('hidden', !stuck);
  if (!stuck) $('ask-text').classList.add('hidden');
  $('line').disabled = busy;
  const unsure = me && bill && myWaiting();
  $('reach').classList.toggle('hidden', !partial || Boolean(unsure));
  $('reach').textContent = !partial ? ''
    : now ? `Circles can move ${formatCrc(now)} of your ${formatCrc(left)} CRC to the organizer in one payment now. Pay that part, and the page then checks the rest. If the rest gets stuck, get more CRC or ask the organizer to allow yours.`
    : 'Circles finds no way to move your CRC to the organizer yet, or your account has none. The button below copies a message with your address, so they can allow your CRC. Then press Refresh.';
  $('pay').disabled = !me || busy || (!now && !unsure);
  $('pay').textContent = !me ? 'Sign in to Circles to pay'
    : unsure ? 'Check my last payment'
    : partial ? (now ? `Pay ${formatCrc(now)} of ${formatCrc(left)} CRC` : 'Cannot pay yet')
    : left ? `Pay ${formatCrc(left)} CRC`
    : left === 0n ? 'Paid ✓'
    : paid && bill?.lines ? 'Pick your name first'
    : failed ? 'Press Refresh before you pay'
    : 'Checking what is paid…';
  guide();
}

async function readPayments() {
  const b = bill;
  const read = await io.payments(b, me, sentFor(b));
  if (read.lost.length) saveSent(b, sentFor(b).filter((s) => !read.lost.some((x) => x.tx === s.tx)));
  return read;
}

function row(text, tx) {
  const li = document.createElement('li');
  if (DEMO) {
    li.textContent = text;
    return li;
  }
  const a = document.createElement('a');
  a.href = `https://gnosisscan.io/tx/${tx}`;
  a.target = '_blank';
  a.rel = 'noreferrer';
  a.textContent = text;
  li.append(a);
  return li;
}

async function refresh({ quiet = false } = {}) {
  if (!bill) return;
  const turn = ++reads;
  if (!quiet) $('progress').textContent = 'Checking the chain…';
  try {
    const { list, truncated, unclear, waiting: open, lost } = await readPayments();
    if (lost.some((s) => s.from === me)) status(LOST, 'error');
    if (turn !== reads) return; // a newer read is running
    paid = list;
    waiting = open;
    failed = false;
    if (bill.lines) fillLines();
    refreshButtons();
    readReach();
    const shown = bill;
    const s = summary(bill, list);
    $('progress').textContent = `${s.paid} of ${s.total} shares paid${truncated ? ' (only recent history checked)' : ''}`;
    $('open-shares').textContent = openShares(shown, list);
    $('open-shares').classList.toggle('hidden', !$('open-shares').textContent);
    $('payers').replaceChildren(
      ...list.map((p) => {
        const label = (who) => `${p.line === null ? '' : `${shown.lines[p.line].name} · `}${who} · ${formatCrc(p.amount)} CRC ${p.full ? '✓' : '(partial)'}`;
        // An equal bill has no names, so the demo adds the ones its guide uses.
        const friend = DEMO && p.line === null && friends(shown).find((f) => f.address === p.from);
        const li = row(label(friend ? `${friend.name} (${short(p.from)})` : short(p.from)), p.tx);
        if (!DEMO) io.profileName(p.from).then((name) => { if (name) li.firstChild.textContent = label(`${name} (${short(p.from)})`); });
        return li;
      }),
      ...unclear.map((p) => row(`Not counted: ${short(p.from)} sent several payments in one transaction. Check it by hand.`, p.tx)),
    );
  } catch (e) {
    if (turn !== reads) return;
    failed = true;
    refreshButtons();
    $('progress').textContent = 'Could not read the chain. Try Refresh.';
    console.error(e);
  }
}

/** Reads the form. Throws with a message for the user when something is missing. */
function readForm() {
  if ($('mode').value === 'lines') return { lines: parseLines($('lines').value) };
  const people = Number($('people').value);
  return { share: splitShare($('total').value, people), people };
}

function preview() {
  let text = '';
  try {
    const f = readForm();
    if (f.lines) text = `${f.lines.length} to pay, ${formatCrc(f.lines.reduce((s, x) => s + x.amount, 0n))} CRC in total.`;
    else {
      const typed = Math.round(Number($('total').value.trim().replace(',', '.')) * 100);
      const rounded = f.share * BigInt(f.people) !== BigInt(typed) * 10n ** 16n;
      text = `${f.people - 1} to pay, ${formatCrc(f.share)} CRC each${rounded ? ', rounded up to 0.01' : ''}.`;
    }
  } catch { /* the form is not finished yet; errors are shown on submit */ }
  $('preview').textContent = text;
}

$('create-form').addEventListener('input', preview);
$('create-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  try {
    if (!me) throw new Error(io.isMiniappMode() ? SIGN_IN : 'Open this app inside Circles so it knows where the money should go.');
    const made = { to: me, id: newBillId(), title: $('title').value.trim().slice(0, 60), ...readForm() };
    remember(made);
    load(made);
  } catch (e) {
    status(e.message, 'error');
  }
});

/** Waits for a payment this device sent and reports what moved. */
async function confirm(b, p) {
  status('Waiting for confirmation…');
  let receipt;
  try {
    receipt = await io.waitReceipt(p.tx);
  } catch {
    throw new Error('Your payment was sent but is not confirmed yet. Press "Check my last payment" in a moment. It will not be sent twice.');
  }
  // The wallet may have replaced the transaction (for example sped it up), so keep the hash that was mined.
  if (receipt.transactionHash !== p.tx) saveSent(b, sentFor(b).map((s) => (s.tx === p.tx ? { ...s, tx: receipt.transactionHash } : s)));
  // A smart-account bundle can succeed while our own call inside it reverted, so check the Hub event.
  const moved = io.movedAmount(receipt, p.from, b.to);
  if (!moved) throw new Error('No CRC moved on chain, so this payment did not go through.');
  status(`Payment of ${formatCrc(moved)} CRC confirmed.`, 'success');
}

$('pay').addEventListener('click', async () => {
  if (!me || !bill || busy) return;
  // Everything below uses this snapshot: the host can swap the bill or the wallet while we wait.
  const b = bill, from = me, line = chosenLine(), shown = due(), last = myWaiting();
  const offer = shown ? payable(shown, reachNow()) : shown; // the amount on the button
  const check = () => { if (bill !== b || me !== from) throw new Error('The bill or the account changed, so nothing was sent.'); };
  busy = true;
  noPath = null;
  refreshButtons();
  try {
    // Read again right before paying, so nobody pays a share that was settled a moment ago.
    status('Checking what is already paid…');
    const { list, waiting: open, lost } = await readPayments();
    check();
    paid = list;
    waiting = open;
    if (lost.some((s) => s.from === from)) throw new Error(LOST);
    if (myWaiting()) {
      await confirm(b, myWaiting());
    } else if (last) {
      // The button said "Check my last payment", so it must never send a new one.
      if (!list.some((p) => p.txs.some((tx) => tx.toLowerCase() === last.tx.toLowerCase()))) throw new Error('No CRC moved on chain, so your last payment did not go through. You can pay again.');
      status('Your last payment is confirmed. See the list.', 'success');
    } else {
      if (b.lines && line === null) throw new Error('Pick your name first.');
      const amount = remaining(b, list, from, line);
      if (!amount) throw new Error('This share is already paid. Nothing was sent.');
      if (amount !== shown) throw new Error(`The open amount is now ${formatCrc(amount)} CRC. Nothing was sent. Check it and press Pay again.`);
      status('Finding a trust path…');
      const most = payable(offer, await io.reach(from, b.to, offer).catch(() => null));
      check();
      if (most < offer) throw new Error(most ? `Circles can move ${formatCrc(most)} CRC to the organizer now, less than the button said. Nothing was sent. Check it and press Pay again.` : 'No valid transfer path found');
      const txs = await io.buildPayment(from, b, offer, line);
      check();
      status(`Confirm in your wallet: ${formatCrc(offer)} CRC to ${short(b.to)}${b.lines ? ` for ${b.lines[line].name}` : ''}.`);
      const tx = (await io.sendTransactions(txs))?.at(-1);
      if (!tx) throw new Error('The wallet did not return a transaction id. Wait a minute, press Refresh and check the list before you pay again.');
      const p = { from, line, tx, at: Date.now() };
      saveSent(b, [...sentFor(b), p]);
      await confirm(b, p);
    }
  } catch (e) {
    const blocked = /transfer path|insufficient balance for transfer/i.test(e.message);
    if (blocked) {
      noPath = { bill: b, from };
      refreshButtons(); // show the message button together with the error
    }
    const text = blocked
      ? `No trust path to the organizer yet, or not enough CRC, so nothing was sent. Ask the organizer to open this bill and allow your address ${from}. The button above copies a message for them.`
      : (e.shortMessage || e.message || String(e)).replace(/([^.!?…])$/, '$1.');
    status(text, 'error');
  } finally {
    await refresh();
    busy = false;
    refreshButtons();
  }
});

$('refresh').addEventListener('click', () => refresh());
// The organizer keeps the bill open at the table, so new payments show up without pressing Refresh.
setInterval(() => { if (bill && me === bill.to && !busy && !DEMO && !document.hidden) refresh({ quiet: true }); }, 30_000);
$('line').addEventListener('change', () => { refreshButtons(); readReach(); });
$('mode').addEventListener('change', () => {
  const lines = $('mode').value === 'lines';
  $('equal-fields').classList.toggle('hidden', lines);
  $('lines-fields').classList.toggle('hidden', !lines);
  preview();
});
$('home').addEventListener('click', goHome);
/** Copies a text, or shows it selected in `box` when the host blocks the clipboard. */
async function copyText(text, box, done) {
  try {
    await navigator.clipboard.writeText(text);
    status(done, 'success');
  } catch {
    box.value = text;
    box.classList.remove('hidden');
    box.select();
    status('Copying is blocked here. The text is selected on this page, copy it by hand.');
  }
}
$('remind').addEventListener('click', () => {
  if (!paid) return status('Still reading the chain. Try again in a moment.');
  return copyText(reminder(bill, paid, $('link').value), $('remind-text'), 'Reminder copied. Paste it into the group chat.');
});
$('ask').addEventListener('click', () => copyText(pathRequest(bill, me, $('link').value, payable(due() ?? 0n, reachNow() ?? 0n) || null), $('ask-text'), 'Message copied. Send it to the organizer.'));
$('signup').addEventListener('click', async () => {
  try {
    await io.requestCreateAccount();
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
    const until = await io.trustExpiry(from, friend);
    if (until > BigInt(Math.floor(Date.now() / 1000) + (TRUST_DAYS - 1) * 86400)) {
      return status('You already trust this address, so nothing was sent. If the payment still fails, your friend may not have enough CRC.');
    }
    if (me !== from) throw new Error('The account changed, so nothing was sent.');
    status(`Confirm in your wallet: trust ${short(friend)} for ${TRUST_DAYS} days.`);
    const hashes = await io.sendTransactions([tx]);
    if (!hashes?.length) throw new Error('The wallet gave no transaction id, so this page cannot confirm the trust.');
    status('Waiting for confirmation…');
    if (!trustSet(await io.waitReceipt(hashes.at(-1)), from, friend)) throw new Error('The trust was not set on chain.');
    status(`Trust confirmed for ${TRUST_DAYS} days. Ask your friend to try the payment again.`, 'success');
  } catch (e) {
    status(e.shortMessage || e.message || String(e), 'error');
  } finally {
    busy = false;
    $('allow-button').disabled = false;
    refreshButtons();
  }
});
// Organizer: ask the trust graph whether someone can pay, before the link goes out. Reads only.
let search = 0;
$('check-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (!me || !bill) return;
  const turn = ++search, b = bill, to = me, text = $('check-name').value.trim();
  const note = (t) => { $('check-note').textContent = t; };
  const current = () => turn === search && bill === b && me === to;
  $('check-list').replaceChildren();
  if (text.length < 2) return note('Type a Circles name or paste an address.');
  note('Looking them up…');
  try {
    const found = isAddress(text) ? [{ address: getAddress(text), name: (await io.profileName(text)) || short(text) }] : await io.findPeople(text);
    if (!current()) return;
    const people = found.filter((p) => p.address !== to);
    if (!people.length) return note(found.length ? 'That is your own account.' : 'No Circles account found with that name. Ask your friend for their address.');
    note(people.length > 1 ? 'Names are not unique. Compare the address with your friend.' : '');
    for (const p of people) {
      const li = document.createElement('li'), answer = document.createElement('p'), address = document.createElement('p');
      answer.textContent = `${p.name}: checking…`;
      address.textContent = p.address;
      address.className = 'mono muted';
      li.append(answer, address);
      $('check-list').append(li);
      const most = await io.reach(p.address, to, largestOpen(b, paid ?? [])).catch(() => null);
      if (!current()) return;
      answer.textContent = most === null ? `${p.name}: could not be checked. Try again in a moment.` : canPayText(b, p.name, most, paid ?? []);
      if (most === null || most >= largestOpen(b, paid ?? [])) continue;
      const use = document.createElement('button');
      use.type = 'button';
      use.className = 'link';
      use.textContent = 'Allow their CRC…';
      // Only fills in the address: the trust form keeps its own warning and button.
      use.addEventListener('click', () => { $('friend').value = p.address; $('allow').open = true; $('friend').focus(); });
      li.append(use);
    }
  } catch (e) {
    if (current()) note('Could not reach Circles. Try again in a moment.');
    console.error(e);
  }
});
$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('link').value);
    status('Link copied. Send it to your friends.', 'success');
  } catch {
    $('link').closest('details').open = true;
    $('link').select();
    status('Copying is blocked here. The link is selected below, copy it by hand.');
  }
});

// Demo only: the guide bar and the pretend wallet.
let nextStep = null;
function guide() {
  if (!DEMO || busy || (bill && !paid)) return;
  nextStep = guideStep(bill, me, paid);
  $('demo-text').textContent = `Step ${nextStep.n} of 6. ${nextStep.text}`;
  $('demo-next').textContent = nextStep.action || '';
  $('demo-next').classList.toggle('hidden', !nextStep.action);
}
$('demo-next').addEventListener('click', () => {
  if (busy || !nextStep?.action) return;
  if (nextStep.restart) {
    io.become(ORGANIZER.address);
    return goHome();
  }
  const { address, line } = nextStep.go;
  if (bill) io.seedPartial(bill);
  $('line').value = line == null ? '' : String(line);
  status('');
  io.become(address);
  refresh();
});
function askPretendWallet({ amount, to }) {
  $('wallet-amount').textContent = `${formatCrc(amount)} CRC`;
  $('wallet-to').textContent = `${ORGANIZER.name} · ${to}`;
  const box = $('wallet');
  box.returnValue = '';
  box.showModal();
  return new Promise((done) => box.addEventListener('close', () => done(box.returnValue === 'yes'), { once: true }));
}
if (DEMO) {
  document.title = 'Demo · CRC Split';
  $('demo').classList.remove('hidden');
  $('links').classList.add('hidden'); // no link to a video of the demo inside the demo
  $('title').value = SAMPLE.title;
  $('lines').value = SAMPLE.lines;
  $('total').value = SAMPLE.total;
  $('people').value = SAMPLE.people;
  $('mode').value = 'lines';
  $('equal-fields').classList.add('hidden');
  $('lines-fields').classList.remove('hidden');
}
$('enter').href = `https://circles.gnosis.io/playground?url=${encodeURIComponent(appUrl)}`;
preview();

io.onWalletChange((address) => {
  me = address ? getAddress(address) : null;
  const persona = DEMO && [ORGANIZER, ...(bill ? friends(bill) : [])].find((p) => p.address === me);
  $('badge').textContent = persona ? `You are ${persona.name}` : me ? short(me) : io.isMiniappMode() ? 'Not signed in' : 'No wallet here';
  if (me && $('status').textContent === SIGN_IN) status('');
  noteOwn();
  refreshButtons();
  showRecent();
  // Friends often open the link first and sign in after: read their payments and their trust path now.
  if (bill && me && !busy && !DEMO) refresh({ quiet: true });
});

/** Lists a bill of your own that you opened from its link, for example on a second device. */
function noteOwn() {
  if (bill && me === bill.to && !recentBills().some((x) => x.id === bill.id)) remember(bill);
}

function goHome() {
  if (busy) return;
  bill = null;
  paid = null;
  waiting = [];
  reads++;
  status('');
  $('bill').classList.add('hidden');
  $('create').classList.remove('hidden');
  if (query.has('data')) history.replaceState(null, '', DEMO ? '?demo=1' : location.pathname);
  refreshButtons();
  showRecent();
}

function load(b) {
  if (!b) return status('This bill link is not valid.', 'error');
  if (isDemoAddress(b.to) !== DEMO) {
    return status(DEMO ? 'This is a real bill. Open it without the demo.' : 'This bill was made in the demo, so it cannot be paid.', 'error');
  }
  bill = b;
  paid = null;
  waiting = [];
  failed = false;
  status('');
  $('line').replaceChildren();
  $('payers').replaceChildren();
  $('open-shares').classList.add('hidden');
  search++;
  $('check-name').value = '';
  $('check-note').textContent = '';
  $('check-list').replaceChildren();
  noteOwn();
  showBill();
}
const fromUrl = query.get('data');
if (fromUrl) load(decodeBill(fromUrl));
io.onAppData((data) => load(decodeBill(data, true)));
