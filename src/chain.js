// Network side: read-only queries and transaction construction. Never signs anything.
import { CirclesRpc } from '@aboutcircles/sdk-rpc';
import { TransferBuilder } from '@aboutcircles/sdk-transfers';
import { circlesConfig, encodeCrcV2TransferData } from '@aboutcircles/sdk-utils';
import { createPublicClient, http, hexToBytes, getAddress } from 'viem';
import { gnosis } from 'viem/chains';
import { collectPayments, reference } from './core.js';

const rpc = new CirclesRpc(circlesConfig[100].circlesRpcUrl);
const client = createPublicClient({ chain: gnosis, transport: http('https://rpc.aboutcircles.com/') });

export async function profileName(address) {
  try {
    const p = await rpc.profile.getProfileByAddress(getAddress(address));
    return p?.name || null;
  } catch {
    return null;
  }
}

/** `amount` defaults to the equal share; `line` is the person index on an uneven bill. */
export async function buildPayment(from, bill, amount = bill.share, line = null) {
  const txData = hexToBytes(encodeCrcV2TransferData([reference(bill.id, line)], 0x0001));
  const txs = await new TransferBuilder(circlesConfig[100]).constructAdvancedTransfer(getAddress(from), bill.to, amount, {
    useWrappedBalances: true,
    txData,
  });
  return txs.map((t) => ({ to: t.to, data: t.data, value: `0x${(t.value ?? 0n).toString(16)}` }));
}

export async function waitReceipt(hash) {
  return client.waitForTransactionReceipt({ hash, timeout: 90_000 });
}

/** false = the node has never seen this transaction, null = could not ask. */
export async function txKnown(hash) {
  try {
    await client.getTransaction({ hash });
    return true;
  } catch (e) {
    return e?.name === 'TransactionNotFoundError' ? false : null;
  }
}

const receipts = new Map(); // receipts of mined transactions do not change
async function getReceipt(hash) {
  if (!receipts.has(hash)) receipts.set(hash, await client.getTransactionReceipt({ hash }));
  return receipts.get(hash);
}

/**
 * Payments for a bill, from the organizer's recent annotated transfers. When there are more than fit in
 * `maxPages`, the history of `payer` is read as well, so their own older payment is never missed.
 */
export async function payments(bill, payer = null, maxPages = 5) {
  const read = async (from) => {
    const rows = [];
    let cursor = null;
    for (let i = 0; i < maxPages; i++) {
      const page = await rpc.transaction.getTransferData(bill.to, 'received', from, null, null, 100, cursor);
      rows.push(...page.results);
      if (!page.hasMore) return { rows, truncated: false };
      cursor = page.nextCursor;
    }
    return { rows, truncated: true };
  };
  const { rows, truncated } = await read(null);
  if (truncated && payer) rows.push(...(await read(payer)).rows);
  const unclear = [];
  const list = await collectPayments(bill, rows, getReceipt, unclear);
  return { list, truncated, unclear };
}
