// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Vm } from "forge-std/Test.sol";
import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { AbstractPayer } from "@reactive/src/base/AbstractPayer.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";

import { IHedgerCallbacks } from "../../src/interfaces/IHedgerCallbacks.sol";
import { DeltaMath } from "../../src/lib/DeltaMath.sol";
import { HedgeKind, HedgeParams, HedgeTarget, SkipReason } from "../../src/lib/HedgeTypes.sol";
import { HedgeReactive } from "../../src/reactive/HedgeReactive.sol";
import { HarnessBase } from "../harness/HarnessBase.sol";
import { FakeNPM, FakeVault, MockPool } from "../harness/Mocks.sol";

contract HedgeReactiveTest is HarnessBase {
    uint256 internal constant ORIGIN = 8453;
    uint256 internal constant DEST = 999;
    uint256 internal constant SWAP_TOPIC = 0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67;
    uint256 internal constant INCREASE_TOPIC = 0x3067048beee31b25b2f1681f88dac838c8bba36af25bfb2b7cf7473a5847e35f;
    uint256 internal constant DECREASE_TOPIC = 0x26f6a048ee9138f2c0ce266f322cb99228e8d619ae2bff30c67f8dcf9d2377b4;

    int24 internal constant TL = -203_000;
    int24 internal constant TU = -201_500;
    int24 internal constant T_MID = -202_254;
    uint128 internal constant L = 3e14;

    HedgeReactive internal rc;
    FakeVault internal vault;
    FakeNPM internal npm;
    MockPool internal pool;
    MockPool internal pool2;
    address internal owner = makeAddr("owner");
    address internal hedger = makeAddr("hedger");

    function setUp() public {
        _etchSystem();
        vm.warp(1_800_000_000);
        vault = new FakeVault();
        npm = new FakeNPM();
        pool = new MockPool(address(1), address(2), 500, TickMath.getSqrtPriceAtTick(T_MID));
        pool2 = new MockPool(address(1), address(2), 3000, TickMath.getSqrtPriceAtTick(T_MID));
        vm.prank(owner);
        rc = new HedgeReactive(DEST, CRON10000);
        HedgeReactive.VaultConfig[] memory cfg = new HedgeReactive.VaultConfig[](1);
        cfg[0] = HedgeReactive.VaultConfig({ chainId: ORIGIN, vault: address(vault), npm: address(npm) });
        vm.prank(owner);
        _callAndAbsorb(address(rc), abi.encodeCall(HedgeReactive.initVaults, (cfg)));
    }

    // ------------------------------------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------------------------------------

    function _params() internal pure returns (HedgeParams memory) {
        return HedgeParams({
            hedgeBps: 6_500,
            bandSz: 1_000_000,
            cooldown: 60,
            maxSlipBps: 30,
            maxLevX100: 300,
            closeOnPause: false
        });
    }

    function _id(uint256 tokenId) internal pure returns (bytes32) {
        return keccak256(abi.encode("strategy", tokenId));
    }

    function _s(int24 tick) internal pure returns (uint160) {
        return TickMath.getSqrtPriceAtTick(tick);
    }

    function _emitAndDispatch(address target, bytes memory callData) internal {
        vm.recordLogs();
        (bool ok,) = target.call(callData);
        require(ok, "emit failed");
        _dispatch(IReactive(payable(address(rc))), ORIGIN, vm.getRecordedLogs());
    }

    function _register(uint256 tokenId, address pool_, HedgeParams memory p, uint160 s) internal returns (bytes32 id) {
        id = _id(tokenId);
        _emitAndDispatch(
            address(vault),
            abi.encodeCall(FakeVault.registered, (id, owner, pool_, tokenId, L, TL, TU, hedger, p, s))
        );
    }

    function _swap(MockPool p, uint160 s) internal {
        _emitAndDispatch(address(p), abi.encodeCall(MockPool.swapTo, (s)));
    }

    function _decode(CallbackReq memory req)
        internal
        pure
        returns (bytes4 sel, bytes32 id, uint64 seq, HedgeTarget memory t)
    {
        bytes memory p = req.payload;
        sel = bytes4(p);
        bytes memory args = new bytes(p.length - 4);
        for (uint256 i; i < args.length; ++i) {
            args[i] = p[i + 4];
        }
        if (sel == IHedgerCallbacks.applyHedge.selector || sel == IHedgerCallbacks.heartbeat.selector) {
            (, id, seq, t) = abi.decode(args, (address, bytes32, uint64, HedgeTarget));
        } else if (sel == IHedgerCallbacks.pauseHedge.selector) {
            bool closeIt;
            (, id, seq, closeIt) = abi.decode(args, (address, bytes32, uint64, bool));
            t.target = closeIt ? int64(0) : int64(-1);
        } else {
            (, id, seq) = abi.decode(args, (address, bytes32, uint64));
        }
    }

    function _expectedTarget(uint160 s) internal pure returns (int64) {
        return DeltaMath.targetSz(L, _s(TL), _s(TU), s, 6_500);
    }

    // ------------------------------------------------------------------------------------------------
    // Setup and ownership
    // ------------------------------------------------------------------------------------------------

    function test_initVaults_subscribesToVaultOnce() public view {
        assertTrue(rc.vaultsInitialized());
        assertTrue(_isSub(address(rc), ORIGIN, address(vault), REACTIVE_IGNORE, REACTIVE_IGNORE));
        assertTrue(rc.isSubscribed(ORIGIN, address(vault), REACTIVE_IGNORE, REACTIVE_IGNORE));
    }

    function test_initVaults_oneShotAndOwnerOnly() public {
        HedgeReactive.VaultConfig[] memory cfg = new HedgeReactive.VaultConfig[](1);
        cfg[0] = HedgeReactive.VaultConfig({ chainId: ORIGIN, vault: address(0xBEEF), npm: address(npm) });
        vm.expectRevert(HedgeReactive.NotOwner.selector);
        rc.initVaults(cfg);
        vm.prank(owner);
        vm.expectRevert(HedgeReactive.AlreadyInitialized.selector);
        rc.initVaults(cfg);
    }

    function test_initVaults_rejectsBadConfig() public {
        vm.prank(owner);
        HedgeReactive fresh = new HedgeReactive(DEST, CRON10000);
        HedgeReactive.VaultConfig[] memory cfg = new HedgeReactive.VaultConfig[](2);
        cfg[0] = HedgeReactive.VaultConfig({ chainId: ORIGIN, vault: address(vault), npm: address(npm) });
        cfg[1] = cfg[0];
        vm.prank(owner);
        vm.expectRevert(HedgeReactive.BadVaultConfig.selector);
        fresh.initVaults(cfg);
        HedgeReactive.VaultConfig[] memory empty;
        vm.prank(owner);
        vm.expectRevert(HedgeReactive.BadVaultConfig.selector);
        fresh.initVaults(empty);
    }

    function test_react_onlySystem() public {
        IReactive.LogRecord memory r;
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, address(this), SYSTEM_ADDR));
        rc.react(r);
    }

    function test_ownership_twoStep() public {
        address next = makeAddr("next");
        vm.prank(owner);
        rc.transferOwnership(next);
        assertEq(rc.owner(), owner);
        vm.prank(next);
        rc.acceptOwnership();
        assertEq(rc.owner(), next);
    }

    // ------------------------------------------------------------------------------------------------
    // Registration
    // ------------------------------------------------------------------------------------------------

    function test_register_subscribesAndRequestsFirstHedge() public {
        uint160 s = _s(T_MID);
        bytes32 id = _register(7, address(pool), _params(), s);

        assertTrue(_isSub(address(rc), ORIGIN, address(pool), SWAP_TOPIC, REACTIVE_IGNORE), "swap sub");
        assertTrue(_isSub(address(rc), ORIGIN, address(npm), INCREASE_TOPIC, 7), "increase sub");
        assertTrue(_isSub(address(rc), ORIGIN, address(npm), DECREASE_TOPIC, 7), "decrease sub");
        assertTrue(_isSub(address(rc), block.chainid, CRON_SOURCE, CRON10000, REACTIVE_IGNORE), "cron sub");

        CallbackReq[] memory reqs = _drain();
        assertEq(reqs.length, 1);
        assertEq(reqs[0].chainId, DEST);
        assertEq(reqs[0].recipient, hedger);
        assertEq(reqs[0].gasLimit, 500_000);
        (bytes4 sel, bytes32 gotId, uint64 seq, HedgeTarget memory t) = _decode(reqs[0]);
        assertEq(sel, IHedgerCallbacks.applyHedge.selector);
        assertEq(gotId, id);
        assertEq(seq, 1);
        assertEq(t.kind, HedgeKind.REGISTER);
        assertEq(t.target, _expectedTarget(s));
        assertEq(t.refSqrtPX96, s);
        assertEq(t.liquidity, L);
        assertEq(t.hedgeBps, 6_500);

        HedgeReactive.Strategy memory st = rc.getStrategy(id);
        assertEq(uint8(st.status), uint8(HedgeReactive.Status.Active));
        assertEq(st.hedgedSz, t.target);
        assertLt(st.lowerTrigger, s);
        assertGt(st.upperTrigger, s);
    }

    function test_register_badEventIsSkippedWithoutRevert() public {
        HedgeParams memory p = _params();
        vm.recordLogs();
        vault.registered(_id(1), owner, address(pool), 1, L, TU, TL, hedger, p, _s(T_MID)); // inverted ticks
        _dispatch(IReactive(payable(address(rc))), ORIGIN, vm.getRecordedLogs());
        assertEq(_pendingCount(), 0);
        assertEq(uint8(rc.getStrategy(_id(1)).status), uint8(HedgeReactive.Status.None));
    }

    function test_register_twiceIsBadState() public {
        _register(1, address(pool), _params(), _s(T_MID));
        _drain();
        _register(1, address(pool), _params(), _s(T_MID));
        assertEq(_pendingCount(), 0);
    }

    function test_register_poolFull() public {
        for (uint256 i = 1; i <= 32; ++i) {
            _register(i, address(pool), _params(), _s(T_MID));
        }
        _drain();
        _register(33, address(pool), _params(), _s(T_MID));
        assertEq(_pendingCount(), 0);
        assertEq(rc.poolStrategies(rc.poolKey(ORIGIN, address(pool))).length, 32);
    }

    // ------------------------------------------------------------------------------------------------
    // Swaps
    // ------------------------------------------------------------------------------------------------

    function test_swap_insideBandIsNoop() public {
        _register(1, address(pool), _params(), _s(T_MID));
        _drain();
        _swap(pool, _s(T_MID + 1));
        assertEq(_pendingCount(), 0);
    }

    function test_swap_noopGas() public {
        _register(1, address(pool), _params(), _s(T_MID));
        _drain();
        vm.recordLogs();
        pool.swapTo(_s(T_MID + 1));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        (bool ok, uint256 gasUsed) = _react(IReactive(payable(address(rc))), _record(ORIGIN, logs[0], 1, 0));
        assertTrue(ok);
        assertLt(gasUsed, 15_000, "no-op swap gas");
    }

    function test_swap_crossingDownRequestsLargerShort() public {
        bytes32 id = _register(1, address(pool), _params(), _s(T_MID));
        _drain();
        HedgeReactive.Strategy memory st = rc.getStrategy(id);
        uint160 s = st.lowerTrigger;
        vm.warp(block.timestamp + 61);
        _swap(pool, s);
        CallbackReq[] memory reqs = _drain();
        assertEq(reqs.length, 1);
        (bytes4 sel,, uint64 seq, HedgeTarget memory t) = _decode(reqs[0]);
        assertEq(sel, IHedgerCallbacks.applyHedge.selector);
        assertEq(seq, 2);
        assertEq(t.kind, HedgeKind.SWAP);
        assertEq(t.target, _expectedTarget(s));
        assertGe(t.target - st.hedgedSz, int64(1_000_000));
    }

    function test_swap_crossingUpRequestsSmallerShort() public {
        bytes32 id = _register(1, address(pool), _params(), _s(T_MID));
        _drain();
        uint160 s = rc.getStrategy(id).upperTrigger;
        vm.warp(block.timestamp + 61);
        _swap(pool, s);
        CallbackReq[] memory reqs = _drain();
        assertEq(reqs.length, 1);
        (,,, HedgeTarget memory t) = _decode(reqs[0]);
        assertLt(t.target, _expectedTarget(_s(T_MID)));
    }

    function test_swap_cooldownSkipsOnceThenFires() public {
        bytes32 id = _register(1, address(pool), _params(), _s(T_MID));
        _drain();
        // First crossing within the 60 s cooldown after registration.
        uint160 lo = rc.getStrategy(id).lowerTrigger;
        vm.recordLogs();
        pool.swapTo(lo);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        vm.expectEmit(true, false, false, true, address(rc));
        emit HedgeReactive.HedgeSkipped(id, SkipReason.COOLDOWN);
        _dispatch(IReactive(payable(address(rc))), ORIGIN, logs);
        assertEq(_pendingCount(), 0);
        // Second swap still cooling: no duplicate skip event, no callback.
        _swap(pool, lo - 1);
        assertEq(_pendingCount(), 0);
        vm.warp(block.timestamp + 61);
        _swap(pool, lo - 2);
        assertEq(_pendingCount(), 1);
    }

    function test_swap_aboveRangeCloses() public {
        bytes32 id = _register(1, address(pool), _params(), _s(T_MID));
        _drain();
        vm.warp(block.timestamp + 61);
        _swap(pool, _s(TU + 100));
        CallbackReq[] memory reqs = _drain();
        assertEq(reqs.length, 1);
        (,,, HedgeTarget memory t) = _decode(reqs[0]);
        assertEq(t.target, 0);
        assertEq(rc.getStrategy(id).hedgedSz, 0);
        assertEq(rc.getStrategy(id).upperTrigger, DeltaMath.NO_UPPER);
    }

    function test_swap_belowRangeTopsUpToCap() public {
        bytes32 id = _register(1, address(pool), _params(), _s(T_MID));
        _drain();
        vm.warp(block.timestamp + 61);
        _swap(pool, _s(TL - 500));
        CallbackReq[] memory reqs = _drain();
        assertEq(reqs.length, 1);
        (,,, HedgeTarget memory t) = _decode(reqs[0]);
        assertEq(t.target, _expectedTarget(_s(TL)));
        assertEq(rc.getStrategy(id).lowerTrigger, DeltaMath.NO_LOWER);
    }

    function test_swap_atMostEightCallbacksPerReact() public {
        for (uint256 i = 1; i <= 12; ++i) {
            _register(i, address(pool), _params(), _s(T_MID));
        }
        _drain();
        vm.warp(block.timestamp + 61);
        _swap(pool, _s(TL - 100));
        assertEq(_drain().length, 8);
        // The other four stay crossed and go on the next swap.
        _swap(pool, _s(TL - 101));
        assertEq(_drain().length, 4);
    }

    function test_swap_worstCaseGas32Crossing() public {
        for (uint256 i = 1; i <= 32; ++i) {
            _register(i, address(pool), _params(), _s(T_MID));
        }
        _drain();
        vm.warp(block.timestamp + 61);
        vm.recordLogs();
        pool.swapTo(_s(TL - 100));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        (bool ok, uint256 gasUsed) = _react(IReactive(payable(address(rc))), _record(ORIGIN, logs[0], 1, 0));
        assertTrue(ok);
        assertLt(gasUsed, 700_000, "worst-case react gas");
        emit log_named_uint("react gas, 32 strategies crossing", gasUsed);
    }

    function test_swap_unknownPoolIgnored() public {
        _register(1, address(pool), _params(), _s(T_MID));
        _drain();
        vm.recordLogs();
        pool2.swapTo(_s(TL - 100));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        (bool ok,) = _react(IReactive(payable(address(rc))), _record(ORIGIN, logs[0], 1, 0));
        assertTrue(ok);
        assertEq(_pendingCount(), 0);
    }

    function test_swap_malformedDataIgnored() public {
        _register(1, address(pool), _params(), _s(T_MID));
        _drain();
        IReactive.LogRecord memory r;
        r.chainId = ORIGIN;
        r.contractAddress = address(pool);
        r.topic0 = SWAP_TOPIC;
        r.opCode = 3;
        r.data = hex"deadbeef";
        (bool ok,) = _react(IReactive(payable(address(rc))), r);
        assertTrue(ok);
        assertEq(_pendingCount(), 0);
    }

    // ------------------------------------------------------------------------------------------------
    // Updates, pause, resume, close
    // ------------------------------------------------------------------------------------------------

    function test_update_ratioChangeFiresWhenBeyondBand() public {
        bytes32 id = _register(1, address(pool), _params(), _s(T_MID));
        _drain();
        HedgeParams memory p = _params();
        p.hedgeBps = 2_000;
        _emitAndDispatch(address(vault), abi.encodeCall(FakeVault.updated, (id, L, p, _s(T_MID))));
        CallbackReq[] memory reqs = _drain();
        assertEq(reqs.length, 1);
        (,, uint64 seq, HedgeTarget memory t) = _decode(reqs[0]);
        assertEq(seq, 2);
        assertEq(t.kind, HedgeKind.UPDATE);
        assertEq(t.hedgeBps, 2_000);
    }

    function test_update_smallChangeOnlyRetriggers() public {
        bytes32 id = _register(1, address(pool), _params(), _s(T_MID));
        _drain();
        HedgeParams memory p = _params();
        p.bandSz = 2_000_000;
        _emitAndDispatch(address(vault), abi.encodeCall(FakeVault.updated, (id, L, p, _s(T_MID))));
        assertEq(_pendingCount(), 0);
        assertEq(rc.getStrategy(id).bandSz, 2_000_000);
    }

    function test_pause_sendsReduceOnlyAndUnsubscribes() public {
        bytes32 id = _register(1, address(pool), _params(), _s(T_MID));
        _drain();
        _emitAndDispatch(address(vault), abi.encodeCall(FakeVault.paused, (id)));
        CallbackReq[] memory reqs = _drain();
        assertEq(reqs.length, 1);
        (bytes4 sel,, uint64 seq, HedgeTarget memory t) = _decode(reqs[0]);
        assertEq(sel, IHedgerCallbacks.pauseHedge.selector);
        assertEq(seq, 2);
        assertEq(t.target, -1, "reduce-only, not close");
        assertFalse(_isSub(address(rc), ORIGIN, address(pool), SWAP_TOPIC, REACTIVE_IGNORE));
        assertFalse(_isSub(address(rc), block.chainid, CRON_SOURCE, CRON10000, REACTIVE_IGNORE));
        assertTrue(_isSub(address(rc), ORIGIN, address(npm), INCREASE_TOPIC, 1), "still tracks L");
        assertEq(uint8(rc.getStrategy(id).status), uint8(HedgeReactive.Status.Paused));
        assertGt(rc.getStrategy(id).hedgedSz, 0);
    }

    function test_pause_closeOnPauseFlattens() public {
        HedgeParams memory p = _params();
        p.closeOnPause = true;
        bytes32 id = _register(1, address(pool), p, _s(T_MID));
        _drain();
        _emitAndDispatch(address(vault), abi.encodeCall(FakeVault.paused, (id)));
        (,,, HedgeTarget memory t) = _decode(_drain()[0]);
        assertEq(t.target, 0);
        assertEq(rc.getStrategy(id).hedgedSz, 0);
    }

    function test_resume_resubscribesAndForcesHedge() public {
        bytes32 id = _register(1, address(pool), _params(), _s(T_MID));
        _emitAndDispatch(address(vault), abi.encodeCall(FakeVault.paused, (id)));
        _drain();
        _emitAndDispatch(address(vault), abi.encodeCall(FakeVault.resumed, (id, _s(T_MID))));
        CallbackReq[] memory reqs = _drain();
        assertEq(reqs.length, 1);
        (,, uint64 seq, HedgeTarget memory t) = _decode(reqs[0]);
        assertEq(seq, 3);
        assertEq(t.kind, HedgeKind.RESUME);
        assertTrue(_isSub(address(rc), ORIGIN, address(pool), SWAP_TOPIC, REACTIVE_IGNORE));
        assertTrue(_isSub(address(rc), block.chainid, CRON_SOURCE, CRON10000, REACTIVE_IGNORE));
    }

    function test_close_sendsCloseAndDropsSubscriptions() public {
        bytes32 id = _register(1, address(pool), _params(), _s(T_MID));
        _drain();
        _emitAndDispatch(address(vault), abi.encodeCall(FakeVault.closed, (id)));
        CallbackReq[] memory reqs = _drain();
        assertEq(reqs.length, 1);
        (bytes4 sel,, uint64 seq,) = _decode(reqs[0]);
        assertEq(sel, IHedgerCallbacks.close.selector);
        assertEq(seq, 2);
        assertFalse(_isSub(address(rc), ORIGIN, address(npm), INCREASE_TOPIC, 1));
        assertFalse(_isSub(address(rc), ORIGIN, address(pool), SWAP_TOPIC, REACTIVE_IGNORE));
        assertEq(rc.strategyOfToken(keccak256(abi.encode(ORIGIN, address(npm), uint256(1)))), bytes32(0));
        assertEq(uint8(rc.getStrategy(id).status), uint8(HedgeReactive.Status.Closed));
        // A late swap is ignored.
        vm.recordLogs();
        pool.swapTo(_s(TL - 100));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        (bool ok,) = _react(IReactive(payable(address(rc))), _record(ORIGIN, logs[0], 1, 0));
        assertTrue(ok);
        assertEq(_pendingCount(), 0);
    }

    function test_reregister_continuesSeq() public {
        bytes32 id = _register(1, address(pool), _params(), _s(T_MID));
        _emitAndDispatch(address(vault), abi.encodeCall(FakeVault.closed, (id)));
        _drain();
        _register(1, address(pool), _params(), _s(T_MID));
        (,, uint64 seq, HedgeTarget memory t) = _decode(_drain()[0]);
        assertEq(seq, 3);
        assertEq(t.kind, HedgeKind.REGISTER);
    }

    function test_eventsForUnknownStrategyAreSkipped() public {
        _emitAndDispatch(address(vault), abi.encodeCall(FakeVault.paused, (bytes32(uint256(99)))));
        _emitAndDispatch(address(vault), abi.encodeCall(FakeVault.closed, (bytes32(uint256(99)))));
        _emitAndDispatch(address(vault), abi.encodeCall(FakeVault.resumed, (bytes32(uint256(99)), _s(T_MID))));
        assertEq(_pendingCount(), 0);
    }

    // ------------------------------------------------------------------------------------------------
    // Liquidity
    // ------------------------------------------------------------------------------------------------

    function test_liquidity_increaseTracksAndRehedges() public {
        bytes32 id = _register(1, address(pool), _params(), _s(T_MID));
        _drain();
        vm.warp(block.timestamp + 61);
        _emitAndDispatch(address(npm), abi.encodeCall(FakeNPM.increase, (1, L)));
        assertEq(rc.getStrategy(id).liquidity, 2 * L);
        CallbackReq[] memory reqs = _drain();
        assertEq(reqs.length, 1);
        (,,, HedgeTarget memory t) = _decode(reqs[0]);
        assertEq(t.kind, HedgeKind.LIQUIDITY);
        assertEq(t.refSqrtPX96, 0, "stale price is not sent as a reference");
    }

    function test_liquidity_respectsCooldown() public {
        bytes32 id = _register(1, address(pool), _params(), _s(T_MID));
        _drain();
        _emitAndDispatch(address(npm), abi.encodeCall(FakeNPM.increase, (1, L)));
        assertEq(rc.getStrategy(id).liquidity, 2 * L);
        assertEq(_pendingCount(), 0);
    }

    function test_liquidity_decreaseSaturatesAtZero() public {
        bytes32 id = _register(1, address(pool), _params(), _s(T_MID));
        _drain();
        vm.warp(block.timestamp + 61);
        _emitAndDispatch(address(npm), abi.encodeCall(FakeNPM.decrease, (1, L * 5)));
        assertEq(rc.getStrategy(id).liquidity, 0);
        (,,, HedgeTarget memory t) = _decode(_drain()[0]);
        assertEq(t.target, 0);
    }

    function test_liquidity_otherTokensIgnored() public {
        _register(1, address(pool), _params(), _s(T_MID));
        _drain();
        IReactive.LogRecord memory r;
        r.chainId = ORIGIN;
        r.contractAddress = address(npm);
        r.topic0 = INCREASE_TOPIC;
        r.topic1 = 42;
        r.opCode = 2;
        r.data = abi.encode(uint128(1), uint256(0), uint256(0));
        (bool ok,) = _react(IReactive(payable(address(rc))), r);
        assertTrue(ok);
        assertEq(_pendingCount(), 0);
    }

    // ------------------------------------------------------------------------------------------------
    // Heartbeat
    // ------------------------------------------------------------------------------------------------

    function test_cron_heartbeatsRoundRobinInBatchesOfEight() public {
        for (uint256 i = 1; i <= 10; ++i) {
            _register(i, address(pool), _params(), _s(T_MID));
        }
        _drain();
        (bool ok,) = _react(IReactive(payable(address(rc))), _cronRecord());
        assertTrue(ok);
        CallbackReq[] memory first = _drain();
        assertEq(first.length, 8);
        (bytes4 sel,,, HedgeTarget memory t) = _decode(first[0]);
        assertEq(sel, IHedgerCallbacks.heartbeat.selector);
        assertEq(t.kind, HedgeKind.HEARTBEAT);
        assertEq(t.refSqrtPX96, 0);
        _react(IReactive(payable(address(rc))), _cronRecord());
        CallbackReq[] memory second = _drain();
        assertEq(second.length, 8);
        (, bytes32 idA,,) = _decode(second[0]);
        (, bytes32 idB,,) = _decode(second[2]);
        assertEq(idA, _id(9));
        assertEq(idB, _id(1));
    }

    function test_cron_wrongTopicIgnored() public {
        _register(1, address(pool), _params(), _s(T_MID));
        _drain();
        IReactive.LogRecord memory r = _cronRecord();
        r.topic0 = 0xb49937fb8970e19fd46d48f7e3fb00d659deac0347f79cd7cb542f0fc1503c70;
        _react(IReactive(payable(address(rc))), r);
        assertEq(_pendingCount(), 0);
    }

    // ------------------------------------------------------------------------------------------------
    // Failure handling and owner controls
    // ------------------------------------------------------------------------------------------------

    function test_callbackRequestFailureIsCaught() public {
        sys.setFailCallback(true);
        bytes32 id = _register(1, address(pool), _params(), _s(T_MID));
        HedgeReactive.Strategy memory st = rc.getStrategy(id);
        assertEq(st.seq, 0, "seq unchanged");
        assertEq(st.hedgedSz, 0, "hedged unchanged");
        // Triggers stay crossed so the next event retries.
        sys.setFailCallback(false);
        _swap(pool, _s(T_MID));
        assertEq(_pendingCount(), 1);
    }

    function test_subscribeFailureIsCaught() public {
        sys.setFailSubscribe(true);
        bytes32 id = _register(1, address(pool), _params(), _s(T_MID));
        assertEq(uint8(rc.getStrategy(id).status), uint8(HedgeReactive.Status.Active));
        assertFalse(rc.isSubscribed(ORIGIN, address(pool), SWAP_TOPIC, REACTIVE_IGNORE));
    }

    function test_callbacksPausedByOwner() public {
        vm.prank(owner);
        rc.pause();
        bytes32 id = _register(1, address(pool), _params(), _s(T_MID));
        assertEq(_pendingCount(), 0);
        assertEq(uint8(rc.getStrategy(id).status), uint8(HedgeReactive.Status.Active), "state still tracked");
        vm.prank(owner);
        rc.unpause();
        _swap(pool, _s(T_MID));
        assertEq(_pendingCount(), 1);
    }

    function test_unknownLogsFallThrough(uint256 chainId, address c, uint256 t0, bytes calldata data) public {
        IReactive.LogRecord memory r;
        r.chainId = chainId;
        r.contractAddress = c;
        r.topic0 = t0;
        r.data = data;
        r.opCode = 1;
        (bool ok,) = _react(IReactive(payable(address(rc))), r);
        assertTrue(ok);
    }

    function test_withdrawSurplus() public {
        vm.deal(address(rc), 2 ether);
        vm.prank(owner);
        rc.withdrawSurplus(1 ether);
        assertEq(owner.balance, 1 ether);
        vm.expectRevert(HedgeReactive.NotOwner.selector);
        rc.withdrawSurplus(1 ether);
    }

    function test_coverDebtIsPermissionless() public {
        vm.deal(address(rc), 1 ether);
        sys.setDebt(address(rc), 0.1 ether);
        rc.coverDebt();
        assertEq(address(rc).balance, 0.9 ether);
    }
}
