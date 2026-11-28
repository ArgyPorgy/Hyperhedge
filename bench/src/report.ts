/**
 * Pull loop latency from the HyperHedge API and write a markdown + JSON report.
 *
 *   API_URL=http://localhost:8787 pnpm --filter @hyperhedge/bench report
 *
 * Writes:
 *   docs/runs/latency-<stamp>.json
 *   docs/LATENCY.md  (regenerated summary table; raw runs stay in docs/runs/)
 */
import { mkdirSync, writeFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fmtMs, type ApiLoop, type ApiLoopStats, type Page } from "@hyperhedge/shared";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const API = (process.env.API_URL ?? "http://localhost:8787").replace(/\/$/, "");
const RUN_DIR = path.resolve(ROOT, "docs/runs");
const WINDOW = process.env.HH_WINDOW ?? "24h";

mkdirSync(RUN_DIR, { recursive: true });

async function get<T>(p: string): Promise<T> {
  const res = await fetch(`${API}${p}`);
  if (!res.ok) throw new Error(`${p} → ${res.status}`);
  return (await res.json()) as T;
}

function pct(values: number[], p: number): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1);
  return s[i] ?? null;
}

async function main() {
  const config = await get<{ demo: boolean; network: string; deployment: { complete: boolean; missing: string[] } }>(
    "/v1/config",
  );
  const stats = await get<ApiLoopStats>(`/v1/loops/stats?window=${WINDOW}`);

  const loops: ApiLoop[] = [];
  let before = "";
  for (let i = 0; i < 20; i++) {
    const page = await get<Page<ApiLoop>>(`/v1/loops?limit=50${before ? `&before=${before}` : ""}`);
    loops.push(...page.items);
    if (!page.next) break;
    before = page.next;
  }

  const filled = loops.filter((l) => l.status === "filled" || l.status === "partial");
  const legs = {
    originToReactive: filled.map((l) => l.legs.originToReactive).filter((x): x is number => x != null),
    reactiveToCallback: filled.map((l) => l.legs.reactiveToCallback).filter((x): x is number => x != null),
    callbackToFill: filled.map((l) => l.legs.callbackToFill).filter((x): x is number => x != null),
    total: filled.map((l) => l.legs.total).filter((x): x is number => x != null),
  };

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const payload = {
    generatedAt: new Date().toISOString(),
    api: API,
    network: config.network,
    demo: config.demo,
    deployment: config.deployment,
    window: WINDOW,
    stats,
    sample: {
      loops: loops.length,
      filled: filled.length,
      observedShare: stats.observedShare,
      legs: Object.fromEntries(
        Object.entries(legs).map(([k, v]) => [
          k,
          { n: v.length, p50: pct(v, 50), p95: pct(v, 95), max: v.length ? Math.max(...v) : null },
        ]),
      ),
    },
    loops: filled.map((l) => ({
      id: l.id,
      strategyId: l.strategyId,
      seq: l.seq,
      status: l.status,
      originTx: l.originTx,
      reactiveTx: l.reactiveTx,
      callbackTx: l.callbackTx,
      fillHash: l.fillHash,
      legs: l.legs,
      observed: l.legs.observed,
    })),
  };

  const jsonPath = path.join(RUN_DIR, `latency-${stamp}.json`);
  writeFileSync(jsonPath, `${JSON.stringify(payload, null, 2)}\n`);

  const row = (name: string, s: { n: number; p50: number | null; p95: number | null; max: number | null }) =>
    `| ${name} | ${s.n} | ${fmtMs(s.p50)} | ${fmtMs(s.p95)} | ${fmtMs(s.max)} |`;

  const prior = readdirSync(RUN_DIR)
    .filter((f) => f.startsWith("latency-") && f.endsWith(".json"))
    .sort()
    .reverse()
    .slice(0, 10);

  const sourceNote = config.demo
    ? "Source: API demo dataset (`HH_DEMO=1`). Numbers exercise the report pipeline; they are not live mainnet observations."
    : config.deployment.complete
      ? "Source: live indexed loops from the deployed network."
      : "Source: API. Deployment incomplete — treat figures as provisional until contracts are live.";

  const md = `# Latency

${sourceNote}

Generated \`${payload.generatedAt}\` from \`${API}\` window \`${WINDOW}\`.

## Summary (${WINDOW})

| Leg | n | p50 | p95 | max |
| --- | ---: | ---: | ---: | ---: |
${row("Origin → Reactive", stats.legs.originToReactive)}
${row("Reactive → Callback", stats.legs.reactiveToCallback)}
${row("Callback → Fill", stats.legs.callbackToFill)}
${row("Total", stats.legs.total)}

Observed share: ${(stats.observedShare * 100).toFixed(0)}%. Chain timestamps are second-resolution lower bounds; observer first-seen ms (when present) are preferred.

## Method

1. \`bench/src/observer.ts\` watches new heads on Base, Reactive, HyperEVM (or Base Sepolia + Lasna) and Hyperliquid \`userFills\`, writing JSONL under \`docs/runs/\`.
2. The API joins origin / reactive / callback receipts and fills into loops (\`/v1/loops\`, \`/v1/loops/stats\`).
3. \`bench/src/report.ts\` pulls stats + settled loops and regenerates this file.

Natural runs: live canary strategy on the real pool.
Synthetic runs: registration / param edits, N ≥ 50, alternating direction, $11–15 notionals.
Testnet: Lasna mirror with scripted swaps, N ≥ 100.

## Latest raw run

\`${path.relative(ROOT, jsonPath)}\` — ${filled.length} settled loops in the pull (${loops.length} total rows).

## Recent reports

${prior.map((f) => `- \`docs/runs/${f}\``).join("\n") || "_none yet_"}
`;

  writeFileSync(path.join(ROOT, "docs/LATENCY.md"), md);
  console.log(`wrote ${path.relative(ROOT, jsonPath)}`);
  console.log(`wrote docs/LATENCY.md`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
