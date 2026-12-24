import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeAbiParameters, encodeEventTopics, parseAbi, decodeFunctionData } from 'viem';
import { encodeCrcV2TransferData } from '@aboutcircles/sdk-utils';
import { HUB, splitShare, newBillId, encodeBill, decodeBill, shareLink, annotationText, streamedAmount, collectPayments, reference, trustTx, remaining, ownRows } from '../src/core.js';

const A = '0x000000000000000000000000000000000000dEaD';
const B = '0x1111111111111111111111111111111111111111';
const C = '0x2222222222222222222222222222222222222222';
const E18 = 10n ** 18n;
const bill = { to: A, share: 30n * E18, people: 4, id: '0123456789abcdef', title: '晚饭 pizza' };
const abi = parseAbi(['event StreamCompleted(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] amounts)']);
const receipt = (from, to, amounts, { status = 'success', address = HUB } = {}) => ({
  status,
  logs: [{ address, topics: encodeEventTopics({ abi, eventName: 'StreamCompleted', args: { operator: from, from, to } }),
    data: encodeAbiParameters([{ type: 'uint256[]' }, { type: 'uint256[]' }], [amounts.map(() => 1n), amounts]) }],
});
const row = (from, tx, ref = reference(bill.id), to = A) => ({ from, to, transactionHash: tx, data: encodeCrcV2TransferData([ref], 1) });

test('share rounds up to a cent and never leaves the organizer short', () => {
  assert.equal(splitShare('120', 4), 30n * E18);
  assert.equal(splitShare('10', 3), 334n * 10n ** 16n);
  for (const [t, n] of [['1', 7], ['99.99', 13], ['0.01', 100]]) assert.ok(splitShare(t, n) * BigInt(n) >= BigInt(Math.round(Number(t) * 100)) * 10n ** 16n);
});
test('share rejects bad input', () => {
  for (const [t, n] of [['0', 2], ['-1', 2], ['1e3', 2], ['1.234', 2], ['', 2], ['5', 1], ['5', 101], ['5', 2.5]]) assert.throws(() => splitShare(t, n), `${t}/${n}`);
});
test('bill id is 16 hex chars', () => assert.match(newBillId(), /^[0-9a-f]{16}$/));
test('bill payload round-trips both delivery paths', () => {
  const b64 = encodeBill(bill);
  assert.deepEqual(decodeBill(b64), bill);
  assert.deepEqual(decodeBill(atob(b64), true), bill);
  const link = shareLink('https://x.example/', bill);
  const inner = new URL(link).searchParams.get('url');
  assert.deepEqual(decodeBill(new URL(inner).searchParams.get('data')), bill);
});
test('tampered or junk payloads are rejected', () => {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
  const good = { v: 1, to: A, a: '1', n: 2, id: bill.id, t: '' };
  assert.ok(decodeBill(enc(good)));
  for (const bad of [{ to: 'nope' }, { a: '-5' }, { a: '0' }, { a: '9'.repeat(31) }, { id: 'zz' }, { n: 1 }, { v: 2 }, { t: 7 }])
    assert.equal(decodeBill(enc({ ...good, ...bad })), null, JSON.stringify(bad));
  assert.equal(decodeBill('%%%'), null);
  assert.equal(decodeBill('x'.repeat(3000)), null);
});
test('annotation text matches the SDK encoder', () => {
  assert.equal(annotationText(encodeCrcV2TransferData(['split:abc'], 1)), 'split:abc');
  assert.equal(annotationText('0x'), null);
  assert.equal(annotationText('0x0100020004deadbeef'), null);
});
test('amount counts only successful Hub streams between the right pair', () => {
  assert.equal(streamedAmount(receipt(B, A, [10n, 20n]), B, A), 30n);
  assert.equal(streamedAmount(receipt(B, A, [10n], { status: 'reverted' }), B, A), 0n);
  assert.equal(streamedAmount(receipt(B, A, [10n], { address: C }), B, A), 0n);
  assert.equal(streamedAmount(receipt(C, A, [10n]), B, A), 0n);
  assert.equal(streamedAmount(receipt(B, C, [10n]), B, A), 0n);
});
test('payments: full, partial, split payments, duplicates, forged notes', async () => {
  const receipts = { t1: receipt(B, A, [20n * E18]), t2: receipt(B, A, [10n * E18]), t3: receipt(C, A, [1n * E18]), t4: { status: 'success', logs: [] } };
  const rows = [row(B, 't1'), row(B, 't1'), row(B, 't2'), row(C, 't3'), row(C, 't4'), row(C, 't3', 'split:other'), row(A, 't1')];
  const out = await collectPayments(bill, rows, async (h) => receipts[h]);
  assert.deepEqual(out.map((p) => [p.from, p.amount, p.full]), [[B, 30n * E18, true], [C, E18, false]]);
});
test('trust call targets the Hub with a 30 day expiry and rejects bad addresses', () => {
  const tx = trustTx(A, B, 1000);
  assert.equal(tx.to, HUB);
  const { args } = decodeFunctionData({ abi: parseAbi(['function trust(address, uint96)']), data: tx.data });
  assert.deepEqual(args, [B, BigInt(1000 + 30 * 86400)]);
  for (const bad of ['', 'nope', '0x' + '0'.repeat(40), A, A.toLowerCase()]) assert.throws(() => trustTx(A, bad), bad);
});
test('remaining share: nothing, part, all, organizer, nobody signed in', () => {
  const list = [{ from: B, amount: 10n * E18 }, { from: C, amount: 31n * E18 }];
  assert.equal(remaining(bill, [], B), 30n * E18);
  assert.equal(remaining(bill, list, B), 20n * E18);
  assert.equal(remaining(bill, list, C), 0n);
  assert.equal(remaining(bill, [], A), 0n);
  assert.equal(remaining(bill, [], null), 0n);
});
test('a payment this device sent counts before the indexer lists it, once, and only from the Hub event', async () => {
  const receipts = { '0xAA': receipt(B, A, [30n * E18]), '0xbb': { status: 'reverted', logs: [] } };
  const find = async (h) => receipts[h] ?? null;
  const own = await ownRows(bill, [{ from: B, tx: '0xAA', at: 0 }, { from: C, tx: '0xbb', at: 0 }], find, 1000);
  assert.deepEqual(own.waiting, []);
  const early = await collectPayments(bill, own.rows, find);
  assert.deepEqual(early.map((p) => [p.from, p.amount]), [[B, 30n * E18]]);
  assert.equal(remaining(bill, early, B), 0n);
  const later = await collectPayments(bill, [...own.rows, row(B, '0xaa')], find);
  assert.equal(later[0].amount, 30n * E18);
  assert.equal((await ownRows(bill, [{ from: B, tx: '0xcc', at: 0 }], find, 1000)).waiting.join(), B);
  assert.equal((await ownRows(bill, [{ from: B, tx: '0xcc', at: 0 }], find, 3600_000)).waiting.length, 0);
});
