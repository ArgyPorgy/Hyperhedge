#!/usr/bin/env python3
"""Reference vectors for DeltaMath, computed with exact rational arithmetic.

Every value is derived from first principles rather than by porting the Solidity:
  sqrt price at tick  = sqrt(1.0001 ** tick) * 2**96          (80-digit Decimal, rounded up like TickMath)
  token0 held         = L * (sb - s) / (s * sb)                (Fraction, floored)
  upper trigger       = real sqrt price where token0 == X      (Fraction, then ceil)
  lower trigger       = real sqrt price where token0 == X'     (Fraction, then floor)

Usage: python3 gen_delta_vectors.py > delta_vectors.json
"""

import json
import math
import random
from decimal import Decimal, getcontext
from fractions import Fraction

getcontext().prec = 90
Q96 = 2**96
WEI_PER_SZ = 10**10
BPS = 10_000
MIN_TICK, MAX_TICK = -887272, 887272


def sqrt_at_tick(tick: int) -> int:
    v = (Decimal("1.0001") ** tick).sqrt() * Decimal(Q96)
    return int(v.to_integral_value(rounding="ROUND_CEILING"))


def amount0(L: int, sa: int, sb: int, s: int) -> int:
    if L == 0 or sa >= sb or s >= sb:
        return 0
    s = max(s, sa)
    return (L * Q96 * (sb - s)) // (sb * s)


def amount1(L: int, sa: int, sb: int, s: int) -> int:
    if L == 0 or sa >= sb or s <= sa:
        return 0
    s = min(s, sb)
    return (L * (s - sa)) // Q96


def target(L, sa, sb, s, h):
    return (amount0(L, sa, sb, s) // WEI_PER_SZ) * h // BPS


def real_sqrt_at_amount0(L: int, sb: int, x: int) -> Fraction:
    # x = L*Q96*(sb - s)/(sb*s)  =>  s = L*Q96*sb / (L*Q96 + x*sb)
    return Fraction(L * Q96 * sb, L * Q96 + x * sb)


def ceil_div(a: int, b: int) -> int:
    return -(-a // b)


def upper_threshold(L, sa, sb, h, held, band_eff):
    """Smallest integer sqrt price where target <= held - band_eff, or a sentinel."""
    if held == 0:
        return "none"
    if held < band_eff:
        return str(sb)
    k = held - band_eff
    # target(s) <= k  <=>  amount0(s) <= x_up  <=>  realX(s) < x_up + 1
    a = ceil_div((k + 1) * BPS, h) - 1
    x_up = (a + 1) * WEI_PER_SZ - 1
    if x_up >= amount0(L, sa, sb, sa):
        return "0"
    s = math.floor(real_sqrt_at_amount0(L, sb, x_up + 1)) + 1
    assert amount0(L, sa, sb, s) <= x_up < amount0(L, sa, sb, s - 1)
    assert target(L, sa, sb, s, h) <= k < target(L, sa, sb, s - 1, h)
    return str(s)


def lower_threshold(L, sa, sb, h, held, band_eff, min_sz):
    """Largest integer sqrt price where target >= held + band_eff, or a sentinel."""
    x_max = amount0(L, sa, sb, sa)
    t_max = (x_max // WEI_PER_SZ) * h // BPS
    k = held + band_eff
    if k <= t_max:
        x_low = ceil_div(k * BPS, h) * WEI_PER_SZ
        s = math.floor(real_sqrt_at_amount0(L, sb, x_low))
        s = max(s, sa)
        assert amount0(L, sa, sb, s) >= x_low
        assert target(L, sa, sb, s, h) >= k
        if s < sb:
            assert target(L, sa, sb, s + 1, h) < k
        return str(s)
    if held < t_max and t_max - held >= min_sz:
        return str(sa)
    return "none"


def price_usd6(s: int) -> int:
    return ((s * s // Q96) * 10**18) // Q96


def main() -> None:
    rng = random.Random(0x5EED)
    out = {k: [] for k in [
        "L", "tickLower", "tickUpper", "sqrtPa", "sqrtPb", "s", "hedgeBps", "held", "bandEff", "minSz",
        "amount0", "amount1", "target", "upper", "lower", "priceUsd6",
    ]}
    # ETH/USDC around $500..$20,000: tick ~ -230000..-170000 for token0=WETH(18), token1=USDC(6)
    for _ in range(240):
        center = rng.randint(-230_000, -170_000)
        width = rng.choice([10, 60, 200, 1_000, 4_000, 20_000])
        tl = (center - width) // 10 * 10
        tu = (center + width) // 10 * 10 + 10
        tl, tu = max(tl, MIN_TICK), min(tu, MAX_TICK)
        sa, sb = sqrt_at_tick(tl), sqrt_at_tick(tu)
        L = rng.choice([10**12, 10**14, 10**15, 10**16, 10**17, 10**18]) * rng.randint(1, 999)
        # price inside, at edges, and outside the range
        mode = rng.random()
        if mode < 0.7:
            s = rng.randint(sa, sb)
        elif mode < 0.8:
            s = sa
        elif mode < 0.9:
            s = sb
        else:
            s = rng.choice([sa - rng.randint(1, sa // 100), sb + rng.randint(1, sb // 100)])
        h = rng.choice([0, 1, 2_500, 5_000, 6_500, 10_000])
        t = target(L, sa, sb, s, h)
        held = max(0, t + rng.randint(-t // 3 - 1, t // 3 + 1))
        band_eff = max(1, rng.choice([t // 20, t // 10, t // 4, 10**6, 10**7]) or 1)
        min_sz = rng.choice([10**5, 10**6, 7 * 10**5])
        band_eff = max(band_eff, min_sz)
        flat = L == 0 or h == 0
        out["L"].append(str(L))
        out["tickLower"].append(str(tl))
        out["tickUpper"].append(str(tu))
        out["sqrtPa"].append(str(sa))
        out["sqrtPb"].append(str(sb))
        out["s"].append(str(s))
        out["hedgeBps"].append(str(h))
        out["held"].append(str(held))
        out["bandEff"].append(str(band_eff))
        out["minSz"].append(str(min_sz))
        out["amount0"].append(str(amount0(L, sa, sb, s)))
        out["amount1"].append(str(amount1(L, sa, sb, s)))
        out["target"].append(str(t))
        out["upper"].append("flat" if flat else upper_threshold(L, sa, sb, h, held, band_eff))
        out["lower"].append("flat" if flat else lower_threshold(L, sa, sb, h, held, band_eff, min_sz))
        out["priceUsd6"].append(str(price_usd6(s)))
    print(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
