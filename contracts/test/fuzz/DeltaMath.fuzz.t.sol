// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Test } from "forge-std/Test.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";

import { DeltaMath } from "../../src/lib/DeltaMath.sol";

contract DeltaMathFuzzTest is Test {
    using DeltaMath for DeltaMath.Range;

    /// @dev ETH/USDC between ~$50 and ~$100,000.
    int24 internal constant TICK_MIN = -253_000;
    int24 internal constant TICK_MAX = -161_000;

    function _range(uint128 L, int24 tl, int24 width, uint16 h) internal pure returns (DeltaMath.Range memory r) {
        tl = int24(bound(tl, TICK_MIN, TICK_MAX - 20));
        width = int24(bound(width, 10, 40_000));
        int24 tu = tl + width > TICK_MAX ? TICK_MAX : tl + width;
        r.liquidity = uint128(bound(L, 1e9, 1e24));
        r.sqrtPaX96 = TickMath.getSqrtPriceAtTick(tl);
        r.sqrtPbX96 = TickMath.getSqrtPriceAtTick(tu);
        r.hedgeBps = uint16(bound(h, 1, 10_000));
    }

    function testFuzz_amount0MonotonicDecreasing(uint128 L, int24 tl, int24 width, uint160 s1, uint160 s2) public pure {
        DeltaMath.Range memory r = _range(L, tl, width, 10_000);
        uint160 lo = r.sqrtPaX96 / 2;
        uint160 hi = r.sqrtPbX96 + r.sqrtPbX96 / 2;
        s1 = uint160(bound(s1, lo, hi));
        s2 = uint160(bound(s2, s1, hi));
        assertGe(
            DeltaMath.amount0(r.liquidity, r.sqrtPaX96, r.sqrtPbX96, s1),
            DeltaMath.amount0(r.liquidity, r.sqrtPaX96, r.sqrtPbX96, s2)
        );
    }

    function testFuzz_targetBoundedByCap(uint128 L, int24 tl, int24 width, uint16 h, uint160 s) public pure {
        DeltaMath.Range memory r = _range(L, tl, width, h);
        s = uint160(bound(s, r.sqrtPaX96 / 2, r.sqrtPbX96 * 2));
        int64 t = r.targetSz(s);
        assertGe(t, 0);
        assertLe(t, r.targetSz(r.sqrtPaX96));
        uint256 x = DeltaMath.amount0(r.liquidity, r.sqrtPaX96, r.sqrtPbX96, s);
        assertLe(uint256(uint64(t)), x / DeltaMath.WEI_PER_SZ * r.hedgeBps / 10_000);
    }

    /// @dev Strictly between the triggers no rehedge is due, and at each trigger one is.
    function testFuzz_triggersAreTight(uint128 L, int24 tl, int24 width, uint16 h, uint160 s, uint256 bandMul) public pure {
        DeltaMath.Range memory r = _range(L, tl, width, h);
        s = uint160(bound(s, r.sqrtPaX96, r.sqrtPbX96 - 1));
        int64 hedged = r.targetSz(s);
        uint256 minSz = DeltaMath.minOrderSz(s);
        uint256 band = minSz * bound(bandMul, 1, 50);
        (uint160 lo, uint160 up) = r.triggers(hedged, band, minSz);

        // The price that set `hedged` is strictly inside.
        assertTrue(s > lo && s < up, "s inside triggers");
        assertFalse(r.needsRehedge(hedged, hedged, s, band, minSz));
        if (lo != DeltaMath.NO_LOWER && lo < r.sqrtPbX96) {
            assertTrue(r.needsRehedge(r.targetSz(lo), hedged, lo, band, minSz), "due at lower");
            assertFalse(r.needsRehedge(r.targetSz(lo + 1), hedged, lo + 1, band, minSz), "not due above lower");
        }
        if (up != DeltaMath.NO_UPPER && up > r.sqrtPaX96) {
            assertTrue(r.needsRehedge(r.targetSz(up), hedged, up, band, minSz), "due at upper");
            assertFalse(r.needsRehedge(r.targetSz(up - 1), hedged, up - 1, band, minSz), "not due below upper");
        }
    }

    function testFuzz_sqrtFromUsdRoundTrip(uint256 px6) public pure {
        px6 = bound(px6, 1e6, 1e12);
        uint160 s = DeltaMath.sqrtPriceFromUsd6(px6);
        // Floors in sqrt and in priceUsd6 lose at most one unit plus 1e-9 relative.
        assertApproxEqAbs(DeltaMath.priceUsd6(s), px6, px6 / 1e9 + 1);
    }

    function testFuzz_valueNonNegativeAndMonotoneInL(uint128 L, int24 tl, int24 width, uint160 s) public pure {
        DeltaMath.Range memory r = _range(L, tl, width, 10_000);
        s = uint160(bound(s, r.sqrtPaX96 / 2, r.sqrtPbX96 * 2));
        uint256 v1 = DeltaMath.valueInToken1(r.liquidity, r.sqrtPaX96, r.sqrtPbX96, s);
        uint256 v2 = DeltaMath.valueInToken1(r.liquidity * 2, r.sqrtPaX96, r.sqrtPbX96, s);
        assertGe(v2, v1);
    }
}
