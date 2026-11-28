// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { IERC721Receiver } from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";

import { IStrategyVaultEvents } from "../interfaces/IStrategyVaultEvents.sol";
import { INonfungiblePositionManager, IUniswapV3Factory, IUniswapV3Pool } from "../interfaces/IUniswapV3.sol";
import { DeltaMath } from "../lib/DeltaMath.sol";
import { HedgeParams, StrategyIdLib } from "../lib/HedgeTypes.sol";

/// @title StrategyVault
/// @notice Single-owner custody of Uniswap v3 positions on the origin chain and the source of truth for every hedge
///         strategy. Its events are the only input that configures HedgeReactive.
/// @dev Security properties:
///      - NFTs enter only through `register` (safeTransferFrom pulled by this contract); unsolicited NFTs are refused.
///      - `withdraw` returns the NFT to its owner in every state and depends on nothing outside this contract.
///      - Funds leave only to the strategy owner, or to the treasury as a fee capped at MAX_FEE_BPS of collected
///        LP fees. No role can move a user's NFT or principal.
///      - The Hedger address is derived (CREATE2 on the destination chain) from the strategy id, never supplied,
///        so a strategy cannot point callbacks at another user's Hedger.
contract StrategyVault is IERC721Receiver, ReentrancyGuard, IStrategyVaultEvents {
    using SafeERC20 for IERC20;

    enum Status {
        None,
        Active,
        Paused,
        Closed
    }

    struct Strategy {
        address owner;
        Status status;
        bool guardianPaused;
        address pool;
        uint256 tokenId;
        HedgeParams params;
    }

    struct Pending {
        uint256 value;
        uint64 eta;
    }

    struct PositionView {
        address pool;
        uint128 liquidity;
        int24 tickLower;
        int24 tickUpper;
        uint160 sqrtPriceX96;
    }

    uint16 public constant MAX_FEE_BPS = 2000;
    uint256 public constant TIMELOCK = 48 hours;
    uint256 public constant MAX_STRATEGIES_PER_POOL = 32;
    uint32 public constant MIN_COOLDOWN = 10;
    uint32 public constant MAX_COOLDOWN = 1 days;
    uint16 public constant MAX_SLIP_BPS = 300;
    uint16 public constant MIN_LEV_X100 = 100;
    uint16 public constant MAX_LEV_X100 = 1000;
    uint256 public constant MIN_BAND_USD6 = DeltaMath.MIN_ORDER_USD6;
    uint256 internal constant WITHDRAW_COLLECT_GAS = 400_000;

    uint8 internal constant PENDING_FEE = 1;
    uint8 internal constant PENDING_TREASURY = 2;
    uint8 internal constant PENDING_GUARDIAN = 3;

    INonfungiblePositionManager public immutable npm;
    IUniswapV3Factory public immutable uniFactory;
    /// @notice Hedged asset; must be token0 of every accepted position.
    address public immutable hedgeToken;
    /// @notice USD quote; must be token1 of every accepted position.
    address public immutable quoteToken;
    /// @notice Hedger factory on the destination chain.
    address public immutable hedgerFactory;
    bytes32 public immutable hedgerInitCodeHash;
    /// @notice Cap on position value in quote units at registration and on increases. Zero means uncapped.
    uint256 public immutable maxLpValue;

    address public admin;
    address public pendingAdmin;
    address public guardian;
    address public treasury;
    uint16 public feeBps;
    bool public registrationsBlocked;
    Pending public pendingFee;
    Pending public pendingTreasury;
    Pending public pendingGuardian;

    mapping(bytes32 id => Strategy) internal _strategies;
    mapping(address pool => uint256) public poolStrategyCount;
    mapping(address owner => bytes32[]) internal _owned;
    uint256 private _receiving;

    event StrategyWithdrawn(bytes32 indexed id, address indexed owner, uint256 tokenId);
    event GuardianPaused(bytes32 indexed id, bool locked);
    event RegistrationsBlocked(bool blocked);
    event FeeProposed(uint16 bps, uint64 eta);
    event FeeSet(uint16 bps);
    event TreasuryProposed(address treasury, uint64 eta);
    event TreasurySet(address treasury);
    event GuardianProposed(address guardian, uint64 eta);
    event GuardianSet(address guardian);
    event PendingCancelled(uint8 what);
    event AdminTransferStarted(address indexed previousAdmin, address indexed newAdmin);
    event AdminTransferred(address indexed previousAdmin, address indexed newAdmin);

    error NotAdmin();
    error NotGuardian();
    error NotStrategyOwner();
    error NotSelf();
    error BadStatus();
    error BadParams();
    error BandTooSmall();
    error UnsupportedPair();
    error NoLiquidity();
    error UnknownPool();
    error PoolFull();
    error LpCap();
    error FeeTooHigh();
    error RegistrationsAreBlocked();
    error GuardianLocked();
    error UnsolicitedNft();
    error TimelockActive();
    error NothingPending();
    error ZeroAddress();

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    modifier onlyGuardian() {
        if (msg.sender != guardian) revert NotGuardian();
        _;
    }

    struct Config {
        address npm;
        address hedgeToken;
        address quoteToken;
        address hedgerFactory;
        bytes32 hedgerInitCodeHash;
        uint256 maxLpValue;
        address admin;
        address guardian;
        address treasury;
        uint16 feeBps;
    }

    constructor(Config memory c) {
        if (
            c.npm == address(0) || c.hedgeToken == address(0) || c.quoteToken == address(0)
                || c.hedgerFactory == address(0) || c.hedgerInitCodeHash == bytes32(0) || c.admin == address(0)
        ) revert ZeroAddress();
        if (c.feeBps > MAX_FEE_BPS) revert FeeTooHigh();
        npm = INonfungiblePositionManager(c.npm);
        uniFactory = IUniswapV3Factory(INonfungiblePositionManager(c.npm).factory());
        hedgeToken = c.hedgeToken;
        quoteToken = c.quoteToken;
        hedgerFactory = c.hedgerFactory;
        hedgerInitCodeHash = c.hedgerInitCodeHash;
        maxLpValue = c.maxLpValue;
        admin = c.admin;
        guardian = c.guardian;
        treasury = c.treasury;
        feeBps = c.feeBps;
        emit AdminTransferred(address(0), c.admin);
        emit GuardianSet(c.guardian);
        emit TreasurySet(c.treasury);
        emit FeeSet(c.feeBps);
    }

    // ------------------------------------------------------------------------------------------------
    // Strategy lifecycle (owner)
    // ------------------------------------------------------------------------------------------------

    /// @notice Moves position `tokenId` into the vault and registers a hedge strategy for it.
    /// @dev Requires prior approval of this vault on the position manager. Create the Hedger on the destination chain
    ///      first (HedgerFactory.create) and wait for its HyperCore account; the first hedge fires from this event.
    function register(uint256 tokenId, HedgeParams calldata p) external nonReentrant returns (bytes32 id) {
        if (registrationsBlocked) revert RegistrationsAreBlocked();
        PositionView memory pos = _positionView(tokenId);
        if (pos.liquidity == 0) revert NoLiquidity();
        _validateParams(p, pos.sqrtPriceX96);
        _checkLpCap(pos.liquidity, pos.tickLower, pos.tickUpper, pos.sqrtPriceX96);
        if (poolStrategyCount[pos.pool] >= MAX_STRATEGIES_PER_POOL) revert PoolFull();

        id = strategyId(tokenId, msg.sender);
        Strategy storage st = _strategies[id];
        if (st.status != Status.None) revert BadStatus();
        st.owner = msg.sender;
        st.status = Status.Active;
        st.guardianPaused = false;
        st.pool = pos.pool;
        st.tokenId = tokenId;
        st.params = p;
        poolStrategyCount[pos.pool] += 1;
        _owned[msg.sender].push(id);

        _receiving = tokenId + 1;
        npm.safeTransferFrom(msg.sender, address(this), tokenId);
        _receiving = 0;

        _emitRegistered(id, tokenId, pos, p);
    }

    function updateParams(bytes32 id, HedgeParams calldata p) external nonReentrant {
        Strategy storage st = _ownedLive(id);
        uint160 s = _sqrtPrice(st.pool);
        _validateParams(p, s);
        st.params = p;
        emit StrategyUpdated(id, _liquidity(st.tokenId), p, s);
    }

    /// @notice Re-emits the strategy's current state so the reactive contract can resync it.
    function sync(bytes32 id) external {
        Strategy storage st = _ownedLive(id);
        emit StrategyUpdated(id, _liquidity(st.tokenId), st.params, _sqrtPrice(st.pool));
    }

    function pause(bytes32 id) external {
        Strategy storage st = _owner(id);
        if (st.status != Status.Active) revert BadStatus();
        st.status = Status.Paused;
        emit StrategyPaused(id);
    }

    function resume(bytes32 id) external {
        Strategy storage st = _owner(id);
        if (st.status != Status.Paused) revert BadStatus();
        if (st.guardianPaused) revert GuardianLocked();
        st.status = Status.Active;
        emit StrategyResumed(id, _sqrtPrice(st.pool));
    }

    /// @notice Requests the hedge to be closed. The NFT stays in the vault until `withdraw`.
    function close(bytes32 id) external {
        Strategy storage st = _ownedLive(id);
        st.status = Status.Closed;
        poolStrategyCount[st.pool] -= 1;
        emit StrategyClosed(id);
    }

    /// @notice Returns the NFT to its owner. Callable in every state; closes the hedge if still live.
    /// @dev Fees accrued since the last collect are skimmed on a best-effort basis; a failure there never blocks the
    ///      withdrawal. The NFT is sent with transferFrom so the owner's receiver hook cannot block it.
    function withdraw(bytes32 id) external nonReentrant {
        Strategy storage st = _owner(id);
        Status status = st.status;
        if (status == Status.None) revert BadStatus();
        if (status != Status.Closed) {
            poolStrategyCount[st.pool] -= 1;
            emit StrategyClosed(id);
        }
        uint256 tokenId = st.tokenId;
        address owner_ = st.owner;
        try this.collectForWithdraw{ gas: WITHDRAW_COLLECT_GAS }(id) { } catch { }
        delete _strategies[id];
        npm.transferFrom(address(this), owner_, tokenId);
        emit StrategyWithdrawn(id, owner_, tokenId);
    }

    /// @dev External so `withdraw` can isolate failures with try/catch. Only callable by this contract.
    function collectForWithdraw(bytes32 id) external {
        if (msg.sender != address(this)) revert NotSelf();
        _collectFees(id, _strategies[id]);
    }

    /// @notice Collects LP fees: the treasury share (feeBps) to the treasury, the rest to the owner.
    function collect(bytes32 id) external nonReentrant returns (uint256 fee0, uint256 fee1) {
        Strategy storage st = _owner(id);
        if (st.status == Status.None) revert BadStatus();
        return _collectFees(id, st);
    }

    function increaseLiquidity(
        bytes32 id,
        uint256 amount0Desired,
        uint256 amount1Desired,
        uint256 amount0Min,
        uint256 amount1Min,
        uint256 deadline
    ) external nonReentrant returns (uint128 liquidity, uint256 amount0, uint256 amount1) {
        Strategy storage st = _ownedLive(id);
        _pull(hedgeToken, amount0Desired);
        _pull(quoteToken, amount1Desired);
        (liquidity, amount0, amount1) = npm.increaseLiquidity(
            INonfungiblePositionManager.IncreaseLiquidityParams({
                tokenId: st.tokenId,
                amount0Desired: amount0Desired,
                amount1Desired: amount1Desired,
                amount0Min: amount0Min,
                amount1Min: amount1Min,
                deadline: deadline
            })
        );
        _refund(hedgeToken, amount0Desired - amount0);
        _refund(quoteToken, amount1Desired - amount1);
        (, uint128 liq, int24 tickLower, int24 tickUpper) = _positionInfo(st.tokenId);
        uint160 s = _sqrtPrice(st.pool);
        _checkLpCap(liq, tickLower, tickUpper, s);
        emit StrategyUpdated(id, liq, st.params, s);
    }

    /// @notice Removes liquidity. Fees are collected first (with the treasury share), then the principal goes to the
    ///         owner without a fee.
    function decreaseLiquidity(bytes32 id, uint128 liquidity, uint256 amount0Min, uint256 amount1Min, uint256 deadline)
        external
        nonReentrant
        returns (uint256 amount0, uint256 amount1)
    {
        Strategy storage st = _owner(id);
        Status status = st.status;
        if (status == Status.None) revert BadStatus();
        _collectFees(id, st);
        npm.decreaseLiquidity(
            INonfungiblePositionManager.DecreaseLiquidityParams({
                tokenId: st.tokenId,
                liquidity: liquidity,
                amount0Min: amount0Min,
                amount1Min: amount1Min,
                deadline: deadline
            })
        );
        (amount0, amount1) = npm.collect(
            INonfungiblePositionManager.CollectParams({
                tokenId: st.tokenId,
                recipient: st.owner,
                amount0Max: type(uint128).max,
                amount1Max: type(uint128).max
            })
        );
        if (status == Status.Active || status == Status.Paused) {
            emit StrategyUpdated(id, _liquidity(st.tokenId), st.params, _sqrtPrice(st.pool));
        }
    }

    // ------------------------------------------------------------------------------------------------
    // Guardian: can stop new registrations and force strategies into reduce-only; cannot move funds
    // ------------------------------------------------------------------------------------------------

    function setRegistrationsBlocked(bool blocked) external onlyGuardian {
        registrationsBlocked = blocked;
        emit RegistrationsBlocked(blocked);
    }

    /// @notice Pauses a strategy (hedge goes reduce-only) and locks it until the guardian releases it.
    function guardianPause(bytes32 id) external onlyGuardian {
        Strategy storage st = _strategies[id];
        if (st.status != Status.Active && st.status != Status.Paused) revert BadStatus();
        st.guardianPaused = true;
        if (st.status == Status.Active) {
            st.status = Status.Paused;
            emit StrategyPaused(id);
        }
        emit GuardianPaused(id, true);
    }

    function guardianRelease(bytes32 id) external onlyGuardian {
        _strategies[id].guardianPaused = false;
        emit GuardianPaused(id, false);
    }

    // ------------------------------------------------------------------------------------------------
    // Admin (48 h timelock): fee, treasury, guardian
    // ------------------------------------------------------------------------------------------------

    function proposeFeeBps(uint16 bps) external onlyAdmin {
        if (bps > MAX_FEE_BPS) revert FeeTooHigh();
        uint64 eta = uint64(block.timestamp + TIMELOCK);
        pendingFee = Pending(bps, eta);
        emit FeeProposed(bps, eta);
    }

    function executeFeeBps() external {
        uint16 bps = uint16(_take(pendingFee));
        delete pendingFee;
        feeBps = bps;
        emit FeeSet(bps);
    }

    function proposeTreasury(address t) external onlyAdmin {
        uint64 eta = uint64(block.timestamp + TIMELOCK);
        pendingTreasury = Pending(uint256(uint160(t)), eta);
        emit TreasuryProposed(t, eta);
    }

    function executeTreasury() external {
        address t = address(uint160(_take(pendingTreasury)));
        delete pendingTreasury;
        treasury = t;
        emit TreasurySet(t);
    }

    function proposeGuardian(address g) external onlyAdmin {
        uint64 eta = uint64(block.timestamp + TIMELOCK);
        pendingGuardian = Pending(uint256(uint160(g)), eta);
        emit GuardianProposed(g, eta);
    }

    function executeGuardian() external {
        address g = address(uint160(_take(pendingGuardian)));
        delete pendingGuardian;
        guardian = g;
        emit GuardianSet(g);
    }

    function cancelPending(uint8 what) external onlyAdmin {
        if (what == PENDING_FEE) delete pendingFee;
        else if (what == PENDING_TREASURY) delete pendingTreasury;
        else if (what == PENDING_GUARDIAN) delete pendingGuardian;
        else revert BadParams();
        emit PendingCancelled(what);
    }

    function transferAdmin(address newAdmin) external onlyAdmin {
        pendingAdmin = newAdmin;
        emit AdminTransferStarted(admin, newAdmin);
    }

    function acceptAdmin() external {
        if (msg.sender != pendingAdmin) revert NotAdmin();
        emit AdminTransferred(admin, msg.sender);
        admin = msg.sender;
        pendingAdmin = address(0);
    }

    // ------------------------------------------------------------------------------------------------
    // ERC721 receiver
    // ------------------------------------------------------------------------------------------------

    function onERC721Received(address operator, address, uint256 tokenId, bytes calldata)
        external
        view
        returns (bytes4)
    {
        if (msg.sender != address(npm) || operator != address(this) || _receiving != tokenId + 1) {
            revert UnsolicitedNft();
        }
        return IERC721Receiver.onERC721Received.selector;
    }

    // ------------------------------------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------------------------------------

    function strategyId(uint256 tokenId, address owner) public view returns (bytes32) {
        return StrategyIdLib.compute(block.chainid, address(this), tokenId, owner);
    }

    /// @notice CREATE2 address of the strategy's Hedger on the destination chain.
    function hedgerFor(bytes32 id) public view returns (address) {
        return address(
            uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), hedgerFactory, id, hedgerInitCodeHash))))
        );
    }

    function getStrategy(bytes32 id) external view returns (Strategy memory) {
        return _strategies[id];
    }

    function strategiesOf(address owner) external view returns (bytes32[] memory) {
        return _owned[owner];
    }

    /// @notice Position value in quote units at the current pool price.
    function positionValue(uint256 tokenId) external view returns (uint256) {
        (address pool, uint128 liq, int24 tickLower, int24 tickUpper) = _positionInfo(tokenId);
        return DeltaMath.valueInToken1(
            liq, TickMath.getSqrtPriceAtTick(tickLower), TickMath.getSqrtPriceAtTick(tickUpper), _sqrtPrice(pool)
        );
    }

    // ------------------------------------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------------------------------------

    function _collectFees(bytes32 id, Strategy storage st) internal returns (uint256 fee0, uint256 fee1) {
        (uint256 a0, uint256 a1) = npm.collect(
            INonfungiblePositionManager.CollectParams({
                tokenId: st.tokenId,
                recipient: address(this),
                amount0Max: type(uint128).max,
                amount1Max: type(uint128).max
            })
        );
        address t = treasury;
        uint16 bps = feeBps;
        if (t != address(0) && bps != 0) {
            fee0 = a0 * bps / 10_000;
            fee1 = a1 * bps / 10_000;
            if (fee0 > 0) IERC20(hedgeToken).safeTransfer(t, fee0);
            if (fee1 > 0) IERC20(quoteToken).safeTransfer(t, fee1);
        }
        if (a0 > fee0) IERC20(hedgeToken).safeTransfer(st.owner, a0 - fee0);
        if (a1 > fee1) IERC20(quoteToken).safeTransfer(st.owner, a1 - fee1);
        emit FeesCollected(id, a0, a1, fee0, fee1);
    }

    function _emitRegistered(bytes32 id, uint256 tokenId, PositionView memory pos, HedgeParams calldata p) internal {
        emit StrategyRegistered(
            id,
            msg.sender,
            pos.pool,
            tokenId,
            pos.liquidity,
            pos.tickLower,
            pos.tickUpper,
            hedgerFor(id),
            p,
            pos.sqrtPriceX96
        );
    }

    function _positionView(uint256 tokenId) internal view returns (PositionView memory pos) {
        (pos.pool, pos.liquidity, pos.tickLower, pos.tickUpper) = _positionInfo(tokenId);
        pos.sqrtPriceX96 = _sqrtPrice(pos.pool);
    }

    function _positionInfo(uint256 tokenId)
        internal
        view
        returns (address pool, uint128 liquidity, int24 tickLower, int24 tickUpper)
    {
        address token0;
        address token1;
        uint24 fee;
        (,, token0, token1, fee, tickLower, tickUpper, liquidity,,,,) = npm.positions(tokenId);
        if (token0 != hedgeToken || token1 != quoteToken) revert UnsupportedPair();
        pool = uniFactory.getPool(token0, token1, fee);
        if (pool == address(0)) revert UnknownPool();
    }

    function _liquidity(uint256 tokenId) internal view returns (uint128 liquidity) {
        (,,,,,,, liquidity,,,,) = npm.positions(tokenId);
    }

    function _sqrtPrice(address pool) internal view returns (uint160 s) {
        (s,,,,,,) = IUniswapV3Pool(pool).slot0();
    }

    function _validateParams(HedgeParams calldata p, uint160 s) internal pure {
        if (
            p.hedgeBps > 10_000 || p.cooldown < MIN_COOLDOWN || p.cooldown > MAX_COOLDOWN || p.maxSlipBps == 0
                || p.maxSlipBps > MAX_SLIP_BPS || p.maxLevX100 < MIN_LEV_X100 || p.maxLevX100 > MAX_LEV_X100
        ) revert BadParams();
        if (p.bandSz == 0 || uint256(p.bandSz) * DeltaMath.priceUsd6(s) / DeltaMath.SZ_ONE < MIN_BAND_USD6) {
            revert BandTooSmall();
        }
    }

    function _checkLpCap(uint128 liquidity, int24 tickLower, int24 tickUpper, uint160 s) internal view {
        if (maxLpValue == 0) return;
        uint256 value = DeltaMath.valueInToken1(
            liquidity, TickMath.getSqrtPriceAtTick(tickLower), TickMath.getSqrtPriceAtTick(tickUpper), s
        );
        if (value > maxLpValue) revert LpCap();
    }

    function _owner(bytes32 id) internal view returns (Strategy storage st) {
        st = _strategies[id];
        if (st.owner != msg.sender) revert NotStrategyOwner();
    }

    function _ownedLive(bytes32 id) internal view returns (Strategy storage st) {
        st = _owner(id);
        if (st.status != Status.Active && st.status != Status.Paused) revert BadStatus();
    }

    function _pull(address token, uint256 amount) internal {
        if (amount == 0) return;
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        IERC20(token).forceApprove(address(npm), amount);
    }

    function _refund(address token, uint256 amount) internal {
        IERC20(token).forceApprove(address(npm), 0);
        if (amount > 0) IERC20(token).safeTransfer(msg.sender, amount);
    }

    function _take(Pending storage p) internal view returns (uint256) {
        if (p.eta == 0) revert NothingPending();
        if (block.timestamp < p.eta) revert TimelockActive();
        return p.value;
    }
}
