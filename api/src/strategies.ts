import {
  type ApiStrategy,
  amount0,
  ETH_SZ_DECIMALS,
  minOrderSz,
  NO_LOWER,
  NO_UPPER,
  priceFromSqrt,
  sqrtPriceAtTick,
  targetSz,
  triggers,
  valueInToken1,
} from "@hyperhedge/shared";
import type { Db } from "./db";
import type { Env } from "./env";
import { queryLoops } from "./loops";

interface StrategySqlRow {
  id: string;
  owner: string;
  origin_chain_id: number;
  vault: string;
  pool: string;
  token_id: string;
  liquidity: string;
  tick_lower: number;
  tick_upper: number;
  hedger: string;
  hedge_bps: number;
  band_sz: string;
  cooldown: number;
  max_slip_bps: number;
  max_lev_x_100: number;
  close_on_pause: boolean;
  status: ApiStrategy["status"];
  guardian_locked: boolean;
  last_sqrt_p: string | null;
  fees0: string;
  fees1: string;
  protocol_fees0: string;
  protocol_fees1: string;
  created_at: number;
  created_tx: string;
  updated_at: number;
  reactive_status: number | null;
  hedged_sz: string | null;
  lower_trigger: string | null;
  upper_trigger: string | null;
  reactive_synced_at: number | null;
  reactive_mode: number | null;
  owner_mode: number | null;
  szi: string | null;
  account_value: string | null;
  ntl_pos: string | null;
  oracle_px6: string | null;
  snapshot_at: number | null;
  margin_low_at: number | null;
  a_time_ms: string | null;
  a_account_value: number | null;
  a_total_ntl_pos: number | null;
  a_margin_used: number | null;
  a_withdrawable: number | null;
  a_szi: number | null;
  a_entry_px: number | null;
  a_unrealized_pnl: number | null;
  a_liquidation_px: number | null;
  a_funding_since_open: number | null;
  price_sqrt_p: string | null;
  funding24h: number | null;
  loops24h: string;
  open_alerts: string;
}

export interface StrategyFilter {
  id?: string;
  owner?: string;
  status?: string;
}

export async function queryStrategies(
  db: Db,
  env: Env,
  f: StrategyFilter,
  opts: { withLastLoop?: boolean; nowMs?: number } = {},
): Promise<ApiStrategy[]> {
  const p = env.ponderSchema;
  const a = env.apiSchema;
  const nowMs = opts.nowMs ?? Date.now();
  const params: unknown[] = [nowMs - 86_400_000, Math.floor(nowMs / 1000) - 86_400];
  const where: string[] = ["TRUE"];
  const add = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  if (f.id) where.push(`s.id = ${add(f.id.toLowerCase())}`);
  if (f.owner) where.push(`s.owner = ${add(f.owner.toLowerCase())}`);
  if (f.status) where.push(`s.status = ${add(f.status)}`);
  const { rows } = await db.query<StrategySqlRow>(
    `
SELECT s.*,
  acc.time_ms AS a_time_ms, acc.account_value AS a_account_value, acc.total_ntl_pos AS a_total_ntl_pos,
  acc.margin_used AS a_margin_used, acc.withdrawable AS a_withdrawable, acc.szi AS a_szi,
  acc.entry_px AS a_entry_px, acc.unrealized_pnl AS a_unrealized_pnl, acc.liquidation_px AS a_liquidation_px,
  acc.funding_since_open AS a_funding_since_open,
  (SELECT pr.sqrt_p FROM ${a}.price pr WHERE pr.pool = s.pool ORDER BY pr.time_ms DESC LIMIT 1) AS price_sqrt_p,
  (SELECT SUM(fu.usdc) FROM ${a}.funding fu WHERE fu.hedger = s.hedger AND fu.time_ms >= $1) AS funding24h,
  (SELECT COUNT(*) FROM ${p}.loop l WHERE l.strategy_id = s.id
     AND COALESCE(l.reactive_ts, l.callback_ts, 0) >= $2) AS loops24h,
  (SELECT COUNT(*) FROM ${a}.alert al WHERE al.strategy_id = s.id AND al.closed_ms IS NULL) AS open_alerts
FROM ${p}.strategy s
LEFT JOIN ${a}.account acc ON acc.hedger = s.hedger
WHERE ${where.join(" AND ")}
ORDER BY s.created_at DESC
LIMIT 500`,
    params,
  );
  const out = rows.map((r) => toApiStrategy(r));
  if (opts.withLastLoop) {
    await Promise.all(
      out.map(async (s) => {
        const { items } = await queryLoops(db, env, { strategyId: s.id, limit: 1 }, nowMs);
        const l = items[0];
        s.lastLoop = l ? { seq: l.seq, status: l.status, ts: l.reactiveTs ?? l.callbackTs } : null;
      }),
    );
  }
  return out;
}

const big = (v: string | null) => (v == null ? null : BigInt(v));

/** Trigger sqrt price to USD; NO_LOWER, NO_UPPER and the "due now" sentinel 0 have no price. */
function triggerUsd(s: bigint | null): number | null {
  if (s == null || s === NO_LOWER || s >= NO_UPPER) return null;
  return priceFromSqrt(s);
}

export function computeDelta(
  r: Pick<
    StrategySqlRow,
    | "liquidity"
    | "tick_lower"
    | "tick_upper"
    | "hedge_bps"
    | "band_sz"
    | "price_sqrt_p"
    | "last_sqrt_p"
    | "hedged_sz"
    | "lower_trigger"
    | "upper_trigger"
  >,
  hedgeEth: number | null,
): ApiStrategy["delta"] {
  const L = BigInt(r.liquidity);
  const sa = sqrtPriceAtTick(r.tick_lower);
  const sb = sqrtPriceAtTick(r.tick_upper);
  const range = { rangeLowUsd: priceFromSqrt(sa), rangeHighUsd: priceFromSqrt(sb) };
  const sqrt = big(r.price_sqrt_p) ?? big(r.last_sqrt_p);
  if (sqrt == null || sqrt === 0n) {
    return {
      sqrtP: null,
      priceUsd: null,
      lpEth: null,
      lpUsd: null,
      targetEth: null,
      hedgeEth,
      netEth: null,
      driftEth: null,
      bandEth: null,
      inRange: null,
      triggerLowUsd: null,
      triggerHighUsd: null,
      ...range,
    };
  }
  const lpEth = Number(amount0(L, sa, sb, sqrt)) / 1e18;
  const target = targetSz(L, sa, sb, sqrt, r.hedge_bps);
  const targetEth = Number(target) / 1e8;
  const band = BigInt(r.band_sz);
  const minSz = minOrderSz(sqrt);
  const bandEff = band > minSz ? band : minSz;
  // Prefer the bounds HedgeReactive last reported; before its first sync, derive them from the same math.
  let lower = big(r.lower_trigger);
  let upper = big(r.upper_trigger);
  if (lower == null || upper == null) {
    const held = big(r.hedged_sz) ?? (hedgeEth != null ? BigInt(Math.round(hedgeEth * 1e8)) : target);
    const t = triggers(
      { liquidity: L, sqrtPaX96: sa, sqrtPbX96: sb, hedgeBps: r.hedge_bps },
      held,
      bandEff,
      minSz,
    );
    lower = t.lower;
    upper = t.upper;
  }
  return {
    sqrtP: sqrt.toString(),
    priceUsd: priceFromSqrt(sqrt),
    lpEth,
    lpUsd: Number(valueInToken1(L, sa, sb, sqrt)) / 1e6,
    targetEth,
    hedgeEth,
    netEth: hedgeEth == null ? lpEth : lpEth - hedgeEth,
    driftEth: hedgeEth == null ? null : hedgeEth - targetEth,
    bandEth: Number(bandEff) / 1e8,
    inRange: sqrt >= sa && sqrt < sb,
    triggerLowUsd: triggerUsd(lower),
    triggerHighUsd: upper === 0n ? null : triggerUsd(upper),
    ...range,
  };
}

function toApiStrategy(r: StrategySqlRow): ApiStrategy {
  const account =
    r.a_time_ms != null
      ? {
          timeMs: Number(r.a_time_ms),
          accountValue: r.a_account_value ?? 0,
          totalNtlPos: r.a_total_ntl_pos ?? 0,
          marginUsed: r.a_margin_used ?? 0,
          withdrawable: r.a_withdrawable ?? 0,
          szi: r.a_szi ?? 0,
          entryPx: r.a_entry_px,
          unrealizedPnl: r.a_unrealized_pnl,
          liquidationPx: r.a_liquidation_px,
          fundingSinceOpen: r.a_funding_since_open,
        }
      : null;
  // Positive hedge = size of the short. Prefer the live HyperCore account, fall back to the last on-chain snapshot
  // (Snapshot.szi is in 10^-szDecimals units).
  const hedgeEth = account ? -account.szi : r.szi != null ? -Number(r.szi) / 10 ** ETH_SZ_DECIMALS : null;
  const modes = [r.reactive_mode, r.owner_mode].filter((m): m is number => m != null);
  return {
    id: r.id,
    owner: r.owner,
    originChainId: r.origin_chain_id,
    vault: r.vault,
    pool: r.pool,
    tokenId: r.token_id,
    liquidity: r.liquidity,
    tickLower: r.tick_lower,
    tickUpper: r.tick_upper,
    hedger: r.hedger,
    params: {
      hedgeBps: r.hedge_bps,
      bandSz: r.band_sz,
      cooldown: r.cooldown,
      maxSlipBps: r.max_slip_bps,
      maxLevX100: r.max_lev_x_100,
      closeOnPause: r.close_on_pause,
    },
    status: r.status,
    guardianLocked: r.guardian_locked,
    createdAt: r.created_at,
    createdTx: r.created_tx,
    updatedAt: r.updated_at,
    reactive: {
      status: r.reactive_status,
      hedgedSz: r.hedged_sz,
      lowerTrigger: r.lower_trigger,
      upperTrigger: r.upper_trigger,
      syncedAt: r.reactive_synced_at,
    },
    mode: {
      reactive: r.reactive_mode,
      owner: r.owner_mode,
      effective: modes.length ? Math.max(...modes) : null,
    },
    snapshot: {
      szi: r.szi,
      accountValue: r.account_value,
      ntlPos: r.ntl_pos,
      oraclePx6: r.oracle_px6,
      at: r.snapshot_at,
    },
    account,
    delta: computeDelta(r, hedgeEth),
    fees: { amount0: r.fees0, amount1: r.fees1, protocol0: r.protocol_fees0, protocol1: r.protocol_fees1 },
    funding24h: r.funding24h,
    lastLoop: null,
    loops24h: Number(r.loops24h),
    marginLowAt: r.margin_low_at,
    openAlerts: Number(r.open_alerts),
  };
}
