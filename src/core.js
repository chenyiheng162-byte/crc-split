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
  const t = String(totalText).trim();
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(t)) throw new Error('Total must be a positive number with at most 2 decimals');
  const total = parseUnits(t, 18);
  if (total <= 0n || total > MAX_CRC) throw new Error('Total is out of range');
  const raw = (total + BigInt(n) - 1n) / BigInt(n);
  return ((raw + CENT - 1n) / CENT) * CENT;
}

export const MAX_LINES = 12;
const MAX_NAME = 20;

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
    const name = m[1].replace(/[\s,;:=-]+$/, '');
    if (!name || /(^|\s)\d[\d.,]*$/.test(name)) throw new Error(`"${row.slice(0, 40)}" is ambiguous. Write a name, then one amount without spaces`);
    if (name.length > MAX_NAME) throw new Error(`Name is too long (${MAX_NAME} characters at most): ${name.slice(0, 30)}`);
    if (used.has(name.toLowerCase())) throw new Error(`"${name}" is listed twice`);
    used.add(name.toLowerCase());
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

/** Parses untrusted link data. `decoded` = the host already base64-decoded it. Returns null if invalid. */
export function decodeBill(raw, decoded = false) {
  try {
    if (!raw || String(raw).length > 4000) return null;
    const o = JSON.parse(fromBin(decoded ? String(raw) : atob(String(raw).trim())));
    if (!isAddress(o?.to) || !/^[0-9a-f]{16}$/.test(o.id) || typeof o.t !== 'string') return null;
    if (o.v === 2) {
      if (!Array.isArray(o.l) || o.l.length < 1 || o.l.length > MAX_LINES) return null;
      const lines = o.l.map(([name, a]) => {
        if (typeof name !== 'string' || !name || name.length > MAX_NAME || typeof a !== 'string' || !/^\d{1,30}$/.test(a)) throw new Error('bad line');
        const amount = BigInt(a);
        if (amount <= 0n || amount > MAX_CRC) throw new Error('bad amount');
        return { name, amount };
      });
      return { to: getAddress(o.to), lines, id: o.id, title: o.t.slice(0, 60) };
    }
    if (o.v !== 1 || !/^\d{1,30}$/.test(o.a)) return null;
    const share = BigInt(o.a);
    if (share <= 0n || share > MAX_CRC) return null;
    if (!Number.isInteger(o.n) || o.n < 2 || o.n > 100) return null;
    return { to: getAddress(o.to), share, people: o.n, id: o.id, title: o.t.slice(0, 60) };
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

/** CRC that actually moved from `from` to `to` in this receipt, according to the Hub contract. */
export function streamedAmount(receipt, from, to) {
  if (receipt?.status !== 'success') return 0n;
  let sum = 0n;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== HUB.toLowerCase()) continue;
    let ev;
    try { ev = decodeEventLog({ abi: hubEvents, data: log.data, topics: log.topics }); } catch { continue; }
    const a = ev.args;
    if (a.from.toLowerCase() !== from.toLowerCase() || a.to.toLowerCase() !== to.toLowerCase()) continue;
    for (const v of a.amounts) sum += v;
  }
  return sum;
}

/**
 * Matches annotation rows to real on-chain amounts. The annotation only finds candidate
 * transactions; money is counted from the Hub event, so a fake note cannot mark anyone paid.
 */
export async function collectPayments(bill, rows, getReceipt) {
  const seen = new Set();
  const found = [];
  // The Hub event has no note in it. If one transaction carries several split notes from the same payer,
  // the amount cannot be told apart, and counting it for each would mark two shares paid with one payment.
  const notes = new Map();
  const splitNote = (r) => { const t = annotationText(r.data); return /^split:[0-9a-f]{16}(:\d+)?$/.test(t ?? '') ? t : null; };
  for (const r of rows) {
    const note = splitNote(r);
    if (!note) continue;
    const key = `${r.transactionHash}:${r.from.toLowerCase()}`;
    notes.set(key, (notes.get(key) ?? new Set()).add(note));
  }
  for (const r of rows) {
    const line = noteLine(bill, splitNote(r));
    if (line === undefined) continue;
    if (r.to.toLowerCase() !== bill.to.toLowerCase() || r.from.toLowerCase() === bill.to.toLowerCase()) continue;
    const key = `${r.transactionHash}:${r.from.toLowerCase()}`;
    if (seen.has(key) || notes.get(key).size > 1) continue;
    seen.add(key);
    const amount = streamedAmount(await getReceipt(r.transactionHash), r.from, bill.to);
    if (amount > 0n) found.push({ from: getAddress(r.from), line, amount, tx: r.transactionHash });
  }
  return addPayments(bill, [], found);
}

/**
 * Payments this device sent, which the indexer may not list yet. `sent`: [{ from, line, tx, at }].
 * `found` = mined ones that `list` lacks, with the amount from the Hub event.
 * `waiting` = the ones without a receipt that are younger than an hour.
 */
export async function ownPayments(bill, list, sent, findReceipt, now = Date.now()) {
  const found = [];
  const waiting = [];
  const seen = new Set(list.flatMap((p) => p.txs.map((tx) => `${tx}:${p.from}`.toLowerCase())));
  for (const s of sent) {
    const key = `${s.tx}:${s.from}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const receipt = await findReceipt(s.tx);
    if (!receipt) {
      if (now - s.at < 3600_000) waiting.push(s);
      continue;
    }
    const amount = streamedAmount(receipt, s.from, bill.to);
    if (amount > 0n) found.push({ from: s.from, line: s.line, amount, tx: s.tx });
  }
  return { found, waiting };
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

export function summary(bill, list) {
  if (!bill.lines) return { paid: list.filter((p) => p.full).length, total: bill.people - 1, open: [] };
  const open = bill.lines.map((x, i) => ({ name: x.name, amount: remaining(bill, list, null, i) })).filter((x) => x.amount > 0n);
  return { paid: bill.lines.length - open.length, total: bill.lines.length, open };
}

/** Plain-text reminder the organizer can paste into a group chat. */
export function reminder(bill, list, link) {
  const { open, paid, total } = summary(bill, list);
  const head = `${bill.title || 'Shared bill'}: ${paid} of ${total} paid.`;
  if (paid >= total) return `${head} All settled, thank you!`;
  const who = bill.lines ? `Still open: ${open.map((x) => `${x.name} ${formatCrc(x.amount)} CRC`).join(', ')}.` : `Share: ${formatCrc(bill.share)} CRC each.`;
  return `${head} ${who}\n${link}`;
}
