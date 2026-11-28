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
