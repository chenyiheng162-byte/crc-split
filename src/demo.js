// Demo mode (?demo=1): a made-up wallet and chain, so the flow can be tried without a Circles account.
// It has the same functions as the SDK and chain.js, never calls them, and keeps everything in memory.
import { getAddress } from 'viem';
import { addPayments, formatCrc, remaining, summary } from './core.js';

const account = (n) => getAddress(`0xde30${'0'.repeat(35)}${n}`);
export const ORGANIZER = { name: 'Mia', address: account(1) };
const FRIENDS = [{ name: 'Ana', address: account(2) }, { name: 'Ben', address: account(3) }];
export const SAMPLE = { title: 'Weekend trip', lines: 'Ana 12.50\nBen 30', total: '120', people: '4' };

/** The first two people who owe money on this bill. Names follow the bill, addresses are fixed. */
export function friends(bill) {
  const n = Math.min(2, bill.lines ? bill.lines.length : bill.people - 1);
  return FRIENDS.slice(0, n).map((f, i) => ({ address: f.address, name: bill.lines ? bill.lines[i].name : f.name, line: bill.lines ? i : null }));
}

/** What the guide says next. Depends only on what is on screen, so it cannot get out of step. */
export function guideStep(bill, me, list) {
  if (!bill) return { n: 1, text: `You are ${ORGANIZER.name} and you paid for everyone. The form is filled in. Press "Create bill link".` };
  const people = friends(bill);
  const left = people.map((p) => remaining(bill, list, p.address, p.line));
  const full = (i) => (bill.lines ? bill.lines[people[i].line].amount : bill.share);
  /** "10 of 30 CRC" when this friend paid a part, otherwise ''. */
  const part = (i) => (people[i] && left[i] && left[i] < full(i) ? `${formatCrc(full(i) - left[i])} of ${formatCrc(full(i))} CRC` : '');
  const here = people.findIndex((p) => p.address === me);
  if (here < 0) {
    if (left[0]) return { n: 2, text: `The bill is ready. ${ORGANIZER.name} would now send the link to the group.`, action: `Open it as ${people[0].name}`, go: people[0] };
    if (left[1]) return { n: 4, text: `${people[0].name}'s share is now marked as paid.`, action: `Open it as ${people[1].name}`, go: people[1] };
    const s = summary(bill, list);
    return { n: 6, text: s.paid === s.total ? 'Everyone has paid and the bill is settled. That is the whole flow.' : `${s.paid} of ${s.total} have paid. The reminder button writes a message for the rest. That is the whole flow.`, action: 'Start again', restart: true };
  }
  const p = people[here];
  if (left[here]) {
    if (part(here)) return { n: here ? 5 : 3, text: `You are ${p.name}. In this demo you paid ${part(here)} earlier, so the page asks for the remaining ${formatCrc(left[here])}. Press Pay.` };
    const other = here === 0 && part(1) ? ` ${people[1].name} already paid ${part(1)}, see the list.` : '';
    return { n: here ? 5 : 3, text: `You are ${p.name}.${other} Check your amount and who gets it, then press Pay.` };
  }
  const next = people.findIndex((_, i) => left[i]);
  if (next >= 0) return { n: 4, text: `${p.name}'s share is now marked as paid. Next is ${people[next].name}${part(next) ? `, who paid ${part(next)} earlier` : ''}.`, action: `Open it as ${people[next].name}`, go: people[next] };
  return { n: 6, text: 'Paid. See how it looks for the organizer.', action: `Back to ${ORGANIZER.name}`, go: ORGANIZER };
}

/** `ask({ amount, to })` shows the pretend wallet and resolves to true or false. */
export function demoWallet(ask, delay = 700) {
  const rows = [];
  const watchers = [];
  const wait = () => new Promise((r) => setTimeout(r, delay));
  let count = 0;
  const record = (bill, from, line, amount) => {
    const tx = `0x${(++count).toString(16).padStart(64, '0')}`;
    rows.push({ bill: bill.id, from, line, amount, tx });
    return tx;
  };
  return {
    isMiniappMode: () => true,
    onAppData: () => {},
    requestCreateAccount: async () => { throw new Error('Not available in the demo.'); },
    onWalletChange: (f) => { watchers.push(f); f(ORGANIZER.address); },
    become: (address) => watchers.forEach((f) => f(address)),
    profileName: async (address) => (address === ORGANIZER.address ? `${ORGANIZER.name}, made-up account` : null),
    reach: async () => null, // the demo has no trust graph to ask
    payments: async (bill) => ({ list: addPayments(bill, [], rows.filter((r) => r.bill === bill.id)), truncated: false, unclear: [], waiting: [], lost: [] }),
    buildPayment: async (from, bill, amount, line = null) => { await wait(); return [{ from, bill, amount, line }]; },
    sendTransactions: async ([tx]) => {
      if (!tx.bill) throw new Error('In the demo nobody needs extra trust.');
      if (!(await ask({ amount: tx.amount, to: tx.bill.to }))) throw new Error('You declined the payment.');
      return [record(tx.bill, tx.from, tx.line, tx.amount)];
    },
    waitReceipt: async (hash) => { await wait(); return { transactionHash: hash }; },
    movedAmount: (receipt) => rows.find((r) => r.tx === receipt.transactionHash)?.amount ?? 0n,
    txKnown: async () => true,
    /** The second friend pays a third while the first one opens the link, to show that only the rest is asked later. */
    seedPartial(bill) {
      const p = friends(bill)[1];
      if (!p || rows.some((r) => r.bill === bill.id && r.from === p.address)) return;
      const cent = 10n ** 16n;
      const part = ((bill.lines ? bill.lines[p.line].amount : bill.share) / 3n / cent) * cent;
      if (part > 0n) record(bill, p.address, p.line, part);
    },
  };
}
