import { readFileSync } from "node:fs";
import {
  type ApiHealth,
  type ApiLoop,
  type ApiLoopStats,
  type ApiOverview,
  type ApiStrategy,
  cloidHex,
  HedgeKind,
  type Page,
  snapTick,
  sqrtPriceAtTick,
  sqrtPriceFromUsd6,
  targetSz,
  tickForPrice,
} from "@hyperhedge/shared";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalBus } from "../src/bus";
import { apiDdl, createDb, type Db } from "../src/db";
import { loadEnv } from "../src/env";
import { createApp } from "../src/routes";
import { parseCheckpoint } from "../src/views";
import { runwayInput, Workers } from "../src/workers";

// Integration tests against a real Postgres: Ponder's tables (DDL captured from `ponder start`) plus the API's own.
const URL_ =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://hyperhedge:hyperhedge@localhost:5432/hyperhedge";

async function reachable(url: string): Promise<boolean> {
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 2_000 });
  try {
    await c.connect();
    await c.end();
    return true;
  } catch {
    return false;
  }
}

const online = await reachable(URL_);
const suffix = `${process.pid}_${Date.now() % 1_000_000}`;
const PONDER = `hh_t_ponder_${suffix}`;
const API = `hh_t_api_${suffix}`;

const NOW_S = Math.floor(Date.now() / 1000);
const T0 = NOW_S - 60;
const S = `0x${"ab".repeat(32)}`;
const OWNER = `0x${"22".repeat(20)}`;
const HEDGER = `0x${"11".repeat(20)}`;
const POOL = "0xd0b53d9277642d899df5c87a3966a349a798f224";
const tx = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
const cloid = (seq: number) => ((1n << 64n) | BigInt(seq)).toString();

const TICK_LOWER = snapTick(tickForPrice(1500), 10);
const TICK_UPPER = snapTick(tickForPrice(1800), 10);
const L = 30_000_000_000_000n;
const SQRT_P = sqrtPriceFromUsd6(1_650_000_000n);

const env = loadEnv({ HH_NETWORK: "mainnet", PONDER_SCHEMA: PONDER, API_SCHEMA: API, DATABASE_URL: URL_ });

function checkpoint(ts: number, chainId: number, block: number) {
  return `${ts}${String(chainId).padStart(16, "0")}${String(block).padStart(16, "0")}${"9".repeat(33)}`;
}

async function seed(db: Db) {
  const ddl = readFileSync(new URL("./fixtures/ponder-tables.sql", import.meta.url), "utf8").replaceAll(
    "__PONDER__",
    PONDER,
  );
  await db.query(`CREATE SCHEMA ${PONDER}`);
  await db.query(ddl);
  await db.query(apiDdl(API));

  const q = (sql: string, params: unknown[] = []) => db.query(sql, params);
  await q(
    `INSERT INTO ${PONDER}.strategy (id, owner, origin_chain_id, vault, pool, token_id, liquidity, tick_lower,
       tick_upper, hedger, hedge_bps, band_sz, cooldown, max_slip_bps, max_lev_x_100, close_on_pause, status,
       guardian_locked, last_sqrt_p, fees0, fees1, protocol_fees0, protocol_fees1, created_at, created_tx, updated_at)
     VALUES ($1, $2, 8453, $3, $4, 77, $5, $6, $7, $8, 6500, 1000000, 60, 50, 300, false, 'active', false, $9,
       0, 0, 0, 0, $10, $11, $10)`,
    [
      S,
      OWNER,
      `0x${"33".repeat(20)}`,
      POOL,
      L.toString(),
      TICK_LOWER,
      TICK_UPPER,
      HEDGER,
      SQRT_P.toString(),
      T0 - 600,
      tx(1),
    ],
  );
  await q(`INSERT INTO ${PONDER}.hedger VALUES ($1, $2, $3, 1, 300, 50, 75, 30, 10, 25000000, $4, $5)`, [
    HEDGER,
    S,
    OWNER,
    T0 - 700,
    tx(2),
  ]);

  const loop = (cols: Record<string, unknown>) => {
    const keys = Object.keys(cols);
    return q(
      `INSERT INTO ${PONDER}.loop (${keys.join(", ")}, updated_at) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}, 0)`,
      Object.values(cols),
    );
  };
  // seq 1: register, order sent five minutes ago, HyperCore never saw it.
  await loop({
    id: `${S}-1`,
    strategy_id: S,
    seq: 1,
    kind: HedgeKind.REGISTER,
    target: 2_000_000,
    sqrt_p: SQRT_P.toString(),
    origin_tx: tx(10),
    origin_log_index: 3,
    reactive_tx: tx(11),
    reactive_block: 80,
    reactive_ts: T0 - 300,
    reactive_callback_ix: 0,
    callback_chain_id: 999,
    callback_tx: tx(12),
    callback_block: 480,
    callback_ts: T0 - 298,
    cloid: cloid(1),
    is_buy: false,
    order_sz: 2_000_000,
    order_px: 160_000_000_000,
  });
  await q(`INSERT INTO ${API}.order_status VALUES ($1, $2, 'unknownOid', NULL, NULL, $3)`, [
    cloid(1),
    HEDGER,
    Date.now(),
  ]);
  // seq 2: rejected on price divergence.
  await loop({
    id: `${S}-2`,
    strategy_id: S,
    seq: 2,
    kind: HedgeKind.SWAP,
    target: 2_100_000,
    origin_tx: tx(20),
    origin_log_index: 1,
    reactive_tx: tx(21),
    reactive_block: 90,
    reactive_ts: T0 - 100,
    reactive_callback_ix: 0,
    callback_chain_id: 999,
    callback_tx: tx(22),
    callback_block: 490,
    callback_ts: T0 - 98,
    reject_reason: 6,
  });
  // seq 3: full loop with observer timestamps and two partial fills.
  await loop({
    id: `${S}-3`,
    strategy_id: S,
    seq: 3,
    kind: HedgeKind.SWAP,
    target: 2_040_000,
    origin_tx: tx(30),
    origin_log_index: 7,
    reactive_tx: tx(31),
    reactive_block: 100,
    reactive_ts: T0 + 10,
    reactive_callback_ix: 0,
    callback_chain_id: 999,
    callback_tx: tx(32),
    callback_block: 500,
    callback_ts: T0 + 12,
    cloid: cloid(3),
    is_buy: false,
    order_sz: 2_040_000,
    order_px: 164_000_000_000,
    expected_szi: -2_040_000,
  });
  await q(`INSERT INTO ${PONDER}.callback_post VALUES ($1, 0, 999, $2, NULL, 1000, $3)`, [
    tx(31),
    tx(32),
    T0 + 11,
  ]);
  await q(`INSERT INTO ${API}.tx_receipt VALUES (8453, $1, 900, $2, 152000, 0, 'ok', 0)`, [tx(30), T0 + 8]);
  await q(
    `INSERT INTO ${API}.block_seen VALUES (8453, 900, $1, 'bench'), (1597, 100, $2, 'bench'), (999, 500, $3, 'bench')`,
    [(T0 + 8) * 1000 + 300, (T0 + 10) * 1000 + 150, (T0 + 12) * 1000 + 600],
  );
  for (const [i, sz, ms] of [
    [1, 0.0104, (T0 + 13) * 1000 + 250],
    [2, 0.01, (T0 + 13) * 1000 + 400],
  ] as const) {
    await q(
      `INSERT INTO ${API}.fill (id, hedger, cloid, coin, side, px, sz, time_ms, hash, oid, source)
       VALUES ($1, $2, $3, 'ETH', 'A', $4, $5, $6, $7, 1, 'rest')`,
      [`hl:${HEDGER}:${i}`, HEDGER, cloid(3), 1649 + i, sz, ms, tx(33)],
    );
  }
  // seq 4: heartbeat whose callback is known only from the system contract's CallbackPosted.
  await loop({
    id: `${S}-4`,
    strategy_id: S,
    seq: 4,
    kind: HedgeKind.HEARTBEAT,
    target: 2_040_000,
    origin_tx: tx(40),
    origin_log_index: 0,
    reactive_tx: tx(41),
    reactive_block: 120,
    reactive_ts: T0 + 20,
    reactive_callback_ix: 1,
  });
  await q(`INSERT INTO ${PONDER}.callback_post VALUES ($1, 1, 999, $2, NULL, 1001, $3)`, [
    tx(41),
    tx(42),
    T0 + 21,
  ]);

  await q(`INSERT INTO ${API}.price VALUES ($1, $2, $3, 0, 1650.2, 1650.1, 0.0000125)`, [
    POOL,
    Date.now() - 5_000,
    SQRT_P.toString(),
  ]);
  await q(
    `INSERT INTO ${API}.account (hedger, time_ms, account_value, total_ntl_pos, margin_used, withdrawable, szi, raw)
     VALUES ($1, $2, 40, 33.66, 11.2, 28, -0.0204, '{}')`,
    [HEDGER, Date.now() - 3_000],
  );
  await q(
    `INSERT INTO ${PONDER}._ponder_checkpoint VALUES ('origin', 8453, $1, $1, $1), ('reactive', 1597, $2, $2, $2),
       ('dest', 999, $3, $3, $3)`,
    [checkpoint(NOW_S - 5, 8453, 900), checkpoint(NOW_S - 3, 1597, 125), checkpoint(NOW_S - 200, 999, 505)],
  );
  await q(
    `INSERT INTO ${PONDER}.activity VALUES ('a1', 8453, $1, $2, 'register', $3, $4, '{"tokenId":"77"}')`,
    [OWNER, S, tx(1), T0 - 600],
  );
  await q(
    `INSERT INTO ${PONDER}.incident VALUES ('i1', 'callback_failure', 999, $1, $2, $3, $4, '{"rvm":"0x00000000000000000000000000000000000000aa","seq":"9"}')`,
    [HEDGER, S, tx(50), T0 - 50],
  );
  await q(
    `INSERT INTO ${API}.alert (kind, severity, subject, strategy_id, message, opened_ms, last_ms)
     VALUES ('funding', 'info', $1, $1, 'Short paid $0.10 funding in 24 h', $2, $2)`,
    [S, Date.now() - 60_000],
  );
}

describe.skipIf(!online)("api against Postgres", () => {
  let db: Db;
  let bus: LocalBus;
  let app: ReturnType<typeof createApp>;
  const get = async <T>(path: string, status = 200): Promise<T> => {
    const res = await app.request(path);
    expect(res.status, path).toBe(status);
    return (await res.json()) as T;
  };

  beforeAll(async () => {
    db = createDb(URL_, 4);
    bus = new LocalBus();
    app = createApp({ db, env, bus });
    await seed(db);
  });

  afterAll(async () => {
    await db.query(`DROP SCHEMA IF EXISTS ${PONDER} CASCADE`);
    await db.query(`DROP SCHEMA IF EXISTS ${API} CASCADE`);
    await db.end();
  });

  it("returns loops newest first with every leg joined", async () => {
    const page = await get<Page<ApiLoop>>("/v1/loops");
    expect(page.items.map((l) => l.seq)).toEqual([4, 3, 2, 1]);
    expect(page.items.map((l) => l.status)).toEqual(["pending", "filled", "rejected", "missed"]);

    const full = page.items[1] as ApiLoop;
    expect(full.cloid).toBe(cloidHex((1n << 64n) | 3n));
    expect(full.originBlock).toBe(900);
    expect(full.fillSz).toBeCloseTo(0.0204, 10);
    expect(full.fillPx).toBeCloseTo((1650 * 0.0104 + 1651 * 0.01) / 0.0204, 8);
    expect(full.fillTimeMs).toBe((T0 + 13) * 1000 + 250);
    expect(full.legs).toEqual({
      originToReactive: 1_850,
      reactiveToCallback: 2_450,
      callbackToFill: 650,
      total: 4_950,
      observed: true,
    });

    const hb = page.items[0] as ApiLoop;
    expect(hb.originChainId).toBe(1597);
    expect(hb.callbackTx).toBe(tx(42));
    expect(hb.callbackChainId).toBe(999);
  });

  it("filters by status and pages with a cursor", async () => {
    const filled = await get<Page<ApiLoop>>("/v1/loops?status=filled");
    expect(filled.items.map((l) => l.seq)).toEqual([3]);
    const p1 = await get<Page<ApiLoop>>(`/v1/loops?strategy=${S}&limit=2`);
    expect(p1.items.map((l) => l.seq)).toEqual([4, 3]);
    expect(p1.next).not.toBeNull();
    const p2 = await get<Page<ApiLoop>>(
      `/v1/loops?strategy=${S}&limit=2&before=${encodeURIComponent(p1.next ?? "")}`,
    );
    expect(p2.items.map((l) => l.seq)).toEqual([2, 1]);
    expect(p2.next).toBeNull();
    const kinds = await get<Page<ApiLoop>>(`/v1/loops?kind=${HedgeKind.HEARTBEAT}`);
    expect(kinds.items.map((l) => l.seq)).toEqual([4]);
  });

  it("validates parameters and 404s unknown records", async () => {
    await get("/v1/loops?strategy=0x12", 400);
    await get("/v1/loops?limit=1000", 400);
    await get("/v1/loops?status=done", 400);
    await get(`/v1/loops/${S}/99`, 404);
    await get(`/v1/strategies/0x${"cd".repeat(32)}`, 404);
    const one = await get<ApiLoop>(`/v1/loops/${S}/3`);
    expect(one.status).toBe("filled");
  });

  it("computes latency percentiles over settled loops", async () => {
    const stats = await get<ApiLoopStats>("/v1/loops/stats?window=24h");
    expect(stats.count).toBe(4);
    expect(stats.byStatus).toEqual({ pending: 1, filled: 1, rejected: 1, missed: 1 });
    expect(stats.legs.total).toEqual({ n: 1, p50: 4_950, p95: 4_950, max: 4_950 });
    expect(stats.observedShare).toBe(0.25);
    expect(stats.histogram.find((b) => b.lower === 4_000)?.count).toBe(1);
  });

  it("derives the strategy's delta from the sampled pool price", async () => {
    const [s] = await get<ApiStrategy[]>(`/v1/strategies?owner=${OWNER}`);
    expect(s?.id).toBe(S);
    const expected =
      Number(targetSz(L, sqrtPriceAtTick(TICK_LOWER), sqrtPriceAtTick(TICK_UPPER), SQRT_P, 6500)) / 1e8;
    expect(s?.delta.targetEth).toBe(expected);
    expect(s?.delta.hedgeEth).toBeCloseTo(0.0204, 10);
    expect(s?.delta.priceUsd).toBeCloseTo(1650, 2);
    expect(s?.delta.inRange).toBe(true);
    expect(s?.delta.netEth).toBeCloseTo((s?.delta.lpEth ?? 0) - 0.0204, 10);
    expect(s?.delta.lpUsd).toBeGreaterThan(0);
    expect(s?.delta.rangeLowUsd).toBeLessThan(1500.5);
    expect(s?.delta.rangeHighUsd).toBeGreaterThan(1799.5);
    // Before HedgeReactive reports its bounds, they come from the same trigger math around the current price.
    expect(s?.delta.triggerLowUsd).toBeLessThan(1650);
    expect(s?.delta.triggerHighUsd).toBeGreaterThan(1650);
    expect(s?.lastLoop).toMatchObject({ seq: 4, status: "pending" });
    expect(s?.loops24h).toBe(4);
    expect(s?.openAlerts).toBe(1);
    expect(s?.params.maxLevX100).toBe(300);
    const series = await get<{ price: unknown[]; loops: { seq: number }[] }>(
      `/v1/strategies/${S}/series?window=24h`,
    );
    expect(series.price).toHaveLength(1);
    expect(series.loops.map((l) => l.seq)).toEqual([1, 2, 3, 4]);
  });

  it("reports indexer lag, deployment state and alerts", async () => {
    const h = await get<ApiHealth>("/v1/health");
    expect(h.indexer.ready).toBe(true);
    expect(h.indexer.delayed).toBe(true);
    expect(h.indexer.chains.find((c) => c.chainId === 999)?.lagS).toBeGreaterThanOrEqual(200);
    expect(h.deployment.complete).toBe(false);
    expect(h.alerts.open.map((a) => a.kind)).toEqual(["funding"]);
    expect(h.hedgers.map((x) => x.address)).toEqual([HEDGER]);
    expect(parseCheckpoint(checkpoint(1_800_000_000, 1597, 42))).toEqual({
      timestamp: 1_800_000_000,
      chainId: 1597,
      block: 42,
    });
  });

  it("summarizes the overview", async () => {
    const o = await get<ApiOverview>("/v1/overview");
    expect(o.strategies).toEqual({ active: 1, paused: 0, closed: 0, total: 1 });
    expect(o.loops24h).toBe(4);
    expect(o.latency24h).toEqual({ p50: 4_950, p95: 4_950, n: 1 });
    expect(o.hedgedEth).toBeCloseTo(0.0204, 10);
    expect(o.lastLoop?.seq).toBe(4);
    const [s] = await get<ApiStrategy[]>("/v1/strategies");
    expect(o.equityUsd).toBeCloseTo((s?.delta.lpUsd ?? 0) + 40, 6);
    expect(o.netDeltaEth).toBeCloseTo(s?.delta.netEth ?? Number.NaN, 10);
    expect(o.pnl24h.fundingUsd).toBe(0);
    const m = await get<{ priceUsd: number; series: unknown[] }>("/v1/market");
    expect(m.priceUsd).toBeCloseTo(1650, 2);
    expect(m.series).toHaveLength(1);
  });

  it("merges owner actions and incidents in the activity feed", async () => {
    const feed = await get<Page<{ action: string }>>(`/v1/activity?owner=${OWNER}`);
    expect(feed.items.map((a) => a.action)).toEqual(["callback_failure", "register"]);
    const cfg = await get<{ network: string; addresses: Record<string, string> }>("/v1/config");
    expect(cfg.network).toBe("mainnet");
    expect(cfg.addresses.pool?.toLowerCase()).toBe(POOL);
  });

  it("streams bus events over SSE, scoped to a strategy", async () => {
    const res = await app.request(`/v1/stream?strategy=${S}`);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let text = "";
    setTimeout(() => {
      bus.publish({ type: "loop", strategyId: `0x${"ef".repeat(32)}`, data: { seq: 99 } });
      bus.publish({ type: "loop", strategyId: S, data: { seq: 5 } });
    }, 50);
    while (!text.includes("event: loop")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    await reader.cancel();
    expect(text).toContain("event: ping");
    expect(text).toContain('data: {"seq":5}');
    expect(text).not.toContain('"seq":99');
  });

  it("keeps the earliest first-seen time for duplicate fills", async () => {
    const workers = new Workers(db, env, bus, {} as never, null, () => {});
    const row = {
      id: "hl:dup:1",
      hedger: HEDGER,
      cloid: null,
      coin: "ETH",
      side: "A",
      px: 1,
      sz: 1,
      timeMs: 1,
      hash: tx(60),
      oid: "1",
      fee: 0,
      feeToken: "USDC",
      closedPnl: 0,
      dir: "Open Short",
      startPosition: 0,
      crossed: true,
      source: "ws" as const,
    };
    await workers.insertFills([{ ...row, seenMs: 500 }]);
    await workers.insertFills([{ ...row, seenMs: 900 }]);
    await workers.insertFills([{ ...row, seenMs: null, source: "rest" }]);
    const { rows } = await db.query<{ seen_ms: string }>(
      `SELECT seen_ms FROM ${API}.fill WHERE id = 'hl:dup:1'`,
    );
    expect(rows[0]?.seen_ms).toBe("500");
  });

  it("measures burn from balance decreases and ignores top-ups", async () => {
    const t = Date.now() - 4 * 3_600_000;
    const samples: [number, bigint][] = [
      [t, 100n],
      [t + 3_600_000, 90n],
      [t + 7_200_000, 200n],
      [t + 10_800_000, 180n],
    ];
    for (const [ms, v] of samples) {
      await db.query(`INSERT INTO ${API}.chain_sample VALUES ('t:bal', $1, $2), ('t:debt', $1, 0)`, [
        ms,
        v.toString(),
      ]);
    }
    const r = await runwayInput(db, API, ["t:bal"], "t:debt");
    expect(r?.balanceWei).toBe(180n);
    // 30 wei spent over 3 hours -> 240 wei per day.
    expect(r?.burnPerDayWei).toBe(240n);
  });
});
