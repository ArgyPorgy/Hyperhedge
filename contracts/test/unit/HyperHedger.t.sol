// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Vm } from "forge-std/Test.sol";
import { AbstractCallback } from "@reactive/src/base/AbstractCallback.sol";
import { AbstractPayer } from "@reactive/src/base/AbstractPayer.sol";
import { PrecompileLib } from "@hyper-evm-lib/src/PrecompileLib.sol";
import { CoreSimulatorLib } from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";

import { HedgeEngine } from "../../src/hyperevm/HedgeEngine.sol";
import { HedgerFactory } from "../../src/hyperevm/HedgerFactory.sol";
import { HyperHedger } from "../../src/hyperevm/HyperHedger.sol";
import { HedgerParams } from "../../src/interfaces/IHedgeEngine.sol";
import { IHedgerCallbacks } from "../../src/interfaces/IHedgerCallbacks.sol";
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
        hedger = _create(owner, 1, _p(60));
        id = hedger.strategyId();
        _fundCoreAccount(address(hedger), 50e6);
        vm.deal(address(hedger), 1 ether);
    }

    // ------------------------------------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------------------------------------

    function _p(uint16 ordersPerHour) internal pure returns (HedgerParams memory) {
        return HedgerParams({ maxLevX100: 300, maxSlipBps: 50, divergenceBps: 75, maxOrdersPerHour: ordersPerHour, inflightTtl: 10 });
    }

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

    function _send(HyperHedger h, bytes memory payload) internal returns (bool) {
        return proxy.deliver(rvm, address(h), payload, GAS);
    }

    function _apply(HedgeTarget memory t) internal returns (bool) {
        return _send(hedger, abi.encodeCall(IHedgerCallbacks.applyHedge, (address(0), id, ++seq, t)));
    }

    function _heartbeat(HedgeTarget memory t) internal returns (bool) {
        t.kind = HedgeKind.HEARTBEAT;
        t.refSqrtPX96 = 0;
        return _send(hedger, abi.encodeCall(IHedgerCallbacks.heartbeat, (address(0), id, ++seq, t)));
    }

    function _lastSeq(HyperHedger h) internal view returns (uint64) {
        return factory.stateOf(address(h)).lastSeq;
    }

    function _mode(HyperHedger h) internal view returns (HedgeEngine.Mode) {
        return factory.effectiveMode(address(h));
    }

    function _findOrder(Vm.Log[] memory logs)
        internal
        view
        returns (bool found, uint128 cloid, bool isBuy, uint64 sz, uint64 px)
    {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(factory) && logs[i].topics[0] == HedgeEngine.HedgeOrderSent.selector) {
                (cloid, isBuy, sz, px,) = abi.decode(logs[i].data, (uint128, bool, uint64, uint64, int64));
                return (true, cloid, isBuy, sz, px);
            }
        }
    }

    function _reason(Vm.Log[] memory logs, bytes32 sel) internal view returns (bool found, uint8 reason) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(factory) && logs[i].topics[0] == sel) {
                return (true, abi.decode(logs[i].data, (uint8)));
            }
        }
    }

    function _has(Vm.Log[] memory logs, bytes32 sel) internal view returns (bool) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(factory) && logs[i].topics[0] == sel) return true;
        }
        return false;
    }

    /// @dev Decoded CoreWriter actions sent by `h` (CoreWriterSim emits RawAction(user, data)).
    function _actions(Vm.Log[] memory logs, address h) internal pure returns (bytes[] memory out) {
        uint256 n;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == CoreActions.CORE_WRITER && address(uint160(uint256(logs[i].topics[1]))) == h) ++n;
        }
        out = new bytes[](n);
        uint256 k;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == CoreActions.CORE_WRITER && address(uint160(uint256(logs[i].topics[1]))) == h) {
                out[k++] = abi.decode(logs[i].data, (bytes));
            }
        }
    }

    function _expectedOracleTarget(uint128 liq) internal pure returns (int64) {
        return DeltaMath.targetSz(liq, TickMath.getSqrtPriceAtTick(TL), TickMath.getSqrtPriceAtTick(TU), _oracleSqrt(), 6_500);
    }

    function _tail(bytes memory action) internal pure returns (bytes memory out) {
        out = new bytes(action.length - 4);
        for (uint256 i; i < out.length; ++i) {
            out[i] = action[i + 4];
        }
    }

    // ------------------------------------------------------------------------------------------------
    // Factory, account and binding
    // ------------------------------------------------------------------------------------------------

    function test_factory_create2AddressMatchesPrediction() public view {
        Bind memory b = Bind({ originChainId: 8453, vault: vaultAddr, tokenId: 1, owner: owner });
        bytes32 sid = StrategyIdLib.compute(b);
        assertEq(sid, id);
        assertEq(factory.predict(sid), address(hedger));
        assertEq(factory.hedgerOf(sid), address(hedger));
        assertEq(address(hedger.engine()), address(factory));
        assertEq(hedger.owner(), owner);
        HedgeEngine.Config memory c = factory.configOf(address(hedger));
        assertEq(c.strategyId, sid);
        assertEq(c.owner, owner);
        assertEq(c.vault, vaultAddr);
        assertEq(c.tokenId, 1);
        assertEq(c.originChainId, 8453);
        assertEq(factory.asset(), 1);
        assertEq(factory.szDecimals(), 4);
        assertEq(hedger._CALLBACK_SENDER(), rvm);
        assertEq(address(hedger._SERVICE_PROVIDER()), address(proxy));
        assertEq(factory.INIT_CODE_HASH(), keccak256(type(HyperHedger).creationCode));
    }

    function test_factory_createFitsHyperEvmSmallBlock() public {
        Bind memory b = Bind({ originChainId: 8453, vault: vaultAddr, tokenId: 42, owner: owner });
        uint256 start = gasleft();
        vm.prank(owner);
        factory.create(b, 0, _p(60));
        uint256 used = start - gasleft();
        emit log_named_uint("create gas", used);
        assertLt(used, 2_000_000, "fits a 3M small block with margin");
    }

    function test_factory_onlyOwnerCanCreateTheirHedger() public {
        Bind memory b = Bind({ originChainId: 8453, vault: vaultAddr, tokenId: 2, owner: owner });
        vm.expectRevert(HedgeEngine.NotOwner.selector);
        factory.create(b, 0, _p(60));
    }

    function test_factory_rejectsDuplicateAndBadParams() public {
        Bind memory b = Bind({ originChainId: 8453, vault: vaultAddr, tokenId: 1, owner: owner });
        vm.startPrank(owner);
        vm.expectRevert(HedgeEngine.AlreadyCreated.selector);
        factory.create(b, 0, _p(60));
        b.tokenId = 3;
        vm.expectRevert(HedgeEngine.BadParams.selector);
        factory.create(b, 0, HedgerParams(600, 50, 75, 60, 10));
        vm.expectRevert(HedgeEngine.BadParams.selector);
        factory.create(b, 0, HedgerParams(300, 1, 75, 60, 10));
        vm.expectRevert(HedgeEngine.BadParams.selector);
        factory.create(b, 0, HedgerParams(300, 50, 5, 60, 10));
        vm.expectRevert(HedgeEngine.BadParams.selector);
        factory.create(b, 0, HedgerParams(300, 50, 75, 0, 10));
        vm.expectRevert(HedgeEngine.BadParams.selector);
        factory.create(b, 0, HedgerParams(300, 50, 75, 60, 4));
        vm.expectRevert(HedgeEngine.BadParams.selector);
        factory.create(b, 0, HedgerParams(300, 50, 75, 60, 121));
        vm.expectRevert(HedgerFactory.MarginCap.selector);
        factory.create(b, 51e6, _p(60));
        vm.stopPrank();
    }

    function test_factory_depositsToCoreAndForwardsHype() public {
        usdc.mint(owner, 20e6);
        Bind memory b = Bind({ originChainId: 8453, vault: vaultAddr, tokenId: 9, owner: owner });
        vm.deal(owner, 1 ether);
        vm.startPrank(owner);
        usdc.approve(address(factory), 20e6);
        address h = factory.create{ value: 0.5 ether }(b, 20e6, _p(60));
        vm.stopPrank();
        assertEq(h.balance, 0.5 ether);
        assertEq(PrecompileLib.spotBalance(h, 0).total, 20e8);
        assertEq(factory.stateOf(h).netDeposited, 20e6);
    }

    function test_factory_pendingAccountOnlyDuringDeployment() public {
        vm.expectRevert(HedgeEngine.NotDeploying.selector);
        factory.pendingAccount();
    }

    function test_factory_rejectsWrongAsset() public {
        vm.expectRevert(HedgerFactory.WrongAsset.selector);
        new HedgerFactory(address(proxy), rvm, address(usdc), address(wallet), ETH_PERP, keccak256("BTC"), 50e6);
    }

    function test_engine_onlyItsHedgersCanForward() public {
        HedgeTarget memory t = _t(HedgeKind.SWAP, L);
        vm.expectRevert(HedgeEngine.NotHedger.selector);
        factory.onHedge(id, 1, t, false);
        vm.expectRevert(HedgeEngine.NotHedger.selector);
        factory.onClose(id, 1);
        vm.expectRevert(HedgeEngine.NotHedger.selector);
        factory.onPause(id, 1, true);
    }

    function test_account_executeAllowlist() public {
        vm.expectRevert(HyperHedger.NotEngine.selector);
        hedger.execute(CoreActions.usdClassTransfer(1e6, true));
        vm.expectRevert(HyperHedger.NotEngine.selector);
        hedger.bridgeHypeToCore{ value: 1 }();
        uint32 spot = type(uint32).max;
        vm.startPrank(address(factory));
        // Allowed: limit order, class transfer, USDC back to this account's EVM balance.
        hedger.execute(CoreActions.limitOrder(1, false, 1600e8, 1e6, false, 3, 7));
        hedger.execute(CoreActions.usdClassTransfer(1e6, false));
        hedger.execute(CoreActions.usdcToEvm(1e8));
        // Spot send to anyone: refused.
        vm.expectRevert(HyperHedger.ActionNotAllowed.selector);
        hedger.execute(CoreActions.encode(6, abi.encode(makeAddr("thief"), uint64(0), uint64(1e8))));
        // sendAsset to another account, from a sub-account, or of another token: refused.
        vm.expectRevert(HyperHedger.ActionNotAllowed.selector);
        hedger.execute(CoreActions.encode(13, abi.encode(makeAddr("thief"), address(0), spot, spot, uint64(0), uint64(1e8))));
        vm.expectRevert(HyperHedger.ActionNotAllowed.selector);
        hedger.execute(CoreActions.encode(13, abi.encode(CoreActions.USDC_SYSTEM, makeAddr("sub"), spot, spot, uint64(0), uint64(1))));
        vm.expectRevert(HyperHedger.ActionNotAllowed.selector);
        hedger.execute(CoreActions.encode(13, abi.encode(CoreActions.USDC_SYSTEM, address(0), spot, spot, uint64(150), uint64(1))));
        vm.expectRevert(HyperHedger.ActionNotAllowed.selector);
        hedger.execute(CoreActions.encode(13, abi.encode(CoreActions.USDC_SYSTEM, address(0), uint32(0), spot, uint64(0), uint64(1))));
        // Vault transfers, API wallets, unknown versions: refused.
        vm.expectRevert(HyperHedger.ActionNotAllowed.selector);
        hedger.execute(CoreActions.encode(2, abi.encode(makeAddr("vault"), true, uint64(1))));
        vm.expectRevert(HyperHedger.ActionNotAllowed.selector);
        hedger.execute(CoreActions.encode(9, abi.encode(makeAddr("agent"), "x")));
        vm.expectRevert(HyperHedger.ActionNotAllowed.selector);
        hedger.execute(hex"02000001");
        vm.stopPrank();
    }

    // ------------------------------------------------------------------------------------------------
    // Authentication, binding, sequencing
    // ------------------------------------------------------------------------------------------------

    function test_auth_rejectsDirectCalls() public {
        HedgeTarget memory t = _t(HedgeKind.SWAP, L);
        bytes memory err = abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, address(this), address(proxy));
        vm.expectRevert(err);
        hedger.applyHedge(rvm, id, 1, t);
        vm.expectRevert(err);
        hedger.heartbeat(rvm, id, 1, t);
        vm.expectRevert(err);
        hedger.pauseHedge(rvm, id, 1, true);
        vm.expectRevert(err);
        hedger.close(rvm, id, 1);
    }

    function test_auth_rejectsForeignReactiveViaRealProxy() public {
        address foreign = makeAddr("foreign");
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(AbstractCallback.CallbackNotAuthorized.selector, foreign, rvm));
        hedger.applyHedge(foreign, id, 1, _t(HedgeKind.SWAP, L));
        // Through the proxy the failure surfaces as CallbackFailure, as on-chain.
        assertFalse(proxy.deliver(foreign, address(hedger), abi.encodeCall(IHedgerCallbacks.close, (address(0), id, 1)), GAS));
        assertEq(_lastSeq(hedger), 0);
    }

    function test_binding_mismatchIsRejectedWithoutRevert() public {
        bytes32 other = keccak256("other strategy");
        vm.recordLogs();
        assertTrue(_send(hedger, abi.encodeCall(IHedgerCallbacks.applyHedge, (address(0), other, 1, _t(0, L)))));
        (bool found, uint8 reason) = _reason(vm.getRecordedLogs(), HedgeEngine.HedgeRejected.selector);
        assertTrue(found);
        assertEq(reason, RejectReason.BINDING);
        assertEq(_lastSeq(hedger), 0);
    }

    function test_seq_staleAndDuplicateAreNoops() public {
        assertTrue(_apply(_t(HedgeKind.REGISTER, L)));
        assertEq(_lastSeq(hedger), 1);
        vm.recordLogs();
        _send(hedger, abi.encodeCall(IHedgerCallbacks.applyHedge, (address(0), id, 1, _t(0, L))));
        (bool found, uint8 reason) = _reason(vm.getRecordedLogs(), HedgeEngine.HedgeRejected.selector);
        assertTrue(found);
        assertEq(reason, RejectReason.STALE_SEQ);
        assertEq(_lastSeq(hedger), 1);
    }

    function test_hedgersAreIsolated() public {
        HyperHedger other = _create(owner, 2, _p(60));
        _fundCoreAccount(address(other), 50e6);
        assertTrue(_apply(_t(HedgeKind.REGISTER, L)));
        _nextBlock();
        assertLt(_szi(address(hedger)), 0);
        assertEq(_szi(address(other)), 0, "separate HyperCore account");
        assertEq(_lastSeq(other), 0);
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
        assertEq(cloid, (uint128(factory.configOf(address(hedger)).index) << 64) | 1);

        // The raw CoreWriter action comes from the Hedger's own account and matches the limit order encoding.
        bytes[] memory acts = _actions(logs, address(hedger));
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
        vm.warp(block.timestamp + factory.configOf(address(hedger)).inflightTtl + 1);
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
        (bool found, uint8 reason) = _reason(vm.getRecordedLogs(), HedgeEngine.HedgeRejected.selector);
        assertTrue(found);
        assertEq(reason, RejectReason.PRICE_DIVERGENCE);
    }

    function test_targetDivergenceRejected() public {
        HedgeTarget memory t = _t(HedgeKind.SWAP, L);
        t.target += int64(uint64(t.bandSz) * 3);
        vm.recordLogs();
        assertTrue(_apply(t));
        (bool found, uint8 reason) = _reason(vm.getRecordedLogs(), HedgeEngine.HedgeRejected.selector);
        assertTrue(found);
        assertEq(reason, RejectReason.TARGET_DIVERGENCE);
    }

    function test_clampToEquityTimesLeverage() public {
        CoreSimulatorLib.forcePerpBalance(address(hedger), 5e6); // $5 x 3 = $15 notional cap
        vm.recordLogs();
        assertTrue(_apply(_t(HedgeKind.REGISTER, L)));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertTrue(_has(logs, HedgeEngine.HedgeClamped.selector));
        (,,, uint64 sz,) = _findOrder(logs);
        assertLe(PxSz.notionalUsd6(sz, PxSz.oracleToPx8(PX, 4)), 15e6);
    }

    function test_belowMinNotionalRejected() public {
        vm.recordLogs();
        assertTrue(_apply(_t(HedgeKind.REGISTER, L / 4))); // ~$7 target
        (bool found, uint8 reason) = _reason(vm.getRecordedLogs(), HedgeEngine.HedgeRejected.selector);
        assertTrue(found);
        assertEq(reason, RejectReason.BELOW_MIN_NOTIONAL);
    }

    function test_precompileFailureRejectedWithoutRevert() public {
        vm.mockCallRevert(ORACLE_PX, abi.encode(uint32(ETH_PERP)), "");
        vm.recordLogs();
        assertTrue(_apply(_t(HedgeKind.SWAP, L)));
        (bool found, uint8 reason) = _reason(vm.getRecordedLogs(), HedgeEngine.HedgeRejected.selector);
        assertTrue(found);
        assertEq(reason, RejectReason.PRECOMPILE);
        assertEq(_lastSeq(hedger), 1, "seq consumed");
    }

    function test_rateLimitCapsOrdersButNotCloses() public {
        HyperHedger h2 = _create(owner, 77, _p(2));
        _fundCoreAccount(address(h2), 50e6);
        bytes32 id2 = h2.strategyId();
        uint64 s;
        for (uint256 i; i < 2; ++i) {
            _send(h2, abi.encodeCall(IHedgerCallbacks.applyHedge, (address(0), id2, ++s, _t(HedgeKind.SWAP, L * uint128(i + 1)))));
            _nextBlock();
        }
        vm.recordLogs();
        _send(h2, abi.encodeCall(IHedgerCallbacks.applyHedge, (address(0), id2, ++s, _t(0, 3 * L))));
        (bool found, uint8 reason) = _reason(vm.getRecordedLogs(), HedgeEngine.HedgeRejected.selector);
        assertTrue(found);
        assertEq(reason, RejectReason.RATE_LIMIT);
        // A close still goes through.
        _send(h2, abi.encodeCall(IHedgerCallbacks.close, (address(0), id2, ++s)));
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
        _send(hedger, abi.encodeCall(IHedgerCallbacks.pauseHedge, (address(0), id, ++seq, false)));
        assertEq(uint8(_mode(hedger)), uint8(HedgeEngine.Mode.ReduceOnly));
        vm.recordLogs();
        assertTrue(_apply(_t(HedgeKind.SWAP, 2 * L)));
        (bool sent,,,,) = _findOrder(vm.getRecordedLogs());
        assertFalse(sent, "larger target clamped to the current short");
        vm.recordLogs();
        assertTrue(_apply(_t(HedgeKind.SWAP, L / 3)));
        (bool found,, bool isBuy,,) = _findOrder(vm.getRecordedLogs());
        assertTrue(found && isBuy, "reduce-only buy");
        _nextBlock();
        assertGt(_szi(address(hedger)), opened, "short shrank");
    }

    function test_close_flattensWithReduceOnly() public {
        assertTrue(_apply(_t(HedgeKind.REGISTER, L)));
        _nextBlock();
        assertLt(_szi(address(hedger)), 0);
        _send(hedger, abi.encodeCall(IHedgerCallbacks.close, (address(0), id, ++seq)));
        _nextBlock();
        assertEq(_szi(address(hedger)), 0);
        assertEq(uint8(_mode(hedger)), uint8(HedgeEngine.Mode.Closed));
        vm.recordLogs();
        assertTrue(_apply(_t(HedgeKind.SWAP, L)));
        (bool found, uint8 reason) = _reason(vm.getRecordedLogs(), HedgeEngine.HedgeNoop.selector);
        assertTrue(found);
        assertEq(reason, NoopReason.FLAT);
    }

    function test_closeOnPause() public {
        assertTrue(_apply(_t(HedgeKind.REGISTER, L)));
        _nextBlock();
        _send(hedger, abi.encodeCall(IHedgerCallbacks.pauseHedge, (address(0), id, ++seq, true)));
        _nextBlock();
        assertEq(_szi(address(hedger)), 0);
    }

    function test_resumeReactivates() public {
        _send(hedger, abi.encodeCall(IHedgerCallbacks.pauseHedge, (address(0), id, ++seq, true)));
        assertEq(uint8(factory.stateOf(address(hedger)).reactiveMode), uint8(HedgeEngine.Mode.Closed));
        assertTrue(_apply(_t(HedgeKind.RESUME, L)));
        assertEq(uint8(factory.stateOf(address(hedger)).reactiveMode), uint8(HedgeEngine.Mode.Active));
        _nextBlock();
        assertLt(_szi(address(hedger)), 0);
    }

    function test_ownerClose_worksWithoutReactive() public {
        assertTrue(_apply(_t(HedgeKind.REGISTER, L)));
        _nextBlock();
        vm.recordLogs();
        vm.prank(owner);
        factory.ownerClose(address(hedger));
        (bool found, uint128 cloid, bool isBuy,,) = _findOrder(vm.getRecordedLogs());
        assertTrue(found && isBuy);
        assertEq(uint64(cloid) >> 63, 1, "owner cloid space");
        _nextBlock();
        assertEq(_szi(address(hedger)), 0);
        assertEq(uint8(factory.stateOf(address(hedger)).ownerMode), uint8(HedgeEngine.Mode.Closed));
        assertTrue(_apply(_t(HedgeKind.REGISTER, L)));
        _nextBlock();
        assertEq(_szi(address(hedger)), 0, "Reactive cannot reopen past the owner's floor");
        vm.expectRevert(HedgeEngine.NotOwner.selector);
        factory.ownerClose(address(hedger));
    }

    function test_ownerModeFloor() public {
        vm.prank(owner);
        factory.setMode(address(hedger), HedgeEngine.Mode.ReduceOnly);
        assertTrue(_apply(_t(HedgeKind.REGISTER, L)));
        _nextBlock();
        assertEq(_szi(address(hedger)), 0, "cannot open in reduce-only");
        vm.expectRevert(HedgeEngine.NotOwner.selector);
        factory.setMode(address(hedger), HedgeEngine.Mode.Active);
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
        (bool found, uint8 reason) = _reason(logs, HedgeEngine.HedgeNoop.selector);
        assertTrue(found);
        assertEq(reason, NoopReason.WITHIN_BAND);
        assertTrue(_has(logs, HedgeEngine.Snapshot.selector));
        assertEq(factory.stateOf(address(hedger)).lastHeartbeatAt, block.timestamp);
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

    function test_heartbeat_marginLowFlagged() public {
        CoreSimulatorLib.forcePerpBalance(address(hedger), 12e6);
        assertTrue(_apply(_t(HedgeKind.REGISTER, L)));
        _nextBlock();
        // Price up 25%: the short loses, ntl/equity rises past 80% of the 3x cap.
        _setPx(PX * 125 / 100);
        vm.warp(block.timestamp + 3 hours);
        vm.recordLogs();
        _heartbeat(_t(0, L));
        assertTrue(_has(vm.getRecordedLogs(), HedgeEngine.MarginLow.selector), "margin low flagged");
    }

    // ------------------------------------------------------------------------------------------------
    // Margin paths
    // ------------------------------------------------------------------------------------------------

    function test_depositMargin_respectsCapAndOwner() public {
        usdc.mint(owner, 100e6);
        vm.startPrank(owner);
        usdc.approve(address(factory), 100e6);
        factory.depositMargin(address(hedger), 30e6);
        assertEq(factory.stateOf(address(hedger)).netDeposited, 30e6);
        vm.expectRevert(HedgerFactory.MarginCap.selector);
        factory.depositMargin(address(hedger), 21e6);
        vm.stopPrank();
        vm.expectRevert(HedgeEngine.NotOwner.selector);
        factory.depositMargin(address(hedger), 1e6);
    }

    function test_withdrawMargin_sendsPerpToSpotToOwnEvm() public {
        vm.deal(owner, 1 ether);
        vm.recordLogs();
        vm.prank(owner);
        factory.withdrawMargin{ value: 0.01 ether }(address(hedger), 10e6);
        bytes[] memory acts = _actions(vm.getRecordedLogs(), address(hedger));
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
        vm.expectRevert(HedgeEngine.NotOwner.selector);
        factory.withdrawMargin(address(hedger), 1e6);
    }

    function test_sweepOnlyPaysOwner() public {
        usdc.mint(address(hedger), 7e6);
        vm.prank(makeAddr("anyone"));
        hedger.sweep(address(usdc));
        assertEq(usdc.balanceOf(owner), 7e6);
        assertEq(usdc.balanceOf(address(hedger)), 0);
    }

    function test_withdrawNativeOwnerOnly() public {
        vm.expectRevert(HyperHedger.NotOwner.selector);
        hedger.withdrawNative(0.1 ether);
        vm.prank(owner);
        hedger.withdrawNative(0.1 ether);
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

    function test_gas_callbackUnderBudget() public {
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
}
