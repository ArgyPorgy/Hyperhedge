# Submission

Track: **Set It and Forget It** (Reactive Omni Buildathon / DoraHacks).

## Repo

- Public MIT: `https://github.com/ArgyPorgy/Hyperhedge`
- Clean clone: `pnpm install` then `pnpm contracts:test`, `pnpm --filter @hyperhedge/shared test`, API/web as in `docs/DEPLOY.md`

## Deployed addresses

Mainnet deployed from `0x0d6840ee94b002891cdC3d64CA430248c851B214` (also vault admin, guardian and treasury for the canary). Mirror still pending.

| Network | Artifact |
| --- | --- |
| Mainnet | `contracts/deployments/mainnet.json` |
| Mirror | `contracts/deployments/mirror.json` |

| Contract | Mainnet | Mirror |
| --- | --- | --- |
| HedgeReactive (Reactive 1597) | [`0xebd2696c575142Cabc228Ad8D54EaA8a331C747C`](https://reactscan.net/address/0xebd2696c575142Cabc228Ad8D54EaA8a331C747C) | _pending_ |
| StrategyVault (Base 8453) | [`0xB01fb15fb1675b2252eBaFe435009e79148373E5`](https://basescan.org/address/0xB01fb15fb1675b2252eBaFe435009e79148373E5) | _pending_ |
| HedgerFactory (HyperEVM 999) | [`0x5a7E7B6e2B5dFeAbB956854E85B6949824cd2895`](https://hyperevmscan.io/address/0x5a7E7B6e2B5dFeAbB956854E85B6949824cd2895) | _pending_ |
| HyperHedger, strategy `0x5193f26e…359ecb` (HyperEVM 999) | [`0xF9d900D6585044cA1b410f193D1240eDFd73F6Cc`](https://hyperevmscan.io/address/0xF9d900D6585044cA1b410f193D1240eDFd73F6Cc) | n/a |
| PingReactive / PingReceiver (H0) | [`0x3Db2E5a16F2cbd929D329EF4F1D8A8F5E0766993`](https://reactscan.net/address/0x3Db2E5a16F2cbd929D329EF4F1D8A8F5E0766993) / [`0x774539D425eBb03495327b35352199fd0aa42880`](https://hyperevmscan.io/address/0x774539D425eBb03495327b35352199fd0aa42880) | n/a |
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
| 1 | [`0x94704b7a…1d666cb`](https://basescan.org/tx/0x94704b7ade146b75a6868ceddd4eb82ceb19e750ff802f2791487531f1d666cb) `StrategyRegistered`, LP #6703356 | [`0xc171733f…e956e6db`](https://reactscan.net/tx/0xc171733ff40256a9ead209cca53c2428ba3452e661356ce5c7f83933e956e6db) `react()` → `HedgeRequested` | [`0x38d0fc91…e37f42`](https://hyperevmscan.io/tx/0x38d0fc91e3eabca24d13837f5aee8eefff192dbd213feff3f4826da209e37f42) `applyHedge` → `HedgeOrderSent` | Open Short 0.0086 ETH @ 1619.6, cloid `0x00000000000000010000000000000001`, L1 `0xdbfcb803…862092ba` | REGISTER; Base block ts → fill ≈ 2.4 s |

Full hashes and every setup tx: see `docs/DEPLOYED.md`.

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
- [x] Owner deploy addresses committed
- [x] Mainnet loop hashes (register leg + fill; pause/close legs pending)
- [ ] Lasna mirror hashes
- [ ] Live `LATENCY.md` from observer (N ≥ 50)
- [ ] Demo video < 3 min
- [ ] DoraHacks form submitted
