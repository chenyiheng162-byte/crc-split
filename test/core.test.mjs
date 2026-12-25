import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeAbiParameters, encodeEventTopics, parseAbi, decodeFunctionData } from 'viem';
import { encodeCrcV2TransferData } from '@aboutcircles/sdk-utils';
import { HUB, splitShare, newBillId, encodeBill, decodeBill, shareLink, annotationText, streamedAmount, collectPayments, reference, trustTx, parseLines, remaining, addPayments, summary, reminder, openShares, formatCrc, isDemoAddress, ownPayments, payable, canPayText, largestOpen, pathRequest } from '../src/core.js';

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
  const good = { v: 1, to: A, a: '10000000000000000', n: 2, id: bill.id, t: '' };
  assert.ok(decodeBill(enc(good)));
  for (const bad of [{ to: 'nope' }, { a: '-5' }, { a: '0' }, { a: '1' }, { a: '10000000000000001' }, { a: '9'.repeat(31) }, { id: 'zz' }, { n: 1 }, { v: 2 }, { t: 7 }])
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
  // t3 carries a second note for another bill, so its single stream is not counted for either.
  assert.deepEqual(out.map((p) => [p.from, p.amount, p.full]), [[B, 30n * E18, true]]);
});
test('one transaction with several notes or streams never settles two bills', async () => {
  const other = { ...bill, id: 'ffffffffffffffff' };
  const two = receipt(B, A, [30n * E18]);
  two.logs.push(...receipt(B, A, [1n]).logs);
  const rows = [row(B, 't1'), row(B, 't1', reference(other.id)), row(C, 't2')];
  const receipts = { t1: two, t2: { ...two, logs: two.logs.map((l, i) => ({ ...receipt(C, A, [i ? 1n : 30n * E18]).logs[0] })) } };
  for (const b of [bill, other]) {
    const unclear = [];
    assert.deepEqual(await collectPayments(b, rows, async (h) => receipts[h], unclear), []);
    assert.equal(unclear.length, b === bill ? 2 : 1);
  }
  // An empty note next to the real one is not a second bill.
  const ok = await collectPayments(bill, [row(B, 't3'), { ...row(B, 't3'), data: '0x' }], async () => receipt(B, A, [30n * E18]));
  assert.equal(ok[0].full, true);
});
test('trust call targets the Hub with a 30 day expiry and rejects bad addresses', () => {
  const tx = trustTx(A, B, 1000);
  assert.equal(tx.to, HUB);
  const { args } = decodeFunctionData({ abi: parseAbi(['function trust(address, uint96)']), data: tx.data });
  assert.deepEqual(args, [B, BigInt(1000 + 30 * 86400)]);
  for (const bad of ['', 'nope', '0x' + '0'.repeat(40), A, A.toLowerCase()]) assert.throws(() => trustTx(A, bad), bad);
});

const uneven = { to: A, id: bill.id, title: 'Trip', lines: [{ name: 'Ana', amount: 12n * E18 }, { name: 'Ben', amount: 30n * E18 }] };
test('uneven lines parse, and ambiguous amounts are refused', () => {
  assert.deepEqual(parseLines('Ana 12.50\n\n Ben: 30 \nMary Ann, 7,25\nZoë=3'), [
    { name: 'Ana', amount: 125n * 10n ** 17n }, { name: 'Ben', amount: 30n * E18 },
    { name: 'Mary Ann', amount: 725n * 10n ** 16n }, { name: 'Zoë', amount: 3n * E18 }]);
  for (const bad of ['', 'Ana', '40', 'Ana 1,500', 'Ana 1 500', 'Ana 0', 'Ana -5', 'Ana 1.234', 'Ana 1\nana 2', `${'x'.repeat(21)} 1`, Array.from({ length: 13 }, (_, i) => `p${i}x 1`).join('\n')])
    assert.throws(() => parseLines(bad), JSON.stringify(bad));
});
test('uneven bill round-trips and tampered lines are rejected', () => {
  assert.deepEqual(decodeBill(encodeBill(uneven)), uneven);
  assert.deepEqual(decodeBill(atob(encodeBill(uneven)), true), uneven);
  const enc = (l) => Buffer.from(JSON.stringify({ v: 2, to: A, l, id: bill.id, t: '' })).toString('base64');
  assert.ok(decodeBill(enc([['Ana', '10000000000000000']])));
  assert.equal(decodeBill(enc([['Ana', '1']])), null);
  // Version 0.2 kept double spaces inside a name. Such a link opens, with the name tidied.
  assert.equal(decodeBill(enc([['Ana  B', String(E18)]])).lines[0].name, 'Ana B');
  assert.equal(decodeBill(enc([['\u200b', String(E18)]])), null);
  for (const l of [[], 'x', [['Ana', 1]], [['Ana', '0']], [['', '1']], [['Ana', '-1']], [[5, '1']], [null], Array.from({ length: 13 }, (_, i) => [`p${i}`, String(E18)]), [['Ana', String(E18)], ['ana', String(E18)]], [['Ana', String(E18)], ['Ana\u200d', String(E18)]]]) assert.equal(decodeBill(enc(l)), null, JSON.stringify(l));
});
test('uneven payments are matched per line, whoever pays', async () => {
  const receipts = { t1: receipt(B, A, [12n * E18]), t2: receipt(C, A, [10n * E18]), t3: receipt(B, A, [5n * E18]), t4: receipt(C, A, [E18]) };
  const rows = [row(B, 't1', reference(bill.id, 0)), row(C, 't2', reference(bill.id, 1)), row(B, 't3', reference(bill.id, 1)), row(C, 't4', reference(bill.id, 9)), row(C, 't4', reference(bill.id))];
  const out = await collectPayments(uneven, rows, async (h) => receipts[h]);
  assert.deepEqual(out.map((p) => [p.from, p.line, p.amount / E18, p.full]), [[B, 0, 12n, true], [C, 1, 10n, false], [B, 1, 5n, false]]);
  assert.equal(remaining(uneven, out, C, 1), 15n * E18);
  assert.deepEqual(summary(uneven, out), { paid: 1, total: 2, open: [{ name: 'Ben', amount: 15n * E18 }] });
  assert.equal(reminder(uneven, out, 'https://l'), 'Trip: 1 of 2 paid. Still open: Ben 15 CRC.\nhttps://l');
  assert.equal(openShares(uneven, out), 'Still open: Ben 15 CRC');
  assert.equal(openShares(bill, []), '');
  assert.equal(openShares({ ...bill, people: 2 }, [{ from: B, line: null, full: true, amount: bill.share }]), 'Everyone has paid. This bill is settled.');
});
test('equal bill: a partial payer owes only the rest, a full payer owes nothing', () => {
  const list = [{ from: B, line: null, amount: 20n * E18 }, { from: C, line: null, amount: 31n * E18 }];
  assert.equal(remaining(bill, list, B), 10n * E18);
  assert.equal(remaining(bill, list, C.toUpperCase().replace('0X', '0x')), 0n);
  assert.equal(remaining(bill, [], B), 30n * E18);
});
test('a payment confirmed locally is added once and settles the share', () => {
  const first = addPayments(bill, [], [{ from: B, line: null, amount: 20n * E18, tx: 't1' }]);
  assert.equal(first[0].full, false);
  const both = addPayments(bill, first, [{ from: B, line: null, amount: 10n * E18, tx: 't2' }]);
  assert.deepEqual([both.length, both[0].full, both[0].txs, first[0].txs], [1, true, ['t1', 't2'], ['t1']]);
});
test('an odd partial payment leaves a remainder the SDK can settle exactly', () => {
  const b = { to: '0x000000000000000000000000000000000000dEaD', share: 10n * 10n ** 18n, people: 2, id: '00000000000000c1', title: '' };
  const from = '0x1111111111111111111111111111111111111111';
  const pay = (amount) => addPayments(b, [], [{ from, line: null, amount, tx: '0x01' }]);
  // TransferBuilder cuts amounts to 6 decimals, so the rest must be a whole cent or it can never reach zero.
  assert.equal(remaining(b, pay(3333333333333333333n), from), 667n * 10n ** 16n);
  assert.equal(remaining(b, pay(10n * 10n ** 18n - 5n), from), 0n);
  assert.equal(formatCrc(3333333333333333333n), '3.333333');
});

test('a link made by the first published version still opens with the same amounts', () => {
  // Produced with src/core.js of commit b7f5d5e (version 0.1): 100 CRC, 3 people.
  const link = 'https://circles.gnosis.io/playground?url=https%3A%2F%2Fchenyiheng162-byte.github.io%2Fcrc-split%2F%3Fdata%3DeyJ2IjoxLCJ0byI6IjB4MDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwZEVhRCIsImEiOiIzMzM0MDAwMDAwMDAwMDAwMDAwMCIsIm4iOjMsImlkIjoiMDEyMzQ1Njc4OWFiY2RlZiIsInQiOiLmmZrppa0gcGl6emEifQ%253D%253D';
  const data = new URL(new URL(link).searchParams.get('url')).searchParams.get('data');
  const old = { to: A, share: 3334n * 10n ** 16n, people: 3, id: bill.id, title: '晚饭 pizza' };
  assert.deepEqual(decodeBill(data), old);
  assert.deepEqual(decodeBill(atob(data), true), old);
  assert.equal(shareLink('https://chenyiheng162-byte.github.io/crc-split/', old), link);
  assert.equal(reference(old.id), 'split:0123456789abcdef');
});
test('people with the same name are refused, also with hidden characters', () => {
  assert.throws(() => parseLines('Ana 1\nAna 2'), /listed twice.*Ana B/);
  assert.throws(() => parseLines('Ana 1\nA\u200bna 2'), /listed twice/);
  assert.throws(() => parseLines('Ana 1\nＡna 2'), /listed twice/);
  assert.equal(parseLines('Ana 1\nAna B 2').length, 2);
  assert.equal(parseLines('\u202eAna 1')[0].name, 'Ana');
});
test('total accepts a decimal comma, but not a thousands comma', () => {
  assert.equal(splitShare('12,50', 2), 625n * 10n ** 16n);
  assert.throws(() => splitShare('1,500', 2));
});
test('more payers than expected do not show as "3 of 1 paid"', () => {
  const list = [B, C, A].map((from) => ({ from, line: null, full: true, amount: bill.share }));
  assert.equal(summary({ ...bill, people: 2 }, list).paid, 1);
});
test('demo accounts are recognised, real ones are not', () => {
  assert.equal(isDemoAddress('0xDe30000000000000000000000000000000000001'), true);
  assert.equal(isDemoAddress(A), false);
});
test('a payment this device sent counts before the indexer lists it, once, and only from the Hub event', async () => {
  const receipts = { '0xAA': receipt(B, A, [12n * E18]), '0xbb': { status: 'reverted', logs: [] } };
  const find = async (h) => receipts[h] ?? null;
  let seenByNode = false;
  const known = async () => seenByNode;
  const mine = { from: B, line: 0, tx: '0xAA', at: 0 };
  const own = await ownPayments(uneven, [], [mine, mine, { from: C, line: 1, tx: '0xbb', at: 0 }], find, known, 1000);
  assert.deepEqual(own, { found: [{ from: B, line: 0, amount: 12n * E18, tx: '0xAA' }], waiting: [], lost: [] });
  const list = addPayments(uneven, [], own.found);
  assert.equal(remaining(uneven, list, B, 0), 0n);
  // Listed by the indexer now (hash in another case): not counted twice. Another payer in the same transaction does not hide ours.
  const indexed = (from) => addPayments(uneven, [], [{ from, line: 0, amount: 12n * E18, tx: '0xaa' }]);
  assert.equal((await ownPayments(uneven, indexed(B), [mine], find, known, 1000)).found.length, 0);
  assert.equal((await ownPayments(uneven, indexed(C), [mine], find, known, 1000)).found.length, 1);
  // No receipt: waiting. Given up only after an hour, and only when the node has never seen the payment.
  // An outage is an error, never "not paid".
  const lost = { from: B, line: 0, tx: '0xcc', at: 0 };
  assert.deepEqual((await ownPayments(uneven, [], [lost], find, known, 1000)).waiting, [lost]);
  assert.deepEqual(await ownPayments(uneven, [], [lost], find, known, 3600_000), { found: [], waiting: [], lost: [lost] });
  for (seenByNode of [true, null]) assert.deepEqual((await ownPayments(uneven, [], [lost], find, known, 3600_000)).waiting, [lost]);
  await assert.rejects(ownPayments(uneven, [], [lost], async () => { throw new Error('down'); }, known, 1000));
});
test('a payer is asked for no more than Circles can move, in whole cents', () => {
  assert.equal(payable(12n * E18, null), 12n * E18); // unknown: nothing is held back
  assert.equal(payable(12n * E18, 12n * E18), 12n * E18);
  assert.equal(payable(12n * E18, 8n * E18 + 19n * 10n ** 15n), 8n * E18 + 10n ** 16n);
  assert.equal(payable(12n * E18, 9n * 10n ** 15n), 0n);
});
test('the check for a friend says what they can pay and what not', () => {
  assert.equal(canPayText(bill, 'Eva', 30n * E18), 'Eva can pay a full share now (30 CRC).');
  assert.match(canPayText(bill, 'Eva', 8n * E18), /up to 8 CRC from Eva.*part of the 30 CRC share/);
  assert.match(canPayText(bill, 'Eva', 10n ** 15n), /cannot pay you yet/);
  const two = { to: A, id: bill.id, title: '', lines: [{ name: 'Ana', amount: 5n * E18 }, { name: 'Ben', amount: 20n * E18 }] };
  assert.equal(canPayText(two, 'Eva', 20n * E18), 'Eva can pay any open share on this bill now.');
  assert.match(canPayText(two, 'Eva', 6n * E18), /covers Ana, not the other/);
  assert.match(canPayText(two, 'Eva', 2n * E18), /part of any open share/);
  const ben = addPayments(two, [], [{ from: B, line: 1, amount: 20n * E18, tx: '0x1' }]);
  assert.equal(canPayText(two, 'Eva', 6n * E18, ben), 'Eva can pay the share of Ana now (5 CRC).');
  assert.equal(largestOpen(two, ben), 5n * E18);
  assert.match(canPayText(two, 'Eva', 0n, addPayments(two, ben, [{ from: B, line: 0, amount: 5n * E18, tx: '0x2' }])), /Everyone has paid/);
  assert.match(pathRequest(bill, B, 'L', 8n * E18), /could pay only 8 CRC/);
});
