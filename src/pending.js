// Payments sent from this device whose result has not been seen yet. Kept in storage, so closing the
// page during a slow confirmation does not lead to a second payment.
const KEY = 'crc-split:pending';
export const GIVE_UP_AFTER = 30 * 60; // seconds; only used when the node has never seen the transaction

export function pendingStore(storage) {
  let list = [];
  try {
    const raw = JSON.parse(storage?.getItem(KEY) || '[]');
    if (Array.isArray(raw)) list = raw.filter((p) => /^0x[0-9a-f]+$/i.test(p?.hash) && typeof p.bill === 'string' && typeof p.from === 'string' && typeof p.to === 'string' && (p.line === null || Number.isInteger(p.line)) && Number.isFinite(p.at));
  } catch { /* blocked or damaged storage: keep going in memory */ }
  const save = () => {
    try { storage?.setItem(KEY, JSON.stringify(list.slice(-20))); } catch { /* memory only */ }
  };
  return {
    find: (bill, from) => list.find((p) => p.bill === bill && p.from === from),
    add(p) { list.push(p); save(); },
    /** Removes payments by transaction hash. */
    drop(hashes) {
      const left = list.filter((p) => !hashes.includes(p.hash));
      if (left.length !== list.length) { list = left; save(); }
    },
  };
}
