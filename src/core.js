// Pure logic: bill payload, amount split, payment matching. No DOM, no network.
import { getAddress, isAddress, parseUnits, formatUnits, decodeEventLog, parseAbi, hexToString, encodeFunctionData } from 'viem';

export const HUB = '0xc12C1E50ABB450d6205Ea2C3Fa861b3B834d13e8';
const CENT = 10n ** 16n; // 0.01 CRC in atto
const MAX_CRC = 1_000_000n * 10n ** 18n;

export const TRUST_DAYS = 30;
const trustAbi = parseAbi(['function trust(address _trustReceiver, uint96 _expiry)']);

/** Hub.trust call that lets `friend` pay `me` with their own CRC for TRUST_DAYS. Throws on bad input. */
export function trustTx(me, friend, nowSeconds = Math.floor(Date.now() / 1000)) {
  const to = String(friend).trim();
  if (!isAddress(to) || /^0x0{40}$/.test(to)) throw new Error('Paste the full 0x address of your friend');
  if (to.toLowerCase() === String(me).toLowerCase()) throw new Error('That is your own address');
  const expiry = BigInt(nowSeconds + TRUST_DAYS * 86400);
  return { to: HUB, value: '0x0', data: encodeFunctionData({ abi: trustAbi, functionName: 'trust', args: [getAddress(to), expiry] }) };
}

const trustEvent = parseAbi(['event Trust(address indexed truster, address indexed trustee, uint256 expiryTime)']);

/** Expiry that this receipt set for `me` trusting `friend`, from the Hub event, or 0 if the call had no effect. */
export function trustSet(receipt, me, friend) {
  if (receipt?.status !== 'success') return 0n;
  let expiry = 0n;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== HUB.toLowerCase()) continue;
    let ev;
    try { ev = decodeEventLog({ abi: trustEvent, data: log.data, topics: log.topics }); } catch { continue; }
    if (ev.args.truster.toLowerCase() === me.toLowerCase() && ev.args.trustee.toLowerCase() === friend.toLowerCase()) expiry = ev.args.expiryTime;
  }
  return expiry;
}

/** Per-person share of a total, rounded UP to 0.01 CRC so the organizer is never short. */
export function splitShare(totalText, people) {
  const n = Number(people);
  if (!Number.isInteger(n) || n < 2 || n > 100) throw new Error('People must be a whole number from 2 to 100');
  const t = String(totalText).trim().replace(/,(?=\d{1,2}$)/, '.');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(t)) throw new Error('Total must be a positive number with at most 2 decimals');
  const total = parseUnits(t, 18);
  if (total <= 0n || total > MAX_CRC) throw new Error('Total is out of range');
  const raw = (total + BigInt(n) - 1n) / BigInt(n);
  return ((raw + CENT - 1n) / CENT) * CENT;
}

export const MAX_LINES = 12;
const MAX_NAME = 20;

// Control, zero-width and text-direction characters can make two names look the same or reorder the line.
const INVISIBLE = /[\p{Cc}\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/gu;
const cleanText = (s) => s.normalize('NFC').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
const nameKey = (name) => name.normalize('NFKC').replace(/\p{Cf}/gu, '').toLowerCase();

/**
 * Parses "Name amount" lines for a bill where people owe different amounts.
 * Anything ambiguous (for example "Ana 1 500" or "Ana 1,500") is refused rather than guessed.
 */
export function parseLines(text) {
  const rows = String(text).split(/\r?\n/).map((r) => r.trim()).filter(Boolean);
  if (rows.length < 1) throw new Error('Add at least one person, for example: Ana 12.50');
  if (rows.length > MAX_LINES) throw new Error(`At most ${MAX_LINES} people per bill`);
  const used = new Set();
  return rows.map((row) => {
    const m = /^(.+?)\s*[\s:=]\s*(\d{1,7}(?:[.,]\d{1,2})?)$/.exec(row);
    if (!m) throw new Error(`Cannot read "${row.slice(0, 40)}". Write a name, a space, then the amount`);
    const name = cleanText(m[1]).replace(/[\s,;:=-]+$/, '');
    if (!name || /(^|\s)\d[\d.,]*$/.test(name)) throw new Error(`"${row.slice(0, 40)}" is ambiguous. Write a name, then one amount without spaces`);
    if (name.length > MAX_NAME) throw new Error(`Name is too long (${MAX_NAME} characters at most): ${name.slice(0, 30)}`);
    if (used.has(nameKey(name))) throw new Error(`"${name}" is listed twice. Add an initial so people can tell them apart, for example "${name.slice(0, 12)} B"`);
    used.add(nameKey(name));
    const amount = parseUnits(m[2].replace(',', '.'), 18);
    if (amount <= 0n || amount > MAX_CRC) throw new Error(`Amount for ${name} is out of range`);
    return { name, amount };
  });
}

const MICRO = 10n ** 12n; // the SDK cuts transfers to 6 decimals

export const formatCrc = (atto) => formatUnits(atto - (atto % MICRO), 18);

export function newBillId(random = (b) => crypto.getRandomValues(b)) {
  return Array.from(random(new Uint8Array(8)), (x) => x.toString(16).padStart(2, '0')).join('');
}

/** Note attached to a payment. `line` is the index of the person on an uneven bill, or null. */
export const reference = (id, line = null) => (line === null ? `split:${id}` : `split:${id}:${line}`);

/** Line index a note refers to, null for an equal bill, undefined if the note is not for this bill. */
function noteLine(bill, text) {
  if (!bill.lines) return text === reference(bill.id) ? null : undefined;
  const i = bill.lines.findIndex((_, k) => text === reference(bill.id, k));
  return i < 0 ? undefined : i;
}

const toB64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const fromBin = (bin) => new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));

export function encodeBill(bill) {
  if (bill.lines) return toB64(JSON.stringify({ v: 2, to: bill.to, l: bill.lines.map((x) => [x.name, x.amount.toString()]), id: bill.id, t: bill.title }));
  return toB64(JSON.stringify({ v: 1, to: bill.to, a: bill.share.toString(), n: bill.people, id: bill.id, t: bill.title }));
}

/** Made-up accounts of the demo start with 0xde30 and 30 zeros. A real wallet must never be asked to pay one. */
export const isDemoAddress = (address) => /^0xde300{30}/i.test(address);

/** An amount this app can create: whole cents, so it can be paid exactly and never counts as settled at zero. */
function linkAmount(text) {
  if (typeof text !== 'string' || !/^\d{1,30}$/.test(text)) throw new Error('bad amount');
  const amount = BigInt(text);
  if (amount <= 0n || amount > MAX_CRC || amount % CENT) throw new Error('bad amount');
  return amount;
}

/** Parses untrusted link data. `decoded` = the host already base64-decoded it. Returns null if invalid. */
export function decodeBill(raw, decoded = false) {
  try {
    if (!raw || String(raw).length > 4000) return null;
    const o = JSON.parse(fromBin(decoded ? String(raw) : atob(String(raw).trim())));
    if (!isAddress(o?.to) || !/^[0-9a-f]{16}$/.test(o.id) || typeof o.t !== 'string') return null;
    if (o.v === 2) {
      if (!Array.isArray(o.l) || o.l.length < 1 || o.l.length > MAX_LINES) return null;
      const used = new Set();
      const lines = o.l.map(([raw, a]) => {
        if (typeof raw !== 'string' || raw.length > MAX_NAME) throw new Error('bad name');
        const name = cleanText(raw); // links from 0.2 may hold double spaces
        if (!nameKey(name) || used.has(nameKey(name))) throw new Error('bad name');
        used.add(nameKey(name));
        return { name, amount: linkAmount(a) };
      });
      return { to: getAddress(o.to), lines, id: o.id, title: cleanText(o.t).slice(0, 60) };
    }
    if (o.v !== 1 || !Number.isInteger(o.n) || o.n < 2 || o.n > 100) return null;
    return { to: getAddress(o.to), share: linkAmount(o.a), people: o.n, id: o.id, title: cleanText(o.t).slice(0, 60) };
  } catch {
    return null;
  }
}

export function shareLink(appUrl, bill) {
  const inner = `${appUrl}?data=${encodeURIComponent(encodeBill(bill))}`;
  return `https://circles.gnosis.io/playground?url=${encodeURIComponent(inner)}`;
}

/** Text of a CrcV2 transfer annotation (version 1, type 0x0001), or null. */
export function annotationText(hex) {
  const m = /^0x01([0-9a-fA-F]{4})([0-9a-fA-F]{4})([0-9a-fA-F]*)$/.exec(hex || '');
  if (!m || parseInt(m[1], 16) !== 1) return null;
  const len = parseInt(m[2], 16) * 2;
  return m[3].length >= len ? hexToString(`0x${m[3].slice(0, len)}`) : null;
}

const hubEvents = parseAbi(['event StreamCompleted(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] amounts)']);

/** Amount of each stream from `from` to `to` in this receipt, according to the Hub contract. */
function streams(receipt, from, to) {
  if (receipt?.status !== 'success') return [];
  const found = [];
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== HUB.toLowerCase()) continue;
    let ev;
    try { ev = decodeEventLog({ abi: hubEvents, data: log.data, topics: log.topics }); } catch { continue; }
    const a = ev.args;
    if (a.from.toLowerCase() !== from.toLowerCase() || a.to.toLowerCase() !== to.toLowerCase()) continue;
    found.push(a.amounts.reduce((sum, v) => sum + v, 0n));
  }
  return found;
}

/** CRC that actually moved from `from` to `to` in this receipt. */
export const streamedAmount = (receipt, from, to) => streams(receipt, from, to).reduce((sum, v) => sum + v, 0n);

/**
 * Matches annotation rows to real on-chain amounts. The annotation only finds candidate
 * transactions; money is counted from the Hub event, so a fake note cannot mark anyone paid.
 *
 * The event does not say which note belongs to which stream. This app sends one stream with one note,
 * so a transaction with several is not counted (one payment could settle two bills). It goes to `unclear`.
 */
export async function collectPayments(bill, rows, getReceipt, unclear = []) {
  const groups = new Map();
  for (const r of rows) {
    if (r.to.toLowerCase() !== bill.to.toLowerCase() || r.from.toLowerCase() === bill.to.toLowerCase()) continue;
    const key = `${r.transactionHash}:${r.from.toLowerCase()}`;
    const g = groups.get(key) ?? { from: r.from, tx: r.transactionHash, notes: new Set() };
    if (r.data && r.data !== '0x') g.notes.add(r.data);
    groups.set(key, g);
  }
  const wanted = [...groups.values()].filter((g) => [...g.notes].some((n) => noteLine(bill, annotationText(n)) !== undefined));
  const found = [];
  for (let i = 0; i < wanted.length; i += 8) {
    await Promise.all(wanted.slice(i, i + 8).map(async (g, k) => {
      const moved = streams(await getReceipt(g.tx), g.from, bill.to);
      if (!moved.length) return;
      if (moved.length > 1 || g.notes.size > 1) unclear.push({ from: getAddress(g.from), tx: g.tx });
      else if (moved[0] > 0n) found[i + k] = { from: getAddress(g.from), line: noteLine(bill, annotationText([...g.notes][0])), amount: moved[0], tx: g.tx };
    }));
  }
  return addPayments(bill, [], found.filter(Boolean));
}

/**
 * Payments this device sent, which the indexer may not list yet. `sent`: [{ from, line, tx, at }].
 * `found` = mined ones that `list` lacks, with the amount from the Hub event.
 * `waiting` = the ones without a receipt. `lost` = no receipt after an hour and the node does not know them.
 */
export async function ownPayments(bill, list, sent, findReceipt, txKnown, now = Date.now()) {
  const found = [];
  const waiting = [];
  const lost = [];
  const seen = new Set(list.flatMap((p) => p.txs.map((tx) => `${tx}:${p.from}`.toLowerCase())));
  for (const s of sent) {
    const key = `${s.tx}:${s.from}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const receipt = await findReceipt(s.tx);
    if (!receipt) {
      if (now - s.at < 3600_000 || (await txKnown(s.tx)) !== false) waiting.push(s);
      else lost.push(s);
      continue;
    }
    const amount = streamedAmount(receipt, s.from, bill.to);
    if (amount > 0n) found.push({ from: s.from, line: s.line, amount, tx: s.tx });
  }
  return { found, waiting, lost };
}

/** Adds single payments to a list, grouped by payer and line, and marks what is settled. */
export function addPayments(bill, list, extra) {
  const paid = new Map(list.map((p) => [`${p.from}:${p.line}`, { ...p, txs: [...p.txs] }]));
  for (const { from, line, amount, tx } of extra) {
    const id = `${from}:${line}`;
    const p = paid.get(id) ?? { from, line, amount: 0n, tx, txs: [] };
    p.amount += amount;
    p.txs.push(tx);
    paid.set(id, p);
  }
  const all = [...paid.values()];
  return all.map((p) => ({ ...p, full: remaining(bill, all, p.from, p.line) === 0n }));
}

/** What is still owed: by one payer on an equal bill, or by anyone on one line of an uneven bill. */
export function remaining(bill, list, payer, line = null) {
  const mine = bill.lines ? list.filter((p) => p.line === line) : list.filter((p) => p.from.toLowerCase() === String(payer).toLowerCase());
  const due = bill.lines ? bill.lines[line].amount : bill.share;
  const got = mine.reduce((sum, p) => sum + p.amount, 0n);
  const left = due - got;
  if (left < MICRO) return 0n; // too small to be sent at all
  return ((left + CENT - 1n) / CENT) * CENT; // whole cents, so one payment can always close the share
}

/**
 * How much of `left` can be paid now, in whole cents. `reach` = the most Circles can move from the payer to the
 * organizer, or null when that could not be read; then nothing is held back and the wallet step decides.
 */
export function payable(left, reach) {
  if (reach === null || reach >= left) return left;
  return reach - (reach % CENT);
}

/** The biggest share still open: whoever can pay this can pay any of them. */
export const largestOpen = (bill, list) => (bill.lines ? summary(bill, list).open.reduce((m, x) => (x.amount > m ? x.amount : m), 0n) : bill.share);

/** Tells the organizer whether `name` can pay on this bill now. `list` = the payments read so far. */
export function canPayText(bill, name, reach, list = []) {
  const open = bill.lines ? summary(bill, list).open : [{ name: '', amount: bill.share }];
  if (!open.length) return 'Everyone has paid, so nothing is open on this bill.';
  if (payable(MAX_CRC, reach) === 0n) return `${name} cannot pay you yet: Circles finds no way to move their CRC to you, or they have none.`;
  const enough = open.filter((x) => reach >= x.amount);
  if (enough.length === open.length) return bill.lines && open.length > 1 ? `${name} can pay any open share on this bill now.` : `${name} can pay ${bill.lines ? `the share of ${open[0].name}` : 'a full share'} now (${formatCrc(open[0].amount)} CRC).`;
  const most = `Circles can move up to ${formatCrc(payable(MAX_CRC, reach))} CRC from ${name} to you in one payment now.`;
  return enough.length ? `${most} That covers ${enough.map((x) => x.name).join(', ')}, not the other open shares.` : `${most} That is a part of ${bill.lines ? 'any open share' : `the ${formatCrc(bill.share)} CRC share`}.`;
}

export function summary(bill, list) {
  const total = bill.lines ? bill.lines.length : bill.people - 1;
  if (!bill.lines) return { paid: Math.min(list.filter((p) => p.full).length, total), total, open: [] };
  const open = bill.lines.map((x, i) => ({ name: x.name, amount: remaining(bill, list, null, i) })).filter((x) => x.amount > 0n);
  return { paid: total - open.length, total, open };
}

/** Who still has to pay, for the bill page. Empty on an equal bill with open shares: nobody is named there. */
export function openShares(bill, list) {
  const { open, paid, total } = summary(bill, list);
  if (paid >= total) return 'Everyone has paid. This bill is settled.';
  return open.length ? `Still open: ${open.map((x) => `${x.name} ${formatCrc(x.amount)} CRC`).join(', ')}` : '';
}

/** Message a payer can send when Circles finds no path to the organizer. The full address is what the organizer needs. */
export function pathRequest(bill, payer, link, part = null) {
  const why = part ? `could pay only ${formatCrc(part)} CRC of my part of "${bill.title || 'Shared bill'}" now: Circles could not move more in one payment` : `could not pay my part of "${bill.title || 'Shared bill'}" yet: Circles found no way to move my CRC to you`;
  return `I ${why}. If you know me, open the bill, tap "A friend cannot pay? Allow their CRC" and paste my address:\n${payer}\n${link}`;
}

/** Plain-text reminder the organizer can paste into a group chat. */
export function reminder(bill, list, link) {
  const { open, paid, total } = summary(bill, list);
  const head = `${bill.title || 'Shared bill'}: ${paid} of ${total} paid.`;
  if (paid >= total) return `${head} All settled, thank you!`;
  const who = bill.lines ? `Still open: ${open.map((x) => `${x.name} ${formatCrc(x.amount)} CRC`).join(', ')}.` : `Share: ${formatCrc(bill.share)} CRC each.`;
  return `${head} ${who}\n${link}`;
}
