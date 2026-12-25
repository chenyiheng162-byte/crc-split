# CRC Split

Split a bill in CRC, in equal shares or a different amount per person. The organizer shares one link (or QR), and each friend pays their part inside Circles. The page lists who has paid, read from Gnosis Chain.

**Status:** tested with a mock wallet and simulated payments. Not yet tested with a real wallet payment. Start with a small amount.

**[Try the demo](https://chenyiheng162-byte.github.io/crc-split/?demo=1)** (eight taps, no wallet) or **[watch it](https://chenyiheng162-byte.github.io/crc-split/demo.mp4)** (50 seconds, no sound). All people and payments in it are made up and nothing is sent.

<img src="screenshots/organizer.png" width="260" alt="Organizer view"> <img src="screenshots/pick-a-name.png" width="260" alt="Payer picks a name"> <img src="screenshots/can-pay.png" width="260" alt="Checking whether a friend can pay"> <img src="screenshots/demo.png" width="260" alt="Demo mode">

## Use it
1. [Open CRC Split in Circles](https://circles.gnosis.io/playground?url=https%3A%2F%2Fchenyiheng162-byte.github.io%2Fcrc-split%2F) and sign in.
2. Create a bill. Copy the link or show the QR code.
3. A friend opens it in Circles, checks the amount and the recipient, and pays. The payment shows up on your bill.

With one account you can already make a bill and use "Can a friend pay?" on it, which asks the live trust graph and sends nothing. A real payment needs two Circles accounts, because you cannot pay your own bill. If Circles finds no trust path between them, the page explains how to allow the friend's CRC.

## How it uses Circles
- Runs as a mini app in the Circles host (`@aboutcircles/miniapp-sdk`). The host wallet signs; the app holds no keys.
- Payments are trust-path transfers built with `TransferBuilder.constructAdvancedTransfer` (`@aboutcircles/sdk-transfers`).
- Each payment carries a CrcV2 transfer annotation `split:<bill id>`, or `split:<bill id>:<line>` on a bill with different amounts.
- "Paid" is counted only from the Hub `StreamCompleted` event of the annotated transaction, so a note alone cannot mark anyone as paid. The app has no server of its own. It reads payments through the public Circles endpoint, so the list is only as quick as that endpoint.
- A visitor without an account can open the host's create-account dialog from the bill page.
- The Circles pathfinder is asked how much can move from the payer to the organizer (`findPath`, at most 60 transfers) before the payer presses Pay. If that is less than the share, the button offers the part that works.
- The organizer can look up a friend by Circles name or address and see whether they can pay, before sending the link. Read-only.
- If there is no trust path, the payer is shown their address, and the organizer can trust it for 30 days (`Hub.trust`), with a plain-language warning first.

## Similar apps
Bill splitting in CRC is not a new idea. Circles Garage lists SplitCircles and Circles Splitter (`crc-split.vercel.app`, unrelated to this project despite the similar name), and there is also [SplitCircle](https://github.com/amelie81/splitcircle). SplitCircle keeps a running group ledger on its own server. CRC Split is for a single bill: the whole bill is in the link, there is no group to join and no server of ours, and "paid" is read from the chain.

## Limits
- Anyone with a bill link can see the bill and who paid (chain data is public). The title and the names on a bill travel in the link only, so use nicknames if you share it widely.
- Only the 500 most recent annotated transfers to the organizer are scanned, plus the payer's own. The page says so when there are more.
- On a bill with different amounts the payer picks the name. The page shows the paying address next to it, but nothing proves that the address belongs to that person.
- Two people paying the same share at the same moment can still overpay it.
- If the wallet reports an error for a payment that did go out, the app only learns about it from the chain. It reads the chain before every payment, but the indexer can be some seconds behind.
- A bill link is not signed. Someone who edits a link before passing it on can change the recipient, so check the name and address on the page.
- The "can pay" answers are a snapshot. Balances and trust change, and the pathfinder does not say whether trust or balance is the limit.
- One payment uses at most 60 transfers, because longer paths can need more gas than a block holds. When the CRC is spread over many tokens, the offered part can therefore be much less than the trust graph could move in several payments.
- Circles names are not unique, so the check shows the full address of each match (at most five).
- Payments made by plain ERC-20 wrapper transfers, outside this app, are not counted.
- Signing has only been exercised against a mock host and `eth_call` simulation, not yet with a real wallet.

## Run and test
```bash
npm ci
npm test            # logic and page flow, offline, with a fake wallet and chain
npm run test:pages  # build + headless Chrome at 375 px, no outside network: demo, 0.1 link, long names, layout checks
npm run test:host   # build + headless Chrome against a mock Circles host; nothing is signed or sent
npm run test:live   # read-only against Gnosis mainnet: verifies annotated transfers and simulates a payment with eth_call
npm run video       # records public/demo.mp4 from the demo (needs ffmpeg)
npm run dev         # preview
npm run build
```

## New in 0.4
- **Can a friend pay?** The organizer types a Circles name or address and sees whether that person can pay a share now, before the link goes out. If not, the address can be put into the "allow" form in one tap.
- **Pay the part that works:** a payer whose share is larger than what Circles can move is offered the possible part ("Pay 8 of 12 CRC") and asked for the rest later. In 0.3 the payment failed with a technical message.
- **No dead button:** a payer without any trust path sees that before pressing Pay, with the message for the organizer right there. This also works when they open the link first and sign in after.
- **Payments that fit in a block:** the pathfinder is asked for at most 60 transfers. Without that limit it could answer a share with over a thousand of them, and such a payment can never be sent.

## New in 0.3.2
- Inside Circles but signed out, the form says where to sign in before you create a bill. It used to say "Open this app inside Circles", which was no help there.
- The demo shows Ben's earlier part payment on the list before it is his turn, and says where it came from.
- The start page says what is different here, what friends need, and what has not been tested with a real wallet. A payer who opens a bill link sees that last point next to the Pay button.

## New in 0.3.1
- The bill page names who still has to pay and how much, and says when a bill is settled.
- A payer without a trust path gets one button that copies a message for the organizer, with the full address in it.

## New in 0.3
- **The check button never pays:** in 0.2, "Check my last payment" could send a new payment when the old one confirmed at that moment and another name was selected. It now only reports what happened to the old one.
- **The amount on the button is the amount sent:** if the open amount changes while the payer looks at it, nothing is sent until they have seen the new one.
- **A slow payment stays blocked** until the chain gives an answer. It is given up after an hour, and only if the network does not know it.
- **Stricter links:** two people with the same name are refused, also with hidden characters, and so are amounts below 0.01 CRC.
- **Payments that cannot be assigned are shown:** one transaction with several notes is listed as "not counted" instead of being skipped silently.
- **Long histories:** when the organizer has more than 500 annotated transfers, the payer's own transfers are read as well.
- **Full demo:** make a bill, pay as two friends, see it settled.
- **Phone layout:** the main action is on the first screen, and a test checks overflow, button height, font size and contrast at 375 px. The form shows what each person pays, including rounding.

## New in 0.2
- **Different amounts:** type one `Name amount` per line (up to 12). The payer picks a name and pays that line. Anyone can cover a line for someone else.
- **Pay only what is left:** someone who paid part of a share is asked for the rest, and a settled share cannot be paid again by mistake. The list is read again right before the wallet opens.
- **No second payment after a slow confirmation:** a payment sent from this device is remembered, also after a reload. Once mined it counts at once, even if the indexer is behind.
- **One payment settles one bill:** 0.1 could count one transaction with two notes for two bills.
- **Safer trust button:** a trust that already runs for longer is left alone. The Hub replaces the old expiry, so the 30-day button could have cut an open-ended trust short. Success is read from the Hub `Trust` event.
- **Live list and names:** the organizer's open bill checks the chain every 30 seconds, and payers are listed with their Circles profile name.
- **Your bills** are listed on your device, and one button copies a **reminder** with who still owes what.

Links made with 0.1 or 0.2 keep their amounts. A 0.2 link is refused only if two names on it look the same.

MIT licensed. Built with AI assistance.
