// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { console2 } from "forge-std/Script.sol";
import { ERC20 } from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";

import { StrategyVault } from "../src/base/StrategyVault.sol";
import { HedgerParams } from "../src/interfaces/IHedgeEngine.sol";
import { INonfungiblePositionManager, IUniswapV3Factory, IUniswapV3Pool } from "../src/interfaces/IUniswapV3.sol";
import { DeltaMath } from "../src/lib/DeltaMath.sol";
import { Bind, HedgeParams } from "../src/lib/HedgeTypes.sol";
import { MirrorHedgerFactory } from "../src/mirror/MirrorHedgerFactory.sol";
import { Addresses } from "./Addresses.sol";
import { DeployBase } from "./Deploy.s.sol";

/// @notice Mintable test token for the Base Sepolia mirror pool.
contract MirrorToken is ERC20 {
    uint8 internal immutable _dec;
    address public immutable minter;

    constructor(string memory n, string memory s, uint8 d) ERC20(n, s) {
        _dec = d;
        minter = msg.sender;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amount) external {
        require(msg.sender == minter, "minter");
        _mint(to, amount);
    }
}

/// @notice Swaps against the mirror pool to drive testnet loops.
contract MirrorSwapper {
    uint160 internal constant MIN_SQRT = 4295128739;
    uint160 internal constant MAX_SQRT = 1461446703485210103287273052203988822378723970342;

    function swap(IUniswapV3Pool pool, bool zeroForOne, int256 amount) external {
        pool.swap(address(this), zeroForOne, amount, zeroForOne ? MIN_SQRT + 1 : MAX_SQRT - 1, abi.encode(msg.sender));
    }

    function uniswapV3SwapCallback(int256 a0, int256 a1, bytes calldata data) external {
        address payer = abi.decode(data, (address));
        IUniswapV3Pool pool = IUniswapV3Pool(msg.sender);
        if (a0 > 0) IERC20(pool.token0()).transferFrom(payer, msg.sender, uint256(a0));
        if (a1 > 0) IERC20(pool.token1()).transferFrom(payer, msg.sender, uint256(a1));
    }
}

/// @notice Lasna mirror, step 1 (Lasna): HedgeReactive whose callbacks target Base Sepolia.
/// @dev Same contract as mainnet; run DeployReactive with DEPLOYMENT=mirror DEST_CHAIN_ID=84532 on Lasna.

/// @notice Lasna mirror, step 2 (Base Sepolia): mirror tokens (token0 = mETH < token1 = mUSD), a 0.05% pool at ~$1,650,
///         MirrorHedgerFactory pinned to the Base Sepolia proxy and the Lasna reactive contract, and a vault.
contract DeployMirrorOrigin is DeployBase {
    function run() external {
        require(block.chainid == Addresses.BASE_SEPOLIA, "not Base Sepolia");
        address reactive = _read("reactive");
        address me = vm.addr(_key());
        vm.startBroadcast(_key());
        MirrorToken a = new MirrorToken("Mirror ETH", "mETH", 18);
        MirrorToken b = new MirrorToken("Mirror USD", "mUSD", 6);
        // token0 must be the hedged asset; redeploy the quote token until the address order fits.
        while (address(b) < address(a)) {
            b = new MirrorToken("Mirror USD", "mUSD", 6);
        }
        uint160 s = DeltaMath.sqrtPriceFromUsd6(1650e6);
        address pool = INonfungiblePositionManager(Addresses.BASE_SEPOLIA_NPM).createAndInitializePoolIfNecessary(
            address(a), address(b), 500, s
        );
        MirrorHedgerFactory factory = new MirrorHedgerFactory(Addresses.BASE_SEPOLIA_CALLBACK_PROXY, reactive, 50e6);
        StrategyVault vault = new StrategyVault(
            StrategyVault.Config({
                npm: Addresses.BASE_SEPOLIA_NPM,
                hedgeToken: address(a),
                quoteToken: address(b),
                hedgerFactory: address(factory),
                hedgerInitCodeHash: factory.INIT_CODE_HASH(),
                maxLpValue: 0,
                admin: me,
                guardian: me,
                treasury: me,
                feeBps: 1000
            })
        );
        MirrorSwapper swapper = new MirrorSwapper();
        // Deep background liquidity so test swaps move the price by controlled amounts.
        a.mint(me, 1_000 ether);
        b.mint(me, 10_000_000e6);
        a.approve(Addresses.BASE_SEPOLIA_NPM, type(uint256).max);
        b.approve(Addresses.BASE_SEPOLIA_NPM, type(uint256).max);
        a.approve(address(swapper), type(uint256).max);
        b.approve(address(swapper), type(uint256).max);
        int24 tick = TickMath.getTickAtSqrtPrice(s) / 10 * 10;
        INonfungiblePositionManager(Addresses.BASE_SEPOLIA_NPM).mint(
            INonfungiblePositionManager.MintParams({
                token0: address(a),
                token1: address(b),
                fee: 500,
                tickLower: tick - 6_000,
                tickUpper: tick + 6_000,
                amount0Desired: 100 ether,
                amount1Desired: 165_000e6,
                amount0Min: 0,
                amount1Min: 0,
                recipient: me,
                deadline: block.timestamp + 600
            })
        );
        vm.stopBroadcast();
        _write("mirrorEth", address(a));
        _write("mirrorUsd", address(b));
        _write("mirrorPool", pool);
        _write("hedgerFactory", address(factory));
        _writeBytes32("hedgerInitCodeHash", factory.INIT_CODE_HASH());
        _write("vault", address(vault));
        _write("mirrorSwapper", address(swapper));
        console2.log("pool", pool);
        console2.log("MirrorHedgerFactory", address(factory));
        console2.log("StrategyVault", address(vault));
    }
}

/// @notice Lasna mirror, step 3 (Base Sepolia): mint a test position, create its Hedger on the mirror factory, register it.
contract MirrorStrategy is DeployBase {
    function run() external returns (bytes32 id) {
        require(block.chainid == Addresses.BASE_SEPOLIA, "not Base Sepolia");
        MirrorToken a = MirrorToken(_read("mirrorEth"));
        MirrorToken b = MirrorToken(_read("mirrorUsd"));
        StrategyVault vault = StrategyVault(_read("vault"));
        MirrorHedgerFactory factory = MirrorHedgerFactory(_read("hedgerFactory"));
        IUniswapV3Pool pool = IUniswapV3Pool(_read("mirrorPool"));
        address me = vm.addr(_key());
        (, int24 tick,,,,,) = pool.slot0();
        tick = tick / 10 * 10;
        vm.startBroadcast(_key());
        (uint256 tokenId,,,) = INonfungiblePositionManager(Addresses.BASE_SEPOLIA_NPM).mint(
            INonfungiblePositionManager.MintParams({
                token0: address(a),
                token1: address(b),
                fee: 500,
                tickLower: tick - 200,
                tickUpper: tick + 200,
                amount0Desired: 0.03 ether,
                amount1Desired: 50e6,
                amount0Min: 0,
                amount1Min: 0,
                recipient: me,
                deadline: block.timestamp + 600
            })
        );
        factory.create{ value: vm.envOr("NATIVE_FUNDING", uint256(0.002 ether)) }(
            Bind({ originChainId: Addresses.BASE_SEPOLIA, vault: address(vault), tokenId: tokenId, owner: me }),
            HedgerParams({ maxLevX100: 300, maxSlipBps: 50, divergenceBps: 75, maxOrdersPerHour: 120, inflightTtl: 10 })
        );
        INonfungiblePositionManager(Addresses.BASE_SEPOLIA_NPM).approve(address(vault), tokenId);
        id = vault.register(
            tokenId,
            HedgeParams({
                hedgeBps: 6_500,
                bandSz: 1_000_000,
                cooldown: 10,
                maxSlipBps: 50,
                maxLevX100: 300,
                closeOnPause: false
            })
        );
        vm.stopBroadcast();
        console2.log("tokenId", tokenId);
        console2.log("strategyId", vm.toString(id));
        console2.log("mirror hedger", vault.hedgerFor(id));
    }
}

/// @notice Lasna mirror, step 4 (Base Sepolia): alternating swaps that each cross the strategy's band.
/// @dev Env: SWAPS (default 10), SWAP_ETH (wei per swap, default 2 ETH of the 100 ETH background liquidity).
contract MirrorSwaps is DeployBase {
    function run() external {
        require(block.chainid == Addresses.BASE_SEPOLIA, "not Base Sepolia");
        MirrorSwapper swapper = MirrorSwapper(_read("mirrorSwapper"));
        IUniswapV3Pool pool = IUniswapV3Pool(_read("mirrorPool"));
        uint256 n = vm.envOr("SWAPS", uint256(10));
        int256 amount = int256(vm.envOr("SWAP_ETH", uint256(2 ether)));
        vm.startBroadcast(_key());
        for (uint256 i; i < n; ++i) {
            if (i % 2 == 0) swapper.swap(pool, true, amount);
            else swapper.swap(pool, false, -amount);
        }
        vm.stopBroadcast();
    }
}
