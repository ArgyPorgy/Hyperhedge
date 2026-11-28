// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { HedgeTarget } from "../lib/HedgeTypes.sol";

/// @notice Entry points the reactive contract reaches through the destination callback proxy.
/// @dev The proxy overwrites the first argument with the requesting reactive contract's address.
///      Every implementation must guard each function with `onlyServiceProvider` and
///      `onlyCallbackSender(rvm)`, and must not revert on business-level checks.
interface IHedgerCallbacks {
    function applyHedge(address rvm, bytes32 id, uint64 seq, HedgeTarget calldata t) external;

    function heartbeat(address rvm, bytes32 id, uint64 seq, HedgeTarget calldata t) external;

    function pauseHedge(address rvm, bytes32 id, uint64 seq, bool closeOnPause) external;

    function close(address rvm, bytes32 id, uint64 seq) external;
}
