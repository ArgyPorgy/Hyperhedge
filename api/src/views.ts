import {
  type ApiActivity,
  type ApiAlert,
  type ApiHealth,
  type ApiLoop,
  type ApiLoopStats,
  type ApiMarket,
  type ApiOverview,
  type ApiSeries,
  deploymentState,
  ETH_SZ_DECIMALS,
  histogram,
  legStats,
  type Page,
  percentile,
  priceFromSqrt,
  sqrtPriceAtTick,
  targetSz,
} from "@hyperhedge/shared";
import { runwayDays } from "./alerts";
import { type Db, ponderReady } from "./db";
import type { Env } from "./env";
import { queryLoops } from "./loops";
import { queryStrategies } from "./strategies";
import { hedgerKey, REACT_BURN_WINDOW_MS, runwayInput } from "./workers";

/** Indexer considered delayed when any chain's last indexed block is older than this. */
const INDEXER_DELAY_S = 90;

export const WINDOWS = { "1h": 3_600, "24h": 86_400, "7d": 604_800, "30d": 2_592_000, all: null } as const;
export type Window = keyof typeof WINDOWS;

// ------------------------------------------------------------------------------------------------
// Indexer and health
// ------------------------------------------------------------------------------------------------

/** Ponder checkpoints: timestamp (10) | chainId (16) | block (16) | txIndex (16) | type (1) | logIndex (16). */
export function parseCheckpoint(cp: string): { timestamp: number; chainId: number; block: number } {
  return {
    timestamp: Number(cp.slice(0, 10)),
    chainId: Number(cp.slice(10, 26)),
    block: Number(cp.slice(26, 42)),
  };
}

export async function indexerStatus(db: Db, env: Env, nowMs: number): Promise<ApiHealth["indexer"]> {
  if (!(await ponderReady(db, env.ponderSchema))) return { ready: false, delayed: true, chains: [] };
  const { rows } = await db.query<{ chain_name: string; chain_id: string; latest_checkpoint: string }>(
    `SELECT chain_name, chain_id::text, latest_checkpoint FROM ${env.ponderSchema}._ponder_checkpoint
     ORDER BY chain_name`,
  );
  const chains = rows.map((r) => {
    const cp = parseCheckpoint(r.latest_checkpoint);
    return {
      name: r.chain_name,
      chainId: Number(r.chain_id),
      block: cp.block,
      timestamp: cp.timestamp,
      lagS: Math.max(0, Math.round(nowMs / 1000 - cp.timestamp)),
    };
  });
  return {
    ready: true,
    delayed: chains.length === 0 || chains.some((c) => c.lagS > INDEXER_DELAY_S),
    chains,
  };
}

interface AlertSqlRow {
  id: string;
  kind: string;
  severity: ApiAlert["severity"];
  subject: string;
  strategy_id: string | null;
  message: string;
  detail: Record<string, unknown> | null;
  opened_ms: string;
  last_ms: string;
  closed_ms: string | null;
}

const toAlert = (r: AlertSqlRow): ApiAlert => ({
  id: r.id,
  kind: r.kind,
  severity: r.severity,
  subject: r.subject,
  strategyId: r.strategy_id,
  message: r.message,
  detail: r.detail,
  openedMs: Number(r.opened_ms),
  lastMs: Number(r.last_ms),
  closedMs: r.closed_ms == null ? null : Number(r.closed_ms),
});

export async function queryAlerts(
  db: Db,
  env: Env,
  q: { open?: boolean; strategyId?: string; sinceMs?: number; limit?: number },
): Promise<ApiAlert[]> {
  const params: unknown[] = [];
  const where = ["TRUE"];
  const add = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  if (q.open === true) where.push("closed_ms IS NULL");
  if (q.open === false) where.push("closed_ms IS NOT NULL");
  if (q.strategyId) where.push(`strategy_id = ${add(q.strategyId.toLowerCase())}`);
  if (q.sinceMs != null) where.push(`opened_ms >= ${add(q.sinceMs)}`);
  const { rows } = await db.query<AlertSqlRow>(
    `SELECT id::text, kind, severity, subject, strategy_id, message, detail, opened_ms::text, last_ms::text,
       closed_ms::text
     FROM ${env.apiSchema}.alert WHERE ${where.join(" AND ")}
     ORDER BY opened_ms DESC LIMIT ${add(Math.min(q.limit ?? 100, 500))}`,
    params,
  );
  return rows.map(toAlert);
}

async function latestSample(db: Db, env: Env, key: string): Promise<string | null> {
  const { rows } = await db.query<{ value: string }>(
    `SELECT value FROM ${env.apiSchema}.chain_sample WHERE key = $1 ORDER BY time_ms DESC LIMIT 1`,
    [key],
  );
  return rows[0]?.value ?? null;
}

export async function health(db: Db, env: Env, nowMs = Date.now()): Promise<ApiHealth> {
  const { cfg } = env;
  const indexer = await indexerStatus(db, env, nowMs);
  const { rows: workerRows } = await db.query<{
    name: string;
    ok_ms: string | null;
    error: string | null;
    error_ms: string | null;
    interval_ms: number;
  }>(
    `SELECT name, ok_ms::text, error, error_ms::text, interval_ms FROM ${env.apiSchema}.worker ORDER BY name`,
  );
  const workers = workerRows.map((w) => {
    const okMs = w.ok_ms == null ? null : Number(w.ok_ms);
    return {
      name: w.name,
      okMs,
      error: w.error,
      errorMs: w.error_ms == null ? null : Number(w.error_ms),
      stale: okMs == null || nowMs - okMs > Math.max(3 * w.interval_ms, 60_000),
    };
  });

  const reactiveRunway = await runwayInput(
    db,
    env.apiSchema,
    ["react:balance", "react:reserves"],
    "react:debt",
    REACT_BURN_WINDOW_MS,
  );
  let state = { callbacks_paused: false, blacklisted: false };
  let subscriptions = 0;
  const hedgers: ApiHealth["hedgers"] = [];
  if (indexer.ready) {
    const p = env.ponderSchema;
    const { rows } = await db.query<{ callbacks_paused: boolean; blacklisted: boolean }>(
      `SELECT callbacks_paused, blacklisted FROM ${p}.reactive_state WHERE id = 'reactive'`,
    );
    if (rows[0]) state = rows[0];
    const { rows: subs } = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM ${p}.subscription WHERE active`,
    );
    subscriptions = Number(subs[0]?.n ?? 0);
    const { rows: hs } = await db.query<{ address: string; strategy_id: string }>(
      `SELECT h.address, h.strategy_id FROM ${p}.hedger h
       LEFT JOIN ${p}.strategy s ON s.id = h.strategy_id
       WHERE s.status IS NULL OR s.status <> 'withdrawn' ORDER BY h.created_at`,
    );
    for (const h of hs) {
      const r = await runwayInput(
        db,
        env.apiSchema,
        [hedgerKey(h.address, "balance"), hedgerKey(h.address, "reserves")],
        hedgerKey(h.address, "debt"),
      );
      hedgers.push({
        address: h.address,
        strategyId: h.strategy_id,
        balance: await latestSample(db, env, hedgerKey(h.address, "balance")),
        proxyReserves: await latestSample(db, env, hedgerKey(h.address, "reserves")),
        proxyDebt: r ? r.debtWei.toString() : null,
        burnPerDay: r?.burnPerDayWei?.toString() ?? null,
        runwayDays: r ? runwayDays(r) : null,
      });
    }
  }

  const [open, recent] = await Promise.all([
    queryAlerts(db, env, { open: true }),
    queryAlerts(db, env, { open: false, sinceMs: nowMs - 86_400_000, limit: 50 }),
  ]);

  return {
    network: env.network,
    nowMs,
    deployment: deploymentState(cfg),
    indexer,
    workers,
    reactive: {
      address: cfg.reactive,
      balance: await latestSample(db, env, "react:balance"),
      reserves: await latestSample(db, env, "react:reserves"),
      debt: await latestSample(db, env, "react:debt"),
      burnPerDay: reactiveRunway?.burnPerDayWei?.toString() ?? null,
      runwayDays: reactiveRunway ? runwayDays(reactiveRunway) : null,
      callbacksPaused: state.callbacks_paused,
      blacklisted: state.blacklisted,
      subscriptions,
    },
    hedgers,
    alerts: { open, recent },
  };
}

// ------------------------------------------------------------------------------------------------
// Overview and loop statistics
// ------------------------------------------------------------------------------------------------

const settled = (l: ApiLoop) => l.status === "filled" || l.status === "partial";

export async function overview(db: Db, env: Env, nowMs = Date.now()): Promise<ApiOverview> {
  const indexer = await indexerStatus(db, env, nowMs);
  const base: ApiOverview = {
    network: env.network,
    deployment: deploymentState(env.cfg),
    strategies: { active: 0, paused: 0, closed: 0, total: 0 },
    hedgedEth: 0,
    hedgedUsd: null,
    netDeltaEth: 0,
    equityUsd: null,
    pnl24h: { feesUsd: null, hedgeRealizedUsd: 0, hedgeUnrealizedUsd: 0, tradingFeesUsd: 0, fundingUsd: 0 },
    priceUsd: null,
    loops24h: 0,
    latency24h: { p50: null, p95: null, n: 0 },
    lastLoop: null,
    openAlerts: 0,
    indexerDelayed: indexer.delayed,
  };
  const { rows: px } = await db.query<{ sqrt_p: string; oracle_px: number | null }>(
    `SELECT sqrt_p, oracle_px FROM ${env.apiSchema}.price WHERE pool = $1 ORDER BY time_ms DESC LIMIT 1`,
    [env.cfg.pool.toLowerCase()],
  );
  base.priceUsd = px[0] ? priceFromSqrt(BigInt(px[0].sqrt_p)) : null;
  const alerts = await queryAlerts(db, env, { open: true });
  base.openAlerts = alerts.length;
  if (!indexer.ready) return base;

  const strategies = await queryStrategies(db, env, {}, { nowMs });
  let equity = 0;
  let equityKnown = false;
  for (const s of strategies) {
    base.strategies.total++;
    if (s.status === "active") base.strategies.active++;
    else if (s.status === "paused") base.strategies.paused++;
    else base.strategies.closed++;
    if (s.status === "withdrawn") continue;
    base.hedgedEth += s.delta.hedgeEth ?? 0;
    base.netDeltaEth += s.delta.netEth ?? 0;
    const margin =
      s.account?.accountValue ?? (s.snapshot.accountValue ? Number(s.snapshot.accountValue) / 1e6 : null);
    if (s.delta.lpUsd != null || margin != null) {
      equityKnown = true;
      equity += (s.delta.lpUsd ?? 0) + (margin ?? 0);
    }
  }
  base.hedgedUsd = base.priceUsd != null ? base.hedgedEth * base.priceUsd : null;
  base.equityUsd = equityKnown ? equity : null;
  base.pnl24h = await pnl24h(db, env, nowMs, base.priceUsd);
  const day = await queryLoops(db, env, { sinceTs: Math.floor(nowMs / 1000) - 86_400, limit: 5_000 }, nowMs);
  base.loops24h = day.items.length;
  const totals = day.items
    .filter(settled)
    .map((l) => l.legs.total)
    .filter((v): v is number => v != null);
  base.latency24h = { p50: percentile(totals, 50), p95: percentile(totals, 95), n: totals.length };
  base.lastLoop = day.items[0] ?? (await queryLoops(db, env, { limit: 1 }, nowMs)).items[0] ?? null;
  return base;
}

async function pnl24h(
  db: Db,
  env: Env,
  nowMs: number,
  priceUsd: number | null,
): Promise<ApiOverview["pnl24h"]> {
  const a = env.apiSchema;
  const p = env.ponderSchema;
  const since = nowMs - 86_400_000;
  const { rows } = await db.query<{ realized: number | null; trading: number | null }>(
    `SELECT SUM(closed_pnl) AS realized, SUM(fee) AS trading FROM ${a}.fill WHERE time_ms >= $1 AND source <> 'mirror'`,
    [since],
  );
  const { rows: u } = await db.query<{ upnl: number | null }>(
    `SELECT SUM(unrealized_pnl) AS upnl FROM ${a}.account`,
  );
  const { rows: f } = await db.query<{ usdc: number | null }>(
    `SELECT SUM(usdc) AS usdc FROM ${a}.funding WHERE time_ms >= $1`,
    [since],
  );
  const { rows: c } = await db.query<{ a0: string | null; a1: string | null }>(
    `SELECT SUM((detail->>'amount0')::numeric - (detail->>'fee0')::numeric)::text AS a0,
            SUM((detail->>'amount1')::numeric - (detail->>'fee1')::numeric)::text AS a1
     FROM ${p}.activity WHERE action = 'collect' AND ts >= $1`,
    [Math.floor(since / 1000)],
  );
  const a0 = c[0]?.a0 != null ? Number(c[0].a0) / 1e18 : 0;
  const a1 = c[0]?.a1 != null ? Number(c[0].a1) / 1e6 : 0;
  return {
    feesUsd: priceUsd != null ? a1 + a0 * priceUsd : null,
    hedgeRealizedUsd: rows[0]?.realized ?? 0,
    hedgeUnrealizedUsd: u[0]?.upnl ?? 0,
    // Hyperliquid reports fees paid as positive and rebates as negative.
    tradingFeesUsd: -(rows[0]?.trading ?? 0),
    fundingUsd: f[0]?.usdc ?? 0,
  };
}

export async function market(db: Db, env: Env, nowMs = Date.now()): Promise<ApiMarket> {
  const pool = env.cfg.pool.toLowerCase();
  const { rows } = await db.query<{
    t: string;
    sqrt_p: string;
    tick: number;
    oracle_px: number | null;
    mark_px: number | null;
    funding_rate: number | null;
  }>(
    `SELECT time_ms::text AS t, sqrt_p::text, tick, oracle_px, mark_px, funding_rate FROM ${env.apiSchema}.price
     WHERE pool = $1 AND time_ms >= $2 ORDER BY time_ms`,
    [pool, nowMs - 86_400_000],
  );
  const last = rows.at(-1);
  return {
    pool: env.cfg.pool,
    priceUsd: last ? priceFromSqrt(BigInt(last.sqrt_p)) : null,
    tick: last?.tick ?? null,
    oraclePx: last?.oracle_px ?? null,
    markPx: last?.mark_px ?? null,
    fundingRate: last?.funding_rate ?? null,
    series: thin(
      rows.map((r) => ({ t: Number(r.t), px: priceFromSqrt(BigInt(r.sqrt_p)) })),
      720,
    ),
  };
}

export async function loopStats(
  db: Db,
  env: Env,
  window: Window,
  strategyId?: string,
  nowMs = Date.now(),
): Promise<ApiLoopStats> {
  const span = WINDOWS[window];
  const { items } = await queryLoops(
    db,
    env,
    { strategyId, sinceTs: span == null ? undefined : Math.floor(nowMs / 1000) - span, limit: 5_000 },
    nowMs,
  );
  const byStatus: Record<string, number> = {};
  for (const l of items) byStatus[l.status] = (byStatus[l.status] ?? 0) + 1;
  const done = items.filter(settled);
  const totals = done.map((l) => l.legs.total).filter((v): v is number => v != null);
  return {
    window,
    count: items.length,
    byStatus,
    legs: {
      originToReactive: legStats(items.map((l) => l.legs.originToReactive)),
      reactiveToCallback: legStats(items.map((l) => l.legs.reactiveToCallback)),
      callbackToFill: legStats(done.map((l) => l.legs.callbackToFill)),
      total: legStats(totals),
    },
    histogram: histogram(totals).map((b) => ({ ...b, upper: Number.isFinite(b.upper) ? b.upper : null })),
    observedShare: items.length ? items.filter((l) => l.legs.observed).length / items.length : 0,
  };
}

// ------------------------------------------------------------------------------------------------
// Activity and chart series
// ------------------------------------------------------------------------------------------------

export async function activityFeed(
  db: Db,
  env: Env,
  q: { owner?: string; strategyId?: string; before?: string; limit?: number },
): Promise<Page<ApiActivity>> {
  if (!(await ponderReady(db, env.ponderSchema))) return { items: [], next: null };
  const p = env.ponderSchema;
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 200);
  const params: unknown[] = [];
  const add = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  const filters: string[] = ["TRUE"];
  if (q.owner) {
    const o = add(q.owner.toLowerCase());
    filters.push(`(owner = ${o} OR strategy_id IN (SELECT id FROM ${p}.strategy WHERE owner = ${o}))`);
  }
  if (q.strategyId) filters.push(`strategy_id = ${add(q.strategyId.toLowerCase())}`);
  if (q.before) {
    const i = q.before.indexOf(":");
    const ts = Number(q.before.slice(0, i));
    if (i > 0 && Number.isFinite(ts)) filters.push(`(ts, id) < (${add(ts)}, ${add(q.before.slice(i + 1))})`);
  }
  const { rows } = await db.query<{
    id: string;
    chain_id: number;
    owner: string | null;
    strategy_id: string | null;
    action: string;
    tx_hash: string;
    ts: number;
    detail: Record<string, unknown> | null;
  }>(
    `SELECT * FROM (
       SELECT id, chain_id, owner, strategy_id, action, tx_hash, ts, detail::jsonb AS detail FROM ${p}.activity
       UNION ALL
       SELECT id, chain_id, NULL, strategy_id, kind, tx_hash, ts, detail::jsonb FROM ${p}.incident
     ) x WHERE ${filters.join(" AND ")}
     ORDER BY ts DESC, id DESC LIMIT ${add(limit + 1)}`,
    params,
  );
  const items = rows.slice(0, limit).map((r) => ({
    id: r.id,
    chainId: r.chain_id,
    owner: r.owner,
    strategyId: r.strategy_id,
    action: r.action,
    txHash: r.tx_hash,
    ts: r.ts,
    detail: r.detail,
  }));
  const last = items.at(-1);
  return { items, next: rows.length > limit && last ? `${last.ts}:${last.id}` : null };
}

/** Evenly thins a time-sorted series to at most n points, keeping the last one. */
export function thin<T>(xs: T[], n: number): T[] {
  if (xs.length <= n) return xs;
  const step = xs.length / n;
  const out: T[] = [];
  for (let i = 0; i < n - 1; i++) out.push(xs[Math.floor(i * step)] as T);
  out.push(xs[xs.length - 1] as T);
  return out;
}

export async function strategySeries(
  db: Db,
  env: Env,
  id: string,
  window: Window,
  nowMs = Date.now(),
): Promise<ApiSeries | null> {
  const [s] = await queryStrategies(db, env, { id }, { nowMs });
  if (!s) return null;
  const span = WINDOWS[window] ?? 30 * 86_400;
  const sinceMs = Math.max(nowMs - span * 1000, s.createdAt * 1000 - 3_600_000);
  const a = env.apiSchema;
  const p = env.ponderSchema;

  const { rows: priceRows } = await db.query<{ t: string; sqrt_p: string }>(
    `SELECT time_ms::text AS t, sqrt_p::text AS sqrt_p FROM ${a}.price WHERE pool = $1 AND time_ms >= $2
     UNION ALL
     SELECT (ts::bigint * 1000)::text, sqrt_p::text FROM ${p}.origin_log
     WHERE pool = $1 AND kind = 'swap' AND ts >= $2 / 1000 AND sqrt_p IS NOT NULL
     ORDER BY 1`,
    [s.pool.toLowerCase(), sinceMs],
  );
  const L = BigInt(s.liquidity);
  const sa = sqrtPriceAtTick(s.tickLower);
  const sb = sqrtPriceAtTick(s.tickUpper);
  const prices = thin(
    priceRows.map((r) => ({ t: Number(r.t), sqrt: BigInt(r.sqrt_p) })).sort((x, y) => x.t - y.t),
    600,
  );

  const { rows: hist } = await db.query<{ t: string; szi: number; av: number }>(
    `SELECT time_ms::text AS t, szi, account_value AS av FROM ${a}.account_history
     WHERE hedger = $1 AND time_ms >= $2 ORDER BY time_ms`,
    [s.hedger.toLowerCase(), sinceMs],
  );
  const { rows: snaps } = await db.query<{ ts: number; szi: string; account_value: string }>(
    `SELECT ts, szi::text, account_value::text FROM ${p}.snapshot WHERE strategy_id = $1 AND ts >= $2 ORDER BY ts`,
    [s.id, Math.floor(sinceMs / 1000)],
  );
  const hedge = [
    ...hist.map((r) => ({ t: Number(r.t), szi: r.szi })),
    ...snaps.map((r) => ({ t: r.ts * 1000, szi: Number(r.szi) / 10 ** ETH_SZ_DECIMALS })),
  ].sort((x, y) => x.t - y.t);
  const equity = (
    hist.length
      ? hist.map((r) => ({ t: Number(r.t), usd: r.av }))
      : snaps.map((r) => ({ t: r.ts * 1000, usd: Number(r.account_value) / 1e6 }))
  ).sort((x, y) => x.t - y.t);

  const { items } = await queryLoops(
    db,
    env,
    { strategyId: s.id, sinceTs: Math.floor(sinceMs / 1000), limit: 500 },
    nowMs,
  );

  return {
    price: prices.map((x) => ({ t: x.t, px: priceFromSqrt(x.sqrt) })),
    // Target over time at the current liquidity and hedge ratio.
    target: prices.map((x) => ({
      t: x.t,
      eth: Number(targetSz(L, sa, sb, x.sqrt, s.params.hedgeBps)) / 1e8,
    })),
    hedge: thin(hedge, 600),
    equity: thin(equity, 600),
    loops: items
      .map((l) => ({
        t: (l.reactiveTs ?? l.callbackTs ?? 0) * 1000,
        seq: l.seq,
        status: l.status,
        kind: l.kind,
      }))
      .reverse(),
  };
}
