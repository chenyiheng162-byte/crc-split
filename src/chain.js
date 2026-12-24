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

export async function payments(bill, maxPages = 5) {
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
  const list = await collectPayments(bill, rows, (hash) => client.getTransactionReceipt({ hash }));
  return { list, truncated };
}
