# Architecture

Keeperless delta-neutral Uniswap v3 LP. A Reactive contract watches a Base position and keeps a Hyperliquid ETH perp short sized to it via CoreWriter on HyperEVM. Indexer, API and UI are read-only: removing them does not change a single hedge.

## Loop

```
Base pool / vault log
        │  Reactive subscription (Omni)
        ▼
HedgeReactive.react()          ← SystemContract.trigger on Reactive mainnet (1597)
        │  callbackV_1_0 → HyperEVM proxy
        ▼
HyperHedger.applyHedge         ← CoreWriter action 1 (limit order)
        │  delayed a few seconds on HyperCore
        ▼
Hyperliquid fill (cloid = strategyIndex<<64 | seq)
```

Omni has no separate RVM for log delivery: `react()` runs inside `SystemContract.trigger` on the Reactive chain, so the reactive leg has an ordinary transaction receipt.

## Contracts

| Package | Chain | Role |
| --- | --- | --- |
| `StrategyVault` | Base (8453) | Custodies the Uniswap NFT; register / pause / close / withdraw; emits strategy events |
| `HedgeReactive` | Reactive (1597) | Subscribes to pool + vault + cron; computes target short; never reverts in `react()` |
| `HedgerFactory` + `HyperHedger` | HyperEVM (999) | CREATE2 Hedger per strategy; CoreWriter orders; margin; owner escape hatches |
| Lasna mirror | Base Sepolia → Lasna → Base Sepolia `MockHedger` | Testnet hashes; same reactive code |

CREATE2 salt = `strategyId = keccak256(originChainId, vault, tokenId, owner)`. Hedger params and vault params are independent; effective mode is `max(reactiveMode, ownerMode)`.

## Sizing

`DeltaMath` maps pool √price → ETH exposure of the concentrated position (Q96). Target short = `hedgeBps/10000 * lpEth`, with a deadband (`bandSz`) and cooldown. Orders are absolute targets with per-seq `cloid`s; an inflight ledger absorbs CoreWriter delay. Size at oracle px; skip when pool/oracle diverge beyond `divergenceBps`.

## Off-chain (read-only)

| Component | Role |
| --- | --- |
| `indexer/` | Ponder 0.18 multichain: vault, reactive, engine, hedger, proxy events |
| `api/` | Hono REST + SSE; Hyperliquid fills/accounts; loop assembly; alerts |
| `web/` | Next.js App Router; wagmi writes for owner actions only |
| `bench/` | Head/fill observers + latency report generator |

## Trust boundaries

- Execution path: Base log → Reactive → HyperEVM → HyperCore. No API key, no keeper.
- Owner can `pause` / `close` / `withdraw` on Base and `ownerClose` / margin moves on HyperEVM without Reactive.
- Callback proxy can be griefed with unauthorized callbacks that still bill the Hedger; HYPE runway alerts cover this.
- Deployed addresses live in `contracts/deployments/*.json` (zeros until owner deploys). Env overrides: `HH_VAULT`, `HH_REACTIVE`, `HH_HEDGER_FACTORY`, …
