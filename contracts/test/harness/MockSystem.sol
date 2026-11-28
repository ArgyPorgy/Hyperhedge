// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { ISystemContract } from "@reactive/src/interfaces/ISystemContract.sol";

/// @notice Stand-in for the Omni system contract at 0x8888...8888. Records subscriptions and callback requests and
///         invokes react() the way SystemContract.trigger does: gas-capped, inside try/catch.
contract MockSystem {
    struct Sub {
        address subscriber;
        uint256 chainId;
        address c;
        uint256 t0;
        uint256 t1;
        uint256 t2;
        uint256 t3;
        bool active;
    }

    struct CallbackReq {
        address sender;
        uint256 chainId;
        address recipient;
        uint64 gasLimit;
        bytes payload;
    }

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

    Sub[] internal _subs;
    CallbackReq[] internal _callbacks;
    mapping(address => uint256) public debt;
    mapping(address => uint256) public reserves;
    bool public failSubscribe;
    bool public failCallback;
    uint256 public lastReactGas;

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
        _subs.push(Sub(msg.sender, chainId, c, t0, t1, t2, t3, true));
        emit Subscribe(msg.sender, chainId, c, t0, t1, t2, t3);
    }

    function unsubscribe(uint256 chainId, address c, uint256 t0, uint256 t1, uint256 t2, uint256 t3) external {
        require(!failSubscribe, "subscribe disabled");
        for (uint256 i; i < _subs.length; ++i) {
            Sub storage s = _subs[i];
            if (
                s.active && s.subscriber == msg.sender && s.chainId == chainId && s.c == c && s.t0 == t0 && s.t1 == t1
                    && s.t2 == t2 && s.t3 == t3
            ) s.active = false;
        }
        emit Unsubscribe(msg.sender, chainId, c, t0, t1, t2, t3);
    }

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 memory cfg) external {
        require(!failCallback, "callbacks disabled");
        _callbacks.push(CallbackReq(msg.sender, cfg.chainId, cfg.recipient, cfg.gasLimit, cfg.payload));
        emit CallbackRequest(cfg.chainId, msg.sender, cfg.recipient, ISystemContract.CallbackVersion.V_1_0, abi.encode(cfg));
    }

    /// @notice Delivers a log like SystemContract.trigger: catches reverts and reports them.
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
        lastReactGas = gasUsed;
    }

    function activeSubscriptions(address subscriber) external view returns (Sub[] memory out) {
        uint256 n;
        for (uint256 i; i < _subs.length; ++i) {
            if (_subs[i].active && _subs[i].subscriber == subscriber) ++n;
        }
        out = new Sub[](n);
        uint256 k;
        for (uint256 i; i < _subs.length; ++i) {
            if (_subs[i].active && _subs[i].subscriber == subscriber) out[k++] = _subs[i];
        }
    }

    function isSubscribed(address subscriber, uint256 chainId, address c, uint256 t0, uint256 t1)
        external
        view
        returns (bool)
    {
        for (uint256 i; i < _subs.length; ++i) {
            Sub storage s = _subs[i];
            if (s.active && s.subscriber == subscriber && s.chainId == chainId && s.c == c && s.t0 == t0 && s.t1 == t1) {
                return true;
            }
        }
        return false;
    }

    function callbackCount() external view returns (uint256) {
        return _callbacks.length;
    }

    function callbackAt(uint256 i) external view returns (CallbackReq memory) {
        return _callbacks[i];
    }

    /// @notice Returns and clears pending callback requests.
    function drain() external returns (CallbackReq[] memory out) {
        out = _callbacks;
        delete _callbacks;
    }
}
