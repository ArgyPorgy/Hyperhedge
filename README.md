# HyperHedge

Delta-neutral Uniswap v3 LP on Base. A Reactive contract sizes a Hyperliquid ETH perp short via CoreWriter on HyperEVM. No keeper in the execution path.

```
Base Swap / vault event → HedgeReactive.react() → HyperHedger (CoreWriter) → HyperCore fill
```

## Packages

| Path | Role |
| --- | --- |
| `contracts/` | Foundry: vault, reactive, hedger, libs, tests |
| `packages/shared/` | ABIs, delta math, chain config, API types |
| `indexer/` | Ponder multichain indexer |
| `api/` | Hono REST + SSE, Hyperliquid poller, alerts |
| `web/` | Next.js UI (overview, wizard, strategy, loops, health) |
| `bench/` | Head/fill observers + latency report |
| `docs/` | Architecture, security, deploy, latency, submission |

## Quick start

```bash
pnpm install
pnpm contracts:test          # Foundry unit/fuzz/invariant (no live forks)
pnpm --filter @hyperhedge/shared test

# UI against seeded demo data (no deploy required)
cp api/.env.example api/.env   # set DATABASE_URL, HH_DEMO=1
pnpm --filter @hyperhedge/api exec tsx scripts/seed-demo.ts
pnpm --filter @hyperhedge/api start
pnpm --filter @hyperhedge/web dev
```

Deploy and verify on-chain: `docs/DEPLOY.md`.  
Architecture: `docs/ARCHITECTURE.md`.  
Security / invariants: `docs/SECURITY.md`.  
Latency method + tables: `docs/LATENCY.md`.  
Submission checklist: `docs/SUBMISSION.md`.

## Verify a loop

1. Base tx (Swap or vault event) on Basescan.
2. Reactive tx calling `react()` on Reactscan (chain 1597).
3. HyperEVM callback tx on HyperEVMScan.
4. HyperCore fill by `cloid` on [Hyperliquid explorer](https://app.hyperliquid.xyz/explorer).

Addresses: `contracts/deployments/mainnet.json`. Mainnet: HedgeReactive `0xebd2696c575142Cabc228Ad8D54EaA8a331C747C` (Reactive), StrategyVault `0xB01fb15fb1675b2252eBaFe435009e79148373E5` (Base), HedgerFactory `0x5a7E7B6e2B5dFeAbB956854E85B6949824cd2895` (HyperEVM). Loop hashes in `docs/SUBMISSION.md`.

## Caps (v1)

LP ≤ $100 · margin ≤ $50 · default hedge ratio 65% · Base WETH/USDC 0.05% only.

## License

MIT
