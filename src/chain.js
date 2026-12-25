// Network side: read-only queries and transaction construction. Never signs anything.
import { CirclesRpc } from '@aboutcircles/sdk-rpc';
import { TransferBuilder } from '@aboutcircles/sdk-transfers';
import { circlesConfig, encodeCrcV2TransferData } from '@aboutcircles/sdk-utils';
import { createPublicClient, http, hexToBytes, getAddress, isAddress, parseAbi, TransactionReceiptNotFoundError } from 'viem';
import { gnosis } from 'viem/chains';
import { HUB, addPayments, collectPayments, ownPayments, reference } from './core.js';

const rpc = new CirclesRpc(circlesConfig[100].circlesRpcUrl);
const client = createPublicClient({ chain: gnosis, transport: http('https://rpc.aboutcircles.com/') });

const names = new Map();
export async function profileName(address) {
  try {
    if (!names.has(address)) {
      const p = await rpc.profile.getProfileByAddress(getAddress(address));
      if (!p?.name) return null;
      names.set(address, p.name);
    }
    return names.get(address);
  } catch {
    return null;
  }
}

// Without a limit the pathfinder can answer with a thousand hops, which need more gas than a block holds.
const PATH = { useWrappedBalances: true, maxTransfers: 60 };
const CENT = 10n ** 16n;

/** `amount` defaults to the equal share; `line` is the person index on an uneven bill. */
export async function buildPayment(from, bill, amount = bill.share, line = null) {
  const txData = hexToBytes(encodeCrcV2TransferData([reference(bill.id, line)], 0x0001));
  const txs = await new TransferBuilder(circlesConfig[100]).constructAdvancedTransfer(getAddress(from), bill.to, amount, {
    ...PATH,
    txData,
  });
  return txs.map((t) => ({ to: t.to, data: t.data, value: `0x${(t.value ?? 0n).toString(16)}` }));
}

/**
 * How much of `want` one payment can move from `from` to `to` right now, in whole cents. Read-only.
 * A short path for a big amount often carries less than asked, and asking for exactly that carries less again.
 * So every step asks for a smaller amount until a path carries all of it: buildPayment then finds the same path.
 */
export async function reach(from, to, want, findPath = (p) => rpc.pathfinder.findPath(p)) {
  let ask = want - (want % CENT);
  for (let i = 0; i < 16 && ask > 0n; i++) {
    const { maxFlow } = await findPath({ from: getAddress(from), to: getAddress(to), targetFlow: ask, ...PATH });
    if (maxFlow >= ask) return ask;
    if (maxFlow < CENT) return 0n;
    const less = i < 4 ? (ask * 9n) / 10n : ask / 2n;
    const next = maxFlow < less ? maxFlow : less;
    ask = next - (next % CENT);
  }
  if (ask <= 0n) return 0n;
  throw new Error('No short path found'); // unknown, which is not the same as "cannot pay"
}

/** People whose Circles profile matches a name. Names are not unique, so callers must show the address. */
export async function findPeople(name, limit = 5) {
  const { results } = await rpc.profile.searchByAddressOrName(name, limit, null, ['CrcV2_RegisterHuman']);
  return results.filter((p) => isAddress(p.address ?? '')).slice(0, limit).map((p) => ({ address: getAddress(p.address), name: p.name || 'No name' }));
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

const receipts = new Map(); // receipts of mined transactions do not change

export async function waitReceipt(hash) {
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 90_000 });
  receipts.set(receipt.transactionHash, receipt);
  return receipt;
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

async function getReceipt(hash) {
  if (!receipts.has(hash)) receipts.set(hash, await client.getTransactionReceipt({ hash }));
  return receipts.get(hash);
}

/** Receipt, or null when the transaction is not mined. Other failures throw, so an outage is never read as "not paid". */
async function findReceipt(hash) {
  try {
    return await getReceipt(hash);
  } catch (e) {
    if (e instanceof TransactionReceiptNotFoundError) return null;
    throw e;
  }
}

/**
 * Payments for a bill, from the organizer's recent annotated transfers. When there are more than fit in
 * `maxPages`, the history of `payer` is read as well, so their own older payment is never missed.
 * `sent` = payments this device made for the bill; they count from the chain before the indexer lists them.
 */
export async function payments(bill, payer = null, sent = [], maxPages = 5) {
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
  const own = await ownPayments(bill, list, sent, findReceipt, txKnown);
  return { list: addPayments(bill, list, own.found), truncated, unclear, waiting: own.waiting, lost: own.lost };
}
