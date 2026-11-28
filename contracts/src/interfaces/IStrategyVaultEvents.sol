// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { HedgeParams } from "../lib/HedgeTypes.sol";

/// @notice Registry events emitted by StrategyVault and consumed by HedgeReactive.
/// @dev Payloads use static types only so the reactive contract can length-check before decoding.
interface IStrategyVaultEvents {
    event StrategyRegistered(
        bytes32 indexed id,
        address indexed owner,
        address pool,
        uint256 tokenId,
        uint128 liquidity,
        int24 tickLower,
        int24 tickUpper,
        address hedger,
        HedgeParams params,
        uint160 sqrtPriceX96
    );
    event StrategyUpdated(bytes32 indexed id, uint128 liquidity, HedgeParams params, uint160 sqrtPriceX96);
    event StrategyPaused(bytes32 indexed id);
    event StrategyResumed(bytes32 indexed id, uint160 sqrtPriceX96);
    event StrategyClosed(bytes32 indexed id);
    event FeesCollected(bytes32 indexed id, uint256 amount0, uint256 amount1, uint256 fee0, uint256 fee1);
}
