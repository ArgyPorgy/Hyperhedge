// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Test } from "forge-std/Test.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";

import { DeltaMath } from "../../src/lib/DeltaMath.sol";

contract DeltaMathTest is Test {
    using DeltaMath for DeltaMath.Range;

    // Base WETH/USDC 0.05% around $1,647: tick -202254, sqrtPriceX96 read on-chain.
    uint160 internal constant S_1647 = 3215316481197747454801581;

    struct Vectors {
        string[] L;
        string[] tickLower;
        string[] tickUpper;
        string[] sqrtPa;
        string[] sqrtPb;
        string[] s;
        string[] hedgeBps;
        string[] held;
        string[] bandEff;
        string[] minSz;
        string[] amount0;
        string[] amount1;
        string[] target;
        string[] upper;
        string[] lower;
        string[] priceUsd6;
    }

    function _load() internal view returns (Vectors memory v) {
        string memory json = vm.readFile("test/vectors/delta_vectors.json");
        v.L = vm.parseJsonStringArray(json, ".L");
        v.tickLower = vm.parseJsonStringArray(json, ".tickLower");
        v.tickUpper = vm.parseJsonStringArray(json, ".tickUpper");
        v.sqrtPa = vm.parseJsonStringArray(json, ".sqrtPa");
        v.sqrtPb = vm.parseJsonStringArray(json, ".sqrtPb");
        v.s = vm.parseJsonStringArray(json, ".s");
        v.hedgeBps = vm.parseJsonStringArray(json, ".hedgeBps");
        v.held = vm.parseJsonStringArray(json, ".held");
        v.bandEff = vm.parseJsonStringArray(json, ".bandEff");
        v.minSz = vm.parseJsonStringArray(json, ".minSz");
        v.amount0 = vm.parseJsonStringArray(json, ".amount0");
        v.amount1 = vm.parseJsonStringArray(json, ".amount1");
        v.target = vm.parseJsonStringArray(json, ".target");
        v.upper = vm.parseJsonStringArray(json, ".upper");
        v.lower = vm.parseJsonStringArray(json, ".lower");
        v.priceUsd6 = vm.parseJsonStringArray(json, ".priceUsd6");
    }

    function _u(string memory x) internal pure returns (uint256) {
        return vm.parseUint(x);
    }

    // ------------------------------------------------------------------------------------------------
    // Reference vectors (exact rational arithmetic, see test/vectors/gen_delta_vectors.py)
    // ------------------------------------------------------------------------------------------------

    function test_vectors_amountsTargetsPrices() public view {
        Vectors memory v = _load();
        assertEq(v.L.length, 240);
        for (uint256 i; i < v.L.length; ++i) {
            uint128 L = uint128(_u(v.L[i]));
            uint160 sa = TickMath.getSqrtPriceAtTick(int24(vm.parseInt(v.tickLower[i])));
            uint160 sb = TickMath.getSqrtPriceAtTick(int24(vm.parseInt(v.tickUpper[i])));
            assertApproxEqAbs(sa, _u(v.sqrtPa[i]), 1, "sqrtPa");
            assertApproxEqAbs(sb, _u(v.sqrtPb[i]), 1, "sqrtPb");
            // Use the reference sqrt prices so the remaining checks are exact.
            sa = uint160(_u(v.sqrtPa[i]));
            sb = uint160(_u(v.sqrtPb[i]));
            uint160 s = uint160(_u(v.s[i]));
            uint16 h = uint16(_u(v.hedgeBps[i]));
            assertEq(DeltaMath.amount0(L, sa, sb, s), _u(v.amount0[i]), "amount0");
            assertEq(DeltaMath.amount1(L, sa, sb, s), _u(v.amount1[i]), "amount1");
            assertEq(uint256(uint64(DeltaMath.targetSz(L, sa, sb, s, h))), _u(v.target[i]), "target");
            assertEq(DeltaMath.priceUsd6(s), _u(v.priceUsd6[i]), "priceUsd6");
        }
    }

    function test_vectors_triggersExact() public view {
        Vectors memory v = _load();
        for (uint256 i; i < v.L.length; ++i) {
            DeltaMath.Range memory r = DeltaMath.Range({
                liquidity: uint128(_u(v.L[i])),
                sqrtPaX96: uint160(_u(v.sqrtPa[i])),
                sqrtPbX96: uint160(_u(v.sqrtPb[i])),
                hedgeBps: uint16(_u(v.hedgeBps[i]))
            });
            int64 held = int64(uint64(_u(v.held[i])));
            (uint160 lower, uint160 upper) = r.triggers(held, _u(v.bandEff[i]), _u(v.minSz[i]));
            assertEq(upper, _expected(v.upper[i], held > 0 ? 0 : DeltaMath.NO_UPPER, DeltaMath.NO_UPPER), "upper");
            assertEq(lower, _expected(v.lower[i], DeltaMath.NO_LOWER, DeltaMath.NO_LOWER), "lower");
        }
    }

    function _expected(string memory ref, uint160 flat, uint160 none) internal pure returns (uint160) {
        bytes32 h = keccak256(bytes(ref));
        if (h == keccak256("flat")) return flat;
        if (h == keccak256("none")) return none;
        return uint160(vm.parseUint(ref));
    }

    // ------------------------------------------------------------------------------------------------
    // Units and edges
    // ------------------------------------------------------------------------------------------------

    function test_priceAt1647() public pure {
        uint256 px6 = DeltaMath.priceUsd6(S_1647);
        assertApproxEqRel(px6, 1647.0e6, 0.001e18);
    }

    function test_sqrtPriceFromUsd6_roundTrip() public pure {
        uint160 s = DeltaMath.sqrtPriceFromUsd6(1647.51e6);
        assertApproxEqRel(DeltaMath.priceUsd6(s), 1647.51e6, 1e12);
        assertEq(DeltaMath.sqrtPriceFromUsd6(0), 0);
    }

    function test_minOrderSz_is12usd() public pure {
        // $12 / $1,647.51 = 0.00728372... ETH -> 728,373 sz (rounded up)
        uint160 s = DeltaMath.sqrtPriceFromUsd6(1647.51e6);
        uint256 sz = DeltaMath.minOrderSz(s);
        assertApproxEqAbs(sz, 728_373, 2);
        assertGe(sz * DeltaMath.priceUsd6(s) / 1e8, 12e6 - 1);
    }

    function test_amount0_rangeEdges() public pure {
        uint128 L = 1e15;
        uint160 sa = TickMath.getSqrtPriceAtTick(-203_000);
        uint160 sb = TickMath.getSqrtPriceAtTick(-201_000);
        uint256 xMax = DeltaMath.amount0(L, sa, sb, sa);
        assertGt(xMax, 0);
        assertEq(DeltaMath.amount0(L, sa, sb, sa - 1_000), xMax, "below range = max");
        assertEq(DeltaMath.amount0(L, sa, sb, sb), 0, "at upper edge = 0");
        assertEq(DeltaMath.amount0(L, sa, sb, sb + 1), 0, "above range = 0");
        assertEq(DeltaMath.amount0(0, sa, sb, sa), 0, "no liquidity");
        assertEq(DeltaMath.amount0(L, sb, sa, sa), 0, "inverted range");
        assertEq(DeltaMath.amount1(L, sa, sb, sa), 0);
        assertGt(DeltaMath.amount1(L, sa, sb, sb), 0);
    }

    function test_targetScalesWithRatio() public pure {
        uint128 L = 3e15;
        uint160 sa = TickMath.getSqrtPriceAtTick(-203_000);
        uint160 sb = TickMath.getSqrtPriceAtTick(-201_000);
        uint160 s = TickMath.getSqrtPriceAtTick(-202_000);
        int64 full = DeltaMath.targetSz(L, sa, sb, s, 10_000);
        int64 part = DeltaMath.targetSz(L, sa, sb, s, 6_500);
        assertEq(part, int64(int256(full) * 6_500 / 10_000));
        assertEq(DeltaMath.targetSz(L, sa, sb, s, 0), 0);
    }

    function test_needsRehedge_rules() public pure {
        DeltaMath.Range memory r = DeltaMath.Range({
            liquidity: 3e15,
            sqrtPaX96: TickMath.getSqrtPriceAtTick(-203_000),
            sqrtPbX96: TickMath.getSqrtPriceAtTick(-201_000),
            hedgeBps: 6_500
        });
        uint160 mid = TickMath.getSqrtPriceAtTick(-202_000);
        // Inside band: no.
        assertFalse(r.needsRehedge(1_000_000, 1_000_100, mid, 500_000, 100_000));
        // One band away: yes.
        assertTrue(r.needsRehedge(1_000_000, 1_500_000, mid, 500_000, 100_000));
        // Below range with a tradable gap under one band: top up.
        assertTrue(r.needsRehedge(2_000_000, 1_800_000, r.sqrtPaX96, 500_000, 100_000));
        assertFalse(r.needsRehedge(2_000_000, 1_950_000, r.sqrtPaX96, 500_000, 100_000));
        // Above range with any short left: close.
        assertTrue(r.needsRehedge(0, 10, r.sqrtPbX96, 500_000, 100_000));
        // Flat exposure: close.
        r.liquidity = 0;
        assertTrue(r.needsRehedge(0, 10, mid, 500_000, 100_000));
    }

    function test_triggersBracketAfterRehedge() public pure {
        DeltaMath.Range memory r = DeltaMath.Range({
            liquidity: 3e15,
            sqrtPaX96: TickMath.getSqrtPriceAtTick(-203_000),
            sqrtPbX96: TickMath.getSqrtPriceAtTick(-201_000),
            hedgeBps: 6_500
        });
        uint160 s = TickMath.getSqrtPriceAtTick(-202_100);
        int64 hedged = r.targetSz(s);
        uint256 minSz = DeltaMath.minOrderSz(s);
        uint256 band = minSz * 3;
        (uint160 lo, uint160 up) = r.triggers(hedged, band, minSz);
        assertLt(lo, s);
        assertGt(up, s);
        assertFalse(r.needsRehedge(r.targetSz(lo + 1), hedged, lo + 1, band, minSz));
        assertFalse(r.needsRehedge(r.targetSz(up - 1), hedged, up - 1, band, minSz));
        assertTrue(r.needsRehedge(r.targetSz(lo), hedged, lo, band, minSz));
        assertTrue(r.needsRehedge(r.targetSz(up), hedged, up, band, minSz));
    }

    function test_triggers_flatExposure() public pure {
        DeltaMath.Range memory r = DeltaMath.Range({
            liquidity: 0,
            sqrtPaX96: TickMath.getSqrtPriceAtTick(-203_000),
            sqrtPbX96: TickMath.getSqrtPriceAtTick(-201_000),
            hedgeBps: 6_500
        });
        (uint160 lo, uint160 up) = r.triggers(5, 100, 10);
        assertEq(lo, DeltaMath.NO_LOWER);
        assertEq(up, 0, "open short with no exposure is due now");
        (lo, up) = r.triggers(0, 100, 10);
        assertEq(up, DeltaMath.NO_UPPER);
    }
}
