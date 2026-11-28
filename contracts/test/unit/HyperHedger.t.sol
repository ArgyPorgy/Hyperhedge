// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Vm } from "forge-std/Test.sol";
import { AbstractCallback } from "@reactive/src/base/AbstractCallback.sol";
import { AbstractPayer } from "@reactive/src/base/AbstractPayer.sol";
import { PrecompileLib } from "@hyper-evm-lib/src/PrecompileLib.sol";
import { CoreSimulatorLib } from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";

import { HedgerBase } from "../../src/hyperevm/HedgerBase.sol";
import { HedgerFactory } from "../../src/hyperevm/HedgerFactory.sol";
import { HyperHedger } from "../../src/hyperevm/HyperHedger.sol";
import { IHedgerCallbacks } from "../../src/interfaces/IHedgerCallbacks.sol";
import { HedgerConfig, HedgerParams } from "../../src/interfaces/IHedgerDeployer.sol";
import { CoreActions } from "../../src/lib/CoreActions.sol";
import { DeltaMath } from "../../src/lib/DeltaMath.sol";
import { Bind, HedgeKind, HedgeTarget, NoopReason, RejectReason, StrategyIdLib } from "../../src/lib/HedgeTypes.sol";
import { PxSz } from "../../src/lib/PxSz.sol";
import { HarnessBase } from "../harness/HarnessBase.sol";
import { MockCallbackProxy } from "../harness/MockCallbackProxy.sol";
import { MockCoreDepositWallet } from "../harness/MockCoreDepositWallet.sol";
import { MockERC20 } from "../harness/Mocks.sol";

contract HyperHedgerTest is HarnessBase {
    uint64 internal constant PX = 164_751; // $1,647.51
    uint256 internal constant GAS = 5_000_000; // simulator overhead; production gas is measured separately
    int24 internal constant TL = -203_000;
    int24 internal constant TU = -201_500;
    uint128 internal constant L = 3e13;

    HedgerFactory internal factory;
    HyperHedger internal hedger;
    MockCallbackProxy internal proxy;
    MockERC20 internal usdc;
    MockCoreDepositWallet internal wallet;
    address internal rvm = makeAddr("reactive");
    address internal owner = makeAddr("owner");
    address internal vaultAddr = makeAddr("vault");
    bytes32 internal id;
    uint64 internal seq;

    function setUp() public {
        vm.warp(1_800_000_000);
        _initCore(PX);
        proxy = new MockCallbackProxy();
        usdc = new MockERC20("USD Coin", "USDC", 6);
        wallet = new MockCoreDepositWallet(usdc);
        factory = new HedgerFactory(address(proxy), rvm, address(usdc), address(wallet), ETH_PERP, keccak256("ETH"), 50e6);
        hedger = _create(owner, 1, HedgerParams({ maxLevX100: 300, maxSlipBps: 50, divergenceBps: 75, maxOrdersPerHour: 60, inflightTtl: 10 }));
        id = hedger.strategyId();
        _fundCoreAccount(address(hedger), 50e6);
        vm.deal(address(hedger), 1 ether);
    }

    // ------------------------------------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------------------------------------

    function _create(address who, uint256 tokenId, HedgerParams memory p) internal returns (HyperHedger h) {
        Bind memory b = Bind({ originChainId: 8453, vault: vaultAddr, tokenId: tokenId, owner: who });
        vm.prank(who);
        h = HyperHedger(payable(factory.create(b, 0, p)));
    }

    function _oracleSqrt() internal pure returns (uint160) {
        return DeltaMath.sqrtPriceFromUsd6(PxSz.oracleToUsd6(PX, 4));
    }

    function _t(uint8 kind, uint128 liq) internal pure returns (HedgeTarget memory t) {
        t.kind = kind;
        t.bandSz = 500_000;
        t.liquidity = liq;
        t.sqrtPaX96 = TickMath.getSqrtPriceAtTick(TL);
        t.sqrtPbX96 = TickMath.getSqrtPriceAtTick(TU);
        t.hedgeBps = 6_500;
        t.maxSlipBps = 30;
        t.maxLevX100 = 300;
        t.refSqrtPX96 = _oracleSqrt();
        t.target = DeltaMath.targetSz(liq, t.sqrtPaX96, t.sqrtPbX96, t.refSqrtPX96, 6_500);
    }

    function _apply(HedgeTarget memory t) internal returns (bool) {
        return proxy.deliver(rvm, address(hedger), abi.encodeCall(IHedgerCallbacks.applyHedge, (address(0), id, ++seq, t)), GAS);
    }

    function _heartbeat(HedgeTarget memory t) internal returns (bool) {
        t.kind = HedgeKind.HEARTBEAT;
        t.refSqrtPX96 = 0;
        return proxy.deliver(rvm, address(hedger), abi.encodeCall(IHedgerCallbacks.heartbeat, (address(0), id, ++seq, t)), GAS);
    }

    function _findOrder(Vm.Log[] memory logs)
        internal
        view
        returns (bool found, uint128 cloid, bool isBuy, uint64 sz, uint64 px)
    {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(hedger) && logs[i].topics[0] == HedgerBase.HedgeOrderSent.selector) {
                (cloid, isBuy, sz, px,) = abi.decode(logs[i].data, (uint128, bool, uint64, uint64, int64));
                return (true, cloid, isBuy, sz, px);
            }
        }
    }

    function _reason(Vm.Log[] memory logs, bytes32 sel) internal view returns (bool found, uint8 reason) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(hedger) && logs[i].topics[0] == sel) {
                return (true, abi.decode(logs[i].data, (uint8)));
            }
        }
    }

    function _has(Vm.Log[] memory logs, bytes32 sel) internal view returns (bool) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(hedger) && logs[i].topics[0] == sel) return true;
        }
        return false;
    }

    /// @dev Decoded CoreWriter actions sent by the hedger (CoreWriterSim emits RawAction(user, data)).
    function _actions(Vm.Log[] memory logs) internal view returns (bytes[] memory out) {
        uint256 n;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == CoreActions.CORE_WRITER && address(uint160(uint256(logs[i].topics[1]))) == address(hedger)) ++n;
        }
        out = new bytes[](n);
        uint256 k;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == CoreActions.CORE_WRITER && address(uint160(uint256(logs[i].topics[1]))) == address(hedger)) {
                out[k++] = abi.decode(logs[i].data, (bytes));
            }
        }
    }

    function _expectedOracleTarget(uint128 liq) internal pure returns (int64) {
        return DeltaMath.targetSz(liq, TickMath.getSqrtPriceAtTick(TL), TickMath.getSqrtPriceAtTick(TU), _oracleSqrt(), 6_500);
    }

    // ------------------------------------------------------------------------------------------------
    // Factory and binding
    // ------------------------------------------------------------------------------------------------

    function test_factory_create2AddressMatchesPrediction() public view {
        Bind memory b = Bind({ originChainId: 8453, vault: vaultAddr, tokenId: 1, owner: owner });
        bytes32 sid = StrategyIdLib.compute(b);
        assertEq(sid, id);
        assertEq(factory.predict(sid), address(hedger));
        assertEq(factory.hedgerOf(sid), address(hedger));
        assertEq(hedger.owner(), owner);
        assertEq(hedger.vault(), vaultAddr);
        assertEq(hedger.tokenId(), 1);
        assertEq(hedger.originChainId(), 8453);
        assertEq(hedger.asset(), 1);
        assertEq(hedger.szDecimals(), 4);
        assertEq(hedger._CALLBACK_SENDER(), rvm);
        assertEq(address(hedger._SERVICE_PROVIDER()), address(proxy));
        assertEq(factory.INIT_CODE_HASH(), keccak256(type(HyperHedger).creationCode));
    }

    function test_factory_onlyOwnerCanCreateTheirHedger() public {
        Bind memory b = Bind({ originChainId: 8453, vault: vaultAddr, tokenId: 2, owner: owner });
        vm.expectRevert(HedgerFactory.NotOwner.selector);
        factory.create(b, 0, HedgerParams(300, 50, 75, 60, 10));
    }

    function test_factory_rejectsDuplicateAndBadParams() public {
        Bind memory b = Bind({ originChainId: 8453, vault: vaultAddr, tokenId: 1, owner: owner });
        vm.startPrank(owner);
        vm.expectRevert(HedgerFactory.AlreadyCreated.selector);
        factory.create(b, 0, HedgerParams(300, 50, 75, 60, 10));
        b.tokenId = 3;
        vm.expectRevert(HedgerFactory.BadParams.selector);
        factory.create(b, 0, HedgerParams(600, 50, 75, 60, 10));
        vm.expectRevert(HedgerFactory.BadParams.selector);
        factory.create(b, 0, HedgerParams(300, 1, 75, 60, 10));
        vm.expectRevert(HedgerFactory.BadParams.selector);
        factory.create(b, 0, HedgerParams(300, 50, 5, 60, 10));
        vm.expectRevert(HedgerFactory.BadParams.selector);
        factory.create(b, 0, HedgerParams(300, 50, 75, 0, 10));
        vm.expectRevert(HedgerFactory.BadParams.selector);
        factory.create(b, 0, HedgerParams(300, 50, 75, 60, 4));
        vm.expectRevert(HedgerFactory.BadParams.selector);
        factory.create(b, 0, HedgerParams(300, 50, 75, 60, 121));
        vm.expectRevert(HedgerFactory.MarginCap.selector);
        factory.create(b, 51e6, HedgerParams(300, 50, 75, 60, 10));
        vm.stopPrank();
    }

    function test_factory_depositsToCoreAndForwardsHype() public {
        usdc.mint(owner, 20e6);
        Bind memory b = Bind({ originChainId: 8453, vault: vaultAddr, tokenId: 9, owner: owner });
        vm.deal(owner, 1 ether);
        vm.startPrank(owner);
        usdc.approve(address(factory), 20e6);
        address h = factory.create{ value: 0.5 ether }(b, 20e6, HedgerParams(300, 50, 75, 60, 10));
        vm.stopPrank();
        assertEq(h.balance, 0.5 ether);
        assertEq(PrecompileLib.spotBalance(h, 0).total, 20e8);
        assertEq(HyperHedger(payable(h)).netDeposited(), 20e6);
    }

    function test_factory_deployConfigOnlyDuringDeployment() public {
        vm.expectRevert(HedgerFactory.NotDeploying.selector);
        factory.deployConfig();
    }

    function test_factory_rejectsWrongAsset() public {
        vm.expectRevert(HedgerFactory.WrongAsset.selector);
        new HedgerFactory(address(proxy), rvm, address(usdc), address(wallet), ETH_PERP, keccak256("BTC"), 50e6);
    }

    // ------------------------------------------------------------------------------------------------
    // Authentication, binding, sequencing
    // ------------------------------------------------------------------------------------------------

    function test_auth_rejectsDirectCalls() public {
        HedgeTarget memory t = _t(HedgeKind.SWAP, L);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, address(this), address(proxy)));
        hedger.applyHedge(rvm, id, 1, t);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, address(this), address(proxy)));
        hedger.heartbeat(rvm, id, 1, t);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, address(this), address(proxy)));
        hedger.pauseHedge(rvm, id, 1, true);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, address(this), address(proxy)));
        hedger.close(rvm, id, 1);
    }

    function test_auth_rejectsForeignReactiveViaRealProxy() public {
        address foreign = makeAddr("foreign");
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(AbstractCallback.CallbackNotAuthorized.selector, foreign, rvm));
        hedger.applyHedge(foreign, id, 1, _t(HedgeKind.SWAP, L));
        // Through the proxy the failure surfaces as CallbackFailure, as on-chain.
        bytes memory payload = abi.encodeCall(IHedgerCallbacks.close, (address(0), id, 1));
        assertFalse(proxy.deliver(foreign, address(hedger), payload, GAS));
        assertEq(hedger.lastSeq(), 0);
    }

    function test_binding_mismatchIsRejectedWithoutRevert() public {
        bytes32 other = keccak256("other strategy");
        vm.recordLogs();
        assertTrue(
            proxy.deliver(rvm, address(hedger), abi.encodeCall(IHedgerCallbacks.applyHedge, (address(0), other, 1, _t(0, L))), GAS)
        );
        (bool found, uint8 reason) = _reason(vm.getRecordedLogs(), HedgerBase.HedgeRejected.selector);
        assertTrue(found);
        assertEq(reason, RejectReason.BINDING);
        assertEq(hedger.lastSeq(), 0);
    }

    function test_seq_staleAndDuplicateAreNoops() public {
        assertTrue(_apply(_t(HedgeKind.REGISTER, L)));
        assertEq(hedger.lastSeq(), 1);
        vm.recordLogs();
        proxy.deliver(rvm, address(hedger), abi.encodeCall(IHedgerCallbacks.applyHedge, (address(0), id, 1, _t(0, L))), GAS);
        (bool found, uint8 reason) = _reason(vm.getRecordedLogs(), HedgerBase.HedgeRejected.selector);
        assertTrue(found);
        assertEq(reason, RejectReason.STALE_SEQ);
        assertEq(hedger.lastSeq(), 1);
    }

    // ------------------------------------------------------------------------------------------------
    // Orders
    // ------------------------------------------------------------------------------------------------

    function test_register_sendsIocShortAtOraclePrice() public {
        HedgeTarget memory t = _t(HedgeKind.REGISTER, L);
        vm.recordLogs();
        assertTrue(_apply(t));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        (bool found, uint128 cloid, bool isBuy, uint64 sz, uint64 px) = _findOrder(logs);
        assertTrue(found, "order sent");
        int64 target = _expectedOracleTarget(L);
        assertEq(sz, PxSz.roundSzDown(uint256(uint64(target)), 4));
        assertFalse(isBuy);
        assertEq(px, PxSz.limitPx(PxSz.oracleToPx8(PX, 4), 30, false, 4));
        assertTrue(PxSz.isValidPx(px, 4));
        assertEq(cloid, (uint128(hedger.strategyIndex()) << 64) | 1);

        // The raw CoreWriter action matches Hyperliquid's limit order encoding.
        bytes[] memory acts = _actions(logs);
        bytes memory last = acts[acts.length - 1];
        assertEq(uint8(last[0]), 1);
        assertEq(uint8(last[3]), 1);

        _nextBlock();
        assertEq(int256(_szi(address(hedger))) * 1e4, -int256(uint256(sz)), "short opened");
    }

    function test_inflight_preventsDuplicateWithinBlock() public {
        HedgeTarget memory t = _t(HedgeKind.REGISTER, L);
        assertTrue(_apply(t));
        t.kind = HedgeKind.SWAP;
        vm.recordLogs();
        assertTrue(_apply(t));
        (bool sent,,,,) = _findOrder(vm.getRecordedLogs());
        assertFalse(sent, "pending order counted");
        _nextBlock();
        vm.recordLogs();
        assertTrue(_apply(t));
        (sent,,,,) = _findOrder(vm.getRecordedLogs());
        assertFalse(sent, "filled order counted");
    }

    function test_inflight_expiresAfterTtlWhenNotFilled() public {
        HedgeTarget memory t = _t(HedgeKind.REGISTER, L);
        assertTrue(_apply(t));
        // Mark price collapses before execution: the IOC sell limit is above the market and does not fill.
        CoreSimulatorLib.setMarkPx(ETH_PERP, PX / 2);
        _nextBlock();
        assertEq(_szi(address(hedger)), 0);
        _setPx(PX);
        t.kind = HedgeKind.SWAP;
        vm.recordLogs();
        assertTrue(_apply(t));
        (bool sent,,,,) = _findOrder(vm.getRecordedLogs());
        assertFalse(sent, "still within TTL");
        vm.warp(block.timestamp + hedger.inflightTtl() + 1);
        vm.recordLogs();
        assertTrue(_apply(t));
        (sent,,,,) = _findOrder(vm.getRecordedLogs());
        assertTrue(sent, "resent after TTL");
    }

    function test_priceDivergenceRejected() public {
        HedgeTarget memory t = _t(HedgeKind.SWAP, L);
        t.refSqrtPX96 = DeltaMath.sqrtPriceFromUsd6(1700e6); // +3.2% vs oracle, cap 75 bps
        vm.recordLogs();
        assertTrue(_apply(t));
        (bool found, uint8 reason) = _reason(vm.getRecordedLogs(), HedgerBase.HedgeRejected.selector);
        assertTrue(found);
        assertEq(reason, RejectReason.PRICE_DIVERGENCE);
    }

    function test_targetDivergenceRejected() public {
        HedgeTarget memory t = _t(HedgeKind.SWAP, L);
        t.target += int64(uint64(t.bandSz) * 3);
        vm.recordLogs();
        assertTrue(_apply(t));
        (bool found, uint8 reason) = _reason(vm.getRecordedLogs(), HedgerBase.HedgeRejected.selector);
        assertTrue(found);
        assertEq(reason, RejectReason.TARGET_DIVERGENCE);
    }

    function test_clampToEquityTimesLeverage() public {
        CoreSimulatorLib.forcePerpBalance(address(hedger), 5e6); // $5 x 3 = $15 notional cap
        vm.recordLogs();
        assertTrue(_apply(_t(HedgeKind.REGISTER, L)));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertTrue(_has(logs, HedgerBase.HedgeClamped.selector));
        (, , , uint64 sz,) = _findOrder(logs);
        assertLe(uint256(sz) * 164_751 / 1e6 / 100, 15e6 / 1e2 + 1, "notional within cap");
        assertLe(PxSz.notionalUsd6(sz, PxSz.oracleToPx8(PX, 4)), 15e6);
    }

    function test_belowMinNotionalRejected() public {
        HedgeTarget memory t = _t(HedgeKind.REGISTER, L / 4); // ~$7 target
        vm.recordLogs();
        assertTrue(_apply(t));
        (bool found, uint8 reason) = _reason(vm.getRecordedLogs(), HedgerBase.HedgeRejected.selector);
        assertTrue(found);
        assertEq(reason, RejectReason.BELOW_MIN_NOTIONAL);
    }

    function test_precompileFailureRejectedWithoutRevert() public {
        vm.mockCallRevert(ORACLE_PX, abi.encode(uint32(ETH_PERP)), "");
        vm.recordLogs();
        assertTrue(_apply(_t(HedgeKind.SWAP, L)));
        (bool found, uint8 reason) = _reason(vm.getRecordedLogs(), HedgerBase.HedgeRejected.selector);
        assertTrue(found);
        assertEq(reason, RejectReason.PRECOMPILE);
        assertEq(hedger.lastSeq(), 1, "seq consumed");
    }

    function test_rateLimitCapsOrdersButNotCloses() public {
        HyperHedger h2 = _create(owner, 77, HedgerParams(300, 50, 75, 2, 10));
        _fundCoreAccount(address(h2), 50e6);
        bytes32 id2 = h2.strategyId();
        uint64 s;
        for (uint256 i; i < 2; ++i) {
            HedgeTarget memory t = _t(HedgeKind.SWAP, L * uint128(i + 1));
            proxy.deliver(rvm, address(h2), abi.encodeCall(IHedgerCallbacks.applyHedge, (address(0), id2, ++s, t)), GAS);
            _nextBlock();
        }
        vm.recordLogs();
        proxy.deliver(rvm, address(h2), abi.encodeCall(IHedgerCallbacks.applyHedge, (address(0), id2, ++s, _t(0, 3 * L))), GAS);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool rateLimited;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(h2) && logs[i].topics[0] == HedgerBase.HedgeRejected.selector) {
                rateLimited = abi.decode(logs[i].data, (uint8)) == RejectReason.RATE_LIMIT;
            }
        }
        assertTrue(rateLimited);
        // A close still goes through.
        proxy.deliver(rvm, address(h2), abi.encodeCall(IHedgerCallbacks.close, (address(0), id2, ++s)), GAS);
        _nextBlock();
        assertEq(_szi(address(h2)), 0);
    }

    // ------------------------------------------------------------------------------------------------
    // Modes
    // ------------------------------------------------------------------------------------------------

    function test_pause_reduceOnlyNeverGrows() public {
        assertTrue(_apply(_t(HedgeKind.REGISTER, L)));
        _nextBlock();
        int64 opened = _szi(address(hedger));
        proxy.deliver(rvm, address(hedger), abi.encodeCall(IHedgerCallbacks.pauseHedge, (address(0), id, ++seq, false)), GAS);
        assertEq(uint8(hedger.effectiveMode()), uint8(HedgerBase.Mode.ReduceOnly));
        // Larger target: clamped to the current short, nothing sent.
        vm.recordLogs();
        assertTrue(_apply(_t(HedgeKind.SWAP, 2 * L)));
        (bool sent,,,,) = _findOrder(vm.getRecordedLogs());
        assertFalse(sent);
        // Smaller target: reduce-only buy.
        HedgeTarget memory smaller = _t(HedgeKind.SWAP, L / 3);
        vm.recordLogs();
        assertTrue(_apply(smaller));
        (bool found,, bool isBuy,,) = _findOrder(vm.getRecordedLogs());
        assertTrue(found && isBuy);
        _nextBlock();
        assertGt(_szi(address(hedger)), opened, "short shrank");
    }

    function test_close_flattensWithReduceOnly() public {
        assertTrue(_apply(_t(HedgeKind.REGISTER, L)));
        _nextBlock();
        assertLt(_szi(address(hedger)), 0);
        proxy.deliver(rvm, address(hedger), abi.encodeCall(IHedgerCallbacks.close, (address(0), id, ++seq)), GAS);
        _nextBlock();
        assertEq(_szi(address(hedger)), 0);
        assertEq(uint8(hedger.effectiveMode()), uint8(HedgerBase.Mode.Closed));
        // Further hedges only flatten; with no position they are no-ops.
        vm.recordLogs();
        assertTrue(_apply(_t(HedgeKind.SWAP, L)));
        (bool found, uint8 reason) = _reason(vm.getRecordedLogs(), HedgerBase.HedgeNoop.selector);
        assertTrue(found);
        assertEq(reason, NoopReason.FLAT);
    }

    function test_closeOnPause() public {
        assertTrue(_apply(_t(HedgeKind.REGISTER, L)));
        _nextBlock();
        proxy.deliver(rvm, address(hedger), abi.encodeCall(IHedgerCallbacks.pauseHedge, (address(0), id, ++seq, true)), GAS);
        _nextBlock();
        assertEq(_szi(address(hedger)), 0);
    }

    function test_resumeReactivates() public {
        proxy.deliver(rvm, address(hedger), abi.encodeCall(IHedgerCallbacks.pauseHedge, (address(0), id, ++seq, true)), GAS);
        assertEq(uint8(hedger.reactiveMode()), uint8(HedgerBase.Mode.Closed));
        assertTrue(_apply(_t(HedgeKind.RESUME, L)));
        assertEq(uint8(hedger.reactiveMode()), uint8(HedgerBase.Mode.Active));
        _nextBlock();
        assertLt(_szi(address(hedger)), 0);
    }

    function test_ownerClose_worksWithoutReactive() public {
        assertTrue(_apply(_t(HedgeKind.REGISTER, L)));
        _nextBlock();
        vm.recordLogs();
        vm.prank(owner);
        hedger.ownerClose();
        (bool found, uint128 cloid, bool isBuy,,) = _findOrder(vm.getRecordedLogs());
        assertTrue(found && isBuy);
        assertEq(uint64(cloid) >> 63, 1, "owner cloid space");
        _nextBlock();
        assertEq(_szi(address(hedger)), 0);
        assertEq(uint8(hedger.ownerMode()), uint8(HedgerBase.Mode.Closed));
        // Reactive cannot reopen past the owner's floor.
        assertTrue(_apply(_t(HedgeKind.REGISTER, L)));
        _nextBlock();
        assertEq(_szi(address(hedger)), 0);
    }

    function test_ownerModeFloor() public {
        vm.prank(owner);
        hedger.setMode(HedgerBase.Mode.ReduceOnly);
        assertTrue(_apply(_t(HedgeKind.REGISTER, L)));
        _nextBlock();
        assertEq(_szi(address(hedger)), 0, "cannot open in reduce-only");
        vm.expectRevert(HedgerBase.NotOwner.selector);
        hedger.setMode(HedgerBase.Mode.Active);
    }

    // ------------------------------------------------------------------------------------------------
    // Heartbeat
    // ------------------------------------------------------------------------------------------------

    function test_heartbeat_withinBandIsNoop() public {
        assertTrue(_apply(_t(HedgeKind.REGISTER, L)));
        _nextBlock();
        vm.recordLogs();
        assertTrue(_heartbeat(_t(0, L)));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        (bool found, uint8 reason) = _reason(logs, HedgerBase.HedgeNoop.selector);
        assertTrue(found);
        assertEq(reason, NoopReason.WITHIN_BAND);
        assertTrue(_has(logs, HedgerBase.Snapshot.selector));
        assertEq(hedger.lastHeartbeatAt(), block.timestamp);
    }

    function test_heartbeat_reconcilesDrift() public {
        assertTrue(_apply(_t(HedgeKind.REGISTER, L)));
        _nextBlock();
        vm.warp(block.timestamp + 3 hours);
        vm.recordLogs();
        assertTrue(_heartbeat(_t(0, 2 * L)));
        (bool found,,,,) = _findOrder(vm.getRecordedLogs());
        assertTrue(found);
    }

    function test_heartbeat_marginLowReduces() public {
        CoreSimulatorLib.forcePerpBalance(address(hedger), 12e6);
        assertTrue(_apply(_t(HedgeKind.REGISTER, L)));
        _nextBlock();
        // Price up 25%: the short loses, ntl/equity rises past 80% of the 3x cap.
        _setPx(PX * 125 / 100);
        vm.warp(block.timestamp + 3 hours);
        vm.recordLogs();
        HedgeTarget memory t = _t(0, L);
        _heartbeat(t);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertTrue(_has(logs, HedgerBase.MarginLow.selector), "margin low flagged");
    }

    // ------------------------------------------------------------------------------------------------
    // Margin paths
    // ------------------------------------------------------------------------------------------------

    function test_depositMargin_respectsCap() public {
        usdc.mint(owner, 100e6);
        vm.startPrank(owner);
        usdc.approve(address(hedger), 100e6);
        hedger.depositMargin(30e6);
        assertEq(hedger.netDeposited(), 30e6);
        vm.expectRevert(HyperHedger.MarginCap.selector);
        hedger.depositMargin(21e6);
        vm.stopPrank();
        vm.expectRevert(HedgerBase.NotOwner.selector);
        hedger.depositMargin(1e6);
    }

    function test_withdrawMargin_sendsPerpToSpotToEvm() public {
        vm.deal(owner, 1 ether);
        vm.recordLogs();
        vm.prank(owner);
        hedger.withdrawMargin{ value: 0.01 ether }(10e6);
        bytes[] memory acts = _actions(vm.getRecordedLogs());
        assertEq(acts.length, 2);
        assertEq(uint8(acts[0][3]), 7, "usd class transfer");
        assertEq(uint8(acts[1][3]), 13, "send asset");
        (uint64 ntl, bool toPerp) = abi.decode(_tail(acts[0]), (uint64, bool));
        assertEq(ntl, 10e6);
        assertFalse(toPerp);
        (address dest,, uint32 src, uint32 dst, uint64 token, uint64 amt) =
            abi.decode(_tail(acts[1]), (address, address, uint32, uint32, uint64, uint64));
        assertEq(dest, CoreActions.USDC_SYSTEM);
        assertEq(src, type(uint32).max);
        assertEq(dst, type(uint32).max);
        assertEq(token, 0);
        assertEq(amt, 10e8);
    }

    function test_sweepOnlyPaysOwner() public {
        usdc.mint(address(hedger), 7e6);
        vm.prank(makeAddr("anyone"));
        hedger.sweep(address(usdc));
        assertEq(usdc.balanceOf(owner), 7e6);
        assertEq(usdc.balanceOf(address(hedger)), 0);
    }

    function test_withdrawHypeOwnerOnly() public {
        vm.expectRevert(HedgerBase.NotOwner.selector);
        hedger.withdrawHype(0.1 ether);
        vm.prank(owner);
        hedger.withdrawHype(0.1 ether);
        assertEq(owner.balance, 0.1 ether);
    }

    function test_coverDebtPaysProxy() public {
        proxy.setDebt(address(hedger), 0.01 ether);
        hedger.coverDebt();
        assertEq(address(hedger).balance, 0.99 ether);
    }

    // ------------------------------------------------------------------------------------------------
    // Production gas (precompiles and CoreWriter mocked at their on-chain shape)
    // ------------------------------------------------------------------------------------------------

    function test_gas_applyHedgeUnderBudget() public {
        address h = address(hedger);
        vm.mockCall(CoreActions.CORE_WRITER, abi.encodeWithSignature("sendRawAction(bytes)"), "");
        vm.mockCall(address(0x800), abi.encode(h, uint32(ETH_PERP)), abi.encode(int64(0), uint64(0), int64(0), uint32(20), false));
        vm.mockCall(address(0x80F), abi.encode(uint32(0), h), abi.encode(int64(50e6), uint64(0), uint64(0), int64(50e6)));
        vm.mockCall(address(0x801), abi.encode(h, uint64(0)), abi.encode(uint64(0), uint64(0), uint64(0)));
        bytes memory payload = abi.encodeCall(IHedgerCallbacks.applyHedge, (address(0), id, 1, _t(HedgeKind.SWAP, L)));
        assertTrue(proxy.deliver(rvm, h, payload, 500_000));
        uint256 used = proxy.lastGasUsed();
        emit log_named_uint("applyHedge gas (mocked precompiles + CoreWriter)", used);
        // Real precompile cost is 2000 + 65 * bytes (~55k for the four reads) and CoreWriter burns ~47k.
        assertLt(used + 55_000 + 47_000, 300_000, "callback under 300k");
    }

    function _tail(bytes memory action) internal pure returns (bytes memory out) {
        out = new bytes(action.length - 4);
        for (uint256 i; i < out.length; ++i) {
            out[i] = action[i + 4];
        }
    }
}
