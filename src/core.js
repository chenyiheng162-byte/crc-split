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

export const formatCrc = (atto) => formatUnits(atto, 18);

export function newBillId(random = (b) => crypto.getRandomValues(b)) {
  return Array.from(random(new Uint8Array(8)), (x) => x.toString(16).padStart(2, '0')).join('');
}

export const reference = (id) => `split:${id}`;

const toB64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const fromBin = (bin) => new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));

export function encodeBill(bill) {
  return toB64(JSON.stringify({ v: 1, to: bill.to, a: bill.share.toString(), n: bill.people, id: bill.id, t: bill.title }));
}

/** Parses untrusted link data. `decoded` = the host already base64-decoded it. Returns null if invalid. */
export function decodeBill(raw, decoded = false) {
  try {
    if (!raw || String(raw).length > 2000) return null;
    const o = JSON.parse(fromBin(decoded ? String(raw) : atob(String(raw).trim())));
    if (o?.v !== 1 || !isAddress(o.to) || !/^\d{1,30}$/.test(o.a) || !/^[0-9a-f]{16}$/.test(o.id)) return null;
    const share = BigInt(o.a);
    if (share <= 0n || share > MAX_CRC) return null;
    if (!Number.isInteger(o.n) || o.n < 2 || o.n > 100 || typeof o.t !== 'string') return null;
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
 * Payments this device sent, which the indexer may not list yet. `sent`: [{ from, tx, at }].
 * Returns rows for mined ones, and in `waiting` the payers whose payment has no receipt and is younger than an hour.
 */
export async function ownRows(bill, sent, findReceipt, now = Date.now()) {
  const rows = [];
  const waiting = [];
  for (const s of sent) {
    if (await findReceipt(s.tx)) rows.push({ own: true, from: s.from, to: bill.to, transactionHash: s.tx });
    else if (now - s.at < 3600_000) waiting.push(s.from);
  }
  return { rows, waiting };
}

/** What `me` still owes on this bill. The organizer owes nothing. */
export function remaining(bill, list, me) {
  if (!me || me === bill.to) return 0n;
  const paid = list.find((p) => p.from === me)?.amount ?? 0n;
  return paid >= bill.share ? 0n : bill.share - paid;
}

/**
 * Matches annotation rows to real on-chain amounts. The annotation only finds candidate
 * transactions; money is counted from the Hub event, so a fake note cannot mark anyone paid.
 * Rows with `own: true` are payments this device sent; they need no note because we know the bill.
 */
export async function collectPayments(bill, rows, getReceipt) {
  const seen = new Set();
  const paid = new Map();
  for (const r of rows) {
    if (!r.own && annotationText(r.data) !== reference(bill.id)) continue;
    if (r.to.toLowerCase() !== bill.to.toLowerCase() || r.from.toLowerCase() === bill.to.toLowerCase()) continue;
    const key = `${r.transactionHash}:${r.from}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const amount = streamedAmount(await getReceipt(r.transactionHash), r.from, bill.to);
    if (amount === 0n) continue;
    const from = getAddress(r.from);
    const prev = paid.get(from) ?? { from, amount: 0n, tx: r.transactionHash };
    prev.amount += amount;
    paid.set(from, prev);
  }
  return [...paid.values()].map((p) => ({ ...p, full: p.amount >= bill.share }));
}
