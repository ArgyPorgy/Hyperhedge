# Deploy

Owner wallet required for all live deploys. Addresses in `contracts/deployments/*.json` stay zero until you run the scripts below and commit the outputs. Do not invent hashes.

## Prerequisites

- Foundry (`forge`, `cast`)
- Funded keys:
  - Base (8453) — vault deploy + gas for register
  - Reactive (1597) — REACT for `HedgeReactive` + subscription deposits
  - HyperEVM (999) — HYPE for factory/Hedger + callback proxy debt
  - (Mirror) Base Sepolia + Lasna
- RPC URLs in env (`RPC_8453`, `RPC_1597`, `RPC_999`, …)
- HyperCore account exists for each Hedger **before** CoreWriter orders (same-block init rejects)

## Mainnet order

```bash
# 1) Smoke: Reactive Cron → HyperEVM receiver (H0)
./contracts/script/smoke-h0.sh

# 2) Deploy vault, reactive, factory
./contracts/script/deploy-mainnet.sh
# writes contracts/deployments/mainnet.json

# 3) Generate ABIs + shared deployment bindings
pnpm abis

# 4) Fund Reactive contract (REACT runway ≥ 7 days)
# 5) Create Hedger via factory with USDC margin (≤ $50); wait one block
# 6) Confirm coreUserExists for the Hedger address
# 7) Register NFT on StrategyVault (≤ $100 LP)
# 8) Prove $5 Core→EVM withdraw round trip before larger margin
```

Scripts: `contracts/script/Deploy.s.sol`, `Strategy.s.sol`, `Smoke.s.sol`, `deploy-mainnet.sh`.

## Mirror (Lasna)

```bash
./contracts/script/deploy-mirror.sh
# Base Sepolia vault + mock pool → Lasna reactive → Base Sepolia MockHedger
```

Mirror does not touch HyperEVM. Use it for testnet loop hashes and UI E2E.

## Indexer / API / web

```bash
cp indexer/.env.example indexer/.env   # DATABASE_URL, RPCs, HH_* addresses
cp api/.env.example api/.env           # same DB; HH_DEMO=1 for seeded UI data
cp web/.env.example web/.env.local     # NEXT_PUBLIC_API_URL, NEXT_PUBLIC_HH_*

pnpm install
pnpm --filter @hyperhedge/indexer start
pnpm --filter @hyperhedge/api start
pnpm --filter @hyperhedge/web dev
```

Demo mode (`HH_DEMO=1`) seeds `hh_demo_*` schemas so the UI works before deploy. Demo txs are not on-chain.

## Post-deploy checklist

- [ ] `contracts/deployments/mainnet.json` non-zero; committed by owner
- [ ] `pnpm abis` regenerated
- [ ] H0 callback tx on HyperEVM
- [ ] First register → four hashes + fill by cloid
- [ ] Pause, close, Core→EVM withdraw
- [ ] Lasna mirror hashes in `docs/SUBMISSION.md`
- [ ] `bench` observer running; `docs/LATENCY.md` regenerated from live API

## Mainnet notes (first deploy)

Measured while deploying the live canary; addresses and hashes are in `docs/DEPLOYED.md`.

- **Reactive RPC fee cap.** `mainnet-rpc.rnk.dev` rejects any tx whose `gasLimit × maxFeePerGas` exceeds 1 REACT. `DeployReactive` (~4.35M gas) needs `--with-gas-price 105gwei --priority-gas-price 1gwei`; base fee is 100 gwei.
- **HyperEVM fees.** `forge create` / `forge script` need `--legacy` (the public RPC rejects `eth_feeHistory` ranges).
- **HyperCore activation costs 1 USDC per account.** HYPE sent to `0x2222…2222` from a missing Core user sits in `evmEscrows` until the account is activated. Activate the deployer with `CoreDepositWallet.deposit(≥1.1 USDC, spot)`, then send `evmUserModify {usingBigBlocks:true}` (the Python SDK's `use_big_blocks`). The factory (~5.3M gas) then lands in the next big block; switch back afterwards. Each Hedger also pays 1 USDC out of its first `create` deposit.
- **USDC Base → HyperEVM.** CCTP v2 standard transfer (`depositForBurn`, domain 19, `minFinalityThreshold` 2000, fee 0) took ~20 min; mint with `receiveMessage` on HyperEVM `0x81D40F21F12A8F0E3252Bccb954D722d4c464B64`.
- **Callback gas overhead.** The HyperEVM callback proxy keeps ~185k of the requested `gasLimit` for itself; the target gets roughly `gasLimit − 185k`. The first H0 deploy used `PingReactive.CALLBACK_GAS = 200_000`, so callbacks were delivered but `pong` OOG'd (`CallbackFailure`). Source is now `300_000` (≥ 215k needed for a successful replay). Redeploy PingReactive before re-running H0. `HedgeReactive.CALLBACK_GAS = 500_000` is fine: `applyHedge` on REGISTER uses ~175k.
- **REACT burn.** With one active strategy, `HedgeReactive` spends about 0.01 REACT per minute (Base pool swaps plus heartbeats), roughly 15 REACT/day. Top it up before it drains, or the contract goes into debt and stops reacting.
- **Minimum hedge.** `MIN_ORDER_USD6` is $12 at the limit price, so the LP's ETH leg × `hedgeBps` has to be ≥ ~$12.5. The canary uses 0.0086 WETH with `hedgeBps` 10000.
