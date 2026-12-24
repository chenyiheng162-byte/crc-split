# CRC Split

Split a bill in CRC, in equal shares or a different amount per person. The organizer shares one link (or QR), and each friend pays their part inside Circles. The page lists who has paid, read from Gnosis Chain.

| Demo bill | Equal shares | Different amounts |
|---|---|---|
| ![Demo bill with invented people](screenshots/demo.png) | ![Equal shares](screenshots/bill.png) | ![Different amounts](screenshots/uneven.png) |

Try it without a wallet: https://chenyiheng162-byte.github.io/crc-split/?demo (invented people, nothing is read or sent).

## New in 0.2
- **Different amounts:** type one `Name amount` per line (up to 12). The payer picks a name and pays that line. Anyone can cover a line for someone else.
- **Pay only what is left:** someone who paid part of a share is asked for the rest, and a settled share cannot be paid again by mistake. The list is read again right before the wallet opens.
- **No double sends:** a payment sent from this device is checked by its receipt. While it is unconfirmed (up to an hour), the button checks it instead of sending another, also after a reload. Once mined it counts at once, even if the indexer is behind.
- **Live list:** the organizer's open bill checks the chain every 30 seconds.
- **Names:** payers are listed with their Circles profile name.
- **Demo:** a sample bill that needs no wallet.
- **Your bills:** bills you created are remembered on your device, so a lost link does not lose the bill.
- **Safer trust button:** a trust that already runs for longer is left alone. The Hub replaces the old expiry, so the 30-day button could have cut an open-ended trust short. Success is now read from the Hub `Trust` event.
- **Reminder text:** one button copies who still owes what, ready for the group chat.

## Similar apps
Bill splitting in CRC is not a new idea. Circles Garage already had [SplitCircle](https://github.com/amelie81/splitcircle), SplitCircles and Circles Splitter (`crc-split.vercel.app`, unrelated to this project despite the similar name). SplitCircle keeps a running group ledger on its own server. CRC Split is for a single bill: the whole bill is in the link, there is no server or group to join, and "paid" is read from the chain.

## How it uses Circles
- Runs as a mini app in the Circles host (`@aboutcircles/miniapp-sdk`). The host wallet signs; the app holds no keys.
- Payments are trust-path transfers built with `TransferBuilder.constructAdvancedTransfer` (`@aboutcircles/sdk-transfers`).
- Each payment carries a CrcV2 transfer annotation `split:<bill id>`, or `split:<bill id>:<line>` on a bill with different amounts.
- "Paid" is counted only from the Hub `StreamCompleted` event of the annotated transaction, so a fake annotation cannot mark anyone as paid. A transaction with notes for more than one bill or name is ignored, because the event does not say which amount belongs to which note. There is no backend.
- A visitor without an account can open the host's create-account dialog from the bill page.
- If there is no trust path, the payer is shown their address, and the organizer can trust it for 30 days (`Hub.trust`), with a plain-language warning first.

## Use it
Open `https://circles.gnosis.io/playground?url=<deployed app url>`, create a bill and send the link to your friends.

## Run and test
```bash
npm ci
npm test            # logic and page flow, offline, with a fake wallet and chain
npm run test:host   # build + headless Chrome against a mock Circles host; nothing is signed or sent
npm run test:live   # read-only against Gnosis mainnet: verifies annotated transfers and simulates a payment with eth_call
npm run dev         # preview
npm run build
```

## Limits
- Anyone with a bill link can see the bill and who paid (chain data is public). The title and the names on a bill travel in the link only, so use nicknames if you share it widely.
- Only the 500 most recent annotated transfers to the organizer are scanned.
- On a bill with different amounts the payer picks the name. The page shows the paying address next to it, but nothing proves that the address belongs to that person.
- Two people paying the same share at the same moment can still overpay it.
- Payments made by plain ERC-20 wrapper transfers, outside this app, are not counted.
- Signing has only been exercised against a mock host and `eth_call` simulation, not yet with a real wallet.

MIT licensed. Built with AI assistance.
