// Seeds a synthetic dataset for UI development, E2E tests and the demo recording. It writes to its own schemas
// (hh_demo_indexer, hh_demo_api) and is served with HH_DEMO=1, which the web app labels as demo data and links
// nothing to explorers. Nothing here is on-chain.
//
//   pnpm --filter @hyperhedge/api demo:seed           # 24 h of history
//   pnpm --filter @hyperhedge/api demo:seed --live    # history, then a new loop every 25 s

import { readFileSync } from "node:fs";
import {
  HedgeKind,
  makeCloid,
  minOrderSz,
  snapTick,
  sqrtPriceAtTick,
  sqrtPriceFromUsd6,
  targetSz,
  tickForPrice,
  valueInToken1,
} from "@hyperhedge/shared";
import { getAddress, keccak256, toHex } from "viem";
import { apiDdl, createDb, type Db } from "../src/db";

const PONDER = process.env.DEMO_PONDER_SCHEMA ?? "hh_demo_indexer";
const API = process.env.DEMO_API_SCHEMA ?? "hh_demo_api";
const LIVE = process.argv.includes("--live");
const URL_ = process.env.DATABASE_URL ?? "postgresql://hyperhedge:hyperhedge@localhost:5432/hyperhedge";
const START_PRICE = Number(process.env.DEMO_PRICE ?? 1650);

const CHAIN = { origin: 8453, reactive: 1597, dest: 999 } as const;
const BLOCK_S = { origin: 2, reactive: 0.78, dest: 1 } as const;
const POOL = "0xd0b53d9277642d899df5c87a3966a349a798f224";
const VAULT = addr("vault");
const OWNER = addr("owner");
const LOT = 10_000n; // ETH lot in 1e8 units (szDecimals 4)

let counter = 0;
const hash = () => keccak256(toHex(`hyperhedge-demo:${++counter}`));
function addr(label: string) {
  return getAddress(`0x${keccak256(toHex(`hyperhedge-demo:${label}`)).slice(26)}`).toLowerCase();
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(1597);
const between = (lo: number, hi: number) => lo + (hi - lo) * rand();

interface Spec {
  key: string;
  index: bigint;
  low: number;
  high: number;
  lpUsd: number;
  hedgeBps: number;
  bandSz: bigint;
  status: "active" | "paused";
  marginUsd: number;
}

const SPECS: Spec[] = [
  {
    key: "s1",
    index: 1n,
    low: 1565,
    high: 1740,
    lpUsd: 98,
    hedgeBps: 6500,
    bandSz: 750_000n,
    status: "active",
    marginUsd: 40,
  },
  {
    key: "s2",
    index: 2n,
    low: 1590,
    high: 1715,
    lpUsd: 92,
    hedgeBps: 8000,
    bandSz: 750_000n,
    status: "active",
    marginUsd: 38,
  },
  {
    key: "s3",
    index: 3n,
    low: 1480,
    high: 1820,
    lpUsd: 64,
    hedgeBps: 5000,
    bandSz: 800_000n,
    status: "paused",
    marginUsd: 25,
  },
];

const strategyId = (s: Spec) => keccak256(toHex(`hyperhedge-demo:strategy:${s.key}`));
const hedgerOf = (s: Spec) => addr(`hedger:${s.key}`);

function liquidityFor(s: Spec, sqrt: bigint, sa: bigint, sb: bigint): bigint {
  const unit = 10n ** 15n;
  const perUnit = valueInToken1(unit, sa, sb, sqrt);
  return (unit * BigInt(Math.round(s.lpUsd * 1e6))) / perUnit;
}

const sqrtOf = (px: number) => sqrtPriceFromUsd6(BigInt(Math.round(px * 1e6)));
const blockAt = (chain: keyof typeof BLOCK_S, tMs: number, base: number, t0: number) =>
  base + Math.floor((tMs - t0) / 1000 / BLOCK_S[chain]);
const px8 = (px: number) => BigInt(Math.round(Number(px.toPrecision(5)) * 1e8));

interface LegTimes {
  origin: number;
  reactive: number;
  callback: number;
  fill: number;
}

function legTimes(originMs: number): LegTimes {
  const reactive = Math.round(originMs + between(900, 3_200));
  const callback = Math.round(reactive + between(1_200, 3_800));
  const fill = Math.round(callback + between(600, 2_600));
  return { origin: Math.round(originMs), reactive, callback, fill };
}

async function insert(db: Db, table: string, row: Record<string, unknown>, conflict = "DO NOTHING") {
  const keys = Object.keys(row);
  await db.query(
    `INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) ON CONFLICT ${conflict}`,
    Object.values(row).map((v) => (typeof v === "bigint" ? v.toString() : v)),
  );
}

type Handle = Awaited<ReturnType<Sim["begin"]>>;

class Sim {
  seq = 0;
  hedged = 0n;
  lastHedgeMs = 0;
  readonly id: string;
  readonly hedger: string;
  readonly sa: bigint;
  readonly sb: bigint;
  L = 0n;
  readonly tickLower: number;
  readonly tickUpper: number;

  constructor(
    readonly db: Db,
    readonly spec: Spec,
    readonly t0: number,
    readonly bases: Record<keyof typeof BLOCK_S, number>,
  ) {
    this.id = strategyId(spec);
    this.hedger = hedgerOf(spec);
    this.tickLower = snapTick(tickForPrice(spec.low), 10);
    this.tickUpper = snapTick(tickForPrice(spec.high), 10);
    this.sa = sqrtPriceAtTick(this.tickLower);
    this.sb = sqrtPriceAtTick(this.tickUpper);
  }

  target(sqrt: bigint) {
    return targetSz(this.L, this.sa, this.sb, sqrt, this.spec.hedgeBps);
  }

  block(chain: keyof typeof BLOCK_S, ms: number) {
    return blockAt(chain, ms, this.bases[chain], this.t0);
  }

  /** Reactive leg: the origin log was seen and HedgeReactive requested a callback. */
  async begin(
    kind: number,
    tMs: number,
    px: number,
    opts: { legs?: Partial<LegTimes>; observed?: boolean } = {},
  ) {
    const sqrt = sqrtOf(px);
    const target = kind === HedgeKind.PAUSE ? this.hedged : this.target(sqrt);
    const seq = ++this.seq;
    const legs = { ...legTimes(tMs), ...opts.legs };
    const h = {
      id: `${this.id}-${seq}`,
      seq,
      kind,
      px,
      target,
      legs,
      observed: opts.observed !== false,
      originChain: kind === HedgeKind.HEARTBEAT ? CHAIN.reactive : CHAIN.origin,
      reactiveTx: hash(),
      callbackTx: hash(),
      cloid: makeCloid(this.spec.index, BigInt(seq)),
      sz: 0n,
      isBuy: false,
    };
    const originTx = hash();
    const originBlock =
      kind === HedgeKind.HEARTBEAT ? this.block("reactive", legs.origin) : this.block("origin", legs.origin);
    const reactiveBlock = this.block("reactive", legs.reactive);
    await insert(this.db, `${API}.tx_receipt`, {
      chain_id: h.originChain,
      tx_hash: originTx,
      block: originBlock,
      ts: Math.floor(legs.origin / 1000),
      gas_used: kind === HedgeKind.HEARTBEAT ? null : Math.round(between(118_000, 186_000)),
      fee_wei: null,
      status: "ok",
      checked_ms: legs.reactive,
    });
    await insert(this.db, `${API}.tx_receipt`, {
      chain_id: CHAIN.reactive,
      tx_hash: h.reactiveTx,
      block: reactiveBlock,
      ts: Math.floor(legs.reactive / 1000),
      gas_used: Math.round(between(96_000, 214_000)),
      fee_wei: null,
      status: "ok",
      checked_ms: legs.reactive,
    });
    await insert(this.db, `${PONDER}.reactive_tx`, { hash: h.reactiveTx, callbacks: 1 });
    if (h.observed) {
      await insert(this.db, `${API}.block_seen`, {
        chain_id: h.originChain,
        block: originBlock,
        seen_ms: Math.round(legs.origin + between(80, 400)),
        source: "demo",
      });
      await insert(this.db, `${API}.block_seen`, {
        chain_id: CHAIN.reactive,
        block: reactiveBlock,
        seen_ms: Math.round(legs.reactive),
        source: "demo",
      });
    }
    await insert(this.db, `${PONDER}.loop`, {
      id: h.id,
      strategy_id: this.id,
      seq,
      kind,
      target,
      sqrt_p: sqrt,
      origin_chain_id: kind === HedgeKind.HEARTBEAT ? CHAIN.reactive : null,
      origin_tx: originTx,
      origin_log_index: Math.floor(between(0, 40)),
      reactive_tx: h.reactiveTx,
      reactive_block: reactiveBlock,
      reactive_ts: Math.floor(legs.reactive / 1000),
      reactive_callback_ix: 0,
      updated_at: Math.floor(legs.reactive / 1000),
    });
    return h;
  }

  /** Destination leg: the Hedger ran the callback and either sent an order, did nothing, or rejected it. */
  async callback(h: Handle, outcome: "order" | "noop" | "rejected" | "missed") {
    const cb = this.block("dest", h.legs.callback);
    const fields: Record<string, unknown> = {
      callback_chain_id: CHAIN.dest,
      callback_tx: h.callbackTx,
      callback_block: cb,
      callback_ts: Math.floor(h.legs.callback / 1000),
      oracle_target: h.target,
      updated_at: Math.floor(h.legs.callback / 1000),
    };
    if (outcome === "noop") fields.noop_reason = 1;
    if (outcome === "rejected") fields.reject_reason = 6;
    if (outcome === "order" || outcome === "missed") {
      const delta = h.target - this.hedged;
      h.sz = ((delta < 0n ? -delta : delta) / LOT) * LOT;
      h.isBuy = delta < 0n;
      Object.assign(fields, {
        cloid: h.cloid,
        is_buy: h.isBuy,
        order_sz: h.sz,
        order_px: px8(h.px * (h.isBuy ? 1.005 : 0.995)),
        expected_szi: -h.target,
      });
    }
    const keys = Object.keys(fields);
    await this.db.query(
      `UPDATE ${PONDER}.loop SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")} WHERE id = $1`,
      [h.id, ...Object.values(fields).map((v) => (typeof v === "bigint" ? v.toString() : v))],
    );
    await insert(this.db, `${PONDER}.callback_post`, {
      reactive_tx: h.reactiveTx,
      callback_ix: 0,
      dest_chain_id: CHAIN.dest,
      dest_tx: h.callbackTx,
      error: null,
      posted_block: this.block("reactive", h.legs.callback + 900),
      posted_ts: Math.floor((h.legs.callback + 900) / 1000),
    });
    await insert(this.db, `${API}.tx_receipt`, {
      chain_id: CHAIN.dest,
      tx_hash: h.callbackTx,
      block: cb,
      ts: Math.floor(h.legs.callback / 1000),
      gas_used: Math.round(outcome === "order" ? between(181_000, 236_000) : between(96_000, 142_000)),
      fee_wei: null,
      status: "ok",
      checked_ms: h.legs.callback,
    });
    if (h.observed) {
      await insert(this.db, `${API}.block_seen`, {
        chain_id: CHAIN.dest,
        block: cb,
        seen_ms: Math.round(h.legs.callback),
        source: "demo",
      });
    }
    if (outcome === "missed") {
      await insert(this.db, `${API}.order_status`, {
        cloid: h.cloid,
        hedger: this.hedger,
        status: "unknownOid",
        status_ms: null,
        oid: null,
        checked_ms: h.legs.callback + 70_000,
      });
    }
    await this.snapshot(h.legs.callback, h.px, h.callbackTx);
  }

  /** HyperCore leg: the IOC order filled, in one or two parts. */
  async fill(h: Handle) {
    const parts = rand() < 0.25 ? [0.6, 0.4] : [1];
    let t = h.legs.fill;
    for (const [i, share] of parts.entries()) {
      const fillPx = h.px * (1 + (h.isBuy ? 1 : -1) * between(0.0001, 0.0009));
      const sz = (Number(h.sz) / 1e8) * share;
      await insert(this.db, `${API}.fill`, {
        id: `demo:${h.id}:${i}`,
        hedger: this.hedger,
        cloid: h.cloid,
        coin: "ETH",
        side: h.isBuy ? "B" : "A",
        px: Number(fillPx.toFixed(1)),
        sz,
        time_ms: Math.round(t),
        hash: hash(),
        oid: String(600_000_000_000 + h.seq * 7 + i),
        fee: Number((sz * fillPx * 0.00045).toFixed(6)),
        fee_token: "USDC",
        closed_pnl: h.isBuy ? Number(between(-0.05, 0.12).toFixed(6)) : 0,
        dir: h.isBuy ? "Close Short" : "Open Short",
        start_position: -Number(this.hedged) / 1e8,
        crossed: true,
        seen_ms: Math.round(t + between(40, 220)),
        source: "rest",
      });
      t += between(30, 180);
    }
    this.hedged = h.target;
    this.lastHedgeMs = h.legs.origin;
  }

  async loop(
    kind: number,
    tMs: number,
    px: number,
    outcome: "order" | "noop" | "rejected" | "missed",
    opts: { observed?: boolean } = {},
  ) {
    const h = await this.begin(kind, tMs, px, opts);
    await this.callback(h, outcome);
    if (outcome === "order") await this.fill(h);
    return h;
  }

  async snapshot(ms: number, px: number, txHash: string) {
    const szi = -(this.hedged / LOT);
    const av = this.spec.marginUsd + between(-0.8, 1.4);
    await insert(this.db, `${PONDER}.snapshot`, {
      id: `snap-${hash()}`,
      strategy_id: this.id,
      tx_hash: txHash,
      block: this.block("dest", ms),
      ts: Math.floor(ms / 1000),
      szi,
      account_value: BigInt(Math.round(av * 1e6)),
      ntl_pos: BigInt(Math.round((Number(this.hedged) / 1e8) * px * 1e6)),
      oracle_px6: BigInt(Math.round(px * (1 + between(-0.0012, 0.0012)) * 1e6)),
    });
  }
}

async function main() {
  const db = createDb(URL_, 4);
  const ddl = readFileSync(new URL("../test/fixtures/ponder-tables.sql", import.meta.url), "utf8").replaceAll(
    "__PONDER__",
    PONDER,
  );
  await db.query(`DROP SCHEMA IF EXISTS ${PONDER} CASCADE; DROP SCHEMA IF EXISTS ${API} CASCADE;`);
  await db.query(`CREATE SCHEMA ${PONDER}`);
  await db.query(ddl);
  await db.query(apiDdl(API));

  const now = Date.now();
  const t0 = now - 24 * 3_600_000;
  const bases = { origin: 63_420_000, reactive: 10_628_000, dest: 52_400_000 };

  // Price path: 5-minute steps, mean-reverting walk around START_PRICE.
  const steps = 24 * 12;
  const path: { t: number; px: number }[] = [];
  let px = START_PRICE * 0.985;
  for (let i = 0; i <= steps; i++) {
    px *= 1 + (rand() - 0.5) * 0.016 + (START_PRICE - px) / START_PRICE / 25;
    path.push({ t: t0 + i * 300_000, px });
  }
  (path.at(-1) as { px: number }).px = START_PRICE;
  for (const p of path) {
    const sqrt = sqrtOf(p.px);
    await insert(db, `${API}.price`, {
      pool: POOL,
      time_ms: p.t,
      sqrt_p: sqrt,
      tick: tickForPrice(p.px),
      oracle_px: Number((p.px * (1 + between(-0.0004, 0.0004))).toFixed(2)),
      mark_px: Number((p.px * (1 + between(-0.0004, 0.0004))).toFixed(2)),
      funding_rate: 0.0000125,
    });
  }

  const sims = SPECS.map((s) => new Sim(db, s, t0, bases));
  for (const sim of sims) {
    const s = sim.spec;
    const first = path[0] as { t: number; px: number };
    const created = first.t - 15 * 60_000;
    sim.L = liquidityFor(s, sqrtOf(first.px), sim.sa, sim.sb);
    await insert(db, `${PONDER}.hedger`, {
      address: sim.hedger,
      strategy_id: sim.id,
      owner: OWNER,
      index: s.index,
      max_lev_x_100: 300,
      max_slip_bps: 50,
      divergence_bps: 75,
      max_orders_per_hour: 30,
      inflight_ttl: 10,
      initial_deposit: BigInt(s.marginUsd * 1e6),
      created_at: Math.floor(created / 1000),
      created_tx: hash(),
    });
    await insert(db, `${PONDER}.activity`, {
      id: `act-${hash()}`,
      chain_id: CHAIN.dest,
      owner: OWNER,
      strategy_id: sim.id,
      action: "create_hedger",
      tx_hash: hash(),
      ts: Math.floor(created / 1000),
      detail: JSON.stringify({ hedger: sim.hedger, deposit: String(s.marginUsd * 1e6) }),
    });
    await insert(db, `${PONDER}.strategy`, {
      id: sim.id,
      owner: OWNER,
      origin_chain_id: CHAIN.origin,
      vault: VAULT,
      pool: POOL,
      token_id: 412_770n + s.index,
      liquidity: sim.L,
      tick_lower: sim.tickLower,
      tick_upper: sim.tickUpper,
      hedger: sim.hedger,
      hedge_bps: s.hedgeBps,
      band_sz: s.bandSz,
      cooldown: 60,
      max_slip_bps: 50,
      max_lev_x_100: 300,
      close_on_pause: false,
      status: s.status,
      guardian_locked: false,
      last_sqrt_p: sqrtOf(START_PRICE),
      fees0: 0n,
      fees1: 0n,
      protocol_fees0: 0n,
      protocol_fees1: 0n,
      created_at: Math.floor(first.t / 1000),
      created_tx: hash(),
      updated_at: Math.floor(now / 1000),
      reactive_status: s.status === "active" ? 1 : 2,
      reactive_mode: s.status === "active" ? 0 : 1,
      owner_mode: 0,
      net_deposited: BigInt(s.marginUsd * 1e6),
    });
    await insert(db, `${PONDER}.activity`, {
      id: `act-${hash()}`,
      chain_id: CHAIN.origin,
      owner: OWNER,
      strategy_id: sim.id,
      action: "register",
      tx_hash: hash(),
      ts: Math.floor(first.t / 1000),
      detail: JSON.stringify({ tokenId: String(412_770n + s.index) }),
    });

    await sim.loop(HedgeKind.REGISTER, first.t, first.px, "order");
    const pausedAt =
      s.status === "paused" ? (path[Math.floor(steps * 0.7)]?.t ?? now) : Number.POSITIVE_INFINITY;
    let nextBeat = first.t + 2.2 * 3_600_000;
    for (const p of path.slice(1)) {
      if (p.t >= pausedAt) break;
      const sqrt = sqrtOf(p.px);
      const tgt = sim.target(sqrt);
      const minSz = minOrderSz(sqrt);
      const band = s.bandSz > minSz ? s.bandSz : minSz;
      const off = tgt > sim.hedged ? tgt - sim.hedged : sim.hedged - tgt;
      const t = p.t + Math.floor(between(5_000, 280_000));
      if (off >= band && t - sim.lastHedgeMs >= 60_000) {
        const r = rand();
        const outcome = s.key === "s2" && r < 0.12 ? "rejected" : "order";
        await sim.loop(HedgeKind.SWAP, t, p.px, outcome, { observed: rand() > 0.15 });
      } else if (t >= nextBeat) {
        await sim.loop(HedgeKind.HEARTBEAT, t, p.px, off >= band ? "order" : "noop");
        nextBeat += 2.2 * 3_600_000;
      }
      if (sim.seq > 0 && rand() < 0.04) {
        await insert(db, `${PONDER}.skip`, {
          id: `skip-${hash()}`,
          strategy_id: sim.id,
          reason: 1,
          tx_hash: hash(),
          ts: Math.floor(t / 1000),
        });
      }
    }
    if (s.status === "paused") {
      await sim.loop(HedgeKind.PAUSE, pausedAt + 30_000, START_PRICE, "noop");
      await insert(db, `${PONDER}.activity`, {
        id: `act-${hash()}`,
        chain_id: CHAIN.origin,
        owner: OWNER,
        strategy_id: sim.id,
        action: "pause",
        tx_hash: hash(),
        ts: Math.floor(pausedAt / 1000),
        detail: null,
      });
    }
    if (s.key === "s2") {
      const t = now - 4 * 60_000;
      const r = await sim.loop(HedgeKind.SWAP, t, START_PRICE * 1.004, "missed");
      await insert(db, `${API}.alert`, {
        kind: "missing_fill",
        severity: "warn",
        subject: r.id,
        strategy_id: sim.id,
        message: `No fill for loop ${r.seq} after 70 s`,
        detail: JSON.stringify({ seq: r.seq }),
        opened_ms: Math.round(r.legs.callback + 15_000),
        last_ms: now,
      });
    }

    // Live HyperCore account and its one-minute history.
    const sziEth = -Number(sim.hedged) / 1e8;
    await insert(db, `${API}.account`, {
      hedger: sim.hedger,
      time_ms: now,
      account_value: s.marginUsd + 0.62,
      total_ntl_pos: Math.abs(sziEth) * START_PRICE,
      margin_used: (Math.abs(sziEth) * START_PRICE) / 3,
      withdrawable: s.marginUsd - (Math.abs(sziEth) * START_PRICE) / 3,
      szi: sziEth,
      entry_px: START_PRICE * 1.003,
      unrealized_pnl: Number((sziEth * (START_PRICE - START_PRICE * 1.003)).toFixed(4)),
      liquidation_px: Number((START_PRICE + s.marginUsd / Math.max(Math.abs(sziEth), 1e-9)).toFixed(1)),
      funding_since_open: 0.083,
      raw: "{}",
    });
    for (const p of path) {
      await insert(db, `${API}.account_history`, {
        hedger: sim.hedger,
        time_ms: p.t,
        account_value: s.marginUsd + between(-0.6, 0.9),
        szi: sziEth,
      });
    }
    for (let h = 1; h <= 24; h++) {
      await insert(db, `${API}.funding`, {
        hedger: sim.hedger,
        time_ms: t0 + h * 3_600_000,
        coin: "ETH",
        usdc: Number((Math.abs(sziEth) * START_PRICE * 0.0000125 * between(0.4, 1.6)).toFixed(6)),
        szi: sziEth,
        rate: 0.0000125,
        hash: null,
      });
    }
  }

  // S1: one fee collection and a band change.
  const s1 = sims[0] as Sim;
  await insert(db, `${PONDER}.activity`, {
    id: `act-${hash()}`,
    chain_id: CHAIN.origin,
    owner: OWNER,
    strategy_id: s1.id,
    action: "collect",
    tx_hash: hash(),
    ts: Math.floor((now - 3 * 3_600_000) / 1000),
    detail: JSON.stringify({
      amount0: "41230000000000",
      amount1: "68400",
      fee0: "4123000000000",
      fee1: "6840",
    }),
  });
  await db.query(
    `UPDATE ${PONDER}.strategy SET fees0 = 41230000000000, fees1 = 68400, protocol_fees0 = 4123000000000, protocol_fees1 = 6840 WHERE id = $1`,
    [s1.id],
  );

  // A callback reverted on S2's Hedger, sent by a contract other than HedgeReactive.
  const s2 = sims[1] as Sim;
  await insert(db, `${PONDER}.incident`, {
    id: `inc-${hash()}`,
    kind: "callback_failure",
    chain_id: CHAIN.dest,
    subject: s2.hedger,
    strategy_id: s2.id,
    tx_hash: hash(),
    ts: Math.floor((now - 5 * 3_600_000) / 1000),
    detail: JSON.stringify({ selector: "0x5c1f2a8b", rvm: addr("foreign"), seq: "3" }),
  });
  await insert(db, `${API}.alert`, {
    kind: "loop_latency",
    severity: "warn",
    subject: "loops",
    strategy_id: null,
    message: "Loop p95 10.40 s over 1 h",
    detail: JSON.stringify({ p95Ms: 10_400 }),
    opened_ms: now - 9 * 3_600_000,
    last_ms: now - 8 * 3_600_000,
    closed_ms: now - 8 * 3_600_000,
  });

  // Reactive and Hedger funds over seven days (hourly), for runway.
  for (let h = 7 * 24; h >= 0; h--) {
    const t = now - h * 3_600_000;
    const spent = (7 * 24 - h) / 24;
    await insert(db, `${API}.chain_sample`, {
      key: "react:balance",
      time_ms: t,
      value: BigInt(Math.round((12 - 0.23 * spent) * 1e6)) * 10n ** 12n,
    });
    await insert(db, `${API}.chain_sample`, { key: "react:reserves", time_ms: t, value: 0n });
    await insert(db, `${API}.chain_sample`, { key: "react:debt", time_ms: t, value: 0n });
    for (const sim of sims) {
      const burn = sim.spec.status === "active" ? 0.0021 : 0.0004;
      await insert(db, `${API}.chain_sample`, {
        key: `hype:${sim.hedger}:balance`,
        time_ms: t,
        value: BigInt(Math.round((0.1 - burn * spent) * 1e9)) * 10n ** 9n,
      });
      await insert(db, `${API}.chain_sample`, { key: `hype:${sim.hedger}:reserves`, time_ms: t, value: 0n });
      await insert(db, `${API}.chain_sample`, { key: `hype:${sim.hedger}:debt`, time_ms: t, value: 0n });
    }
  }
  await insert(db, `${API}.chain_sample`, { key: "reactive:block_time_ms", time_ms: now, value: 780n });
  await insert(db, `${PONDER}.reactive_state`, {
    id: "reactive",
    callbacks_paused: false,
    blacklisted: false,
    updated_at: Math.floor(now / 1000),
  });
  const subs = [
    [CHAIN.origin, POOL, "Swap"],
    [CHAIN.origin, VAULT, "StrategyRegistered"],
    [CHAIN.origin, VAULT, "StrategyUpdated"],
    [CHAIN.origin, "0x03a520b32c04bf3beef7beb72e919cf822ed34f1", "IncreaseLiquidity"],
    [CHAIN.origin, "0x03a520b32c04bf3beef7beb72e919cf822ed34f1", "DecreaseLiquidity"],
    [CHAIN.reactive, "0x0000000000000000000000000000000000ffffff", "Cron10000"],
  ] as const;
  for (const [chainId, c, name] of subs) {
    await insert(db, `${PONDER}.subscription`, {
      id: `${chainId}-${c}-${name}`,
      chain_id: chainId,
      contract: c,
      topic0: BigInt(keccak256(toHex(name))),
      topic1: 0n,
      active: true,
      updated_at: Math.floor(t0 / 1000),
    });
  }
  await insert(db, `${PONDER}.pool_bounds`, {
    pool_key: POOL,
    max_lower: sqrtOf(1612),
    min_upper: sqrtOf(1688),
    active: 2,
    updated_at: Math.floor(now / 1000),
  });

  const heartbeat = async () => {
    const ms = Date.now();
    await db.query(`DELETE FROM ${PONDER}._ponder_checkpoint`);
    for (const [name, chainId, chain] of [
      ["origin", CHAIN.origin, "origin"],
      ["reactive", CHAIN.reactive, "reactive"],
      ["dest", CHAIN.dest, "dest"],
    ] as const) {
      const block = blockAt(chain, ms, bases[chain], t0);
      const cp = `${Math.floor(ms / 1000) - 1}${String(chainId).padStart(16, "0")}${String(block).padStart(16, "0")}${"9".repeat(33)}`;
      await insert(db, `${PONDER}._ponder_checkpoint`, {
        chain_name: name,
        chain_id: chainId,
        safe_checkpoint: cp,
        latest_checkpoint: cp,
        finalized_checkpoint: cp,
      });
    }
    for (const w of [
      "accounts",
      "alerts",
      "feed",
      "fills",
      "funding",
      "funds",
      "indexer",
      "orders",
      "origins",
      "prices",
    ]) {
      await insert(
        db,
        `${API}.worker`,
        { name: w, ok_ms: ms, error: null, error_ms: null, interval_ms: 15_000 },
        "(name) DO UPDATE SET ok_ms = EXCLUDED.ok_ms",
      );
    }
  };
  await heartbeat();
  console.log(
    `[demo] seeded ${PONDER} and ${API}: ${sims.map((s) => `${s.spec.key} seq ${s.seq}`).join(", ")}`,
  );

  if (!LIVE) {
    await db.end();
    return;
  }

  // Live: a loop on S1 every 25 s, legs written as they would be indexed.
  console.log("[demo] live: one loop every 25 s on s1");
  setInterval(() => void heartbeat().catch((e: Error) => console.error(e.message)), 2_000);
  let dir = 1;
  const tick = async () => {
    const start = Date.now();
    const last = await db.query<{ sqrt_p: string }>(
      `SELECT sqrt_p::text FROM ${API}.price ORDER BY time_ms DESC LIMIT 1`,
    );
    const lastPx = last.rows[0]
      ? Number((BigInt(last.rows[0].sqrt_p) ** 2n * 10n ** 18n) >> 192n) / 1e6
      : START_PRICE;
    dir = -dir;
    const pxNow = lastPx * (1 + dir * between(0.004, 0.009));
    await insert(db, `${API}.price`, {
      pool: POOL,
      time_ms: start,
      sqrt_p: sqrtOf(pxNow),
      tick: tickForPrice(pxNow),
      oracle_px: Number(pxNow.toFixed(2)),
      mark_px: Number(pxNow.toFixed(2)),
      funding_rate: 0.0000125,
    });
    const wait = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms - Date.now())));
    const legs = legTimes(start);
    await wait(legs.reactive);
    const h = await s1.begin(HedgeKind.SWAP, start, pxNow, { legs });
    await wait(h.legs.callback);
    await s1.callback(h, "order");
    await wait(h.legs.fill);
    await s1.fill(h);
  };
  setInterval(() => void tick().catch((e: Error) => console.error(e.message)), 25_000);
  void tick();
}

await main();
