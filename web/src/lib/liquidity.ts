import {
  amount0,
  amount1,
  MAX_TICK,
  MIN_TICK,
  priceForTick,
  priceFromSqrt,
  Q96,
  snapTick,
  sqrtPriceAtTick,
  tickForPrice,
  valueInToken1,
} from "@hyperhedge/shared";
import { TICK_SPACING } from "./pools";

/** Liquidity L that holds exactly `amt0` of token0 between [sa, sb) at price s. */
export function liquidityFromAmount0(sa: bigint, sb: bigint, s: bigint, amt0: bigint): bigint {
  if (amt0 <= 0n || sa >= sb) return 0n;
  if (s >= sb) return 0n;
  const p = s < sa ? sa : s;
  // amount0 = (L << 96) * (sb - p) / sb / p  →  L = amt0 * sb * p / ((sb - p) << 96)
  const den = sb - p;
  if (den <= 0n) return 0n;
  return (amt0 * sb * p) / (den * Q96);
}

/** Liquidity L that holds exactly `amt1` of token1 between [sa, sb) at price s. */
export function liquidityFromAmount1(sa: bigint, sb: bigint, s: bigint, amt1: bigint): bigint {
  if (amt1 <= 0n || sa >= sb) return 0n;
  if (s <= sa) return 0n;
  const p = s > sb ? sb : s;
  const den = p - sa;
  if (den <= 0n) return 0n;
  return (amt1 * Q96) / den;
}

export function amountsForLiquidity(L: bigint, sa: bigint, sb: bigint, s: bigint): {
  amount0: bigint;
  amount1: bigint;
} {
  return { amount0: amount0(L, sa, sb, s), amount1: amount1(L, sa, sb, s) };
}

/** Given one side, compute the balanced other side for the range at current price. */
export function balanceAmounts(opts: {
  tickLower: number;
  tickUpper: number;
  sqrtPriceX96: bigint;
  amount0Desired?: bigint;
  amount1Desired?: bigint;
}): { amount0: bigint; amount1: bigint; liquidity: bigint } {
  const sa = sqrtPriceAtTick(opts.tickLower);
  const sb = sqrtPriceAtTick(opts.tickUpper);
  const s = opts.sqrtPriceX96;
  let L = 0n;
  if (opts.amount0Desired != null && opts.amount0Desired > 0n && opts.amount1Desired != null && opts.amount1Desired > 0n) {
    const L0 = liquidityFromAmount0(sa, sb, s, opts.amount0Desired);
    const L1 = liquidityFromAmount1(sa, sb, s, opts.amount1Desired);
    L = L0 < L1 ? L0 : L1;
  } else if (opts.amount0Desired != null && opts.amount0Desired > 0n) {
    L = liquidityFromAmount0(sa, sb, s, opts.amount0Desired);
  } else if (opts.amount1Desired != null && opts.amount1Desired > 0n) {
    L = liquidityFromAmount1(sa, sb, s, opts.amount1Desired);
  }
  const a = amountsForLiquidity(L, sa, sb, s);
  return { ...a, liquidity: L };
}

export function rangeFromPreset(
  priceUsd: number,
  pct: number | "full",
  fee: number,
): { tickLower: number; tickUpper: number; priceLow: number; priceHigh: number } {
  const spacing = TICK_SPACING[fee] ?? 10;
  if (pct === "full") {
    const lo = snapTick(MIN_TICK, spacing);
    const hi = snapTick(MAX_TICK, spacing);
    return { tickLower: lo, tickUpper: hi, priceLow: priceForTick(lo), priceHigh: priceForTick(hi) };
  }
  const low = priceUsd * (1 - pct);
  const high = priceUsd * (1 + pct);
  let tickLower = snapTick(tickForPrice(low), spacing);
  let tickUpper = snapTick(tickForPrice(high), spacing);
  if (tickLower >= tickUpper) {
    tickUpper = tickLower + spacing;
  }
  return {
    tickLower,
    tickUpper,
    priceLow: priceForTick(tickLower),
    priceHigh: priceForTick(tickUpper),
  };
}

export function ticksFromPrices(priceLow: number, priceHigh: number, fee: number): {
  tickLower: number;
  tickUpper: number;
} {
  const spacing = TICK_SPACING[fee] ?? 10;
  let tickLower = snapTick(tickForPrice(priceLow), spacing);
  let tickUpper = snapTick(tickForPrice(priceHigh), spacing);
  if (tickLower >= tickUpper) tickUpper = tickLower + spacing;
  return { tickLower, tickUpper };
}

export function positionEthUsd(opts: {
  liquidity: bigint;
  tickLower: number;
  tickUpper: number;
  sqrtPriceX96: bigint;
}): { eth: number; usd: number; inRange: boolean; tick: number } {
  const sa = sqrtPriceAtTick(opts.tickLower);
  const sb = sqrtPriceAtTick(opts.tickUpper);
  const s = opts.sqrtPriceX96;
  const a0 = amount0(opts.liquidity, sa, sb, s);
  const usd6 = valueInToken1(opts.liquidity, sa, sb, s);
  const price = priceFromSqrt(s);
  // Approximate tick from price.
  const tick = tickForPrice(price);
  return {
    eth: Number(a0) / 1e18,
    usd: Number(usd6) / 1e6,
    inRange: tick >= opts.tickLower && tick < opts.tickUpper,
    tick,
  };
}

export function minAmounts(amount0Desired: bigint, amount1Desired: bigint, slipBps: number): {
  amount0Min: bigint;
  amount1Min: bigint;
} {
  const bps = BigInt(Math.max(0, Math.min(10_000, slipBps)));
  return {
    amount0Min: amount0Desired - (amount0Desired * bps) / 10_000n,
    amount1Min: amount1Desired - (amount1Desired * bps) / 10_000n,
  };
}
