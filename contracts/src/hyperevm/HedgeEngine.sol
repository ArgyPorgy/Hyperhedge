// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import { HedgerParams, IHedgeEngine } from "../interfaces/IHedgeEngine.sol";
import { CodeStore } from "../lib/CodeStore.sol";
import { DeltaMath } from "../lib/DeltaMath.sol";
import {
    Bind, HedgeKind, HedgeTarget, NoopReason, RejectReason, StrategyIdLib
} from "../lib/HedgeTypes.sol";
import { PxSz } from "../lib/PxSz.sol";
import { HyperHedger } from "./HyperHedger.sol";

/// @title HedgeEngine
/// @notice Deploys one HyperHedger account per strategy (CREATE2, salt = strategy id) and runs its hedging logic:
///         strategy binding, strictly increasing sequence numbers, execution modes, the inflight ledger, sizing at the
///         venue price with divergence guards and leverage clamps, and at most one IOC order per sequence number.
///         Ownerless: no role can change an existing Hedger or move its funds.
/// @dev Security properties (per Hedger account):
///      - Callbacks reach the engine only through the account, which authenticated the proxy and the reactive
///        contract; the engine accepts them only from accounts it deployed.
///      - `lastSeq` strictly increases; `seq <= lastSeq` is a no-op. Business checks never revert: they emit and return.
///      - In ReduceOnly and Closed every order is reduce-only and |position| never grows.
///      - The owner can close, change mode and move margin without Reactive Network.
abstract contract HedgeEngine is IHedgeEngine, ReentrancyGuard {
    enum Mode {
        Active,
        ReduceOnly,
        Closed
    }

    struct Config {
        bytes32 strategyId;
        address owner;
        uint64 index;
        uint16 capLevX100;
        uint16 capSlipBps;
        uint16 divergenceBps;
        uint16 maxOrdersPerHour;
        uint16 inflightTtl;
        uint256 originChainId;
        address vault;
        uint256 tokenId;
    }

    /// @notice Orders sent but not yet visible in the position precompile, relative to `sziAtSend`.
    struct Inflight {
        uint64 nonce;
        int64 pendingSz;
        int64 sziAtSend;
        uint48 sentAt;
    }

    struct State {
        uint64 lastSeq;
        Mode reactiveMode;
        Mode ownerMode;
        uint32 rateHour;
        uint16 rateCount;
        uint48 lastHeartbeatAt;
        uint64 ownerNonce;
        Inflight inflight;
        uint256 netDeposited;
    }

    struct Market {
        uint256 px6;
        uint256 px8;
        int64 szi;
        int64 accountValue;
        uint64 ntlPos;
        uint64 spotUsdcWei;
    }

    struct Eval {
        int256 target;
        int256 expected;
        uint16 lev;
        bool marginLow;
    }

    struct Order {
        address account;
        bytes32 id;
        uint64 seq;
        uint64 nonce;
        int256 delta;
        int256 expected;
        uint16 slipBps;
        bool closing;
        bool ownerOrder;
    }

    struct Placement {
        bool isBuy;
        bool reduceOnly;
        uint64 sz;
        uint64 px;
        int256 signedSz;
    }

    uint16 public constant MIN_LEV_X100 = 100;
    uint16 public constant MAX_LEV_X100 = 500;
    uint16 public constant MIN_SLIP_BPS = 5;
    uint16 public constant MAX_SLIP_BPS = 300;
    uint16 public constant MIN_DIVERGENCE_BPS = 10;
    uint16 public constant MAX_DIVERGENCE_BPS = 500;
    uint16 public constant MAX_ORDERS_PER_HOUR = 120;
    uint16 public constant MIN_INFLIGHT_TTL = 5;
    uint16 public constant MAX_INFLIGHT_TTL = 120;
    uint64 internal constant OWNER_NONCE_FLAG = uint64(1) << 63;

    address public immutable override callbackProxy;
    address public immutable override reactive;
    uint32 public immutable asset;
    uint8 public immutable szDecimals;
    bytes32 public immutable INIT_CODE_HASH;
    /// @notice Data contract holding HyperHedger's creation code (kept out of this contract's runtime, EIP-170).
    address public immutable hedgerCode;

    uint64 public hedgerCount;
    mapping(bytes32 strategyId => address hedger) public hedgerOf;
    mapping(address hedger => Config) internal _config;
    mapping(address hedger => State) internal _state;
    address private _pendingOwner;
    bytes32 private _pendingId;

    event HedgeOrderSent(
        bytes32 indexed id,
        uint64 indexed seq,
        uint128 cloid,
        bool isBuy,
        uint64 sz,
        uint64 limitPx,
        int64 expectedSzi
    );
    event HedgeRejected(bytes32 indexed id, uint64 indexed seq, uint8 reason);
    event HedgeNoop(bytes32 indexed id, uint64 indexed seq, uint8 reason);
    event HedgeClamped(bytes32 indexed id, uint64 indexed seq, int64 target, int64 cap);
    event Evaluated(
        bytes32 indexed id,
        uint64 indexed seq,
        uint8 kind,
        int64 reactiveTarget,
        int64 oracleTarget,
        int64 expectedSz
    );
    /// @param szi          position in 10^-szDecimals units (negative = short)
    /// @param accountValue perp equity, USD 6 dp
    /// @param ntlPos       position notional, USD 6 dp
    /// @param oraclePx     oracle price, USD 6 dp
    event Snapshot(bytes32 indexed id, int64 szi, int64 accountValue, uint64 ntlPos, uint64 oraclePx);
    event MarginLow(bytes32 indexed id, int64 accountValue, uint64 ntlPos);
    event ModeChanged(bytes32 indexed id, uint8 reactiveMode, uint8 ownerMode);
    event OwnerClose(bytes32 indexed id, uint64 nonce);

    error NotOwner();
    error NotHedger();
    error BadParams();
    error AlreadyCreated();
    error NotDeploying();
    error DeployFailed();
    error ZeroAddress();

    constructor(address callbackProxy_, address reactive_, uint32 asset_, uint8 szDecimals_) {
        if (callbackProxy_ == address(0) || reactive_ == address(0)) revert ZeroAddress();
        callbackProxy = callbackProxy_;
        reactive = reactive_;
        asset = asset_;
        szDecimals = szDecimals_;
        bytes memory init = type(HyperHedger).creationCode;
        INIT_CODE_HASH = keccak256(init);
        hedgerCode = CodeStore.write(init);
    }

    // ------------------------------------------------------------------------------------------------
    // Creation
    // ------------------------------------------------------------------------------------------------

    /// @inheritdoc IHedgeEngine
    function pendingAccount() external view returns (address owner, bytes32 strategyId) {
        if (_pendingId == bytes32(0)) revert NotDeploying();
        return (_pendingOwner, _pendingId);
    }

    /// @inheritdoc IHedgeEngine
    function predict(bytes32 strategyId) public view returns (address) {
        return address(
            uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), strategyId, INIT_CODE_HASH))))
        );
    }

    /// @dev Only the owner can create their Hedger: the CREATE2 address depends on the strategy id alone, so a front-run
    ///      with hostile caps would otherwise squat it. `msg.value` funds the account's callback fees.
    function _create(Bind calldata b, HedgerParams calldata p, uint64 initialDeposit)
        internal
        returns (address hedger, bytes32 id)
    {
        if (b.owner != msg.sender) revert NotOwner();
        _validate(p);
        id = StrategyIdLib.compute(b);
        if (hedgerOf[id] != address(0)) revert AlreadyCreated();

        _pendingOwner = b.owner;
        _pendingId = id;
        bytes memory init = CodeStore.read(hedgerCode);
        assembly ("memory-safe") {
            hedger := create2(callvalue(), add(init, 0x20), mload(init), id)
        }
        if (hedger == address(0)) revert DeployFailed();
        delete _pendingOwner;
        delete _pendingId;

        hedgerOf[id] = hedger;
        uint64 index = ++hedgerCount;
        Config storage c = _config[hedger];
        c.strategyId = id;
        c.owner = b.owner;
        c.index = index;
        c.capLevX100 = p.maxLevX100;
        c.capSlipBps = p.maxSlipBps;
        c.divergenceBps = p.divergenceBps;
        c.maxOrdersPerHour = p.maxOrdersPerHour;
        c.inflightTtl = p.inflightTtl;
        c.originChainId = b.originChainId;
        c.vault = b.vault;
        c.tokenId = b.tokenId;
        _state[hedger].netDeposited = initialDeposit;
        emit HedgerCreated(id, hedger, b.owner, index, b, p, initialDeposit);
    }

    function _validate(HedgerParams calldata p) internal pure {
        if (
            p.maxLevX100 < MIN_LEV_X100 || p.maxLevX100 > MAX_LEV_X100 || p.maxSlipBps < MIN_SLIP_BPS
                || p.maxSlipBps > MAX_SLIP_BPS || p.divergenceBps < MIN_DIVERGENCE_BPS
                || p.divergenceBps > MAX_DIVERGENCE_BPS || p.maxOrdersPerHour == 0
                || p.maxOrdersPerHour > MAX_ORDERS_PER_HOUR || p.inflightTtl < MIN_INFLIGHT_TTL
                || p.inflightTtl > MAX_INFLIGHT_TTL
        ) revert BadParams();
    }

    // ------------------------------------------------------------------------------------------------
    // Reactive callbacks, forwarded by the authenticated HyperHedger account
    // ------------------------------------------------------------------------------------------------

    /// @inheritdoc IHedgeEngine
    function onHedge(bytes32 id, uint64 seq, HedgeTarget calldata t, bool isHeartbeat) external {
        (Config storage c, State storage s) = _caller();
        if (!_accept(c, s, id, seq)) return;
        if (isHeartbeat) {
            s.lastHeartbeatAt = uint48(block.timestamp);
            _syncMargin(msg.sender);
        } else if (t.kind == HedgeKind.REGISTER || t.kind == HedgeKind.RESUME) {
            _setReactiveMode(c, s, Mode.Active);
            _syncMargin(msg.sender);
        }
        _rebalance(msg.sender, c, s, seq, t, isHeartbeat || t.kind == HedgeKind.LIQUIDITY);
    }

    /// @inheritdoc IHedgeEngine
    function onPause(bytes32 id, uint64 seq, bool closeOnPause) external {
        (Config storage c, State storage s) = _caller();
        if (!_accept(c, s, id, seq)) return;
        if (closeOnPause) {
            _setReactiveMode(c, s, Mode.Closed);
            _closePosition(msg.sender, c, s, seq, seq, false);
        } else {
            _setReactiveMode(c, s, Mode.ReduceOnly);
        }
    }

    /// @inheritdoc IHedgeEngine
    function onClose(bytes32 id, uint64 seq) external {
        (Config storage c, State storage s) = _caller();
        if (!_accept(c, s, id, seq)) return;
        _setReactiveMode(c, s, Mode.Closed);
        _closePosition(msg.sender, c, s, seq, seq, false);
    }

    // ------------------------------------------------------------------------------------------------
    // Owner controls: no Reactive dependency
    // ------------------------------------------------------------------------------------------------

    /// @notice Reduce-only IOC to flat at oracle +/- the slippage cap, then locks the Hedger in Closed mode.
    function ownerClose(address hedger) external nonReentrant {
        (Config storage c, State storage s) = _owned(hedger);
        _setOwnerMode(c, s, Mode.Closed);
        uint64 nonce = ++s.ownerNonce | OWNER_NONCE_FLAG;
        emit OwnerClose(c.strategyId, nonce);
        _closePosition(hedger, c, s, 0, nonce, true);
    }

    /// @notice Sets the owner's mode floor; the effective mode is the stricter of the owner's and Reactive's.
    function setMode(address hedger, Mode m) external {
        (Config storage c, State storage s) = _owned(hedger);
        _setOwnerMode(c, s, m);
    }

    // ------------------------------------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------------------------------------

    function configOf(address hedger) external view returns (Config memory) {
        return _config[hedger];
    }

    function stateOf(address hedger) external view returns (State memory) {
        return _state[hedger];
    }

    function effectiveMode(address hedger) public view returns (Mode) {
        return _effective(_state[hedger]);
    }

    // ------------------------------------------------------------------------------------------------
    // Core logic
    // ------------------------------------------------------------------------------------------------

    function _caller() internal view returns (Config storage c, State storage s) {
        c = _config[msg.sender];
        if (c.strategyId == bytes32(0)) revert NotHedger();
        s = _state[msg.sender];
    }

    function _owned(address hedger) internal view returns (Config storage c, State storage s) {
        c = _config[hedger];
        if (c.owner != msg.sender || c.strategyId == bytes32(0)) revert NotOwner();
        s = _state[hedger];
    }

    function _accept(Config storage c, State storage s, bytes32 id, uint64 seq) internal returns (bool) {
        if (id != c.strategyId) {
            emit HedgeRejected(id, seq, RejectReason.BINDING);
            return false;
        }
        if (seq <= s.lastSeq) {
            emit HedgeRejected(id, seq, RejectReason.STALE_SEQ);
            return false;
        }
        s.lastSeq = seq;
        return true;
    }

    /// @param tolerant trade only when the drift is at least one band (heartbeat, liquidity events).
    function _rebalance(
        address account,
        Config storage c,
        State storage s,
        uint64 seq,
        HedgeTarget calldata t,
        bool tolerant
    ) internal {
        Mode mode = _effective(s);
        if (mode == Mode.Closed) {
            _closePosition(account, c, s, seq, seq, false);
            return;
        }
        (bool ok, Market memory m) = _readMarket(account, t.refSqrtPX96);
        if (!ok) {
            emit HedgeRejected(c.strategyId, seq, RejectReason.PRECOMPILE);
            return;
        }
        emit Snapshot(c.strategyId, m.szi, m.accountValue, m.ntlPos, uint64(m.px6));
        (bool okEval, Eval memory e) = _evaluate(c, s, seq, t, m, mode);
        if (!okEval) return;

        int256 delta = -e.target - e.expected;
        if (tolerant && !e.marginLow && _abs(delta) < t.bandSz) {
            emit HedgeNoop(c.strategyId, seq, NoopReason.WITHIN_BAND);
            return;
        }
        Order memory o;
        o.account = account;
        o.id = c.strategyId;
        o.seq = seq;
        o.nonce = seq;
        o.delta = delta;
        o.expected = e.expected;
        o.slipBps = t.maxSlipBps < c.capSlipBps ? t.maxSlipBps : c.capSlipBps;
        o.closing = e.target == 0;
        _trade(o, c, s, m, mode);
    }

    /// @dev Target at the venue price, clamped to equity x leverage (80% of it under margin pressure) and, in
    ///      ReduceOnly, to the current short.
    function _evaluate(
        Config storage c,
        State storage s,
        uint64 seq,
        HedgeTarget calldata t,
        Market memory m,
        Mode mode
    ) internal returns (bool, Eval memory e) {
        (bool ok, int256 target, uint8 reason) = _oracleTarget(c, t, m);
        if (!ok) {
            emit HedgeRejected(c.strategyId, seq, reason);
            return (false, e);
        }
        e.expected = _expectedSz8(s, m.szi, c.inflightTtl);
        emit Evaluated(c.strategyId, seq, t.kind, t.target, int64(target), int64(e.expected));
        e.lev = t.maxLevX100 < c.capLevX100 ? t.maxLevX100 : c.capLevX100;
        e.marginLow = _isMarginLow(m, e.lev);
        if (e.marginLow) emit MarginLow(c.strategyId, m.accountValue, m.ntlPos);
        target = _clamp(c.strategyId, seq, target, m, e.lev, e.marginLow);
        if (mode == Mode.ReduceOnly) {
            int256 curShort = e.expected < 0 ? -e.expected : int256(0);
            if (target > curShort) target = curShort;
        }
        e.target = target;
        return (true, e);
    }

    /// @dev With a fresh pool reference, rejects on pool/oracle divergence and on a target more than two bands away
    ///      from the reactive contract's.
    function _oracleTarget(Config storage c, HedgeTarget calldata t, Market memory m)
        internal
        view
        returns (bool, int256, uint8)
    {
        if (t.refSqrtPX96 != 0 && _diffBps(DeltaMath.priceUsd6(t.refSqrtPX96), m.px6) > c.divergenceBps) {
            return (false, 0, RejectReason.PRICE_DIVERGENCE);
        }
        int64 target =
            DeltaMath.targetSz(t.liquidity, t.sqrtPaX96, t.sqrtPbX96, DeltaMath.sqrtPriceFromUsd6(m.px6), t.hedgeBps);
        if (t.refSqrtPX96 != 0 && _abs(int256(target) - int256(t.target)) > 2 * uint256(t.bandSz)) {
            return (false, 0, RejectReason.TARGET_DIVERGENCE);
        }
        return (true, int256(target), 0);
    }

    function _clamp(bytes32 id, uint64 seq, int256 target, Market memory m, uint16 lev, bool marginLow)
        internal
        returns (int256)
    {
        uint256 maxNtl6 = _equity6(m) * lev / 100;
        if (marginLow) maxNtl6 = maxNtl6 * 8 / 10;
        uint256 cap = maxNtl6 * DeltaMath.SZ_ONE / m.px6;
        if (uint256(target) <= cap) return target;
        if (cap > uint256(uint64(type(int64).max))) cap = uint256(uint64(type(int64).max));
        emit HedgeClamped(id, seq, int64(target), int64(uint64(cap)));
        return int256(cap);
    }

    function _closePosition(address account, Config storage c, State storage s, uint64 seq, uint64 nonce, bool ownerOrder)
        internal
    {
        (bool ok, Market memory m) = _readMarket(account, 0);
        if (!ok) {
            emit HedgeRejected(c.strategyId, seq, RejectReason.PRECOMPILE);
            return;
        }
        emit Snapshot(c.strategyId, m.szi, m.accountValue, m.ntlPos, uint64(m.px6));
        int256 expected = _expectedSz8(s, m.szi, c.inflightTtl);
        if (expected == 0) {
            emit HedgeNoop(c.strategyId, seq, NoopReason.FLAT);
            return;
        }
        Order memory o;
        o.account = account;
        o.id = c.strategyId;
        o.seq = seq;
        o.nonce = nonce;
        o.delta = -expected;
        o.expected = expected;
        o.slipBps = c.capSlipBps;
        o.closing = true;
        o.ownerOrder = ownerOrder;
        _trade(o, c, s, m, Mode.Closed);
    }

    function _trade(Order memory o, Config storage c, State storage s, Market memory m, Mode mode)
        internal
        returns (bool)
    {
        (bool ok, Placement memory pl) = _plan(o, c, s, m, mode);
        if (!ok) return false;
        return _place(o, c, s, m.szi, pl);
    }

    /// @dev Rounds to lot and tick, enforces the mode, the minimum notional and the rate limit.
    function _plan(Order memory o, Config storage c, State storage s, Market memory m, Mode mode)
        internal
        returns (bool, Placement memory pl)
    {
        pl.isBuy = o.delta > 0;
        uint256 sz = PxSz.roundSzDown(_abs(o.delta), szDecimals);
        if (sz == 0) {
            emit HedgeNoop(o.id, o.seq, NoopReason.ZERO_DELTA);
            return (false, pl);
        }
        pl.sz = uint64(sz);
        pl.signedSz = pl.isBuy ? int256(sz) : -int256(sz);
        int256 newPos = o.expected + pl.signedSz;
        pl.reduceOnly = (o.expected < 0 && pl.isBuy && newPos <= 0) || (o.expected > 0 && !pl.isBuy && newPos >= 0);
        if (!pl.reduceOnly && mode != Mode.Active) {
            emit HedgeRejected(o.id, o.seq, RejectReason.MODE);
            return (false, pl);
        }
        pl.px = uint64(PxSz.limitPx(m.px8, o.slipBps, pl.isBuy, szDecimals));
        bool closing = o.closing && pl.reduceOnly;
        if (PxSz.notionalUsd6(sz, pl.px) < DeltaMath.MIN_ORDER_USD6 && !closing) {
            emit HedgeRejected(o.id, o.seq, RejectReason.BELOW_MIN_NOTIONAL);
            return (false, pl);
        }
        // Closing orders only shrink risk and are never rate limited.
        if (!o.ownerOrder && !closing && !_consumeRate(c, s)) {
            emit HedgeRejected(o.id, o.seq, RejectReason.RATE_LIMIT);
            return (false, pl);
        }
        return (true, pl);
    }

    function _place(Order memory o, Config storage c, State storage s, int64 sziNow, Placement memory pl)
        internal
        returns (bool)
    {
        uint128 cloid = (uint128(c.index) << 64) | uint128(o.nonce);
        if (!_sendOrder(o.account, pl.isBuy, pl.px, pl.sz, pl.reduceOnly, cloid)) {
            emit HedgeRejected(o.id, o.seq, RejectReason.CORE_WRITER);
            return false;
        }
        _recordInflight(s, o.nonce, sziNow, pl.signedSz, c.inflightTtl);
        emit HedgeOrderSent(o.id, o.seq, cloid, pl.isBuy, pl.sz, pl.px, int64(o.expected));
        return true;
    }

    // ------------------------------------------------------------------------------------------------
    // Inflight ledger
    // ------------------------------------------------------------------------------------------------

    /// @notice Position the next order should start from: the precompile value plus orders still pending.
    /// @dev CoreWriter orders execute a few seconds after the EVM block and precompiles show start-of-block state. An
    ///      order is treated as pending while the precompile position is unchanged since it was sent and the TTL has
    ///      not elapsed; any position change means it executed (fully or partially) or something else moved it.
    function _expectedSz8(State storage s, int64 szi, uint16 ttl) internal view returns (int256) {
        int256 base = PxSz.sziToSz8(szi, szDecimals);
        Inflight memory f = s.inflight;
        return _isPending(f, szi, ttl) ? base + f.pendingSz : base;
    }

    function _recordInflight(State storage s, uint64 nonce, int64 sziNow, int256 signedSz, uint16 ttl) internal {
        Inflight memory f = s.inflight;
        int256 pending = _isPending(f, sziNow, ttl) ? int256(f.pendingSz) : int256(0);
        s.inflight = Inflight({
            nonce: nonce,
            pendingSz: int64(pending + signedSz),
            sziAtSend: sziNow,
            sentAt: uint48(block.timestamp)
        });
    }

    function _isPending(Inflight memory f, int64 szi, uint16 ttl) internal view returns (bool) {
        return f.sentAt != 0 && block.timestamp <= uint256(f.sentAt) + ttl && szi == f.sziAtSend;
    }

    // ------------------------------------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------------------------------------

    function _consumeRate(Config storage c, State storage s) internal returns (bool) {
        uint32 hour = uint32(block.timestamp / 3600);
        if (hour != s.rateHour) {
            s.rateHour = hour;
            s.rateCount = 0;
        }
        if (s.rateCount >= c.maxOrdersPerHour) return false;
        ++s.rateCount;
        return true;
    }

    function _equity6(Market memory m) internal pure returns (uint256) {
        uint256 av = m.accountValue > 0 ? uint256(uint64(m.accountValue)) : 0;
        uint256 spot6 = uint256(m.spotUsdcWei) / 100;
        return av > spot6 ? av : spot6;
    }

    /// @dev ntlPos / accountValue above 80% of the leverage cap.
    function _isMarginLow(Market memory m, uint16 lev) internal pure returns (bool) {
        if (m.ntlPos == 0) return false;
        if (m.accountValue <= 0) return true;
        return uint256(m.ntlPos) * 1000 > uint256(uint64(m.accountValue)) * lev * 8;
    }

    function _effective(State storage s) internal view returns (Mode) {
        Mode r = s.reactiveMode;
        Mode o = s.ownerMode;
        return r > o ? r : o;
    }

    function _setReactiveMode(Config storage c, State storage s, Mode m) internal {
        if (s.reactiveMode == m) return;
        s.reactiveMode = m;
        emit ModeChanged(c.strategyId, uint8(m), uint8(s.ownerMode));
    }

    function _setOwnerMode(Config storage c, State storage s, Mode m) internal {
        s.ownerMode = m;
        emit ModeChanged(c.strategyId, uint8(s.reactiveMode), uint8(m));
    }

    function _diffBps(uint256 a, uint256 b) internal pure returns (uint256) {
        if (b == 0) return type(uint256).max;
        uint256 d = a > b ? a - b : b - a;
        return d * 10_000 / b;
    }

    function _abs(int256 v) internal pure returns (uint256) {
        return v >= 0 ? uint256(v) : uint256(-v);
    }

    // ------------------------------------------------------------------------------------------------
    // Venue hooks
    // ------------------------------------------------------------------------------------------------

    /// @param refSqrtPX96 pool price behind the request, zero if none.
    function _readMarket(address account, uint160 refSqrtPX96) internal virtual returns (bool ok, Market memory m);

    function _sendOrder(address account, bool isBuy, uint64 px8, uint64 sz8, bool reduceOnly, uint128 cloid)
        internal
        virtual
        returns (bool);

    /// @dev Moves idle spot collateral to the perp account. No-op where not applicable.
    function _syncMargin(address account) internal virtual;
}
