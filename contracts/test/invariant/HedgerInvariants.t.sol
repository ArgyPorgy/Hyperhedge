// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Test, Vm } from "forge-std/Test.sol";
import { PrecompileLib } from "@hyper-evm-lib/src/PrecompileLib.sol";
import { CoreSimulatorLib } from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";

import { HedgeEngine } from "../../src/hyperevm/HedgeEngine.sol";
import { HedgerFactory } from "../../src/hyperevm/HedgerFactory.sol";
import { HyperHedger } from "../../src/hyperevm/HyperHedger.sol";
import { IHedgerCallbacks } from "../../src/interfaces/IHedgerCallbacks.sol";
import { HedgerParams } from "../../src/interfaces/IHedgeEngine.sol";
import { CoreActions } from "../../src/lib/CoreActions.sol";
import { DeltaMath } from "../../src/lib/DeltaMath.sol";
import { Bind, HedgeKind, HedgeTarget } from "../../src/lib/HedgeTypes.sol";
import { PxSz } from "../../src/lib/PxSz.sol";
import { HarnessBase } from "../harness/HarnessBase.sol";
import { MockCallbackProxy } from "../harness/MockCallbackProxy.sol";
import { MockCoreDepositWallet } from "../harness/MockCoreDepositWallet.sol";
import { MockERC20 } from "../harness/Mocks.sol";

/// @notice Drives one Hedger with random callbacks, owner actions, price moves and HyperCore blocks.
contract HedgerHandler is HarnessBase {
    int24 internal constant TL = -203_000;
    int24 internal constant TU = -201_500;
    uint256 internal constant GAS = 5_000_000;

    HyperHedger public hedger;
    HedgerFactory public factory;
    MockCallbackProxy public proxy;
    MockERC20 public usdc;
    address public rvm;
    address public owner;
    address public stranger = address(0xBAD);
    uint64 public raw = 164_751;
    uint64 public nextSeq;

    // ghosts
    uint64 public ghostMaxAccepted;
    bool public ghostSeqRegressed;
    bool public ghostDuplicateOrder;
    bool public ghostReduceOnlyViolated;
    bool public ghostNotionalViolated;
    bool public ghostPositionGrewWhileRestricted;
    uint256 public ordersSent;
    mapping(uint64 => uint256) public ordersPerNonce;
    int256 internal _absBefore;
    bool internal _growthAllowed;
    uint256 internal _reduceOnlySz;

    constructor(HedgerFactory f, HyperHedger h, MockCallbackProxy p, MockERC20 u, address rvm_) {
        factory = f;
        hedger = h;
        proxy = p;
        usdc = u;
        rvm = rvm_;
        owner = h.owner();
        _absBefore = 0;
        _growthAllowed = false;
    }

    // ------------------------------------------------------------------------------------------------
    // Actions
    // ------------------------------------------------------------------------------------------------

    function applyHedge(uint256 liqSeed, uint8 kindSeed, uint8 seqMode, int16 refDevBps) external {
        HedgeTarget memory t = _target(liqSeed, kindSeed % 5, refDevBps);
        uint64 seq = _pickSeq(seqMode);
        _deliver(abi.encodeCall(IHedgerCallbacks.applyHedge, (address(0), hedger.strategyId(), seq, t)), seq);
    }

    function heartbeat(uint256 liqSeed, uint8 seqMode) external {
        HedgeTarget memory t = _target(liqSeed, HedgeKind.HEARTBEAT, 0);
        t.refSqrtPX96 = 0;
        uint64 seq = _pickSeq(seqMode);
        _deliver(abi.encodeCall(IHedgerCallbacks.heartbeat, (address(0), hedger.strategyId(), seq, t)), seq);
    }

    function pause(bool closeIt, uint8 seqMode) external {
        uint64 seq = _pickSeq(seqMode);
        _deliver(abi.encodeCall(IHedgerCallbacks.pauseHedge, (address(0), hedger.strategyId(), seq, closeIt)), seq);
    }

    function close(uint8 seqMode) external {
        uint64 seq = _pickSeq(seqMode);
        _deliver(abi.encodeCall(IHedgerCallbacks.close, (address(0), hedger.strategyId(), seq)), seq);
    }

    function ownerClose() external {
        vm.recordLogs();
        vm.prank(owner);
        factory.ownerClose(address(hedger));
        _inspect(vm.getRecordedLogs(), 0, factory.effectiveMode(address(hedger)), true);
    }

    function setMode(uint8 m) external {
        vm.prank(owner);
        factory.setMode(address(hedger), HedgeEngine.Mode(m % 3));
    }

    function movePrice(int16 bps) external {
        int256 next = int256(uint256(raw)) * (10_000 + int256(bound(bps, -800, 800))) / 10_000;
        raw = uint64(uint256(bound(next, 100_000, 250_000)));
        _setPx(raw);
    }

    /// @dev Executes queued orders. If every order since the last block was reduce-only, |position| cannot grow.
    ///      HyperCore clamps reduce-only orders at zero; the simulator does not, so stacked reduce-only orders whose
    ///      total exceeds the position are a simulator artifact rather than a violation.
    function block_() external {
        CoreSimulatorLib.nextBlock();
        int256 absNow = _abs(int256(_szi(address(hedger))) * 1e4);
        bool venueClamps = _reduceOnlySz > uint256(_absBefore);
        if (!_growthAllowed && !venueClamps && absNow > _absBefore) ghostPositionGrewWhileRestricted = true;
        _absBefore = absNow;
        _growthAllowed = false;
        _reduceOnlySz = 0;
    }

    function warp(uint16 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 3_600));
    }

    function sweep(uint64 amount) external {
        usdc.mint(address(hedger), bound(amount, 1, 1e9));
        vm.prank(stranger);
        hedger.sweep(address(usdc));
    }

    // ------------------------------------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------------------------------------

    function _pickSeq(uint8 mode) internal returns (uint64) {
        // 0..9: next seq; 10..11: replay the last; 12: stale; others skip ahead.
        uint8 m = mode % 16;
        if (m < 10) return ++nextSeq;
        if (m < 12) return nextSeq;
        if (m == 12) return nextSeq > 3 ? nextSeq - 3 : 0;
        nextSeq += 5;
        return nextSeq;
    }

    function _target(uint256 liqSeed, uint8 kind, int16 refDevBps) internal view returns (HedgeTarget memory t) {
        uint160 sOracle = DeltaMath.sqrtPriceFromUsd6(PxSz.oracleToUsd6(raw, 4));
        t.kind = kind;
        t.liquidity = uint128(bound(liqSeed, 0, 2e14));
        t.sqrtPaX96 = TickMath.getSqrtPriceAtTick(TL);
        t.sqrtPbX96 = TickMath.getSqrtPriceAtTick(TU);
        t.hedgeBps = 6_500;
        t.bandSz = 750_000;
        t.maxSlipBps = 50;
        t.maxLevX100 = 300;
        uint256 px6 = DeltaMath.priceUsd6(sOracle) * uint256(int256(10_000) + int256(bound(refDevBps, -150, 150))) / 10_000;
        t.refSqrtPX96 = DeltaMath.sqrtPriceFromUsd6(px6);
        t.target = DeltaMath.targetSz(t.liquidity, t.sqrtPaX96, t.sqrtPbX96, t.refSqrtPX96, t.hedgeBps);
    }

    function _deliver(bytes memory payload, uint64 seq) internal {
        uint64 lastBefore = factory.stateOf(address(hedger)).lastSeq;
        vm.recordLogs();
        proxy.deliver(rvm, address(hedger), payload, GAS);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint64 lastAfter = factory.stateOf(address(hedger)).lastSeq;
        if (lastAfter < lastBefore) ghostSeqRegressed = true;
        if (lastAfter != lastBefore && lastAfter != seq) ghostSeqRegressed = true;
        if (lastAfter > ghostMaxAccepted) ghostMaxAccepted = lastAfter;
        // Mode changes in a callback happen before any order, so the mode after the call is the mode orders saw.
        _inspect(logs, seq, factory.effectiveMode(address(hedger)), false);
    }

    /// @dev Decodes the CoreWriter orders produced by one call and checks them.
    function _inspect(Vm.Log[] memory logs, uint64 seq, HedgeEngine.Mode modeDuring, bool isOwner) internal {
        uint256 ordersThisCall;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != CoreActions.CORE_WRITER) continue;
            bytes memory action = abi.decode(logs[i].data, (bytes));
            if (uint8(action[3]) != 1) continue;
            ++ordersThisCall;
            ++ordersSent;
            (,,, uint64 sz, bool reduceOnly,, uint128 cloid) =
                abi.decode(_tail(action), (uint32, bool, uint64, uint64, bool, uint8, uint128));
            uint64 nonce = uint64(cloid);
            if (++ordersPerNonce[nonce] > 1) ghostDuplicateOrder = true;
            if (!isOwner && nonce != seq) ghostDuplicateOrder = true;
            if (modeDuring != HedgeEngine.Mode.Active && !reduceOnly) ghostReduceOnlyViolated = true;
            if (reduceOnly) {
                _reduceOnlySz += sz;
            } else {
                _growthAllowed = true;
                _checkNotional();
            }
        }
        if (ordersThisCall > 1) ghostDuplicateOrder = true;
    }

    /// @dev Exposure after an exposure-increasing order: precompile position plus everything still pending.
    function _checkNotional() internal {
        HedgeEngine.Inflight memory f = factory.stateOf(address(hedger)).inflight;
        (int64 pendingSz, int64 sziAtSend, uint48 sentAt) = (f.pendingSz, f.sziAtSend, f.sentAt);
        int64 szi = _szi(address(hedger));
        int256 post = int256(szi) * 1e4;
        if (sentAt == block.timestamp && sziAtSend == szi) post += pendingSz;
        PrecompileLib.AccountMarginSummary memory ms = PrecompileLib.accountMarginSummary(0, address(hedger));
        uint256 equity = ms.accountValue > 0 ? uint256(uint64(ms.accountValue)) : 0;
        uint256 spot = PrecompileLib.spotBalance(address(hedger), 0).total / 100;
        if (spot > equity) equity = spot;
        uint256 notional = PxSz.notionalUsd6(uint256(_abs(post)), PxSz.oracleToPx8(raw, 4));
        // 3x leverage cap, $1 slack for lot and price rounding.
        if (notional > equity * 3 + 1e6) ghostNotionalViolated = true;
    }

    function _abs(int256 v) internal pure returns (int256) {
        return v >= 0 ? v : -v;
    }

    function _tail(bytes memory a) internal pure returns (bytes memory out) {
        out = new bytes(a.length - 4);
        for (uint256 i; i < out.length; ++i) {
            out[i] = a[i + 4];
        }
    }
}

contract HedgerInvariantTest is HarnessBase {
    HedgerHandler internal handler;
    HyperHedger internal hedger;
    HedgerFactory internal factoryRef;
    MockERC20 internal usdc;
    address internal rvm = makeAddr("reactive");
    address internal owner = makeAddr("owner");

    function setUp() public {
        vm.warp(1_800_000_000);
        _initCore(164_751);
        MockCallbackProxy proxy = new MockCallbackProxy();
        usdc = new MockERC20("USDC", "USDC", 6);
        MockCoreDepositWallet wallet = new MockCoreDepositWallet(usdc);
        HedgerFactory factory =
            new HedgerFactory(address(proxy), rvm, address(usdc), address(wallet), ETH_PERP, keccak256("ETH"), 50e6);
        vm.prank(owner);
        hedger = HyperHedger(
            payable(
                factory.create(
                    Bind({ originChainId: 8453, vault: address(0xBA5E), tokenId: 1, owner: owner }),
                    0,
                    HedgerParams({ maxLevX100: 300, maxSlipBps: 50, divergenceBps: 75, maxOrdersPerHour: 120, inflightTtl: 10 })
                )
            )
        );
        _fundCoreAccount(address(hedger), 50e6);
        handler = new HedgerHandler(factory, hedger, proxy, usdc, rvm);
        factoryRef = factory;
        targetContract(address(handler));
    }

    /// @dev Invariant 1: lastSeq strictly increases and equals the highest accepted seq.
    function invariant_seqStrictlyIncreasing() public view {
        assertFalse(handler.ghostSeqRegressed());
        assertEq(factoryRef.stateOf(address(hedger)).lastSeq, handler.ghostMaxAccepted());
    }

    /// @dev Invariant 1: at most one order per seq (and per owner nonce).
    function invariant_atMostOneOrderPerSeq() public view {
        assertFalse(handler.ghostDuplicateOrder());
    }

    /// @dev Invariant 2: in ReduceOnly/Closed every order is reduce-only and |position| never grows.
    function invariant_reduceOnlyRespected() public view {
        assertFalse(handler.ghostReduceOnlyViolated());
        assertFalse(handler.ghostPositionGrewWhileRestricted());
    }

    /// @dev Invariant 3: exposure-increasing orders stay within equity x leverage.
    function invariant_notionalCapped() public view {
        assertFalse(handler.ghostNotionalViolated());
    }

    /// @dev Invariant 4: funds only ever leave to the owner.
    function invariant_fundsOnlyToOwner() public view {
        assertEq(usdc.balanceOf(handler.stranger()), 0);
        assertEq(usdc.balanceOf(address(hedger)), 0);
    }
}
