// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import { AbstractCallback } from "@reactive/src/base/AbstractCallback.sol";
import { IPayable } from "@reactive/src/interfaces/IPayable.sol";

import { IHedgerCallbacks } from "../interfaces/IHedgerCallbacks.sol";
import { HedgerConfig, IHedgerDeployer } from "../interfaces/IHedgerDeployer.sol";
import { DeltaMath } from "../lib/DeltaMath.sol";
import { HedgeKind, HedgeTarget, NoopReason, RejectReason } from "../lib/HedgeTypes.sol";
import { PxSz } from "../lib/PxSz.sol";

/// @title HedgerBase
/// @notice Callback receiver for one strategy. Authenticates the reactive contract, enforces the strategy binding and
///         sequence numbers, recomputes the target at the venue's price, clamps it, and sends at most one IOC order per
///         sequence number. Venue access (reads and order placement) is left to the implementation.
/// @dev Security properties:
///      - Every callback entry point carries `onlyServiceProvider` and `onlyCallbackSender(rvm)`; those are the only
///        reverts on callback paths. Every business check emits an event and returns, because a reverted callback
///        is billed in full and leaves no trace on-chain beyond `CallbackFailure`.
///      - `lastSeq` strictly increases; a callback with `seq <= lastSeq` is a no-op.
///      - In ReduceOnly and Closed modes every order is reduce-only and |position| never grows.
///      - Funds leave only to `owner` (enforced in the implementation); there is no admin.
abstract contract HedgerBase is AbstractCallback, ReentrancyGuard, IHedgerCallbacks {
    enum Mode {
        Active,
        ReduceOnly,
        Closed
    }

    /// @notice Orders sent but not yet visible in the position precompile, relative to `sziAtSend`.
    struct Inflight {
        uint64 nonce;
        int64 pendingSz;
        int64 sziAtSend;
        uint48 sentAt;
    }

    struct Market {
        uint256 px6;
        uint256 px8;
        int64 szi;
        int64 accountValue;
        uint64 ntlPos;
        uint64 spotUsdcWei;
    }

    struct Order {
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

    uint64 internal constant OWNER_NONCE_FLAG = uint64(1) << 63;

    bytes32 public immutable strategyId;
    uint64 public immutable strategyIndex;
    address public immutable owner;
    uint256 public immutable originChainId;
    address public immutable vault;
    uint256 public immutable tokenId;
    uint32 public immutable asset;
    uint8 public immutable szDecimals;
    uint16 public immutable capLevX100;
    uint16 public immutable capSlipBps;
    uint16 public immutable divergenceBps;
    uint16 public immutable maxOrdersPerHour;
    /// @notice Seconds a sent order is assumed pending while the position precompile has not moved.
    uint16 public immutable inflightTtl;

    uint64 public lastSeq;
    Mode public reactiveMode;
    Mode public ownerMode;
    uint32 public rateHour;
    uint16 public rateCount;
    uint48 public lastHeartbeatAt;
    uint64 public ownerNonce;
    Inflight public inflight;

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
    event Snapshot(int64 szi, int64 accountValue, uint64 ntlPos, uint64 oraclePx);
    event MarginLow(int64 accountValue, uint64 ntlPos);
    event ModeChanged(uint8 reactiveMode, uint8 ownerMode);
    event OwnerClose(uint64 nonce);

    error NotOwner();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(IHedgerDeployer d) AbstractCallback(IPayable(payable(d.callbackProxy())), d.reactive()) {
        HedgerConfig memory cfg = d.deployConfig();
        strategyId = cfg.strategyId;
        strategyIndex = cfg.index;
        owner = cfg.owner;
        originChainId = cfg.originChainId;
        vault = cfg.vault;
        tokenId = cfg.tokenId;
        asset = cfg.asset;
        szDecimals = cfg.szDecimals;
        capLevX100 = cfg.capLevX100;
        capSlipBps = cfg.capSlipBps;
        divergenceBps = cfg.divergenceBps;
        maxOrdersPerHour = cfg.maxOrdersPerHour;
        inflightTtl = cfg.inflightTtl;
    }

    // ------------------------------------------------------------------------------------------------
    // Reactive callbacks
    // ------------------------------------------------------------------------------------------------

    /// @inheritdoc IHedgerCallbacks
    function applyHedge(address rvm, bytes32 id, uint64 seq, HedgeTarget calldata t)
        external
        onlyServiceProvider
        onlyCallbackSender(rvm)
    {
        if (!_accept(id, seq)) return;
        if (t.kind == HedgeKind.REGISTER || t.kind == HedgeKind.RESUME) {
            _setReactiveMode(Mode.Active);
            _syncMargin();
        }
        _rebalance(seq, t, t.kind == HedgeKind.LIQUIDITY);
    }

    /// @inheritdoc IHedgerCallbacks
    function heartbeat(address rvm, bytes32 id, uint64 seq, HedgeTarget calldata t)
        external
        onlyServiceProvider
        onlyCallbackSender(rvm)
    {
        if (!_accept(id, seq)) return;
        lastHeartbeatAt = uint48(block.timestamp);
        _syncMargin();
        _rebalance(seq, t, true);
    }

    /// @inheritdoc IHedgerCallbacks
    function pauseHedge(address rvm, bytes32 id, uint64 seq, bool closeOnPause)
        external
        onlyServiceProvider
        onlyCallbackSender(rvm)
    {
        if (!_accept(id, seq)) return;
        if (closeOnPause) {
            _setReactiveMode(Mode.Closed);
            _closePosition(seq, seq, false);
        } else {
            _setReactiveMode(Mode.ReduceOnly);
        }
    }

    /// @inheritdoc IHedgerCallbacks
    function close(address rvm, bytes32 id, uint64 seq) external onlyServiceProvider onlyCallbackSender(rvm) {
        if (!_accept(id, seq)) return;
        _setReactiveMode(Mode.Closed);
        _closePosition(seq, seq, false);
    }

    // ------------------------------------------------------------------------------------------------
    // Owner controls: no Reactive dependency
    // ------------------------------------------------------------------------------------------------

    /// @notice Reduce-only IOC to flat at oracle +/- capSlipBps, then locks the Hedger in Closed mode.
    function ownerClose() external onlyOwner nonReentrant {
        _setOwnerMode(Mode.Closed);
        uint64 nonce = ++ownerNonce | OWNER_NONCE_FLAG;
        emit OwnerClose(nonce);
        _closePosition(0, nonce, true);
    }

    /// @notice Sets the owner's mode floor. The effective mode is the stricter of the owner's and Reactive's.
    function setMode(Mode m) external onlyOwner {
        _setOwnerMode(m);
    }

    /// @notice Settles debt to the callback proxy from this contract's balance. Permissionless.
    function coverDebt() external {
        _coverDebt();
    }

    function effectiveMode() public view returns (Mode) {
        return reactiveMode > ownerMode ? reactiveMode : ownerMode;
    }

    // ------------------------------------------------------------------------------------------------
    // Core logic
    // ------------------------------------------------------------------------------------------------

    function _accept(bytes32 id, uint64 seq) internal returns (bool) {
        if (id != strategyId) {
            emit HedgeRejected(id, seq, RejectReason.BINDING);
            return false;
        }
        if (seq <= lastSeq) {
            emit HedgeRejected(id, seq, RejectReason.STALE_SEQ);
            return false;
        }
        lastSeq = seq;
        return true;
    }

    /// @param tolerant trade only when the drift is at least one band (heartbeat, liquidity events).
    function _rebalance(uint64 seq, HedgeTarget calldata t, bool tolerant) internal {
        Mode mode = effectiveMode();
        if (mode == Mode.Closed) {
            _closePosition(seq, seq, false);
            return;
        }
        (bool ok, Market memory m) = _readMarket(t.refSqrtPX96);
        if (!ok) {
            emit HedgeRejected(strategyId, seq, RejectReason.PRECOMPILE);
            return;
        }
        emit Snapshot(m.szi, m.accountValue, m.ntlPos, uint64(m.px6));

        (bool okTarget, int256 target, uint8 reason) = _oracleTarget(t, m);
        if (!okTarget) {
            emit HedgeRejected(strategyId, seq, reason);
            return;
        }
        int256 expected = _expectedSz8(m.szi);
        emit Evaluated(strategyId, seq, t.kind, t.target, int64(target), int64(expected));

        uint16 lev = t.maxLevX100 < capLevX100 ? t.maxLevX100 : capLevX100;
        bool marginLow = _isMarginLow(m, lev);
        if (marginLow) emit MarginLow(m.accountValue, m.ntlPos);
        target = _clamp(seq, target, m, lev, marginLow);
        if (mode == Mode.ReduceOnly) {
            int256 curShort = expected < 0 ? -expected : int256(0);
            if (target > curShort) target = curShort;
        }

        int256 delta = -target - expected;
        if (tolerant && !marginLow && _abs(delta) < t.bandSz) {
            emit HedgeNoop(strategyId, seq, NoopReason.WITHIN_BAND);
            return;
        }
        Order memory o;
        o.seq = seq;
        o.nonce = seq;
        o.delta = delta;
        o.expected = expected;
        o.slipBps = t.maxSlipBps < capSlipBps ? t.maxSlipBps : capSlipBps;
        o.closing = target == 0;
        _trade(o, m, mode);
    }

    /// @dev Target at the venue price. With a fresh pool reference, rejects on pool/oracle divergence and on a
    ///      target more than two bands away from the reactive contract's.
    function _oracleTarget(HedgeTarget calldata t, Market memory m) internal view returns (bool, int256, uint8) {
        if (t.refSqrtPX96 != 0 && _diffBps(DeltaMath.priceUsd6(t.refSqrtPX96), m.px6) > divergenceBps) {
            return (false, 0, RejectReason.PRICE_DIVERGENCE);
        }
        int64 target =
            DeltaMath.targetSz(t.liquidity, t.sqrtPaX96, t.sqrtPbX96, DeltaMath.sqrtPriceFromUsd6(m.px6), t.hedgeBps);
        if (t.refSqrtPX96 != 0 && _abs(int256(target) - int256(t.target)) > 2 * uint256(t.bandSz)) {
            return (false, 0, RejectReason.TARGET_DIVERGENCE);
        }
        return (true, int256(target), 0);
    }

    /// @dev Caps the target at equity x leverage (80% of it under margin pressure).
    function _clamp(uint64 seq, int256 target, Market memory m, uint16 lev, bool marginLow)
        internal
        returns (int256)
    {
        uint256 maxNtl6 = _equity6(m) * lev / 100;
        if (marginLow) maxNtl6 = maxNtl6 * 8 / 10;
        uint256 cap = maxNtl6 * DeltaMath.SZ_ONE / m.px6;
        if (uint256(target) <= cap) return target;
        if (cap > uint256(uint64(type(int64).max))) cap = uint256(uint64(type(int64).max));
        emit HedgeClamped(strategyId, seq, int64(target), int64(uint64(cap)));
        return int256(cap);
    }

    function _closePosition(uint64 seq, uint64 nonce, bool ownerOrder) internal {
        (bool ok, Market memory m) = _readMarket(0);
        if (!ok) {
            emit HedgeRejected(strategyId, seq, RejectReason.PRECOMPILE);
            return;
        }
        emit Snapshot(m.szi, m.accountValue, m.ntlPos, uint64(m.px6));
        int256 expected = _expectedSz8(m.szi);
        if (expected == 0) {
            emit HedgeNoop(strategyId, seq, NoopReason.FLAT);
            return;
        }
        Order memory o;
        o.seq = seq;
        o.nonce = nonce;
        o.delta = -expected;
        o.expected = expected;
        o.slipBps = capSlipBps;
        o.closing = true;
        o.ownerOrder = ownerOrder;
        _trade(o, m, Mode.Closed);
    }

    function _trade(Order memory o, Market memory m, Mode mode) internal returns (bool) {
        (bool ok, Placement memory pl) = _plan(o, m, mode);
        if (!ok) return false;
        return _place(o, m.szi, pl);
    }

    /// @dev Rounds the order to the lot and tick, enforces the mode, the minimum notional and the rate limit.
    function _plan(Order memory o, Market memory m, Mode mode) internal returns (bool, Placement memory pl) {
        pl.isBuy = o.delta > 0;
        uint256 sz = PxSz.roundSzDown(_abs(o.delta), szDecimals);
        if (sz == 0) {
            emit HedgeNoop(strategyId, o.seq, NoopReason.ZERO_DELTA);
            return (false, pl);
        }
        pl.sz = uint64(sz);
        pl.signedSz = pl.isBuy ? int256(sz) : -int256(sz);
        int256 newPos = o.expected + pl.signedSz;
        pl.reduceOnly = (o.expected < 0 && pl.isBuy && newPos <= 0) || (o.expected > 0 && !pl.isBuy && newPos >= 0);
        if (!pl.reduceOnly && mode != Mode.Active) {
            emit HedgeRejected(strategyId, o.seq, RejectReason.MODE);
            return (false, pl);
        }
        pl.px = uint64(PxSz.limitPx(m.px8, o.slipBps, pl.isBuy, szDecimals));
        bool closing = o.closing && pl.reduceOnly;
        if (PxSz.notionalUsd6(sz, pl.px) < DeltaMath.MIN_ORDER_USD6 && !closing) {
            emit HedgeRejected(strategyId, o.seq, RejectReason.BELOW_MIN_NOTIONAL);
            return (false, pl);
        }
        // Closing orders only shrink risk and are never rate limited.
        if (!o.ownerOrder && !closing && !_consumeRate()) {
            emit HedgeRejected(strategyId, o.seq, RejectReason.RATE_LIMIT);
            return (false, pl);
        }
        return (true, pl);
    }

    function _place(Order memory o, int64 sziNow, Placement memory pl) internal returns (bool) {
        uint128 cloid = (uint128(strategyIndex) << 64) | uint128(o.nonce);
        if (!_sendOrder(pl.isBuy, pl.px, pl.sz, pl.reduceOnly, cloid)) {
            emit HedgeRejected(strategyId, o.seq, RejectReason.CORE_WRITER);
            return false;
        }
        _recordInflight(o.nonce, sziNow, pl.signedSz);
        emit HedgeOrderSent(strategyId, o.seq, cloid, pl.isBuy, pl.sz, pl.px, int64(o.expected));
        return true;
    }

    // ------------------------------------------------------------------------------------------------
    // Inflight ledger
    // ------------------------------------------------------------------------------------------------

    /// @notice Position the next order should start from: the precompile value plus orders still pending.
    /// @dev CoreWriter orders execute a few seconds after the EVM block and precompiles show start-of-block state.
    ///      An order is treated as pending while the precompile position is unchanged since it was sent and the TTL
    ///      has not elapsed; any position change means it executed (fully or partially) or something else moved it.
    function _expectedSz8(int64 szi) internal view returns (int256) {
        int256 base = PxSz.sziToSz8(szi, szDecimals);
        Inflight memory f = inflight;
        return _isPending(f, szi) ? base + f.pendingSz : base;
    }

    function _recordInflight(uint64 nonce, int64 sziNow, int256 signedSz) internal {
        Inflight memory f = inflight;
        int256 pending = _isPending(f, sziNow) ? int256(f.pendingSz) : int256(0);
        inflight = Inflight({
            nonce: nonce,
            pendingSz: int64(pending + signedSz),
            sziAtSend: sziNow,
            sentAt: uint48(block.timestamp)
        });
    }

    function _isPending(Inflight memory f, int64 szi) internal view returns (bool) {
        return f.sentAt != 0 && block.timestamp <= uint256(f.sentAt) + inflightTtl && szi == f.sziAtSend;
    }

    // ------------------------------------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------------------------------------

    function _consumeRate() internal returns (bool) {
        uint32 hour = uint32(block.timestamp / 3600);
        if (hour != rateHour) {
            rateHour = hour;
            rateCount = 0;
        }
        if (rateCount >= maxOrdersPerHour) return false;
        ++rateCount;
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

    function _setReactiveMode(Mode m) internal {
        if (reactiveMode == m) return;
        reactiveMode = m;
        emit ModeChanged(uint8(m), uint8(ownerMode));
    }

    function _setOwnerMode(Mode m) internal {
        ownerMode = m;
        emit ModeChanged(uint8(reactiveMode), uint8(m));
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
    function _readMarket(uint160 refSqrtPX96) internal virtual returns (bool ok, Market memory m);

    function _sendOrder(bool isBuy, uint64 px8, uint64 sz8, bool reduceOnly, uint128 cloid)
        internal
        virtual
        returns (bool);

    /// @dev Moves idle spot collateral to the perp account. No-op where not applicable.
    function _syncMargin() internal virtual;
}
