// Read-only check against Gnosis mainnet (no keys, nothing is signed or sent).
import assert from 'node:assert/strict';
import { createPublicClient, http, parseAbiItem } from 'viem';
import { gnosis } from 'viem/chains';
import { CirclesRpc } from '@aboutcircles/sdk-rpc';
import { HUB, annotationText, collectPayments, streamedAmount } from '../src/core.js';
import { buildPayment } from '../src/chain.js';

const client = createPublicClient({ chain: gnosis, transport: http('https://rpc.aboutcircles.com/') });
const rpc = new CirclesRpc('https://rpc.aboutcircles.com/');
const head = await client.getBlockNumber();
const logs = await client.getLogs({ address: HUB, fromBlock: head - 17000n, toBlock: head,
  event: parseAbiItem('event StreamCompleted(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] amounts)') });
console.log('recent streams:', logs.length);

// 1) indexer annotation rows line up with Hub events
let matched = 0;
let checked = 0;
for (const to of [...new Set(logs.map((l) => l.args.to))]) {
  const page = await rpc.transaction.getTransferData(to, 'received', null, null, null, 10);
  for (const r of page.results) {
    if (!annotationText(r.data) || r.from === r.to) continue;
    checked++;
    const amt = streamedAmount(await client.getTransactionReceipt({ hash: r.transactionHash }), r.from, r.to);
    if (!amt) continue;
    console.log('annotated transfer verified from chain:', r.transactionHash, 'atto', String(amt));
    matched++;
    break;
  }
  if (matched >= 2) break;
}
console.log('annotated rows checked:', checked);
console.log('annotation<->event matches:', matched);

// 2) build a real payment for an existing payer/payee pair and simulate it with eth_call
let simulated = 0;
// One log per payer/payee pair, newest first, over the whole window: a bot paying itself can fill the last hundred events.
const pairs = new Map(logs.map((l) => [`${l.args.from}>${l.args.to}`, l]));
for (const l of [...pairs.values()].reverse().slice(0, 80)) {
  const { from, to } = l.args;
  if (from === to) continue;
  try {
    const txs = await buildPayment(from, { to, share: 10n ** 16n, id: 'feedfacecafebeef' }, 10n ** 16n, 1);
    const main = txs.findLast((t) => t.to.toLowerCase() === HUB.toLowerCase());
    assert.ok(main);
    if (txs.length !== 1) continue; // needs approve/unwrap first; a lone eth_call cannot replay the batch
    await client.call({ account: from, to: main.to, data: main.data });
    console.log('simulated payment OK, calldata bytes', (main.data.length - 2) / 2, 'contains note:', main.data.includes(Buffer.from('split:feedfacecafebeef:1').toString('hex')));
    simulated++;
    break;
  } catch (e) {
    console.log('pair skipped:', (e.shortMessage || e.message).split('\n')[0].slice(0, 120));
  }
}
console.log('simulations:', simulated);
assert.ok(matched && simulated);
