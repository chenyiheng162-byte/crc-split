// Network side: read-only queries and transaction construction. Never signs anything.
import { CirclesRpc } from '@aboutcircles/sdk-rpc';
import { TransferBuilder } from '@aboutcircles/sdk-transfers';
import { circlesConfig, encodeCrcV2TransferData } from '@aboutcircles/sdk-utils';
import { createPublicClient, http, hexToBytes, getAddress, parseAbi, TransactionReceiptNotFoundError } from 'viem';
import { gnosis } from 'viem/chains';
import { HUB, addPayments, collectPayments, ownPayments, reference } from './core.js';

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

/** Unix time until which `truster` accepts the CRC of `trustee`; 0 if never trusted. */
export async function trustExpiry(truster, trustee) {
  const [, expiry] = await client.readContract({
    address: HUB,
    abi: parseAbi(['function trustMarkers(address, address) view returns (address previous, uint96 expiry)']),
    functionName: 'trustMarkers',
    args: [getAddress(truster), getAddress(trustee)],
  });
  return expiry;
}

export async function waitReceipt(hash) {
  return client.waitForTransactionReceipt({ hash, timeout: 90_000 });
}

/** Receipt, or null when the transaction is not mined. Other failures throw, so an outage is never read as "not paid". */
async function findReceipt(hash) {
  try {
    return await client.getTransactionReceipt({ hash });
  } catch (e) {
    if (e instanceof TransactionReceiptNotFoundError) return null;
    throw e;
  }
}

const receipts = new Map(); // mined receipts, so a refresh does not download the same ones again
async function minedReceipt(hash) {
  if (!receipts.has(hash)) receipts.set(hash, await client.getTransactionReceipt({ hash }));
  return receipts.get(hash);
}

/** `sent` = payments this device made for the bill; they count from the chain before the indexer lists them. */
export async function payments(bill, sent = [], maxPages = 5) {
  const rows = [];
  let cursor = null;
  let truncated = false;
  for (let i = 0; i < maxPages; i++) {
    const page = await rpc.transaction.getTransferData(bill.to, 'received', null, null, null, 100, cursor);
    rows.push(...page.results);
    truncated = page.hasMore;
    if (!page.hasMore) break;
    cursor = page.nextCursor;
  }
  const list = await collectPayments(bill, rows, minedReceipt);
  const own = await ownPayments(bill, list, sent, findReceipt);
  return { list: addPayments(bill, list, own.found), truncated, waiting: own.waiting };
}
