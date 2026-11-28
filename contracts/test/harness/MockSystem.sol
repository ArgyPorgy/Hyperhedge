// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { ISystemContract } from "@reactive/src/interfaces/ISystemContract.sol";

/// @notice Stand-in for the Omni system contract at 0x8888...8888. Like the real SystemContract it only emits
///         Subscribe, Unsubscribe and CallbackRequest events (so gas inside react() is realistic); the test harness
///         rebuilds subscription state and pending callbacks from those events. `trigger` invokes react() the way
///         SystemContract.trigger does: gas-capped, inside try/catch.
contract MockSystem {
    event Subscribe(
        address indexed subscriber,
        uint256 indexed chainId,
        address indexed contractAddress,
        uint256 topic0,
        uint256 topic1,
        uint256 topic2,
        uint256 topic3
    );
    event Unsubscribe(
        address indexed subscriber,
        uint256 indexed chainId,
        address indexed contractAddress,
        uint256 topic0,
        uint256 topic1,
        uint256 topic2,
        uint256 topic3
    );
    event CallbackRequest(
        uint256 indexed chainId,
        address indexed sender,
        address indexed recipient,
        ISystemContract.CallbackVersion version,
        bytes configuration
    );
    event ReactiveContractReverted(address indexed reactive, bytes error);

    mapping(address => uint256) public debt;
    mapping(address => uint256) public reserves;
    bool public failSubscribe;
    bool public failCallback;

    receive() external payable {
        reserves[msg.sender] += msg.value;
    }

    function depositTo(address c) external payable {
        reserves[c] += msg.value;
    }

    function setFailSubscribe(bool v) external {
        failSubscribe = v;
    }

    function setFailCallback(bool v) external {
        failCallback = v;
    }

    function setDebt(address c, uint256 v) external {
        debt[c] = v;
    }

    function subscribe(uint256 chainId, address c, uint256 t0, uint256 t1, uint256 t2, uint256 t3) external {
        require(!failSubscribe, "subscribe disabled");
        emit Subscribe(msg.sender, chainId, c, t0, t1, t2, t3);
    }

    function unsubscribe(uint256 chainId, address c, uint256 t0, uint256 t1, uint256 t2, uint256 t3) external {
        require(!failSubscribe, "subscribe disabled");
        emit Unsubscribe(msg.sender, chainId, c, t0, t1, t2, t3);
    }

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 memory cfg) external {
        require(!failCallback, "callbacks disabled");
        emit CallbackRequest(cfg.chainId, msg.sender, cfg.recipient, ISystemContract.CallbackVersion.V_1_0, abi.encode(cfg));
    }

    /// @notice Delivers a log like SystemContract.trigger: gas-capped, reverts caught and reported.
    function trigger(IReactive rc, IReactive.LogRecord calldata log, uint256 gas)
        external
        returns (bool ok, uint256 gasUsed)
    {
        uint256 start = gasleft();
        try rc.react{ gas: gas }(log) {
            ok = true;
        } catch (bytes memory err) {
            emit ReactiveContractReverted(address(rc), err);
        }
        gasUsed = start - gasleft();
    }
}
