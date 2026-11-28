// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { HLConstants } from "@hyper-evm-lib/src/common/HLConstants.sol";

/// @title CoreActions
/// @notice CoreWriter action encoding: 0x01 version byte, 3-byte big-endian action id, ABI-encoded fields.
/// @dev HyperCore processes actions after the EVM block and drops invalid ones without reverting; order and vault
///      actions are additionally delayed a few seconds on-chain.
library CoreActions {
    address internal constant CORE_WRITER = 0x3333333333333333333333333333333333333333;
    address internal constant HYPE_SYSTEM = 0x2222222222222222222222222222222222222222;
    address internal constant USDC_SYSTEM = 0x2000000000000000000000000000000000000000;
    uint64 internal constant USDC_TOKEN = 0;
    uint32 internal constant SPOT_DEX = type(uint32).max;
    uint8 internal constant TIF_IOC = 3;

    function encode(uint24 action, bytes memory fields) internal pure returns (bytes memory) {
        return abi.encodePacked(uint8(1), action, fields);
    }

    /// @param px8 limit price x 1e8; @param sz8 size x 1e8.
    function limitOrder(uint32 asset, bool isBuy, uint64 px8, uint64 sz8, bool reduceOnly, uint8 tif, uint128 cloid)
        internal
        pure
        returns (bytes memory)
    {
        return encode(HLConstants.LIMIT_ORDER_ACTION, abi.encode(asset, isBuy, px8, sz8, reduceOnly, tif, cloid));
    }

    /// @param ntl USD amount with 6 decimals.
    function usdClassTransfer(uint64 ntl, bool toPerp) internal pure returns (bytes memory) {
        return encode(HLConstants.USD_CLASS_TRANSFER_ACTION, abi.encode(ntl, toPerp));
    }

    /// @notice Spot USDC -> this account's own EVM balance.
    /// @param amountWei USDC in HyperCore wei (8 decimals).
    function usdcToEvm(uint64 amountWei) internal pure returns (bytes memory) {
        return encode(
            HLConstants.SEND_ASSET_ACTION,
            abi.encode(USDC_SYSTEM, address(0), SPOT_DEX, SPOT_DEX, USDC_TOKEN, amountWei)
        );
    }
}
