# Latency

Source: API demo dataset (`HH_DEMO=1`). Numbers exercise the report pipeline; they are not live mainnet observations.

Generated `2026-11-28T17:40:30.222Z` from `http://localhost:8787` window `24h`.

## Summary (24h)

| Leg | n | p50 | p95 | max |
| --- | ---: | ---: | ---: | ---: |
| Origin → Reactive | 62 | 2.00 s | 3.00 s | 3.10 s |
| Reactive → Callback | 62 | 2.46 s | 3.66 s | 3.77 s |
| Callback → Fill | 30 | 1.59 s | 2.90 s | 2.94 s |
| Total | 30 | 6.08 s | 7.59 s | 8.12 s |

Observed share: 84%. Chain timestamps are second-resolution lower bounds; observer first-seen ms (when present) are preferred.

## Method

1. `bench/src/observer.ts` watches new heads on Base, Reactive, HyperEVM (or Base Sepolia + Lasna) and Hyperliquid `userFills`, writing JSONL under `docs/runs/`.
2. The API joins origin / reactive / callback receipts and fills into loops (`/v1/loops`, `/v1/loops/stats`).
3. `bench/src/report.ts` pulls stats + settled loops and regenerates this file.

Natural runs: live canary strategy on the real pool.
Synthetic runs: registration / param edits, N ≥ 50, alternating direction, $11–15 notionals.
Testnet: Lasna mirror with scripted swaps, N ≥ 100.

## Latest raw run

`docs/runs/latency-2026-11-28T17-40-30-222Z.json` — 33 settled loops in the pull (65 total rows).

## Recent reports

- `docs/runs/latency-2026-11-28T17-40-30-222Z.json`
