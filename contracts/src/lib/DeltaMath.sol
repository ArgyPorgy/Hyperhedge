// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Math } from "@openzeppelin/contracts/utils/math/Math.sol";
import { FullMath } from "@uniswap/v4-core/src/libraries/FullMath.sol";
import { SqrtPriceMath } from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";

/// @title DeltaMath
/// @notice Token0 exposure of a concentrated-liquidity position, the hedge target derived from it, and the
///         sqrt-price bounds at which that target moves by one band. Shared by the reactive contract and the
///         Hedgers so both sides size from identical integer math.
/// @dev Conventions: sqrt prices are Q64.96 of token1/token0 in raw units. token0 is the hedged asset with
///      18 decimals, token1 the USD quote with 6 decimals. Sizes ("sz") are 1e8 units of token0, the unit
///      HyperCore uses for order sizes. All functions are pure and never revert on in-range inputs.
library DeltaMath {
    uint256 internal constant Q96 = 1 << 96;
    uint256 internal constant Q192 = 1 << 192;
    uint256 internal constant BPS = 10_000;
    uint256 internal constant SZ_ONE = 1e8;
    uint256 internal constant WEI_PER_SZ = 1e10;
    uint256 internal constant WEI_ONE = 1e18;
    uint256 internal constant USD6_ONE = 1e6;
    /// @notice HyperCore rejects orders under $10 notional; every component treats $12 as the floor.
    uint256 internal constant MIN_ORDER_USD6 = 12e6;

    uint160 internal constant NO_LOWER = 0;
    uint160 internal constant NO_UPPER = type(uint160).max;

    // ------------------------------------------------------------------------------------------------
    // Position amounts
    // ------------------------------------------------------------------------------------------------

    /// @notice token0 (wei) held by liquidity `L` over [sa, sb) at sqrt price `s`, rounded down.
    /// @dev x = L * (sb - s) / (s * sb), clamped to the range edges. Matches Uniswap's getAmount0Delta.
    function amount0(uint128 L, uint160 sa, uint160 sb, uint160 s) internal pure returns (uint256) {
        if (L == 0 || sa == 0 || sa >= sb || s >= sb) return 0;
        if (s < sa) s = sa;
        return FullMath.mulDiv(uint256(L) << 96, sb - s, sb) / s;
    }

    /// @notice token1 (raw) held by liquidity `L` over [sa, sb) at sqrt price `s`, rounded down.
    function amount1(uint128 L, uint160 sa, uint160 sb, uint160 s) internal pure returns (uint256) {
        if (L == 0 || sa >= sb || s <= sa) return 0;
        if (s > sb) s = sb;
        return FullMath.mulDiv(L, s - sa, Q96);
    }

    /// @notice Position value in token1 raw units at sqrt price `s`.
    function valueInToken1(uint128 L, uint160 sa, uint160 sb, uint160 s) internal pure returns (uint256) {
        uint256 x = amount0(L, sa, sb, s);
        uint256 y = amount1(L, sa, sb, s);
        return y + FullMath.mulDiv(x, FullMath.mulDiv(s, s, Q96), Q96);
    }

    /// @notice Hedge target in sz: hedgeBps * token0 exposure, saturating at int64 max.
    function targetSz(uint128 L, uint160 sa, uint160 sb, uint160 s, uint16 hedgeBps) internal pure returns (int64) {
        uint256 x = amount0(L, sa, sb, s) / WEI_PER_SZ;
        return _toInt64(x * hedgeBps / BPS);
    }

    // ------------------------------------------------------------------------------------------------
    // Prices
    // ------------------------------------------------------------------------------------------------

    /// @notice USD (6 dp) per one token0 at sqrt price `s`.
    function priceUsd6(uint160 s) internal pure returns (uint256) {
        return FullMath.mulDiv(FullMath.mulDiv(s, s, Q96), WEI_ONE, Q96);
    }

    /// @notice Sqrt price for a USD price with 6 decimals. Inverse of `priceUsd6` up to rounding.
    function sqrtPriceFromUsd6(uint256 px6) internal pure returns (uint160) {
        if (px6 == 0) return 0;
        // p_raw = px6 / 1e6 * 1e6 / 1e18 = px6 / 1e18 token1-raw per token0-wei; s = sqrt(p_raw * 2^192)
        uint256 ratioX192 = FullMath.mulDiv(px6, Q192, WEI_ONE);
        uint256 root = Math.sqrt(ratioX192);
        return root > type(uint160).max ? type(uint160).max : uint160(root);
    }

    /// @notice Smallest size (sz) worth at least `usd6` at sqrt price `s`.
    function szForUsd6(uint256 usd6, uint160 s) internal pure returns (uint256) {
        uint256 px6 = priceUsd6(s);
        if (px6 == 0) return type(uint64).max;
        return FullMath.mulDivRoundingUp(usd6, SZ_ONE, px6);
    }

    /// @notice Minimum order size at sqrt price `s` ($12 of token0).
    function minOrderSz(uint160 s) internal pure returns (uint256) {
        return szForUsd6(MIN_ORDER_USD6, s);
    }

    // ------------------------------------------------------------------------------------------------
    // Rehedge decision and triggers
    // ------------------------------------------------------------------------------------------------

    /// @notice Position geometry and hedge ratio.
    struct Range {
        uint128 liquidity;
        uint160 sqrtPaX96;
        uint160 sqrtPbX96;
        uint16 hedgeBps;
    }

    /// @notice True when exposure is zero at every price (no liquidity, zero ratio or an empty range).
    function isFlat(Range memory r) internal pure returns (bool) {
        return r.liquidity == 0 || r.hedgeBps == 0 || r.sqrtPaX96 == 0 || r.sqrtPaX96 >= r.sqrtPbX96;
    }

    /// @notice Hedge target of `r` at sqrt price `s`.
    function targetSz(Range memory r, uint160 s) internal pure returns (int64) {
        return targetSz(r.liquidity, r.sqrtPaX96, r.sqrtPbX96, s, r.hedgeBps);
    }

    /// @notice Whether a position at sqrt price `s` with `hedged` short needs a rehedge to `target`.
    /// @param bandEff max(band, minimum order size at s).
    /// @param minSz   minimum order size at s.
    function needsRehedge(Range memory r, int64 target, int64 hedged, uint160 s, uint256 bandEff, uint256 minSz)
        internal
        pure
        returns (bool)
    {
        int256 diff = int256(target) - int256(hedged);
        uint256 absDiff = diff >= 0 ? uint256(diff) : uint256(-diff);
        if (absDiff >= bandEff) return true;
        // Below range the target is at its cap: top up once the gap is tradable.
        if (s <= r.sqrtPaX96 && diff > 0 && absDiff >= minSz) return true;
        // Exposure is gone (above range, no liquidity, zero ratio): close whatever is left.
        if (target == 0 && hedged > 0 && (isFlat(r) || s >= r.sqrtPbX96)) return true;
        return false;
    }

    /// @notice Sqrt-price bounds outside of which `needsRehedge` can become true.
    /// @dev Inside (lower, upper) the target stays within one band of `hedged`, so the reactive contract can
    ///      skip the full computation with two comparisons. `lower == NO_LOWER` and `upper == NO_UPPER` mean no
    ///      trigger on that side; `upper == 0` means a rehedge is already due at any price.
    function triggers(Range memory r, int64 hedged, uint256 bandEff, uint256 minSz)
        internal
        pure
        returns (uint160 lower, uint160 upper)
    {
        uint256 held = hedged > 0 ? uint256(uint64(hedged)) : 0;
        // Exposure identically zero: only an open short matters, and it is due now.
        if (isFlat(r)) return (NO_LOWER, held > 0 ? 0 : NO_UPPER);
        uint256 xMax = amount0(r.liquidity, r.sqrtPaX96, r.sqrtPbX96, r.sqrtPaX96);
        upper = _upperTrigger(r, held, bandEff, xMax);
        lower = _lowerTrigger(r, held, bandEff, minSz, xMax);
    }

    /// @dev Smallest s with target <= held - bandEff (price up, exposure down).
    function _upperTrigger(Range memory r, uint256 held, uint256 bandEff, uint256 xMax) private pure returns (uint160) {
        if (held == 0) return NO_UPPER;
        // Less than a band open: close when the price leaves the range on top.
        if (held < bandEff) return r.sqrtPbX96;
        // floor(floor(x / 1e10) * h / 1e4) <= k  <=>  x <= xUp
        uint256 a = Math.ceilDiv((held - bandEff + 1) * BPS, r.hedgeBps) - 1;
        uint256 xUp = (a + 1) * WEI_PER_SZ - 1;
        if (xUp >= xMax) return 0;
        return _sqrtAtAmount0Up(r, xUp);
    }

    /// @dev Largest s with target >= held + bandEff (price down, exposure up).
    function _lowerTrigger(Range memory r, uint256 held, uint256 bandEff, uint256 minSz, uint256 xMax)
        private
        pure
        returns (uint160)
    {
        uint256 tMax = (xMax / WEI_PER_SZ) * r.hedgeBps / BPS;
        uint256 k = held + bandEff;
        if (k <= tMax) return _sqrtAtAmount0Down(r, Math.ceilDiv(k * BPS, r.hedgeBps) * WEI_PER_SZ);
        // The cap is within one band: top up when the price leaves the range at the bottom.
        if (held < tMax && tMax - held >= minSz) return r.sqrtPaX96;
        return NO_LOWER;
    }

    /// @dev Bound on rounding corrections. The closed-form inverse is exact to one unit for realistic sizes;
    ///      the bound keeps pathological inputs from burning gas inside react().
    uint256 private constant MAX_NUDGE = 4;

    /// @dev Smallest sqrt price in [sa, sb] with amount0 <= x. Requires x < amount0(sa).
    ///      amount0 floors, so amount0(s) <= x  <=>  realX(s) < x + 1: start from ceil(s*(x + 1)).
    function _sqrtAtAmount0Up(Range memory r, uint256 x) private pure returns (uint160 s) {
        (uint128 L, uint160 sa, uint160 sb) = (r.liquidity, r.sqrtPaX96, r.sqrtPbX96);
        s = SqrtPriceMath.getNextSqrtPriceFromAmount0RoundingUp(sb, L, x + 1, true);
        if (s < sa) s = sa;
        for (uint256 i; i < MAX_NUDGE && s < sb && amount0(L, sa, sb, s) > x; ++i) {
            unchecked {
                ++s;
            }
        }
    }

    /// @dev Largest sqrt price in [sa, sb] with amount0 >= x. Requires 0 < x <= amount0(sa).
    ///      amount0(s) >= x  <=>  realX(s) >= x: the answer is floor(s*(x)), one below the rounded-up inverse.
    function _sqrtAtAmount0Down(Range memory r, uint256 x) private pure returns (uint160 s) {
        (uint128 L, uint160 sa, uint160 sb) = (r.liquidity, r.sqrtPaX96, r.sqrtPbX96);
        s = SqrtPriceMath.getNextSqrtPriceFromAmount0RoundingUp(sb, L, x, true);
        if (s < sa) return sa;
        if (s > sb) s = sb;
        for (uint256 i; i < MAX_NUDGE && s > sa && amount0(L, sa, sb, s) < x; ++i) {
            unchecked {
                --s;
            }
        }
    }

    function _toInt64(uint256 v) private pure returns (int64) {
        return v > uint256(uint64(type(int64).max)) ? type(int64).max : int64(uint64(v));
    }
}
