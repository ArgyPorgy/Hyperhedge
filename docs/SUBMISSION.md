# Submission

Track: **Set It and Forget It** (Reactive Omni Buildathon / DoraHacks).

## Repo

- Public MIT: `https://github.com/ArgyPorgy/Hyperhedge`
- Clean clone: `pnpm install` then `pnpm contracts:test`, `pnpm --filter @hyperhedge/shared test`, API/web as in `docs/DEPLOY.md`

## Deployed addresses

All zeros until the owner runs `docs/DEPLOY.md`. Do not paste placeholder hashes.

| Network | Artifact |
| --- | --- |
| Mainnet | `contracts/deployments/mainnet.json` |
| Mirror | `contracts/deployments/mirror.json` |

| Contract | Mainnet | Mirror |
| --- | --- | --- |
| HedgeReactive | _pending owner deploy_ | _pending_ |
| StrategyVault | _pending_ | _pending_ |
| HedgerFactory | _pending_ | _pending_ |
| PingReactive / PingReceiver (H0) | _pending_ | n/a |
| MockHedger | n/a | _pending_ |

Static (already known, not our deploy):

| Piece | Address |
| --- | --- |
| Base WETH/USDC 0.05% pool | `0xd0b53D9277642d899DF5C87A3966A349A798F224` |
| Base NPM | `0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1` |
| HyperEVM callback proxy | `0x754120EC7a6eF81E4c5c835AA603C63Da64693E6` |
| CoreWriter | `0x3333333333333333333333333333333333333333` |

## Loop hashes

Fill after first live / mirror loops. One row = one `(strategyId, seq)`.

| seq | Base (origin) | Reactive | HyperEVM (callback) | HyperCore fill | Notes |
| --- | --- | --- | --- | --- | --- |
| — | — | — | — | — | Awaiting deploy |

Lasna mirror rows go in a second table once `deploy-mirror.sh` has run.

## Latency

See `docs/LATENCY.md`. Demo API figures are labeled as demo; replace with observer runs after mainnet canary (N ≥ 50).

## Web

Local: `pnpm --filter @hyperhedge/web dev` → `http://localhost:3000`  
Hosted URL: _pending owner deploy_

## Checklist

- [x] Public MIT repo
- [x] Contracts + Foundry tests (unit/fuzz/invariant)
- [x] Indexer, API, web, bench, docs
- [ ] Owner deploy addresses committed
- [ ] Mainnet loop hashes (4 legs + fill)
- [ ] Lasna mirror hashes
- [ ] Live `LATENCY.md` from observer (N ≥ 50)
- [ ] Demo video < 3 min
- [ ] DoraHacks form submitted
