# Security

## Threat model

| Asset | Threat | Mitigation |
| --- | --- | --- |
| Uniswap NFT | Theft / lock | Vault custody; owner-only withdraw after close; guardian pause |
| HyperCore margin | Drain / liquidation | Caps ($50 margin, $100 LP); leverage clamp; `ownerClose`; Core→EVM withdraw paths fork-tested before live margin |
| Hedge correctness | Over/under hedge | Absolute targets + seq; inflight TTL; oracle sizing; divergence skip; heartbeat reconcile |
| REACT / HYPE balances | Debt stops callbacks | Runway alerts; permissionless `depositTo` / `coverDebt` |
| Callback billing | Unauthorized callbacks | Hedger auth checks proxy + reactive address; alerts on foreign callers |
| `react()` | Revert billed in full | Filter by returning; O(1) unknown-topic path; gas budget < 900k |

## Invariants (Foundry)

Enforced under random callback / vault handler sequences (`contracts/test/invariant`):

1. Custody matches strategy status (NFT held iff registered/paused/closed pending withdraw).
2. Protocol fee cut capped; no third-party fee recipient other than treasury.
3. Owner can always withdraw after close.
4. Per-pool strategy count consistent with live set.
5. Seq monotonic on Hedger; stale seq is a no-op.
6. Mode gates: closed/reduce-only never increase short.
7. Band and min notional clamps never exceeded on encoded orders.
8. `react()` does not revert on malformed or irrelevant logs (harness).

Local run (2026-11-28): **145 passed**, 0 failed (`forge test --no-match-path 'test/fork/*'`).

## Static analysis

| Tool | Scope | Status |
| --- | --- | --- |
| Foundry unit / fuzz / invariant | `contracts/test` excluding live forks | 145 passed |
| Slither 0.11.6 | `contracts/src` (deps filtered) | 98 detectors; first-party High: **0**; Medium: triaged below |
| Aderyn | optional | Not run; Slither + Foundry cover the surface |

```bash
cd contracts && forge test --no-match-path 'test/fork/*'
cd contracts && slither src --filter-paths 'lib/' --exclude-dependencies
```

Summary artifact: `docs/runs/slither-summary.md`.

### Slither triage (first-party Medium)

No High findings on `src/`.

| Check | Contracts | Disposition |
| --- | --- | --- |
| `reentrancy-no-eth` | `HedgeReactive`, `PingReactive`, `StrategyVault.withdraw` | **Accept.** External calls are to Reactive `SYSTEM` (subscribe / unsubscribe / `requestCallback`) or a gas-limited `this.collectForWithdraw`. No ETH/ERC-20 transfer to an attacker-controlled target; state updates are either before the call or idempotent under re-entry. Vault withdraw uses CEI + status gate. |
| `divide-before-multiply` | `HedgeEngine._clamp` | **Accept.** `equity * lev / 100` is intentional uint scaling; intermediate fits uint256; fuzz covers clamp bounds. |
| `incorrect-equality` | `HedgeReactive._requestHeartbeat` (`s == 0`) | **Accept.** Checks empty strategy / zero sentinel, not a balance. |
| `locked-ether` | `MirrorHedgerFactory.create` (payable) | **Accept.** Mirror factory accepts native for mock margin; withdraw paths exist on mock hedger. Mainnet factory uses USDC + separate HYPE funding. |
| `unused-return` | CoreWriter / SYSTEM calls | **Accept.** CoreWriter does not revert on order reject; return ignored; heartbeat reconciles. |
| `uninitialized-local` | various | Reviewed; defaults are intentional zero sentinels or assigned on all paths used. |
| `timestamp` | cooldowns | **Accept.** Reactive `block.timestamp` by design (Base 200 ms blocks make block-count cooldowns wrong). |
| `reentrancy-events` / naming / low-level-calls | informational / low | Style or event-after-call on SYSTEM; no fund loss. |

Any **new** High/Medium on `contracts/src/**` not listed here must be fixed or explicitly accepted in this file before mainnet deposit.

## Known limits

- Builder fees unavailable on CoreWriter → revenue on Base fees / USDC pulls only.
- No on-chain leverage action → exposure via margin sizing (cross).
- Lasna cannot reach HyperEVM → live hedge is mainnet; mirror ends on Base Sepolia.
- Origin reorg after Reactive delivery is undocumented; absolute targets self-correct next loop.
- Hackathon caps are constructor args, not governance-updatable in v1.
- Callback proxy may bill Hedgers for unauthorized callbacks; runway alerts + HYPE buffer.
