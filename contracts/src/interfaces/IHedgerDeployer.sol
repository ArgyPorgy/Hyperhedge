// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Bind } from "../lib/HedgeTypes.sol";

/// @notice Risk caps chosen by the owner at creation, bounded by the factory.
struct HedgerParams {
    uint16 maxLevX100;
    uint16 maxSlipBps;
    uint16 divergenceBps;
    uint16 maxOrdersPerHour;
    /// Seconds a sent order is assumed pending while the position precompile is unchanged.
    uint16 inflightTtl;
}

/// @notice Everything a Hedger reads from its factory during construction.
/// @dev Hedgers take no constructor arguments so their CREATE2 init code hash is a constant. The origin-chain
///      vault uses that constant to derive and pin each strategy's Hedger address.
struct HedgerConfig {
    bytes32 strategyId;
    uint64 index;
    uint256 originChainId;
    address vault;
    uint256 tokenId;
    address owner;
    uint32 asset;
    uint8 szDecimals;
    uint16 capLevX100;
    uint16 capSlipBps;
    uint16 divergenceBps;
    uint16 maxOrdersPerHour;
    uint16 inflightTtl;
    address usdc;
    address coreDepositWallet;
    uint64 maxMarginUsdc;
    uint64 initialDeposit;
}

interface IHedgerDeployer {
    event HedgerCreated(
        bytes32 indexed strategyId,
        address indexed hedger,
        address indexed owner,
        uint64 index,
        Bind bind,
        HedgerParams params,
        uint64 initialDeposit
    );

    function callbackProxy() external view returns (address);

    function reactive() external view returns (address);

    function deployConfig() external view returns (HedgerConfig memory);

    function predict(bytes32 strategyId) external view returns (address);
}
