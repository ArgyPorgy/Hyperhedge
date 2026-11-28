// BigInt port of contracts/src/lib/DeltaMath.sol and Uniswap's TickMath, for previews in the UI and API.
// Verified against the same exact-arithmetic vectors as the Solidity (contracts/test/vectors/delta_vectors.json).

export const Q96 = 1n << 96n;
export const Q192 = 1n << 192n;
const BPS = 10_000n;
const WEI_PER_SZ = 10_000_000_000n;
const WEI_ONE = 10n ** 18n;
export const SZ_ONE = 100_000_000n;
export const MIN_ORDER_USD6 = 12_000_000n;
export const NO_LOWER = 0n;
export const NO_UPPER = (1n << 160n) - 1n;
export const MIN_TICK = -887272;
export const MAX_TICK = 887272;

const MAX_UINT256 = (1n << 256n) - 1n;

/** Uniswap TickMath.getSqrtPriceAtTick. */
export function sqrtPriceAtTick(tick: number): bigint {
  if (tick < MIN_TICK || tick > MAX_TICK) throw new Error("tick out of range");
  const abs = BigInt(Math.abs(tick));
  let price =
    (abs & 0x1n) !== 0n ? 0xfffcb933bd6fad37aa2d162d1a594001n : 0x100000000000000000000000000000000n;
  const steps: [bigint, bigint][] = [
    [0x2n, 0xfff97272373d413259a46990580e213an],
    [0x4n, 0xfff2e50f5f656932ef12357cf3c7fdccn],
    [0x8n, 0xffe5caca7e10e4e61c3624eaa0941cd0n],
    [0x10n, 0xffcb9843d60f6159c9db58835c926644n],
    [0x20n, 0xff973b41fa98c081472e6896dfb254c0n],
    [0x40n, 0xff2ea16466c96a3843ec78b326b52861n],
    [0x80n, 0xfe5dee046a99a2a811c461f1969c3053n],
    [0x100n, 0xfcbe86c7900a88aedcffc83b479aa3a4n],
    [0x200n, 0xf987a7253ac413176f2b074cf7815e54n],
    [0x400n, 0xf3392b0822b70005940c7a398e4b70f3n],
    [0x800n, 0xe7159475a2c29b7443b29c7fa6e889d9n],
    [0x1000n, 0xd097f3bdfd2022b8845ad8f792aa5825n],
    [0x2000n, 0xa9f746462d870fdf8a65dc1f90e061e5n],
    [0x4000n, 0x70d869a156d2a1b890bb3df62baf32f7n],
    [0x8000n, 0x31be135f97d08fd981231505542fcfa6n],
    [0x10000n, 0x9aa508b5b7a84e1c677de54f3e99bc9n],
    [0x20000n, 0x5d6af8dedb81196699c329225ee604n],
    [0x40000n, 0x2216e584f5fa1ea926041bedfe98n],
    [0x80000n, 0x48a170391f7dc42444e8fa2n],
  ];
  for (const [bit, mult] of steps) {
    if ((abs & bit) !== 0n) price = (price * mult) >> 128n;
  }
  if (tick > 0) price = MAX_UINT256 / price;
  return (price >> 32n) + ((price & ((1n << 32n) - 1n)) === 0n ? 0n : 1n);
}

function mulDivUp(a: bigint, b: bigint, d: bigint): bigint {
  const p = a * b;
  return p / d + (p % d === 0n ? 0n : 1n);
}

function ceilDiv(a: bigint, b: bigint): bigint {
  return a / b + (a % b === 0n ? 0n : 1n);
}

/** floor(sqrt(n)): Newton's method descending from an over-estimate, so it converges in a few steps. */
export function isqrt(n: bigint): bigint {
  if (n < 0n) throw new Error("negative");
  if (n < 2n) return n;
  // The float root is within ~1e-16 relative; the margin keeps the start at or above the true root.
  const est = Math.sqrt(Number(n)) * (1 + 1e-12);
  let x = Number.isFinite(est) ? BigInt(Math.ceil(est)) + 1n : 1n << BigInt((n.toString(2).length >> 1) + 1);
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y >= x) return x;
    x = y;
  }
}

/** token0 (wei) held by liquidity L over [sa, sb) at s, rounded down. */
export function amount0(L: bigint, sa: bigint, sb: bigint, s: bigint): bigint {
  if (L === 0n || sa === 0n || sa >= sb || s >= sb) return 0n;
  const p = s < sa ? sa : s;
  return ((L << 96n) * (sb - p)) / sb / p;
}

/** token1 (raw) held by liquidity L over [sa, sb) at s, rounded down. */
export function amount1(L: bigint, sa: bigint, sb: bigint, s: bigint): bigint {
  if (L === 0n || sa >= sb || s <= sa) return 0n;
  const p = s > sb ? sb : s;
  return (L * (p - sa)) / Q96;
}

export function valueInToken1(L: bigint, sa: bigint, sb: bigint, s: bigint): bigint {
  return amount1(L, sa, sb, s) + (amount0(L, sa, sb, s) * ((s * s) / Q96)) / Q96;
}

export function targetSz(L: bigint, sa: bigint, sb: bigint, s: bigint, hedgeBps: number): bigint {
  return ((amount0(L, sa, sb, s) / WEI_PER_SZ) * BigInt(hedgeBps)) / BPS;
}

/** USD (6 dp) per one token0 at sqrt price s. */
export function priceUsd6(s: bigint): bigint {
  return (((s * s) / Q96) * WEI_ONE) / Q96;
}

export function sqrtPriceFromUsd6(px6: bigint): bigint {
  if (px6 === 0n) return 0n;
  return isqrt((px6 * Q192) / WEI_ONE);
}

export function priceFromSqrt(s: bigint): number {
  return Number(priceUsd6(s)) / 1e6;
}

export function minOrderSz(s: bigint): bigint {
  const px6 = priceUsd6(s);
  return px6 === 0n ? (1n << 64n) - 1n : mulDivUp(MIN_ORDER_USD6, SZ_ONE, px6);
}

export interface Range {
  liquidity: bigint;
  sqrtPaX96: bigint;
  sqrtPbX96: bigint;
  hedgeBps: number;
}

function isFlat(r: Range): boolean {
  return r.liquidity === 0n || r.hedgeBps === 0 || r.sqrtPaX96 === 0n || r.sqrtPaX96 >= r.sqrtPbX96;
}

/** Uniswap SqrtPriceMath.getNextSqrtPriceFromAmount0RoundingUp with add = true. */
function nextSqrtUp(sqrtP: bigint, L: bigint, amount: bigint): bigint {
  if (amount === 0n) return sqrtP;
  const num = L << 96n;
  return mulDivUp(num, sqrtP, num + amount * sqrtP);
}

function sqrtAtAmount0Up(r: Range, x: bigint): bigint {
  const { liquidity: L, sqrtPaX96: sa, sqrtPbX96: sb } = r;
  let s = nextSqrtUp(sb, L, x + 1n);
  if (s < sa) s = sa;
  for (let i = 0; i < 4 && s < sb && amount0(L, sa, sb, s) > x; i++) s += 1n;
  return s;
}

function sqrtAtAmount0Down(r: Range, x: bigint): bigint {
  const { liquidity: L, sqrtPaX96: sa, sqrtPbX96: sb } = r;
  let s = nextSqrtUp(sb, L, x);
  if (s < sa) return sa;
  if (s > sb) s = sb;
  for (let i = 0; i < 4 && s > sa && amount0(L, sa, sb, s) < x; i++) s -= 1n;
  return s;
}

/** Sqrt-price bounds outside of which a rehedge can become due (DeltaMath.triggers). */
export function triggers(
  r: Range,
  hedged: bigint,
  bandEff: bigint,
  minSz: bigint,
): { lower: bigint; upper: bigint } {
  const held = hedged > 0n ? hedged : 0n;
  if (isFlat(r)) return { lower: NO_LOWER, upper: held > 0n ? 0n : NO_UPPER };
  const xMax = amount0(r.liquidity, r.sqrtPaX96, r.sqrtPbX96, r.sqrtPaX96);
  const h = BigInt(r.hedgeBps);

  let upper: bigint;
  if (held === 0n) upper = NO_UPPER;
  else if (held < bandEff) upper = r.sqrtPbX96;
  else {
    const a = ceilDiv((held - bandEff + 1n) * BPS, h) - 1n;
    const xUp = (a + 1n) * WEI_PER_SZ - 1n;
    upper = xUp >= xMax ? 0n : sqrtAtAmount0Up(r, xUp);
  }

  const tMax = ((xMax / WEI_PER_SZ) * h) / BPS;
  const k = held + bandEff;
  let lower: bigint;
  if (k <= tMax) lower = sqrtAtAmount0Down(r, ceilDiv(k * BPS, h) * WEI_PER_SZ);
  else if (held < tMax && tMax - held >= minSz) lower = r.sqrtPaX96;
  else lower = NO_LOWER;
  return { lower, upper };
}

/** Nearest usable tick for a pool's tick spacing. */
export function snapTick(tick: number, spacing: number): number {
  return Math.round(tick / spacing) * spacing;
}

/** Tick for a USD price of token0 (18 dp) in token1 (6 dp). */
export function tickForPrice(priceUsd: number): number {
  const raw = priceUsd * 1e-12;
  return Math.floor(Math.log(raw) / Math.log(1.0001));
}

export function priceForTick(tick: number): number {
  return 1.0001 ** tick * 1e12;
}
