// Real-wallet check with ONE personal account (Circles allows one per human).
// Finds people (registered humans, not contracts such as the invitation module) who already trust you and prints a 0.01 CRC bill link addressed to the newest one.
// Read-only. Usage: node test/one-account-link.mjs <your address> <deployed app url>
import { createPublicClient, http, parseAbiItem, isAddress, getAddress } from 'viem';
import { gnosis } from 'viem/chains';
import { HUB, newBillId, shareLink, splitShare } from '../src/core.js';
import { buildPayment } from '../src/chain.js';

const [me, appUrl] = process.argv.slice(2);
if (!isAddress(me || '') || !/^https:\/\//.test(appUrl || '')) throw new Error('usage: node test/one-account-link.mjs 0xYourAddress https://app.url/');
const client = createPublicClient({ chain: gnosis, transport: http('https://rpc.aboutcircles.com/') });
const head = await client.getBlockNumber();
const logs = await client.getLogs({ address: HUB, fromBlock: head - 100000n, toBlock: head, args: { trustee: getAddress(me) },
  event: parseAbiItem('event Trust(address indexed truster, address indexed trustee, uint256 expiryTime)') });
const now = BigInt(Math.floor(Date.now() / 1000));
const trusters = [...new Set(logs.filter((l) => l.args.expiryTime > now && l.args.truster.toLowerCase() !== me.toLowerCase()).map((l) => l.args.truster))].reverse();
console.log('accounts trusting you (last ~6 days):', trusters.length);
const isHuman = parseAbiItem('function isHuman(address) view returns (bool)');
const within = (ms, p) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timed out')), ms))]);
for (const to of trusters.slice(0, 8)) {
  if (!(await client.readContract({ address: HUB, abi: [isHuman], functionName: 'isHuman', args: [to] }))) continue;
  const bill = { to, share: splitShare('0.02', 2), people: 2, id: newBillId(), title: 'CRC Split test' };
  try {
    await within(20_000, buildPayment(getAddress(me), bill));
  } catch (e) {
    console.log('skip', to, (e.message || '').slice(0, 60));
    continue;
  }
  console.log('recipient:', to, `(you send them ${Number(bill.share) / 1e18} CRC)`);
  console.log(shareLink(appUrl, bill));
  process.exit(0);
}
console.log('no payable recipient found');
process.exit(1);
