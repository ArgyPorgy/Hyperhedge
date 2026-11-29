// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { AbstractReactive } from "@reactive/src/base/AbstractReactive.sol";
import { ISystemContract } from "@reactive/src/interfaces/ISystemContract.sol";

import { PingReceiver } from "./PingReceiver.sol";

/// @title PingReactive
/// @notice H0 smoke test: proves Reactive mainnet -> destination callback delivery before any hedge is deployed.
///         Fires on a cron tick and, optionally, on one origin event (e.g. a Base pool Swap), up to `maxPings`
///         callbacks, then unsubscribes itself.
contract PingReactive is AbstractReactive {
    address internal constant CRON_SOURCE = 0x0000000000000000000000000000000000fffFfF;
    // HyperEVM callback proxy keeps ~185k for itself; 200k left ~15k for pong and OOG'd.
    uint64 public constant CALLBACK_GAS = 300_000;

    uint256 public immutable destChainId;
    uint256 public immutable cronTopic;
    uint256 public immutable originChainId;
    address public immutable originContract;
    uint256 public immutable originTopic0;
    uint64 public immutable maxPings;

    address public owner;
    address public receiver;
    uint64 public pings;
    bool public stopped;

    event PingRequested(uint64 indexed n, uint256 originChainId, uint256 originTx, uint256 logIndex, bool ok);
    event Stopped(uint64 pings);

    error NotOwner();
    error AlreadyStarted();
    error ZeroAddress();

    constructor(
        uint256 destChainId_,
        uint256 cronTopic_,
        uint256 originChainId_,
        address originContract_,
        uint256 originTopic0_,
        uint64 maxPings_
    ) payable {
        owner = msg.sender;
        destChainId = destChainId_;
        cronTopic = cronTopic_;
        originChainId = originChainId_;
        originContract = originContract_;
        originTopic0 = originTopic0_;
        maxPings = maxPings_;
    }

    /// @notice Sets the receiver (deployed after this contract, since it pins this address) and subscribes.
    function start(address receiver_) external {
        if (msg.sender != owner) revert NotOwner();
        if (receiver != address(0)) revert AlreadyStarted();
        if (receiver_ == address(0)) revert ZeroAddress();
        receiver = receiver_;
        SYSTEM.subscribe(block.chainid, CRON_SOURCE, cronTopic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        if (originContract != address(0)) {
            SYSTEM.subscribe(originChainId, originContract, originTopic0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        }
    }

    function react(LogRecord calldata log_) external onlySystem {
        if (stopped || receiver == address(0) || pings >= maxPings) return;
        uint64 n = ++pings;
        bytes memory payload = abi.encodeCall(PingReceiver.pong, (address(0), n, log_.chainId, log_.txHash));
        bool ok;
        try SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: destChainId,
                recipient: receiver,
                gasLimit: CALLBACK_GAS,
                payload: payload
            })
        ) {
            ok = true;
        } catch { }
        emit PingRequested(n, log_.chainId, log_.txHash, log_.logIndex, ok);
        if (n >= maxPings) _stop();
    }

    function coverDebt() external {
        _coverDebt();
    }

    function withdraw(uint256 amount) external {
        if (msg.sender != owner) revert NotOwner();
        _coverDebt();
        (bool ok,) = payable(owner).call{ value: amount }("");
        if (!ok) revert TransferFailed();
    }

    function _stop() internal {
        stopped = true;
        try SYSTEM.unsubscribe(block.chainid, CRON_SOURCE, cronTopic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE) { }
            catch { }
        if (originContract != address(0)) {
            try SYSTEM.unsubscribe(
                originChainId, originContract, originTopic0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
            ) { } catch { }
        }
        emit Stopped(pings);
    }
}
