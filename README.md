# GIWA PUMP

A token launchpad for **GIWA Sepolia (chain ID 91342)** built on the Ammora
TypeScript SDK, following the
[launchpad builder guide](https://docs.ammora.org/#launchpad-builder).
Testnet only — no real funds, no mainnet deployment is claimed.

Project preferences: `{"name":"GIWA PUMP","preferredOwnerFeePercent":1}`

## What it does

- **Wallet connection** — injected wallet (MetaMask etc.), switch/add GIWA
  Sepolia automatically. A preview made for one account is discarded if the
  account changes.
- **Pinned deployment catalog** — every contract address comes from
  `giwaSepoliaAutoRouteDeployment` in the installed SDK; nothing is copied by
  hand. On load the app verifies the V4 core (registry, factory, graduation
  adapter, fee policy) against the chain at a specific block and refuses any
  other chain.
- **Fee presets from the approved launch configurations** — the app reads the
  most recent enabled on-chain Configs and derives the fee schedules actually
  in use. Only those presets can be selected; the app never invents a fee.
  Ammora's fee policy keeps 20% of every trade fee (read live from the policy
  contract), so the owner/partner share is a slice of the total fee. The
  preferred **1% owner fee is supported**: preset `200 bps total / Creator
  37.5% of non-protocol / 100 bps pool fee` (seen in enabled configs #240–241
  at the time of writing) pays the owner exactly 1.00% of each trade, the
  Creator 0.60%, and Ammora 0.40%. It is pre-selected when present in the
  scan; otherwise the operator picks another supported preset.
- **Operator Config registration** — clones a proven enabled template's
  supply/curve/graduation economics, points partner recipient, leftover
  receiver and partner LP allocation at the operator wallet, applies the
  chosen preset, simulates with `planCreateAmmoraV4Config`, and only then
  offers a signature.
- **Token creation** — name/symbol/metadata under a registered Config, with
  predicted token/curve addresses, creation fee, and an `eth_call` simulation
  in the preview. Token/curve identity is taken from the confirmed receipt.
- **Bonding-curve buys and sells** — loads curve state, quotes the configured
  market with `AmmoraV4LaunchCurveClient`, classifies the fill
  (full / graduation-boundary / partial / terminal-dust; the last two block
  signing), shows expected output, minimum received, fee amount and its
  protocol/Creator/partner split, exact-amount approvals (never unlimited),
  and the full transaction plan before any signature. Includes an ETH→WETH
  wrap preview, since buys spend WETH.
- **Graduation view** — status (active / ready to migrate / migrated),
  reserve vs threshold progress, canonical pool after migration, and a
  simulated `planMigrateAtBlock` preview when the curve is ready. The final
  buy and the migration are separate transactions, as the protocol requires.

**Preview-first rule:** every write is first shown as a transaction plan
(target, value, expected fees, gas estimate, signing order). Nothing is sent
until the operator clicks **Confirm & request wallet signature**. Each step
waits for its receipt; a failure stops the plan and submitted hashes are kept
for reconciliation instead of blind retries.

## Local setup

Requires Node 24 (the SDK guide's target) and a browser wallet.

```bash
cd giwa-pump
npm install --save-exact @ammora-protocol/sdk@0.4.4
npm ci --ignore-scripts   # installs the rest exactly as locked
npm run dev               # http://localhost:5173
```

Notes:

- The docs site still describes SDK 0.4.3; this project pins **0.4.4** as
  requested. The package has no install scripts; `--ignore-scripts` is used
  as a matter of policy for third-party code.
- Optional: copy `.env.example` to `.env` and set `VITE_GIWA_RPC_URL` to your
  own GIWA Sepolia RPC. The default public RPC
  (`https://sepolia-rpc.giwa.io`) is rate-limited and slow; expect the initial
  config scan to take under a minute.
- `npm run build` type-checks and produces `dist/`.
- `npm run verify:deployment` re-checks the pinned catalog against the live
  chain (read-only, no wallet).

## Testnet walkthrough

1. **Fund the wallet.** Add GIWA Sepolia (chain 91342, RPC
   `https://sepolia-rpc.giwa.io`, explorer `https://sepolia-explorer.giwa.io`)
   and get test ETH from <https://faucet.giwa.io>. Keep some ETH for gas;
   buys additionally need WETH (wrap in step 5).
2. **Connect** and confirm the header shows your address on chain 91342 and
   the deployment panel shows "Core verified".
3. **Pick the fee preset** (the exact 1% owner preset is pre-selected when
   found) and a **template** whose supply/graduation threshold suit you —
   e.g. a threshold of 0.05 WETH graduates quickly for testing; 4–6.5 WETH is
   closer to a real launch. Click **Preview Config registration**, read the
   plan, then **Confirm**. Save the `configId` from the activity log (the app
   also stores it locally).
4. **Create a token** under that configId: name, symbol, optional metadata
   URI. Preview shows supply, fees, creation fee and predicted addresses.
   Confirm; the token and bonding-curve addresses come from the receipt and
   are filled into the market section.
5. **Trade.** Load the market, wrap a little ETH to WETH (preview → confirm),
   then quote a small buy (e.g. 0.001 WETH). Check expected/minimum output and
   the fee split in the preview, confirm the exact approval (first time) and
   the swap. Sell a portion back the same way.
6. **Graduate.** Watch the progress bar. When buys push the quote reserve to
   the threshold, status becomes *Ready to migrate* — preview the migration,
   confirm, and the canonical pool address appears. Trading then belongs on
   that pool, not the curve.
7. **Fees.** Creator and partner shares accrue in the FeeVault and are claimed
   by each beneficiary with their own wallet (see the Ammora fee-sharing
   guide); a zero claimable balance is not a payment.

## Known limits

- The config scan reads the latest 90 configs; a preset used only by older
  configs will not be offered.
- Trade quotes were verified against the SDK client and a migrated curve's
  state; a live buy/sell needs your funded testnet wallet (by design — the app
  never holds keys).
- Post-graduation pool trading UI is out of scope; the graduation view links
  the canonical pool on the explorer.
