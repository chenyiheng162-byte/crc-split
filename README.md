# CRC Split

Split a bill in CRC. The organizer enters a total and a head count, shares one link (or QR), and each friend pays their share inside Circles. The page lists who has paid, read from Gnosis Chain.

![Bill view](screenshots/bill.png)

Try it without a wallet: https://chenyiheng162-byte.github.io/crc-split/?demo (invented people, nothing is sent).

## How it uses Circles
- Runs as a mini app in the Circles host (`@aboutcircles/miniapp-sdk`). The host wallet signs; the app holds no keys.
- Payments are trust-path transfers built with `TransferBuilder.constructAdvancedTransfer` (`@aboutcircles/sdk-transfers`).
- Each payment carries a CrcV2 transfer annotation `split:<bill id>`.
- "Paid" is counted only from the Hub `StreamCompleted` event of the annotated transaction, so a fake annotation cannot mark anyone as paid. There is no backend.
- Before every payment the app reads the chain again. Someone who already paid cannot pay the same share twice, and a partial payer is asked only for the rest. A payment sent from this device is checked by its receipt, so the button stays locked while it confirms or while the indexer is behind.
- A visitor without an account can open the host's create-account dialog from the bill page.
- If there is no trust path, the payer is shown their address, and the organizer can trust it for 30 days (`Hub.trust`), with a plain-language warning first.

## Use it
Bills you create are kept on your device under "Your bills".

Open `https://circles.gnosis.io/playground?url=<deployed app url>`, create a bill and send the link to your friends.

## Run and test
```bash
npm ci
npm test            # pure logic, offline
npm run test:host   # build + headless Chrome against a mock Circles host; nothing is signed or sent
npm run test:live   # read-only against Gnosis mainnet: verifies annotated transfers and simulates a payment with eth_call
npm run dev         # preview
npm run build
```

## Limits
- Anyone with a bill link can see the bill and who paid (chain data is public). The title travels in the link only.
- Only the 500 most recent annotated transfers to the organizer are scanned.
- Payments made by plain ERC-20 wrapper transfers, outside this app, are not counted.
- Signing has only been exercised against a mock host and `eth_call` simulation, not yet with a real wallet.

MIT licensed. Built with AI assistance.
