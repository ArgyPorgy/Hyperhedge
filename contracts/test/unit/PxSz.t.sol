// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Test } from "forge-std/Test.sol";
import { HLConstants } from "@hyper-evm-lib/src/common/HLConstants.sol";

import { CoreActions } from "../../src/lib/CoreActions.sol";
import { PxSz } from "../../src/lib/PxSz.sol";

/// @dev Harness so PxSz's internal functions can be exercised with vm.assume/expectRevert where needed.
contract PxSzTest is Test {
    uint8 internal constant ETH = 4;

    function test_oracleConversions() public pure {
        // ETH raw 164751 = $1,647.51
        assertEq(PxSz.oracleToUsd6(164_751, ETH), 1647.51e6);
        assertEq(PxSz.oracleToPx8(164_751, ETH), 1647.51e8);
        assertEq(PxSz.sziToSz8(-73, ETH), -730_000);
        assertEq(PxSz.lot(ETH), 1e4);
    }

    function test_tick_eth() public pure {
        assertEq(PxSz.tick(1647.51e8, ETH), 1e7, "4 int digits -> 1 dp");
        assertEq(PxSz.tick(16_475.1e8, ETH), 1e8, "5 int digits -> integer");
        assertEq(PxSz.tick(164_751e8, ETH), 1e8, "integers always valid");
        assertEq(PxSz.tick(164.751e8, ETH), 1e6, "capped at 2 dp for szDecimals 4");
    }

    /// @dev Examples from Hyperliquid's tick and lot size page.
    function test_docExamples() public pure {
        // 1234.5 valid, 1234.56 not (too many significant figures)
        assertTrue(PxSz.isValidPx(1234.5e8, 1));
        assertFalse(PxSz.isValidPx(1234.56e8, 1));
        // 0.001234 valid, 0.0012345 not (more than 6 decimals), szDecimals 0
        assertTrue(PxSz.isValidPx(0.001234e8, 0));
        assertFalse(PxSz.isValidPx(123_450, 0));
        // szDecimals = 1: 0.01234 valid, 0.012345 not (more than 5 decimals)
        assertTrue(PxSz.isValidPx(0.01234e8, 1));
        assertFalse(PxSz.isValidPx(1_234_500, 1));
        // 123456 is valid even though 12345.6 is not
        assertTrue(PxSz.isValidPx(123_456e8, 0));
        assertFalse(PxSz.isValidPx(12_345.6e8, 0));
    }

    function test_roundPx() public pure {
        assertEq(PxSz.roundPx(1647.51e8, ETH, false), 1647.5e8);
        assertEq(PxSz.roundPx(1647.51e8, ETH, true), 1647.6e8);
        assertEq(PxSz.roundPx(9999.95e8, ETH, true), 10_000e8);
        assertTrue(PxSz.isValidPx(PxSz.roundPx(9999.95e8, ETH, true), ETH));
    }

    function test_roundSz() public pure {
        assertEq(PxSz.roundSzDown(728_373, ETH), 720_000);
        assertEq(PxSz.roundSzDown(9_999, ETH), 0);
    }

    function test_limitPx_slippageBound() public pure {
        uint256 px8 = 1647.51e8;
        uint256 buy = PxSz.limitPx(px8, 50, true, ETH);
        uint256 sell = PxSz.limitPx(px8, 50, false, ETH);
        assertLe(buy, px8 * 10_050 / 10_000);
        assertGt(buy, px8);
        assertGe(sell * 10_000, px8 * 9_950);
        assertLt(sell, px8);
        assertTrue(PxSz.isValidPx(buy, ETH));
        assertTrue(PxSz.isValidPx(sell, ETH));
    }

    function test_notional() public pure {
        // 0.0073 ETH at $1,647.5 = $12.02675
        assertEq(PxSz.notionalUsd6(730_000, 1647.5e8), 12_026_750);
    }

    function test_coreWriterEncoding() public pure {
        bytes memory enc = CoreActions.encode(HLConstants.USD_CLASS_TRANSFER_ACTION, abi.encode(uint64(1e6), true));
        // Matches the CoreWriterCaller example in Hyperliquid's docs: 0x01 0x00 0x00 0x07 || abi.encode(ntl, toPerp)
        assertEq(uint8(enc[0]), 1);
        assertEq(uint8(enc[1]), 0);
        assertEq(uint8(enc[2]), 0);
        assertEq(uint8(enc[3]), 7);
        assertEq(enc.length, 4 + 64);
        bytes memory order = CoreActions.encode(
            HLConstants.LIMIT_ORDER_ACTION, abi.encode(uint32(1), false, uint64(1639e8), uint64(730_000), false, uint8(3), uint128(1 << 64 | 1))
        );
        assertEq(uint8(order[3]), 1);
        assertEq(order.length, 4 + 7 * 32);
    }

    // ------------------------------------------------------------------------------------------------
    // Fuzz
    // ------------------------------------------------------------------------------------------------

    function testFuzz_roundPxAlwaysValid(uint256 px8, uint8 szDecimals, bool up) public pure {
        szDecimals = uint8(bound(szDecimals, 0, 5));
        px8 = bound(px8, 1, 1e17);
        uint256 r = PxSz.roundPx(px8, szDecimals, up);
        assertTrue(PxSz.isValidPx(r, szDecimals) || r == 0, "invalid px");
        uint256 step = PxSz.tick(px8, szDecimals);
        if (up) assertLe(r - px8, step);
        else assertLe(px8 - r, step);
        if (up) assertGe(r, px8);
        else assertLe(r, px8);
    }

    function testFuzz_roundSzAlwaysLot(uint256 sz8, uint8 szDecimals) public pure {
        szDecimals = uint8(bound(szDecimals, 0, 6));
        sz8 = bound(sz8, 0, type(uint64).max);
        uint256 r = PxSz.roundSzDown(sz8, szDecimals);
        assertEq(r % PxSz.lot(szDecimals), 0);
        assertLe(r, sz8);
        assertLt(sz8 - r, PxSz.lot(szDecimals));
    }

    function testFuzz_limitPxNeverExceedsSlippage(uint64 raw, uint16 slip, bool isBuy) public pure {
        raw = uint64(bound(raw, 100, 1e10));
        slip = uint16(bound(slip, 1, 300));
        uint256 px8 = PxSz.oracleToPx8(raw, ETH);
        uint256 lim = PxSz.limitPx(px8, slip, isBuy, ETH);
        assertTrue(PxSz.isValidPx(lim, ETH));
        if (isBuy) assertLe(lim * 10_000, px8 * (10_000 + slip));
        else assertGe(lim * 10_000, px8 * (10_000 - slip));
    }
}
