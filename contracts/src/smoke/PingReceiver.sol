// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { AbstractCallback } from "@reactive/src/base/AbstractCallback.sol";
import { IPayable } from "@reactive/src/interfaces/IPayable.sol";

/// @title PingReceiver
/// @notice Destination half of the H0 smoke test. Records each authenticated ping.
contract PingReceiver is AbstractCallback {
    address public immutable owner;
    uint64 public lastPing;
    uint64 public received;

    event Pong(address indexed rvm, uint64 indexed n, uint256 originChainId, uint256 originTx);

    error NotOwner();

    constructor(IPayable callbackProxy_, address reactive_) payable AbstractCallback(callbackProxy_, reactive_) {
        owner = msg.sender;
    }

    function pong(address rvm, uint64 n, uint256 originChainId, uint256 originTx)
        external
        onlyServiceProvider
        onlyCallbackSender(rvm)
    {
        lastPing = n;
        ++received;
        emit Pong(rvm, n, originChainId, originTx);
    }

    function coverDebt() external {
        _coverDebt();
    }

    function withdraw(uint256 amount) external {
        if (msg.sender != owner) revert NotOwner();
        (bool ok,) = payable(owner).call{ value: amount }("");
        if (!ok) revert TransferFailed();
    }
}
