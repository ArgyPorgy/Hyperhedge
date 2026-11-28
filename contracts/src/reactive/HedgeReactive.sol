// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { AbstractReactive } from "@reactive/src/base/AbstractReactive.sol";
import { ISystemContract } from "@reactive/src/interfaces/ISystemContract.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";

import { IHedgerCallbacks } from "../interfaces/IHedgerCallbacks.sol";
import { IStrategyVaultEvents } from "../interfaces/IStrategyVaultEvents.sol";
import { DeltaMath } from "../lib/DeltaMath.sol";
import { HedgeKind, HedgeParams, HedgeTarget, SkipReason } from "../lib/HedgeTypes.sol";

/// @title HedgeReactive
/// @notice Reactive Network contract that keeps each registered strategy's Hyperliquid short within its band.
///         It subscribes to StrategyVault registry events, Uniswap v3 Swap events of pools with active
///         strategies, position liquidity events, and a cron heartbeat. It decides *when* to rehedge and requests
///         a callback to the strategy's Hedger on the destination chain, which decides *how much*.
/// @dev Invariants:
///      - react() never reverts: logs are length-checked before decoding, unknown logs fall through, system calls
///        are wrapped in try/catch, and arithmetic is bounded.
///      - Strategy state changes only in response to vault events (plus liquidity deltas from the position
///        manager for a registered token). No owner path can inject parameters or targets.
///      - Per-strategy `seq` is strictly increasing and survives close/re-register, so a Hedger never sees a reused
///        sequence number.
contract HedgeReactive is AbstractReactive {
    // ------------------------------------------------------------------------------------------------
    // Types
    // ------------------------------------------------------------------------------------------------

    enum Status {
        None,
        Active,
        Paused,
        Closed
    }

    struct Strategy {
        // slot 0, read on every crossing
        uint160 lowerTrigger;
        uint48 lastHedgeAt;
        uint32 cooldown;
        Status status;
        bool skipNotified;
        // slot 1, read on every crossing
        uint160 upperTrigger;
        int64 hedgedSz;
        uint16 hedgeBps;
        bool closeOnPause;
        // slot 2
        address hedger;
        uint64 seq;
        // slot 3
        uint128 liquidity;
        uint64 bandSz;
        uint16 maxSlipBps;
        uint16 maxLevX100;
        // slots 4..8
        uint160 sqrtPaX96;
        uint160 sqrtPbX96;
        bytes32 pool;
        bytes32 tokenKey;
        uint256 tokenId;
    }

    struct Pool {
        // slot 0, read on every swap
        uint160 maxLower;
        uint16 active;
        // slot 1, read on every swap outside the fast path bounds
        uint160 minUpper;
        // slot 2
        uint160 lastSqrtPX96;
        uint48 lastPriceAt;
        // slots 3..4
        uint256 chainId;
        address addr;
    }

    struct VaultConfig {
        uint256 chainId;
        address vault;
        address npm;
    }

    /// @dev Static layout of StrategyRegistered's non-indexed data.
    struct RegisteredData {
        address pool;
        uint256 tokenId;
        uint128 liquidity;
        int24 tickLower;
        int24 tickUpper;
        address hedger;
        HedgeParams params;
        uint160 sqrtPriceX96;
    }

    /// @dev Evaluation context, packed to keep stack usage low.
    struct Ctx {
        uint160 s;
        uint256 minSz;
        uint8 kind;
        bool fresh;
        bool force;
        bool allowSend;
        uint256 originTx;
        uint256 logIndex;
    }

    // ------------------------------------------------------------------------------------------------
    // Constants
    // ------------------------------------------------------------------------------------------------

    uint64 public constant CALLBACK_GAS = 500_000;
    uint256 public constant MAX_STRATEGIES_PER_POOL = 32;
    uint256 public constant MAX_CALLBACKS_PER_REACT = 8;
    uint256 public constant MAX_VAULTS = 4;

    address internal constant CRON_SOURCE = 0x0000000000000000000000000000000000fffFfF;
    uint256 internal constant SWAP_TOPIC = 0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67;
    uint256 internal constant INCREASE_TOPIC = 0x3067048beee31b25b2f1681f88dac838c8bba36af25bfb2b7cf7473a5847e35f;
    uint256 internal constant DECREASE_TOPIC = 0x26f6a048ee9138f2c0ce266f322cb99228e8d619ae2bff30c67f8dcf9d2377b4;

    uint8 internal constant OP_SUBSCRIBE = 1;
    uint8 internal constant OP_UNSUBSCRIBE = 2;

    // ------------------------------------------------------------------------------------------------
    // Storage
    // ------------------------------------------------------------------------------------------------

    /// @notice Destination chain of every callback (HyperEVM 999, or Base Sepolia for the Lasna mirror).
    uint256 public immutable destChainId;
    /// @notice Cron topic used for the heartbeat (Cron10000 by default).
    uint256 public immutable cronTopic;

    uint256 internal immutable REGISTERED_TOPIC;
    uint256 internal immutable UPDATED_TOPIC;
    uint256 internal immutable PAUSED_TOPIC;
    uint256 internal immutable RESUMED_TOPIC;
    uint256 internal immutable CLOSED_TOPIC;

    address public owner;
    address public pendingOwner;
    bool public callbacksPaused;
    bool public vaultsInitialized;

    /// @notice keccak(chainId, vault) => position manager on that chain. Non-zero marks a trusted vault.
    mapping(bytes32 vaultKey => address npm) public vaultNpm;
    /// @notice keccak(chainId, npm) => whether liquidity events from it are accepted.
    mapping(bytes32 npmKey => bool) public isNpm;

    mapping(bytes32 id => Strategy) internal strategies;
    mapping(bytes32 poolKey => Pool) public pools;
    mapping(bytes32 tokenKey => bytes32 id) public strategyOfToken;
    /// @notice Mirror of node-side subscriptions, keyed by keccak(chainId, contract, topic0, topic1).
    mapping(bytes32 subKey => bool) public subscribed;

    mapping(bytes32 poolKey => bytes32[]) internal _poolActive;
    mapping(bytes32 id => uint256) internal _poolSlot;
    bytes32[] internal _active;
    mapping(bytes32 id => uint256) internal _activeSlot;

    /// @notice Next index into the active list for the heartbeat rotation.
    uint256 public heartbeatCursor;

    // ------------------------------------------------------------------------------------------------
    // Events and errors
    // ------------------------------------------------------------------------------------------------

    event VaultsInitialized(VaultConfig[] vaults);
    event HedgeRequested(
        bytes32 indexed id,
        uint64 indexed seq,
        int64 target,
        uint160 sqrtP,
        uint256 originTx,
        uint256 logIndex,
        uint8 kind
    );
    event HedgeSkipped(bytes32 indexed id, uint8 reason);
    event StrategySynced(
        bytes32 indexed id,
        uint8 status,
        uint128 liquidity,
        int64 hedgedSz,
        uint160 lowerTrigger,
        uint160 upperTrigger
    );
    event PoolBounds(bytes32 indexed pool, uint160 maxLower, uint160 minUpper, uint16 active);
    event Subscribed(uint256 chainId, address c, uint256 t0, uint256 t1);
    event Unsubscribed(uint256 chainId, address c, uint256 t0, uint256 t1);
    event SystemCallFailed(uint8 op, bytes32 key);
    event CallbacksPaused(bool paused);
    event SurplusWithdrawn(address indexed to, uint256 amount);
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error NotOwner();
    error ZeroValue();
    error AlreadyInitialized();
    error BadVaultConfig();
    error SubscribeFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// @param destChainId_ Chain id of the Hedgers (999 on mainnet).
    /// @param cronTopic_   Topic of the legacy system Cron event used for heartbeats.
    constructor(uint256 destChainId_, uint256 cronTopic_) payable {
        if (destChainId_ == 0 || cronTopic_ == 0) revert ZeroValue();
        destChainId = destChainId_;
        cronTopic = cronTopic_;
        REGISTERED_TOPIC = uint256(IStrategyVaultEvents.StrategyRegistered.selector);
        UPDATED_TOPIC = uint256(IStrategyVaultEvents.StrategyUpdated.selector);
        PAUSED_TOPIC = uint256(IStrategyVaultEvents.StrategyPaused.selector);
        RESUMED_TOPIC = uint256(IStrategyVaultEvents.StrategyResumed.selector);
        CLOSED_TOPIC = uint256(IStrategyVaultEvents.StrategyClosed.selector);
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
    }

    // ------------------------------------------------------------------------------------------------
    // Setup (one shot)
    // ------------------------------------------------------------------------------------------------

    /// @notice Trusts the given vaults and subscribes to their events. Callable once.
    /// @dev Deployment order is reactive -> HedgerFactory (needs this address) -> vaults (need the factory), so the
    ///      vault addresses are only known after this contract exists. After this call the vault set is frozen.
    function initVaults(VaultConfig[] calldata cfg) external onlyOwner {
        if (vaultsInitialized) revert AlreadyInitialized();
        uint256 n = cfg.length;
        if (n == 0 || n > MAX_VAULTS) revert BadVaultConfig();
        vaultsInitialized = true;
        for (uint256 i; i < n; ++i) {
            VaultConfig calldata c = cfg[i];
            if (c.chainId == 0 || c.vault == address(0) || c.npm == address(0)) revert BadVaultConfig();
            bytes32 vk = _key(c.chainId, c.vault);
            if (vaultNpm[vk] != address(0)) revert BadVaultConfig();
            vaultNpm[vk] = c.npm;
            isNpm[_key(c.chainId, c.npm)] = true;
            if (!_subscribe(c.chainId, c.vault, REACTIVE_IGNORE, REACTIVE_IGNORE)) revert SubscribeFailed();
        }
        emit VaultsInitialized(cfg);
    }

    // ------------------------------------------------------------------------------------------------
    // Reactive entry point
    // ------------------------------------------------------------------------------------------------

    /// @notice Routes a delivered log. Never reverts for any input from the system contract.
    function react(LogRecord calldata log_) external onlySystem {
        uint256 t0 = log_.topic0;
        if (t0 == SWAP_TOPIC) {
            _onSwap(log_);
            return;
        }
        if (log_.contractAddress == CRON_SOURCE) {
            if (t0 == cronTopic && log_.chainId == block.chainid) _onCron(log_);
            return;
        }
        address npm = vaultNpm[_key(log_.chainId, log_.contractAddress)];
        if (npm != address(0)) {
            _onVaultLog(log_, npm);
            return;
        }
        if (t0 == INCREASE_TOPIC || t0 == DECREASE_TOPIC) _onLiquidity(log_);
    }

    // ------------------------------------------------------------------------------------------------
    // Swap path
    // ------------------------------------------------------------------------------------------------

    function _onSwap(LogRecord calldata log_) internal {
        bytes32 pk = _key(log_.chainId, log_.contractAddress);
        Pool storage p = pools[pk];
        uint160 maxLower = p.maxLower;
        if (p.active == 0 || log_.opCode != 3 || log_.data.length != 160) return;
        uint160 s = uint160(uint256(bytes32(log_.data[64:96])));
        // Common case: inside every strategy's band. Two storage reads, no writes.
        if (s > maxLower && s < p.minUpper) return;
        _onCrossing(pk, p, _ctx(s, HedgeKind.SWAP, true, false, log_.txHash, log_.logIndex));
    }

    function _onCrossing(bytes32 pk, Pool storage p, Ctx memory c) internal {
        bytes32[] storage list = _poolActive[pk];
        uint256 n = list.length;
        uint256 sent;
        for (uint256 i; i < n; ++i) {
            if (_crossingStep(list[i], c, sent)) ++sent;
        }
        p.lastSqrtPX96 = c.s;
        p.lastPriceAt = uint48(block.timestamp);
        _refreshBounds(pk, p);
    }

    /// @return sent whether a callback was requested for `id`.
    function _crossingStep(bytes32 id, Ctx memory c, uint256 sent) internal returns (bool) {
        Strategy storage st = strategies[id];
        if (c.s > st.lowerTrigger && c.s < st.upperTrigger) return false;
        if (sent >= MAX_CALLBACKS_PER_REACT) {
            emit HedgeSkipped(id, SkipReason.BATCH_FULL);
            return false;
        }
        if (block.timestamp < uint256(st.lastHedgeAt) + st.cooldown) {
            _notifyCooldown(id, st);
            return false;
        }
        return _evaluate(id, st, c);
    }

    // ------------------------------------------------------------------------------------------------
    // Heartbeat
    // ------------------------------------------------------------------------------------------------

    function _onCron(LogRecord calldata log_) internal {
        uint256 n = _active.length;
        if (n == 0 || callbacksPaused) return;
        uint256 batch = n < MAX_CALLBACKS_PER_REACT ? n : MAX_CALLBACKS_PER_REACT;
        uint256 cursor = heartbeatCursor;
        if (cursor >= n) cursor = 0;
        for (uint256 k; k < batch; ++k) {
            bytes32 id = _active[cursor];
            _requestHeartbeat(id, strategies[id], log_.txHash, log_.logIndex);
            if (++cursor == n) cursor = 0;
        }
        heartbeatCursor = cursor;
    }

    function _requestHeartbeat(bytes32 id, Strategy storage st, uint256 originTx, uint256 logIndex) internal {
        uint160 s = pools[st.pool].lastSqrtPX96;
        int64 target = s == 0 ? st.hedgedSz : DeltaMath.targetSz(_range(st), s);
        uint64 seq = st.seq + 1;
        HedgeTarget memory t = _payload(st, HedgeKind.HEARTBEAT, target, 0);
        if (!_callback(st.hedger, abi.encodeCall(IHedgerCallbacks.heartbeat, (address(0), id, seq, t)))) {
            emit HedgeSkipped(id, SkipReason.CALLBACK_FAILED);
            return;
        }
        st.seq = seq;
        emit HedgeRequested(id, seq, target, s, originTx, logIndex, HedgeKind.HEARTBEAT);
    }

    // ------------------------------------------------------------------------------------------------
    // Liquidity changes on the position manager
    // ------------------------------------------------------------------------------------------------

    function _onLiquidity(LogRecord calldata log_) internal {
        if (!isNpm[_key(log_.chainId, log_.contractAddress)]) return;
        if (log_.opCode != 2 || log_.data.length != 96) return;
        bytes32 id = strategyOfToken[_tokenKey(log_.chainId, log_.contractAddress, log_.topic1)];
        if (id == bytes32(0)) return;
        Strategy storage st = strategies[id];
        Status status = st.status;
        if (status != Status.Active && status != Status.Paused) return;

        uint256 delta = uint256(bytes32(log_.data[0:32])) & type(uint128).max;
        uint256 liq = st.liquidity;
        if (log_.topic0 == INCREASE_TOPIC) {
            liq += delta;
            if (liq > type(uint128).max) liq = type(uint128).max;
        } else {
            liq = delta >= liq ? 0 : liq - delta;
        }
        st.liquidity = uint128(liq);

        Pool storage p = pools[st.pool];
        uint160 s = p.lastSqrtPX96;
        if (status != Status.Active || s == 0) {
            emit StrategySynced(id, uint8(status), uint128(liq), st.hedgedSz, st.lowerTrigger, st.upperTrigger);
            return;
        }
        Ctx memory c = _ctx(s, HedgeKind.LIQUIDITY, false, false, log_.txHash, log_.logIndex);
        c.allowSend = block.timestamp >= uint256(st.lastHedgeAt) + st.cooldown;
        _evaluate(id, st, c);
        _refreshBounds(st.pool, p);
    }

    // ------------------------------------------------------------------------------------------------
    // Vault registry events
    // ------------------------------------------------------------------------------------------------

    function _onVaultLog(LogRecord calldata log_, address npm) internal {
        uint256 t0 = log_.topic0;
        bytes32 id = bytes32(log_.topic1);
        if (t0 == REGISTERED_TOPIC) _onRegistered(log_, npm, id);
        else if (t0 == UPDATED_TOPIC) _onUpdated(log_, id);
        else if (t0 == PAUSED_TOPIC) _onPaused(log_, id);
        else if (t0 == RESUMED_TOPIC) _onResumed(log_, id);
        else if (t0 == CLOSED_TOPIC) _onClosed(log_, npm, id);
    }

    function _onRegistered(LogRecord calldata log_, address npm, bytes32 id) internal {
        if (log_.opCode != 3 || log_.data.length != 416) {
            emit HedgeSkipped(id, SkipReason.BAD_EVENT);
            return;
        }
        RegisteredData memory d = abi.decode(log_.data, (RegisteredData));
        if (
            d.tickLower >= d.tickUpper || d.tickLower < TickMath.MIN_TICK || d.tickUpper > TickMath.MAX_TICK
                || d.hedger == address(0) || d.pool == address(0) || d.sqrtPriceX96 == 0
        ) {
            emit HedgeSkipped(id, SkipReason.BAD_EVENT);
            return;
        }
        Strategy storage st = strategies[id];
        if (st.status == Status.Active || st.status == Status.Paused) {
            emit HedgeSkipped(id, SkipReason.BAD_STATE);
            return;
        }
        bytes32 pk = _key(log_.chainId, d.pool);
        if (_poolActive[pk].length >= MAX_STRATEGIES_PER_POOL) {
            emit HedgeSkipped(id, SkipReason.POOL_FULL);
            return;
        }
        Pool storage p = pools[pk];
        if (p.addr == address(0)) {
            p.chainId = log_.chainId;
            p.addr = d.pool;
        }

        st.hedger = d.hedger;
        st.liquidity = d.liquidity;
        st.sqrtPaX96 = TickMath.getSqrtPriceAtTick(d.tickLower);
        st.sqrtPbX96 = TickMath.getSqrtPriceAtTick(d.tickUpper);
        st.pool = pk;
        st.tokenId = d.tokenId;
        _setParams(st, d.params);
        st.status = Status.Active;
        st.hedgedSz = 0;
        st.lastHedgeAt = 0;
        st.skipNotified = false;

        bytes32 tk = _tokenKey(log_.chainId, npm, d.tokenId);
        st.tokenKey = tk;
        strategyOfToken[tk] = id;
        _subscribe(log_.chainId, npm, INCREASE_TOPIC, d.tokenId);
        _subscribe(log_.chainId, npm, DECREASE_TOPIC, d.tokenId);

        _activate(id, pk, p);
        p.lastSqrtPX96 = d.sqrtPriceX96;
        p.lastPriceAt = uint48(block.timestamp);

        _evaluate(id, st, _vaultCtx(d.sqrtPriceX96, HedgeKind.REGISTER, true, log_));
        _refreshBounds(pk, p);
    }

    function _onUpdated(LogRecord calldata log_, bytes32 id) internal {
        if (log_.opCode != 2 || log_.data.length != 256) {
            emit HedgeSkipped(id, SkipReason.BAD_EVENT);
            return;
        }
        (uint128 liq, HedgeParams memory prm, uint160 s) = abi.decode(log_.data, (uint128, HedgeParams, uint160));
        Strategy storage st = strategies[id];
        Status status = st.status;
        if ((status != Status.Active && status != Status.Paused) || s == 0) {
            emit HedgeSkipped(id, SkipReason.BAD_STATE);
            return;
        }
        st.liquidity = liq;
        _setParams(st, prm);
        if (status == Status.Paused) {
            emit StrategySynced(id, uint8(status), liq, st.hedgedSz, st.lowerTrigger, st.upperTrigger);
            return;
        }
        bytes32 pk = st.pool;
        Pool storage p = pools[pk];
        p.lastSqrtPX96 = s;
        p.lastPriceAt = uint48(block.timestamp);
        _evaluate(id, st, _vaultCtx(s, HedgeKind.UPDATE, false, log_));
        _refreshBounds(pk, p);
    }

    function _onPaused(LogRecord calldata log_, bytes32 id) internal {
        if (log_.opCode != 2 || log_.data.length != 0) {
            emit HedgeSkipped(id, SkipReason.BAD_EVENT);
            return;
        }
        Strategy storage st = strategies[id];
        if (st.status != Status.Active) {
            emit HedgeSkipped(id, SkipReason.BAD_STATE);
            return;
        }
        st.status = Status.Paused;
        bytes32 pk = st.pool;
        Pool storage p = pools[pk];
        _deactivate(id, pk, p);
        bool closeIt = st.closeOnPause;
        bytes memory payload = abi.encodeCall(IHedgerCallbacks.pauseHedge, (address(0), id, st.seq + 1, closeIt));
        _requestControl(id, st, payload, HedgeKind.PAUSE, closeIt, log_);
        _refreshBounds(pk, p);
    }

    function _onResumed(LogRecord calldata log_, bytes32 id) internal {
        if (log_.opCode != 2 || log_.data.length != 32) {
            emit HedgeSkipped(id, SkipReason.BAD_EVENT);
            return;
        }
        uint160 s = uint160(uint256(bytes32(log_.data[0:32])));
        Strategy storage st = strategies[id];
        if (st.status != Status.Paused || s == 0) {
            emit HedgeSkipped(id, SkipReason.BAD_STATE);
            return;
        }
        bytes32 pk = st.pool;
        if (_poolActive[pk].length >= MAX_STRATEGIES_PER_POOL) {
            emit HedgeSkipped(id, SkipReason.POOL_FULL);
            return;
        }
        Pool storage p = pools[pk];
        st.status = Status.Active;
        _activate(id, pk, p);
        p.lastSqrtPX96 = s;
        p.lastPriceAt = uint48(block.timestamp);
        _evaluate(id, st, _vaultCtx(s, HedgeKind.RESUME, true, log_));
        _refreshBounds(pk, p);
    }

    function _onClosed(LogRecord calldata log_, address npm, bytes32 id) internal {
        if (log_.opCode != 2 || log_.data.length != 0) {
            emit HedgeSkipped(id, SkipReason.BAD_EVENT);
            return;
        }
        Strategy storage st = strategies[id];
        Status prev = st.status;
        if (prev != Status.Active && prev != Status.Paused) {
            emit HedgeSkipped(id, SkipReason.BAD_STATE);
            return;
        }
        st.status = Status.Closed;
        bytes32 pk = st.pool;
        Pool storage p = pools[pk];
        if (prev == Status.Active) _deactivate(id, pk, p);

        uint256 tokenId = st.tokenId;
        _unsubscribe(log_.chainId, npm, INCREASE_TOPIC, tokenId);
        _unsubscribe(log_.chainId, npm, DECREASE_TOPIC, tokenId);
        delete strategyOfToken[st.tokenKey];

        bytes memory payload = abi.encodeCall(IHedgerCallbacks.close, (address(0), id, st.seq + 1));
        _requestControl(id, st, payload, HedgeKind.CLOSE, true, log_);
        st.lowerTrigger = DeltaMath.NO_LOWER;
        st.upperTrigger = DeltaMath.NO_UPPER;
        if (prev == Status.Active) _refreshBounds(pk, p);
    }

    // ------------------------------------------------------------------------------------------------
    // Decision core
    // ------------------------------------------------------------------------------------------------

    /// @dev Computes the target at `c.s`, requests a callback when due (or forced), then recomputes the triggers
    ///      around the resulting hedged size. After a sent rehedge `c.s` is strictly inside the new triggers; after
    ///      a skipped one the triggers stay crossed so the next swap retries.
    function _evaluate(bytes32 id, Strategy storage st, Ctx memory c) internal returns (bool sent) {
        DeltaMath.Range memory r = _range(st);
        int64 target = DeltaMath.targetSz(r, c.s);
        uint256 bandEff = st.bandSz > c.minSz ? st.bandSz : c.minSz;
        if (c.force || DeltaMath.needsRehedge(r, target, st.hedgedSz, c.s, bandEff, c.minSz)) {
            if (callbacksPaused) {
                emit HedgeSkipped(id, SkipReason.CALLBACKS_PAUSED);
            } else if (!c.allowSend) {
                _notifyCooldown(id, st);
            } else {
                sent = _requestApply(id, st, c, target);
            }
        }
        _retrigger(id, st, r, bandEff, c.minSz);
    }

    function _retrigger(bytes32 id, Strategy storage st, DeltaMath.Range memory r, uint256 bandEff, uint256 minSz)
        internal
    {
        int64 hedged = st.hedgedSz;
        (uint160 lo, uint160 up) = DeltaMath.triggers(r, hedged, bandEff, minSz);
        st.lowerTrigger = lo;
        st.upperTrigger = up;
        emit StrategySynced(id, uint8(st.status), r.liquidity, hedged, lo, up);
    }

    function _range(Strategy storage st) internal view returns (DeltaMath.Range memory) {
        return DeltaMath.Range({
            liquidity: st.liquidity,
            sqrtPaX96: st.sqrtPaX96,
            sqrtPbX96: st.sqrtPbX96,
            hedgeBps: st.hedgeBps
        });
    }

    function _requestApply(bytes32 id, Strategy storage st, Ctx memory c, int64 target) internal returns (bool) {
        uint64 seq = st.seq + 1;
        HedgeTarget memory t = _payload(st, c.kind, target, c.fresh ? c.s : 0);
        if (!_callback(st.hedger, abi.encodeCall(IHedgerCallbacks.applyHedge, (address(0), id, seq, t)))) {
            emit HedgeSkipped(id, SkipReason.CALLBACK_FAILED);
            return false;
        }
        st.seq = seq;
        st.hedgedSz = target;
        st.lastHedgeAt = uint48(block.timestamp);
        st.skipNotified = false;
        emit HedgeRequested(id, seq, target, c.s, c.originTx, c.logIndex, c.kind);
        return true;
    }

    /// @dev Pause and close callbacks: always sent (unless the owner paused callbacks), independent of the band.
    ///      `payload` must carry `st.seq + 1`.
    function _requestControl(
        bytes32 id,
        Strategy storage st,
        bytes memory payload,
        uint8 kind,
        bool flattens,
        LogRecord calldata log_
    ) internal {
        if (callbacksPaused) {
            emit HedgeSkipped(id, SkipReason.CALLBACKS_PAUSED);
        } else if (!_callback(st.hedger, payload)) {
            emit HedgeSkipped(id, SkipReason.CALLBACK_FAILED);
        } else {
            uint64 seq = st.seq + 1;
            st.seq = seq;
            if (flattens) st.hedgedSz = 0;
            st.lastHedgeAt = uint48(block.timestamp);
            emit HedgeRequested(
                id, seq, st.hedgedSz, pools[st.pool].lastSqrtPX96, log_.txHash, log_.logIndex, kind
            );
        }
        emit StrategySynced(id, uint8(st.status), st.liquidity, st.hedgedSz, st.lowerTrigger, st.upperTrigger);
    }

    function _payload(Strategy storage st, uint8 kind, int64 target, uint160 refS)
        internal
        view
        returns (HedgeTarget memory t)
    {
        t.kind = kind;
        t.target = target;
        t.bandSz = st.bandSz;
        t.refSqrtPX96 = refS;
        t.liquidity = st.liquidity;
        t.sqrtPaX96 = st.sqrtPaX96;
        t.sqrtPbX96 = st.sqrtPbX96;
        t.hedgeBps = st.hedgeBps;
        t.maxSlipBps = st.maxSlipBps;
        t.maxLevX100 = st.maxLevX100;
    }

    function _vaultCtx(uint160 s, uint8 kind, bool force, LogRecord calldata log_) internal pure returns (Ctx memory) {
        return _ctx(s, kind, true, force, log_.txHash, log_.logIndex);
    }

    function _ctx(uint160 s, uint8 kind, bool fresh, bool force, uint256 originTx, uint256 logIndex)
        internal
        pure
        returns (Ctx memory c)
    {
        c.s = s;
        c.minSz = DeltaMath.minOrderSz(s);
        c.kind = kind;
        c.fresh = fresh;
        c.force = force;
        c.allowSend = true;
        c.originTx = originTx;
        c.logIndex = logIndex;
    }

    function _setParams(Strategy storage st, HedgeParams memory prm) internal {
        st.hedgeBps = prm.hedgeBps;
        st.bandSz = prm.bandSz;
        st.cooldown = prm.cooldown;
        st.maxSlipBps = prm.maxSlipBps;
        st.maxLevX100 = prm.maxLevX100;
        st.closeOnPause = prm.closeOnPause;
    }

    function _notifyCooldown(bytes32 id, Strategy storage st) internal {
        if (!st.skipNotified) {
            st.skipNotified = true;
            emit HedgeSkipped(id, SkipReason.COOLDOWN);
        }
    }

    // ------------------------------------------------------------------------------------------------
    // Active sets and pool bounds
    // ------------------------------------------------------------------------------------------------

    function _activate(bytes32 id, bytes32 pk, Pool storage p) internal {
        bytes32[] storage list = _poolActive[pk];
        list.push(id);
        _poolSlot[id] = list.length;
        p.active = uint16(list.length);
        _active.push(id);
        _activeSlot[id] = _active.length;
        if (list.length == 1) _subscribe(p.chainId, p.addr, SWAP_TOPIC, REACTIVE_IGNORE);
        if (_active.length == 1) _subscribe(block.chainid, CRON_SOURCE, cronTopic, REACTIVE_IGNORE);
    }

    function _deactivate(bytes32 id, bytes32 pk, Pool storage p) internal {
        _removeFrom(_poolActive[pk], _poolSlot, id);
        _removeFrom(_active, _activeSlot, id);
        uint256 n = _poolActive[pk].length;
        p.active = uint16(n);
        if (n == 0) _unsubscribe(p.chainId, p.addr, SWAP_TOPIC, REACTIVE_IGNORE);
        if (_active.length == 0) _unsubscribe(block.chainid, CRON_SOURCE, cronTopic, REACTIVE_IGNORE);
    }

    function _removeFrom(bytes32[] storage list, mapping(bytes32 => uint256) storage slot, bytes32 id) internal {
        uint256 idx = slot[id];
        if (idx == 0) return;
        uint256 last = list.length;
        if (idx != last) {
            bytes32 moved = list[last - 1];
            list[idx - 1] = moved;
            slot[moved] = idx;
        }
        list.pop();
        delete slot[id];
    }

    function _refreshBounds(bytes32 pk, Pool storage p) internal {
        bytes32[] storage list = _poolActive[pk];
        uint256 n = list.length;
        uint160 maxLower = DeltaMath.NO_LOWER;
        uint160 minUpper = DeltaMath.NO_UPPER;
        for (uint256 i; i < n; ++i) {
            Strategy storage st = strategies[list[i]];
            uint160 lo = st.lowerTrigger;
            uint160 up = st.upperTrigger;
            if (lo > maxLower) maxLower = lo;
            if (up < minUpper) minUpper = up;
        }
        p.maxLower = maxLower;
        p.minUpper = minUpper;
        p.active = uint16(n);
        emit PoolBounds(pk, maxLower, minUpper, uint16(n));
    }

    // ------------------------------------------------------------------------------------------------
    // System contract calls
    // ------------------------------------------------------------------------------------------------

    function _callback(address recipient, bytes memory payload) internal returns (bool ok) {
        try SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: destChainId,
                recipient: recipient,
                gasLimit: CALLBACK_GAS,
                payload: payload
            })
        ) {
            ok = true;
        } catch {
            ok = false;
        }
    }

    function _subscribe(uint256 chainId, address c, uint256 t0, uint256 t1) internal returns (bool) {
        bytes32 k = _subKey(chainId, c, t0, t1);
        if (subscribed[k]) return true;
        try SYSTEM.subscribe(chainId, c, t0, t1, REACTIVE_IGNORE, REACTIVE_IGNORE) {
            subscribed[k] = true;
            emit Subscribed(chainId, c, t0, t1);
            return true;
        } catch {
            emit SystemCallFailed(OP_SUBSCRIBE, k);
            return false;
        }
    }

    function _unsubscribe(uint256 chainId, address c, uint256 t0, uint256 t1) internal {
        bytes32 k = _subKey(chainId, c, t0, t1);
        if (!subscribed[k]) return;
        try SYSTEM.unsubscribe(chainId, c, t0, t1, REACTIVE_IGNORE, REACTIVE_IGNORE) {
            subscribed[k] = false;
            emit Unsubscribed(chainId, c, t0, t1);
        } catch {
            emit SystemCallFailed(OP_UNSUBSCRIBE, k);
        }
    }

    // ------------------------------------------------------------------------------------------------
    // Owner: operational controls only
    // ------------------------------------------------------------------------------------------------

    /// @notice Stops all callbacks. Strategy state keeps tracking vault events.
    function pause() external onlyOwner {
        callbacksPaused = true;
        emit CallbacksPaused(true);
    }

    function unpause() external onlyOwner {
        callbacksPaused = false;
        emit CallbacksPaused(false);
    }

    /// @notice Withdraws REACT held by this contract after settling any debt.
    function withdrawSurplus(uint256 amount) external onlyOwner {
        _coverDebt();
        (bool ok,) = payable(owner).call{ value: amount }("");
        if (!ok) revert TransferFailed();
        emit SurplusWithdrawn(owner, amount);
    }

    /// @notice Settles debt to the system contract from this contract's balance. Permissionless.
    function coverDebt() external {
        _coverDebt();
    }

    function transferOwnership(address newOwner) external onlyOwner {
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert NotOwner();
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }

    // ------------------------------------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------------------------------------

    function poolKey(uint256 chainId, address pool) external pure returns (bytes32) {
        return _key(chainId, pool);
    }

    function getStrategy(bytes32 id) external view returns (Strategy memory) {
        return strategies[id];
    }

    function poolStrategies(bytes32 pk) external view returns (bytes32[] memory) {
        return _poolActive[pk];
    }

    function activeStrategies() external view returns (bytes32[] memory) {
        return _active;
    }

    function isSubscribed(uint256 chainId, address c, uint256 t0, uint256 t1) external view returns (bool) {
        return subscribed[_subKey(chainId, c, t0, t1)];
    }

    // ------------------------------------------------------------------------------------------------
    // Keys
    // ------------------------------------------------------------------------------------------------

    function _key(uint256 chainId, address a) internal pure returns (bytes32) {
        return keccak256(abi.encode(chainId, a));
    }

    function _tokenKey(uint256 chainId, address npm, uint256 tokenId) internal pure returns (bytes32) {
        return keccak256(abi.encode(chainId, npm, tokenId));
    }

    function _subKey(uint256 chainId, address c, uint256 t0, uint256 t1) internal pure returns (bytes32) {
        return keccak256(abi.encode(chainId, c, t0, t1));
    }
}
