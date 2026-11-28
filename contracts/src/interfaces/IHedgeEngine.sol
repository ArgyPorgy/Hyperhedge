// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Bind, HedgeTarget } from "../lib/HedgeTypes.sol";

/// @notice Risk caps chosen by the owner at creation, bounded by the factory.
struct HedgerParams {
    uint16 maxLevX100;
    uint16 maxSlipBps;
    uint16 divergenceBps;
    uint16 maxOrdersPerHour;
    /// Seconds a sent order is assumed pending while the position precompile is unchanged.
    uint16 inflightTtl;
}

/// @notice The shared factory and hedging engine behind every HyperHedger account.
/// @dev A HyperHedger authenticates each Reactive callback (proxy + reactive contract) and forwards it here with itself
///      as msg.sender. The engine keeps per-account state and sends orders back through HyperHedger.execute, which
///      only accepts actions that cannot move funds out of the account.
interface IHedgeEngine {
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

    /// @notice Owner and strategy id of the account being deployed; only valid during create().
    function pendingAccount() external view returns (address owner, bytes32 strategyId);

    function predict(bytes32 strategyId) external view returns (address);

    function onHedge(bytes32 id, uint64 seq, HedgeTarget calldata t, bool heartbeat) external;

    function onPause(bytes32 id, uint64 seq, bool closeOnPause) external;

    function onClose(bytes32 id, uint64 seq) external;
}
