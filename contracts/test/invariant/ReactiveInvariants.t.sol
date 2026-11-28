// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Vm } from "forge-std/Test.sol";
import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";

import { DeltaMath } from "../../src/lib/DeltaMath.sol";
import { HedgeParams } from "../../src/lib/HedgeTypes.sol";
import { HedgeReactive } from "../../src/reactive/HedgeReactive.sol";
import { HarnessBase } from "../harness/HarnessBase.sol";
import { MockSystem } from "../harness/MockSystem.sol";
import { FakeNPM, FakeVault, MockPool } from "../harness/Mocks.sol";

/// @notice Feeds HedgeReactive random vault events, swaps, liquidity changes, cron ticks, garbage logs and owner
///         actions, tracking what each strategy's parameters must be from the vault events alone.
contract ReactiveHandler is HarnessBase {
    uint256 internal constant ORIGIN = 8453;
    uint256 internal constant SWAP_TOPIC = 0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67;
    uint256 internal constant N_IDS = 12;

    HedgeReactive public rc;
    FakeVault public vault;
    FakeNPM public npm;
    MockPool[2] public pools;
    address public owner;

    // ghosts
    bool public ghostSeqRegressed;
    bool public ghostTooManyCallbacks;
    uint256 public reacts;
    mapping(bytes32 => uint64) public lastSeqSeen;
    mapping(bytes32 => HedgeParams) internal _expectedParams;
    mapping(bytes32 => bool) public known;

    constructor(HedgeReactive rc_, FakeVault vault_, FakeNPM npm_, MockPool p0, MockPool p1, address owner_) {
        rc = rc_;
        vault = vault_;
        npm = npm_;
        pools[0] = p0;
        pools[1] = p1;
        owner = owner_;
        sys = MockSystem(payable(SYSTEM_ADDR));
    }

    function syncSubs(Sub[] memory subs) external {
        delete _subs;
        for (uint256 i; i < subs.length; ++i) {
            _subs.push(subs[i]);
        }
    }

    function idOf(uint256 seed) public pure returns (bytes32) {
        return keccak256(abi.encode("id", seed % N_IDS));
    }

    function expectedParams(bytes32 id) external view returns (HedgeParams memory) {
        return _expectedParams[id];
    }

    // ------------------------------------------------------------------------------------------------
    // Actions
    // ------------------------------------------------------------------------------------------------

    struct Reg {
        bytes32 id;
        address pool;
        uint256 tokenId;
        uint128 liq;
        int24 tl;
        int24 tu;
        uint160 s;
    }

    function register(uint256 idSeed, uint8 poolSeed, uint128 liqSeed, int24 tickSeed, uint256 pSeed, int24 priceSeed)
        external
    {
        Reg memory r;
        r.id = idOf(idSeed);
        r.pool = address(pools[poolSeed % 2]);
        r.tokenId = idSeed % N_IDS;
        r.liq = uint128(bound(liqSeed, 0, 1e15));
        r.tl = int24(bound(tickSeed, -206_000, -199_000)) / 10 * 10;
        r.tu = r.tl + int24(int256(bound(uint24(tickSeed), 10, 4_000))) / 10 * 10;
        r.s = TickMath.getSqrtPriceAtTick(int24(bound(priceSeed, -207_000, -198_000)));
        _emitRegistered(r, _params(pSeed));
        known[r.id] = true;
    }

    function _emitRegistered(Reg memory r, HedgeParams memory p) internal {
        bytes memory data = abi.encodeCall(
            FakeVault.registered, (r.id, owner, r.pool, r.tokenId, r.liq, r.tl, r.tu, address(uint160(uint256(r.id))), p, r.s)
        );
        _emit(address(vault), data);
    }

    function update(uint256 idSeed, uint128 liqSeed, uint256 pSeed, int24 priceSeed) external {
        bytes32 id = idOf(idSeed);
        HedgeParams memory p = _params(pSeed);
        uint160 s = TickMath.getSqrtPriceAtTick(int24(bound(priceSeed, -207_000, -198_000)));
        _emit(address(vault), abi.encodeCall(FakeVault.updated, (id, uint128(bound(liqSeed, 0, 1e15)), p, s)));
    }

    function pause(uint256 idSeed) external {
        _emit(address(vault), abi.encodeCall(FakeVault.paused, (idOf(idSeed))));
    }

    function resume(uint256 idSeed, int24 priceSeed) external {
        uint160 s = TickMath.getSqrtPriceAtTick(int24(bound(priceSeed, -207_000, -198_000)));
        _emit(address(vault), abi.encodeCall(FakeVault.resumed, (idOf(idSeed), s)));
    }

    function close(uint256 idSeed) external {
        _emit(address(vault), abi.encodeCall(FakeVault.closed, (idOf(idSeed))));
    }

    function swap(uint8 poolSeed, int24 priceSeed) external {
        uint160 s = TickMath.getSqrtPriceAtTick(int24(bound(priceSeed, -210_000, -195_000)));
        _emit(address(pools[poolSeed % 2]), abi.encodeCall(MockPool.swapTo, (s)));
    }

    function liquidity(uint256 idSeed, bool up, uint128 amount) external {
        uint256 tokenId = idSeed % N_IDS;
        uint128 a = uint128(bound(amount, 1, 1e15));
        _emit(address(npm), up ? abi.encodeCall(FakeNPM.increase, (tokenId, a)) : abi.encodeCall(FakeNPM.decrease, (tokenId, a)));
    }

    function cron() external {
        _deliver(_cronRecord());
    }

    function garbage(uint256 chainId, address c, uint256 t0, uint256 t1, bytes calldata data, uint8 opCode) external {
        IReactive.LogRecord memory r;
        r.chainId = chainId % 3 == 0 ? ORIGIN : chainId;
        r.contractAddress = c;
        r.topic0 = t0 % 4 == 0 ? SWAP_TOPIC : t0;
        r.topic1 = t1;
        r.data = data;
        r.opCode = opCode % 5;
        _deliver(r);
    }

    function ownerOps(uint8 op) external {
        vm.startPrank(owner);
        if (op % 3 == 0) rc.pause();
        else if (op % 3 == 1) rc.unpause();
        else rc.coverDebt();
        vm.stopPrank();
    }

    function warp(uint16 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 600));
    }

    // ------------------------------------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------------------------------------

    function _params(uint256 seed) internal pure returns (HedgeParams memory p) {
        p.hedgeBps = uint16(seed % 10_001);
        p.bandSz = uint64(bound(seed >> 16, 100_000, 50_000_000));
        p.cooldown = uint32(bound(seed >> 80, 10, 3_600));
        p.maxSlipBps = uint16(bound(seed >> 112, 1, 300));
        p.maxLevX100 = uint16(bound(seed >> 128, 100, 1_000));
        p.closeOnPause = (seed >> 144) & 1 == 1;
    }

    function _emit(address target, bytes memory data) internal {
        vm.recordLogs();
        (bool ok,) = target.call(data);
        require(ok, "emit");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 txHash = ++txCounter;
        for (uint256 i; i < logs.length; ++i) {
            IReactive.LogRecord memory r = _record(ORIGIN, logs[i], txHash, i);
            if (!_subscribedTo(address(rc), r)) continue;
            _trackParams(r);
            _deliver(r);
        }
    }

    /// @dev Expected parameters follow vault events that the contract accepts.
    function _trackParams(IReactive.LogRecord memory r) internal {
        if (r.contractAddress != address(vault)) return;
        bytes32 id = bytes32(r.topic1);
        HedgeReactive.Strategy memory st = rc.getStrategy(id);
        if (r.topic0 == uint256(FakeVault.StrategyRegistered.selector) && r.data.length == 416) {
            if (st.status == HedgeReactive.Status.Active || st.status == HedgeReactive.Status.Paused) return;
            (,,, int24 tl, int24 tu,, HedgeParams memory p, uint160 s) =
                abi.decode(r.data, (address, uint256, uint128, int24, int24, address, HedgeParams, uint160));
            if (tl >= tu || s == 0) return;
            _expectedParams[id] = p;
        } else if (r.topic0 == uint256(FakeVault.StrategyUpdated.selector) && r.data.length == 256) {
            if (st.status != HedgeReactive.Status.Active && st.status != HedgeReactive.Status.Paused) return;
            (, HedgeParams memory p, uint160 s) = abi.decode(r.data, (uint128, HedgeParams, uint160));
            if (s == 0) return;
            _expectedParams[id] = p;
        }
    }

    function _deliver(IReactive.LogRecord memory r) internal {
        ++reacts;
        uint256 before = _pendingCount();
        (bool ok,) = _react(IReactive(payable(address(rc))), r);
        if (!ok) ++_reverts;
        CallbackReq[] memory reqs = _drain();
        if (reqs.length - before > 8) ghostTooManyCallbacks = true;
        for (uint256 i; i < reqs.length; ++i) {
            bytes memory p = reqs[i].payload;
            bytes32 id;
            uint64 seq;
            assembly ("memory-safe") {
                id := mload(add(p, 68))
                seq := mload(add(p, 100))
            }
            if (seq <= lastSeqSeen[id]) ghostSeqRegressed = true;
            lastSeqSeen[id] = seq;
        }
    }

    function reverts() external view returns (uint256) {
        return _reverts;
    }

    function subscriptions() external view returns (Sub[] memory) {
        return _subs;
    }
}

contract ReactiveInvariantTest is HarnessBase {
    uint256 internal constant ORIGIN = 8453;
    uint256 internal constant SWAP_TOPIC = 0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67;

    ReactiveHandler internal handler;
    HedgeReactive internal rc;
    MockPool internal p0;
    MockPool internal p1;
    address internal owner = makeAddr("owner");

    function setUp() public {
        vm.warp(1_800_000_000);
        _etchSystem();
        FakeVault vault = new FakeVault();
        FakeNPM npm = new FakeNPM();
        p0 = new MockPool(address(1), address(2), 500, TickMath.getSqrtPriceAtTick(-202_000));
        p1 = new MockPool(address(1), address(2), 3000, TickMath.getSqrtPriceAtTick(-202_000));
        vm.prank(owner);
        rc = new HedgeReactive(999, CRON10000);
        handler = new ReactiveHandler(rc, vault, npm, p0, p1, owner);
        HedgeReactive.VaultConfig[] memory cfg = new HedgeReactive.VaultConfig[](1);
        cfg[0] = HedgeReactive.VaultConfig({ chainId: ORIGIN, vault: address(vault), npm: address(npm) });
        vm.prank(owner);
        _callAndAbsorb(address(rc), abi.encodeCall(HedgeReactive.initVaults, (cfg)));
        handler.syncSubs(_subs);
        vm.deal(address(rc), 1 ether);
        targetContract(address(handler));
        bytes4[] memory sels = new bytes4[](11);
        sels[0] = ReactiveHandler.register.selector;
        sels[1] = ReactiveHandler.update.selector;
        sels[2] = ReactiveHandler.pause.selector;
        sels[3] = ReactiveHandler.resume.selector;
        sels[4] = ReactiveHandler.close.selector;
        sels[5] = ReactiveHandler.swap.selector;
        sels[6] = ReactiveHandler.liquidity.selector;
        sels[7] = ReactiveHandler.cron.selector;
        sels[8] = ReactiveHandler.garbage.selector;
        sels[9] = ReactiveHandler.ownerOps.selector;
        sels[10] = ReactiveHandler.warp.selector;
        targetSelector(FuzzSelector({ addr: address(handler), selectors: sels }));
    }

    /// @dev Invariant 6: react() returns for every input.
    function invariant_reactNeverReverts() public view {
        assertEq(handler.reverts(), 0);
    }

    /// @dev Per-strategy sequence numbers in callbacks strictly increase.
    function invariant_seqStrictlyIncreasing() public view {
        assertFalse(handler.ghostSeqRegressed());
    }

    function invariant_callbacksPerReactBounded() public view {
        assertFalse(handler.ghostTooManyCallbacks());
    }

    /// @dev Pool fast-path bounds equal the extremes of the active strategies' triggers; lists hold only actives.
    function invariant_poolBoundsConsistent() public view {
        _checkPool(address(p0));
        _checkPool(address(p1));
    }

    function _checkPool(address pool) internal view {
        bytes32 pk = rc.poolKey(ORIGIN, pool);
        bytes32[] memory ids = rc.poolStrategies(pk);
        uint160 maxLower;
        uint160 minUpper = DeltaMath.NO_UPPER;
        for (uint256 i; i < ids.length; ++i) {
            HedgeReactive.Strategy memory st = rc.getStrategy(ids[i]);
            assertEq(uint8(st.status), uint8(HedgeReactive.Status.Active), "only actives listed");
            assertEq(st.pool, pk);
            if (st.lowerTrigger > maxLower) maxLower = st.lowerTrigger;
            if (st.upperTrigger < minUpper) minUpper = st.upperTrigger;
        }
        (uint160 bLower, uint16 active, uint160 bUpper,,,,) = rc.pools(pk);
        assertEq(active, ids.length);
        if (ids.length > 0) {
            assertEq(bLower, maxLower, "maxLower");
            assertEq(bUpper, minUpper, "minUpper");
        }
        // Swap subscription iff the pool has active strategies.
        assertEq(rc.isSubscribed(ORIGIN, pool, SWAP_TOPIC, REACTIVE_IGNORE), ids.length > 0, "swap subscription");
    }

    /// @dev Invariant 8: parameters on Reactive equal those of the last accepted vault event.
    function invariant_paramsOnlyFromVaultEvents() public view {
        for (uint256 i; i < 12; ++i) {
            bytes32 id = handler.idOf(i);
            if (!handler.known(id)) continue;
            HedgeReactive.Strategy memory st = rc.getStrategy(id);
            if (st.status == HedgeReactive.Status.None) continue;
            HedgeParams memory p = handler.expectedParams(id);
            assertEq(st.hedgeBps, p.hedgeBps);
            assertEq(st.bandSz, p.bandSz);
            assertEq(st.cooldown, p.cooldown);
            assertEq(st.maxSlipBps, p.maxSlipBps);
            assertEq(st.maxLevX100, p.maxLevX100);
            assertEq(st.closeOnPause, p.closeOnPause);
        }
    }

    /// @dev Cron subscription iff any strategy is active.
    function invariant_cronSubscriptionTracksActiveSet() public view {
        assertEq(
            rc.isSubscribed(block.chainid, CRON_SOURCE, CRON10000, REACTIVE_IGNORE), rc.activeStrategies().length > 0
        );
    }
}
