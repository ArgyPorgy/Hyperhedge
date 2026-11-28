// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { ERC20 } from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { ERC721 } from "@openzeppelin/contracts/token/ERC721/ERC721.sol";

import { INonfungiblePositionManager } from "../../src/interfaces/IUniswapV3.sol";
import { HedgeParams } from "../../src/lib/HedgeTypes.sol";

contract MockERC20 is ERC20 {
    uint8 internal immutable _dec;
    bool public blocked;

    constructor(string memory n, string memory s, uint8 d) ERC20(n, s) {
        _dec = d;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    /// @notice Makes every transfer revert, like a blocklisted USDC recipient.
    function setBlocked(bool b) external {
        blocked = b;
    }

    function _update(address from, address to, uint256 value) internal override {
        require(!blocked, "blocked");
        super._update(from, to, value);
    }
}

/// @notice Emits Uniswap v3 Swap events with a chosen sqrt price and serves slot0.
contract MockPool {
    event Swap(
        address indexed sender,
        address indexed recipient,
        int256 amount0,
        int256 amount1,
        uint160 sqrtPriceX96,
        uint128 liquidity,
        int24 tick
    );

    address public immutable token0;
    address public immutable token1;
    uint24 public immutable fee;
    uint160 public sqrtPriceX96;

    constructor(address t0, address t1, uint24 f, uint160 s) {
        token0 = t0;
        token1 = t1;
        fee = f;
        sqrtPriceX96 = s;
    }

    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool) {
        return (sqrtPriceX96, 0, 0, 0, 0, 0, true);
    }

    function setPrice(uint160 s) external {
        sqrtPriceX96 = s;
    }

    function swapTo(uint160 s) external {
        sqrtPriceX96 = s;
        emit Swap(msg.sender, msg.sender, 1, -1, s, 1e18, 0);
    }
}

contract MockFactory {
    mapping(bytes32 => address) internal _pools;

    function setPool(address a, address b, uint24 fee, address pool) external {
        _pools[keccak256(abi.encode(a, b, fee))] = pool;
        _pools[keccak256(abi.encode(b, a, fee))] = pool;
    }

    function getPool(address a, address b, uint24 fee) external view returns (address) {
        return _pools[keccak256(abi.encode(a, b, fee))];
    }
}

/// @notice Minimal NonfungiblePositionManager: ERC721 positions with liquidity, owed tokens and the v3 events.
contract MockNPM is ERC721 {
    struct Pos {
        address token0;
        address token1;
        uint24 fee;
        int24 tickLower;
        int24 tickUpper;
        uint128 liquidity;
        uint128 owed0;
        uint128 owed1;
    }

    event IncreaseLiquidity(uint256 indexed tokenId, uint128 liquidity, uint256 amount0, uint256 amount1);
    event DecreaseLiquidity(uint256 indexed tokenId, uint128 liquidity, uint256 amount0, uint256 amount1);
    event Collect(uint256 indexed tokenId, address recipient, uint256 amount0, uint256 amount1);

    address public immutable factory;
    uint256 public nextId = 1;
    mapping(uint256 => Pos) public pos;

    constructor(address factory_) ERC721("Positions", "POS") {
        factory = factory_;
    }

    function mintPosition(address to, address t0, address t1, uint24 fee, int24 tl, int24 tu, uint128 liq)
        external
        returns (uint256 id)
    {
        id = nextId++;
        pos[id] = Pos(t0, t1, fee, tl, tu, liq, 0, 0);
        _mint(to, id);
    }

    /// @notice Accrues fees as tokens owed (tokens must already be held by this contract).
    function accrue(uint256 id, uint128 a0, uint128 a1) external {
        pos[id].owed0 += a0;
        pos[id].owed1 += a1;
    }

    function positions(uint256 id)
        external
        view
        returns (uint96, address, address, address, uint24, int24, int24, uint128, uint256, uint256, uint128, uint128)
    {
        Pos memory p = pos[id];
        return (0, address(0), p.token0, p.token1, p.fee, p.tickLower, p.tickUpper, p.liquidity, 0, 0, p.owed0, p.owed1);
    }

    /// @dev Anyone may add liquidity to any position, as on the real contract. Liquidity added = amount0 + amount1.
    function increaseLiquidity(INonfungiblePositionManager.IncreaseLiquidityParams calldata p)
        external
        payable
        returns (uint128 liquidity, uint256 amount0, uint256 amount1)
    {
        Pos storage q = pos[p.tokenId];
        amount0 = p.amount0Desired;
        amount1 = p.amount1Desired / 2;
        if (amount0 > 0) IERC20(q.token0).transferFrom(msg.sender, address(this), amount0);
        if (amount1 > 0) IERC20(q.token1).transferFrom(msg.sender, address(this), amount1);
        liquidity = uint128(amount0 + amount1);
        q.liquidity += liquidity;
        emit IncreaseLiquidity(p.tokenId, liquidity, amount0, amount1);
    }

    /// @dev Principal owed = liquidity removed, split evenly in raw units for simplicity.
    function decreaseLiquidity(INonfungiblePositionManager.DecreaseLiquidityParams calldata p)
        external
        payable
        returns (uint256 amount0, uint256 amount1)
    {
        require(_isAuthorized(ownerOf(p.tokenId), msg.sender, p.tokenId), "not approved");
        Pos storage q = pos[p.tokenId];
        q.liquidity -= p.liquidity;
        amount0 = p.liquidity / 2;
        amount1 = p.liquidity - amount0;
        q.owed0 += uint128(amount0);
        q.owed1 += uint128(amount1);
        emit DecreaseLiquidity(p.tokenId, p.liquidity, amount0, amount1);
    }

    function collect(INonfungiblePositionManager.CollectParams calldata p)
        external
        payable
        returns (uint256 amount0, uint256 amount1)
    {
        require(_isAuthorized(ownerOf(p.tokenId), msg.sender, p.tokenId), "not approved");
        Pos storage q = pos[p.tokenId];
        amount0 = q.owed0 < p.amount0Max ? q.owed0 : p.amount0Max;
        amount1 = q.owed1 < p.amount1Max ? q.owed1 : p.amount1Max;
        q.owed0 -= uint128(amount0);
        q.owed1 -= uint128(amount1);
        if (amount0 > 0) MockERC20(q.token0).mint(p.recipient, amount0);
        if (amount1 > 0) MockERC20(q.token1).mint(p.recipient, amount1);
        emit Collect(p.tokenId, p.recipient, amount0, amount1);
    }
}

/// @notice Emits vault registry events from an arbitrary address, for reactive unit tests.
contract FakeVault {
    event StrategyRegistered(
        bytes32 indexed id,
        address indexed owner,
        address pool,
        uint256 tokenId,
        uint128 liquidity,
        int24 tickLower,
        int24 tickUpper,
        address hedger,
        HedgeParams params,
        uint160 sqrtPriceX96
    );
    event StrategyUpdated(bytes32 indexed id, uint128 liquidity, HedgeParams params, uint160 sqrtPriceX96);
    event StrategyPaused(bytes32 indexed id);
    event StrategyResumed(bytes32 indexed id, uint160 sqrtPriceX96);
    event StrategyClosed(bytes32 indexed id);

    function registered(
        bytes32 id,
        address owner,
        address pool,
        uint256 tokenId,
        uint128 liq,
        int24 tl,
        int24 tu,
        address hedger,
        HedgeParams calldata p,
        uint160 s
    ) external {
        emit StrategyRegistered(id, owner, pool, tokenId, liq, tl, tu, hedger, p, s);
    }

    function updated(bytes32 id, uint128 liq, HedgeParams calldata p, uint160 s) external {
        emit StrategyUpdated(id, liq, p, s);
    }

    function paused(bytes32 id) external {
        emit StrategyPaused(id);
    }

    function resumed(bytes32 id, uint160 s) external {
        emit StrategyResumed(id, s);
    }

    function closed(bytes32 id) external {
        emit StrategyClosed(id);
    }
}

/// @notice Emits position manager liquidity events from an arbitrary address.
contract FakeNPM {
    event IncreaseLiquidity(uint256 indexed tokenId, uint128 liquidity, uint256 amount0, uint256 amount1);
    event DecreaseLiquidity(uint256 indexed tokenId, uint128 liquidity, uint256 amount0, uint256 amount1);

    function increase(uint256 tokenId, uint128 liq) external {
        emit IncreaseLiquidity(tokenId, liq, 0, 0);
    }

    function decrease(uint256 tokenId, uint128 liq) external {
        emit DecreaseLiquidity(tokenId, liq, 0, 0);
    }
}

/// @notice Records callbacks without any authentication; used as a recipient in reactive unit tests.
contract CallbackSink {
    bytes[] internal _calls;

    fallback() external payable {
        _calls.push(msg.data);
    }

    receive() external payable { }

    function count() external view returns (uint256) {
        return _calls.length;
    }

    function callAt(uint256 i) external view returns (bytes memory) {
        return _calls[i];
    }
}
