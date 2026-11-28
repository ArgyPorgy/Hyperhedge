// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Test, Vm } from "forge-std/Test.sol";
import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { PrecompileLib } from "@hyper-evm-lib/src/PrecompileLib.sol";
import { HyperCore } from "@hyper-evm-lib/test/simulation/HyperCore.sol";
import { CoreSimulatorLib } from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import { MockCallbackProxy } from "./MockCallbackProxy.sol";
import { MockSystem } from "./MockSystem.sol";

/// @notice Shared plumbing: an Omni system contract at 0x8888, subscription-aware log delivery, callback relay
///         through a destination proxy, and an offline HyperCore with the ETH perp.
abstract contract HarnessBase is Test {
    address internal constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;
    address internal constant CRON_SOURCE = 0x0000000000000000000000000000000000fffFfF;
    uint256 internal constant REACTIVE_IGNORE = 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313ad;
    uint256 internal constant CRON10000 = 0xd214e1d84db704ed42d37f538ea9bf71e44ba28bc1cc088b2f5deca654677a56;
    /// @dev 900k reactive transaction cap minus the system contract's 100k surcharge.
    uint256 internal constant REACT_GAS = 800_000;
    uint64 internal constant CALLBACK_GAS = 500_000;

    uint32 internal constant ETH_PERP = 1;
    uint8 internal constant ETH_SZ_DECIMALS = 4;
    address internal constant ORACLE_PX = 0x0000000000000000000000000000000000000807;

    MockSystem internal sys;
    HyperCore internal hyperCore;
    uint256 internal txCounter = 0xA000;

    // ------------------------------------------------------------------------------------------------
    // Reactive side
    // ------------------------------------------------------------------------------------------------

    function _etchSystem() internal {
        vm.etch(SYSTEM_ADDR, type(MockSystem).runtimeCode);
        sys = MockSystem(payable(SYSTEM_ADDR));
    }

    function _record(uint256 chainId, Vm.Log memory l, uint256 txHash, uint256 logIndex)
        internal
        view
        returns (IReactive.LogRecord memory r)
    {
        uint256 n = l.topics.length;
        r.chainId = chainId;
        r.contractAddress = l.emitter;
        r.topic0 = n > 0 ? uint256(l.topics[0]) : 0;
        r.topic1 = n > 1 ? uint256(l.topics[1]) : 0;
        r.topic2 = n > 2 ? uint256(l.topics[2]) : 0;
        r.topic3 = n > 3 ? uint256(l.topics[3]) : 0;
        r.data = l.data;
        r.blockNumber = block.number;
        r.opCode = n;
        r.blockHash = uint256(keccak256(abi.encode(block.number)));
        r.txHash = txHash;
        r.logIndex = logIndex;
    }

    function _cronRecord() internal returns (IReactive.LogRecord memory r) {
        r.chainId = block.chainid;
        r.contractAddress = CRON_SOURCE;
        r.topic0 = CRON10000;
        r.data = abi.encode(block.number);
        r.blockNumber = block.number;
        r.opCode = 1;
        r.txHash = ++txCounter;
    }

    function _matches(MockSystem.Sub memory s, IReactive.LogRecord memory r) internal pure returns (bool) {
        if (s.chainId != 0 && s.chainId != r.chainId) return false;
        if (s.c != address(0) && s.c != r.contractAddress) return false;
        if (s.t0 != REACTIVE_IGNORE && s.t0 != r.topic0) return false;
        if (s.t1 != REACTIVE_IGNORE && s.t1 != r.topic1) return false;
        if (s.t2 != REACTIVE_IGNORE && s.t2 != r.topic2) return false;
        if (s.t3 != REACTIVE_IGNORE && s.t3 != r.topic3) return false;
        return true;
    }

    function _subscribedTo(address rc, IReactive.LogRecord memory r) internal view returns (bool) {
        MockSystem.Sub[] memory subs = sys.activeSubscriptions(rc);
        for (uint256 i; i < subs.length; ++i) {
            if (_matches(subs[i], r)) return true;
        }
        return false;
    }

    /// @notice Delivers every recorded log that matches one of `rc`'s live subscriptions, in log order.
    /// @return delivered number of react() calls made
    function _dispatch(IReactive rc, uint256 chainId, Vm.Log[] memory logs) internal returns (uint256 delivered) {
        uint256 txHash = ++txCounter;
        for (uint256 i; i < logs.length; ++i) {
            IReactive.LogRecord memory r = _record(chainId, logs[i], txHash, i);
            if (!_subscribedTo(address(rc), r)) continue;
            (bool ok,) = sys.trigger(rc, r, REACT_GAS);
            assertTrue(ok, "react reverted");
            ++delivered;
        }
    }

    function _react(IReactive rc, IReactive.LogRecord memory r) internal returns (bool ok, uint256 gasUsed) {
        return sys.trigger(rc, r, REACT_GAS);
    }

    /// @notice Delivers every pending callback through `proxy`.
    /// @param gasLimit gas limit per callback; zero uses the limit requested on Reactive.
    function _relay(MockCallbackProxy proxy, uint256 gasLimit) internal returns (uint256 n, uint256 failures) {
        MockSystem.CallbackReq[] memory reqs = sys.drain();
        n = reqs.length;
        for (uint256 i; i < n; ++i) {
            uint256 g = gasLimit == 0 ? reqs[i].gasLimit : gasLimit;
            if (!proxy.deliver(reqs[i].sender, reqs[i].recipient, reqs[i].payload, g)) ++failures;
        }
    }

    // ------------------------------------------------------------------------------------------------
    // HyperCore side (offline simulator)
    // ------------------------------------------------------------------------------------------------

    function _initCore(uint64 oracleRaw) internal {
        hyperCore = CoreSimulatorLib.init();
        hyperCore.setUseRealL1Read(false);
        hyperCore.registerPerpAssetInfo(
            ETH_PERP,
            PrecompileLib.PerpAssetInfo({
                coin: "ETH",
                marginTableId: 55,
                szDecimals: ETH_SZ_DECIMALS,
                maxLeverage: 25,
                onlyIsolated: false
            })
        );
        hyperCore.setPerpMakerFee(0);
        _setPx(oracleRaw);
    }

    /// @notice Sets the ETH oracle and mark price (raw precompile units, USD x 100).
    function _setPx(uint64 raw) internal {
        CoreSimulatorLib.setMarkPx(ETH_PERP, raw);
        vm.mockCall(ORACLE_PX, abi.encode(uint32(ETH_PERP)), abi.encode(raw));
    }

    function _fundCoreAccount(address account, uint64 perpUsd6) internal {
        CoreSimulatorLib.forceAccountActivation(account);
        CoreSimulatorLib.forcePerpBalance(account, perpUsd6);
        CoreSimulatorLib.forcePerpLeverage(account, ETH_PERP, 20);
    }

    function _nextBlock() internal {
        CoreSimulatorLib.nextBlock();
    }

    function _szi(address account) internal view returns (int64) {
        return PrecompileLib.position(account, ETH_PERP).szi;
    }
}
