import test from 'node:test';
import assert from 'node:assert/strict';
import { reach } from '../src/chain.js';

const A = '0x1111111111111111111111111111111111111111', B = '0x2222222222222222222222222222222222222222';
const E18 = 10n ** 18n;
/** A pathfinder that carries `share` percent of what is asked, and everything up to `easy`. */
const finder = (easy, share, asked = []) => async (p) => { asked.push(p); return { maxFlow: p.targetFlow <= easy ? p.targetFlow : (p.targetFlow * share) / 100n }; };

test('reach only returns an amount that a path carried in full', async () => {
  const asked = [];
  assert.equal(await reach(A, B, 12n * E18, finder(20n * E18, 0n, asked)), 12n * E18);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].maxTransfers, 60); // a path without a limit can need more gas than a block holds
  const got = await reach(A, B, 12n * E18, finder(8n * E18, 95n, asked));
  assert.ok(got > 0n && got <= 8n * E18 && got % 10n ** 16n === 0n);
  assert.equal(asked.at(-1).targetFlow, got);
});
test('reach says 0 only when nothing moves, and fails when it cannot tell', async () => {
  assert.equal(await reach(A, B, 12n * E18, finder(0n, 0n)), 0n);
  assert.ok((await reach(A, B, 60000n * E18, finder(20n * E18, 99n))) > 0n);
  await assert.rejects(reach(A, B, 10n ** 12n * E18, finder(E18, 99n)), /No short path/);
});
