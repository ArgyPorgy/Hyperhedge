// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Math } from "@openzeppelin/contracts/utils/math/Math.sol";

/// @title PxSz
/// @notice HyperCore perp price and size encoding for CoreWriter limit orders.
/// @dev CoreWriter takes `limitPx` and `sz` as 1e8 x the human value ("px8", "sz8").
///      Perp prices: at most 5 significant figures and at most (6 - szDecimals) decimals; integer prices are
///      always valid. Sizes: multiples of 10^-szDecimals. Oracle precompile prices are raw / 10^(6 - szDecimals).
library PxSz {
    uint256 internal constant SCALE = 1e8;
    uint256 internal constant MAX_PERP_DECIMALS = 6;
    uint256 internal constant SIG_FIGS = 5;
    uint256 internal constant BPS = 10_000;

    /// @notice Oracle precompile price -> USD with 6 decimals.
    function oracleToUsd6(uint64 raw, uint8 szDecimals) internal pure returns (uint256) {
        return uint256(raw) * 10 ** szDecimals;
    }

    /// @notice Oracle precompile price -> px8.
    function oracleToPx8(uint64 raw, uint8 szDecimals) internal pure returns (uint256) {
        return uint256(raw) * 10 ** (2 + szDecimals);
    }

    /// @notice HyperCore position size (10^-szDecimals units) -> sz8.
    function sziToSz8(int64 szi, uint8 szDecimals) internal pure returns (int256) {
        return int256(szi) * int256(10 ** (8 - szDecimals));
    }

    /// @notice Lot size in sz8.
    function lot(uint8 szDecimals) internal pure returns (uint256) {
        return 10 ** (8 - szDecimals);
    }

    /// @notice Price increment in px8 at `px8`.
    function tick(uint256 px8, uint8 szDecimals) internal pure returns (uint256 step) {
        if (px8 == 0) return 10 ** (8 - (MAX_PERP_DECIMALS - szDecimals));
        uint256 digits = Math.log10(px8) + 1;
        step = digits > SIG_FIGS ? 10 ** (digits - SIG_FIGS) : 1;
        if (step > SCALE) step = SCALE;
        uint256 minStep = 10 ** (8 - (MAX_PERP_DECIMALS - szDecimals));
        if (step < minStep) step = minStep;
    }

    /// @notice Round a price to a valid perp price.
    function roundPx(uint256 px8, uint8 szDecimals, bool up) internal pure returns (uint256) {
        uint256 step = tick(px8, szDecimals);
        uint256 rem = px8 % step;
        if (rem == 0) return px8;
        if (!up) return px8 - rem;
        // Rounding up can add a digit; the result is then a power of ten, valid under the coarser step.
        return px8 - rem + step;
    }

    /// @notice Whether `px8` is a valid perp limit price.
    function isValidPx(uint256 px8, uint8 szDecimals) internal pure returns (bool) {
        return px8 > 0 && px8 % tick(px8, szDecimals) == 0;
    }

    /// @notice Round a size down to the lot.
    function roundSzDown(uint256 sz8, uint8 szDecimals) internal pure returns (uint256) {
        return sz8 - (sz8 % lot(szDecimals));
    }

    /// @notice IOC limit price `slipBps` through the oracle, rounded so the slippage never exceeds `slipBps`.
    function limitPx(uint256 oraclePx8, uint16 slipBps, bool isBuy, uint8 szDecimals) internal pure returns (uint256) {
        if (isBuy) {
            return roundPx(oraclePx8 * (BPS + slipBps) / BPS, szDecimals, false);
        }
        uint256 raw = Math.mulDiv(oraclePx8, BPS - slipBps, BPS, Math.Rounding.Ceil);
        return roundPx(raw, szDecimals, true);
    }

    /// @notice Notional in USD 6 dp of `sz8` at `px8`.
    function notionalUsd6(uint256 sz8, uint256 px8) internal pure returns (uint256) {
        return sz8 * px8 / 1e10;
    }
}
