// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Vm } from "forge-std/Test.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";

import { StrategyVault } from "../../src/base/StrategyVault.sol";
import { HyperHedger } from "../../src/hyperevm/HyperHedger.sol";
import { IHedgerCallbacks } from "../../src/interfaces/IHedgerCallbacks.sol";
import { INonfungiblePositionManager, IUniswapV3Pool } from "../../src/interfaces/IUniswapV3.sol";
import { DeltaMath } from "../../src/lib/DeltaMath.sol";
import { HedgeKind, HedgeParams, HedgeTarget } from "../../src/lib/HedgeTypes.sol";
import { HedgeReactive } from "../../src/reactive/HedgeReactive.sol";
import { HarnessBase } from "../harness/HarnessBase.sol";

contract SwapHelper {
    uint160 internal constant MIN_SQRT = 4295128739;
    uint160 internal constant MAX_SQRT = 1461446703485210103287273052203988822378723970342;

    function swap(IUniswapV3Pool pool, bool zeroForOne, int256 amount) external {
        pool.swap(address(this), zeroForOne, amount, zeroForOne ? MIN_SQRT + 1 : MAX_SQRT - 1, "");
    }

    function uniswapV3SwapCallback(int256 a0, int256 a1, bytes calldata) external {
        IUniswapV3Pool pool = IUniswapV3Pool(msg.sender);
        if (a0 > 0) IERC20(pool.token0()).transfer(msg.sender, uint256(a0));
        if (a1 > 0) IERC20(pool.token1()).transfer(msg.sender, uint256(a1));
    }
}

/// @notice Base mainnet fork: real WETH/USDC 0.05% pool and NonfungiblePositionManager. Run with network access;
///         skipped offline via `--no-match-path 'test/fork/*'`.
contract BaseForkTest is HarnessBase {
    address internal constant NPM = 0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1;
    address internal constant POOL = 0xd0b53D9277642d899DF5C87A3966A349A798F224;
    address internal constant WETH = 0x4200000000000000000000000000000000000006;
    address internal constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    uint256 internal constant SWAP_TOPIC = 0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67;

    StrategyVault internal vault;
    HedgeReactive internal rc;
    SwapHelper internal swapper;
    address internal user = makeAddr("user");
    address internal treasury = makeAddr("treasury");
    address internal admin = makeAddr("admin");

    function setUp() public {
        vm.createSelectFork(vm.envOr("BASE_RPC_URL", string("https://mainnet.base.org")));
        assertEq(block.chainid, 8453);
        _etchSystem();
        rc = new HedgeReactive(999, CRON10000);
        vault = new StrategyVault(
            StrategyVault.Config({
                npm: NPM,
                hedgeToken: WETH,
                quoteToken: USDC,
                hedgerFactory: address(0xFAC7),
                hedgerInitCodeHash: keccak256(type(HyperHedger).creationCode),
                maxLpValue: 100e6,
                admin: admin,
                guardian: admin,
                treasury: treasury,
                feeBps: 1000
            })
        );
        HedgeReactive.VaultConfig[] memory cfg = new HedgeReactive.VaultConfig[](1);
        cfg[0] = HedgeReactive.VaultConfig({ chainId: 8453, vault: address(vault), npm: NPM });
        _callAndAbsorb(address(rc), abi.encodeCall(HedgeReactive.initVaults, (cfg)));
        swapper = new SwapHelper();
        deal(WETH, address(swapper), 5_000 ether);
        deal(USDC, address(swapper), 10_000_000e6);
    }

    function _mintNarrow() internal returns (uint256 tokenId, int24 tl, int24 tu) {
        (, int24 tick,,,,,) = IUniswapV3Pool(POOL).slot0();
        int24 spacing = 10;
        tl = (tick - 100) / spacing * spacing;
        tu = (tick + 100) / spacing * spacing;
        deal(WETH, user, 0.02 ether);
        deal(USDC, user, 40e6);
        vm.startPrank(user);
        IERC20(WETH).approve(NPM, type(uint256).max);
        IERC20(USDC).approve(NPM, type(uint256).max);
        (tokenId,,,) = INonfungiblePositionManager(NPM).mint(
            INonfungiblePositionManager.MintParams({
                token0: WETH,
                token1: USDC,
                fee: 500,
                tickLower: tl,
                tickUpper: tu,
                amount0Desired: 0.02 ether,
                amount1Desired: 40e6,
                amount0Min: 0,
                amount1Min: 0,
                recipient: user,
                deadline: block.timestamp
            })
        );
        vm.stopPrank();
    }

    function _params() internal pure returns (HedgeParams memory) {
        return HedgeParams({ hedgeBps: 6_500, bandSz: 750_000, cooldown: 30, maxSlipBps: 50, maxLevX100: 300, closeOnPause: false });
    }

    function _deliver(Vm.Log[] memory logs) internal returns (uint256) {
        return _dispatch(IReactive(payable(address(rc))), 8453, logs);
    }

    function test_fork_registerSwapCollectWithdraw() public {
        (uint256 tokenId, bytes32 id) = _stageRegister();
        _stageSwapCrossesTrigger(id);
        _stageCollect(id);
        _stageDecrease(id, tokenId);
        _stageWithdraw(id, tokenId);
    }

    function _stageRegister() internal returns (uint256 tokenId, bytes32 id) {
        int24 tl;
        int24 tu;
        (tokenId, tl, tu) = _mintNarrow();
        uint256 value = vault.positionValue(tokenId);
        assertGt(value, 30e6);
        assertLe(value, 100e6, "within the hackathon LP cap");

        vm.startPrank(user);
        INonfungiblePositionManager(NPM).approve(address(vault), tokenId);
        vm.recordLogs();
        id = vault.register(tokenId, _params());
        vm.stopPrank();
        _deliver(vm.getRecordedLogs());
        assertEq(INonfungiblePositionManager(NPM).ownerOf(tokenId), address(vault));

        // Registration subscribed the real pool's Swap and the position's liquidity events, and asked for a hedge.
        assertTrue(_isSub(address(rc), 8453, POOL, SWAP_TOPIC, REACTIVE_IGNORE));
        CallbackReq[] memory reqs = _drain();
        assertEq(reqs.length, 1);
        assertEq(reqs[0].recipient, vault.hedgerFor(id));
        HedgeReactive.Strategy memory st = rc.getStrategy(id);
        assertEq(st.sqrtPaX96, TickMath.getSqrtPriceAtTick(tl));
        assertEq(st.sqrtPbX96, TickMath.getSqrtPriceAtTick(tu));
        assertGt(st.hedgedSz, 0);
    }

    /// @dev Sells WETH into the real pool until the price crosses the lower trigger; real Swap logs drive the loop.
    function _stageSwapCrossesTrigger(bytes32 id) internal {
        int64 hedgedBefore = rc.getStrategy(id).hedgedSz;
        vm.warp(block.timestamp + 31);
        uint256 callbacks;
        for (uint256 i; i < 40 && callbacks == 0; ++i) {
            vm.recordLogs();
            swapper.swap(IUniswapV3Pool(POOL), true, 25 ether);
            _deliver(vm.getRecordedLogs());
            callbacks = _pendingCount();
        }
        assertEq(callbacks, 1, "trigger crossed by a real swap");
        CallbackReq[] memory reqs = _drain();
        bytes memory p = reqs[0].payload;
        assertEq(bytes4(p), IHedgerCallbacks.applyHedge.selector);
        HedgeTarget memory t = _decodeTarget(p);
        assertEq(t.kind, HedgeKind.SWAP);
        assertGe(t.target - hedgedBefore, int64(750_000), "short grows by at least a band");
        (uint160 sNow,,,,,,) = IUniswapV3Pool(POOL).slot0();
        assertEq(t.refSqrtPX96, sNow);
    }

    /// @dev Swaps back and forth through the range so the position earns fees, then collects with the skim.
    function _stageCollect(bytes32 id) internal {
        for (uint256 i; i < 6; ++i) {
            swapper.swap(IUniswapV3Pool(POOL), false, 40_000e6);
            swapper.swap(IUniswapV3Pool(POOL), true, 25 ether);
        }
        uint256 before = IERC20(USDC).balanceOf(treasury) + IERC20(WETH).balanceOf(treasury);
        vm.prank(user);
        vault.collect(id);
        assertGt(IERC20(USDC).balanceOf(treasury) + IERC20(WETH).balanceOf(treasury), before, "fee skimmed");
    }

    /// @dev Removes half the liquidity; the reactive contract tracks it from the position manager's event.
    function _stageDecrease(bytes32 id, uint256 tokenId) internal {
        (,,,,,,, uint128 liq,,,,) = INonfungiblePositionManager(NPM).positions(tokenId);
        vm.recordLogs();
        vm.prank(user);
        vault.decreaseLiquidity(id, liq / 2, 0, 0, block.timestamp);
        _deliver(vm.getRecordedLogs());
        assertApproxEqAbs(rc.getStrategy(id).liquidity, liq - liq / 2, 1);
        _drain();
    }

    function _stageWithdraw(bytes32 id, uint256 tokenId) internal {
        vm.recordLogs();
        vm.prank(user);
        vault.withdraw(id);
        _deliver(vm.getRecordedLogs());
        assertEq(INonfungiblePositionManager(NPM).ownerOf(tokenId), user);
        CallbackReq[] memory reqs = _drain();
        assertEq(bytes4(reqs[reqs.length - 1].payload), IHedgerCallbacks.close.selector);
        assertFalse(_isSub(address(rc), 8453, POOL, SWAP_TOPIC, REACTIVE_IGNORE), "pool unsubscribed");
    }

    function _decodeTarget(bytes memory p) internal pure returns (HedgeTarget memory t) {
        bytes memory args = new bytes(p.length - 4);
        for (uint256 i; i < args.length; ++i) {
            args[i] = p[i + 4];
        }
        (,,, t) = abi.decode(args, (address, bytes32, uint64, HedgeTarget));
    }

    function test_fork_realSwapLogsDecodeOnFastPath() public {
        (uint256 tokenId,,) = _mintNarrow();
        vm.startPrank(user);
        INonfungiblePositionManager(NPM).approve(address(vault), tokenId);
        vm.recordLogs();
        vault.register(tokenId, _params());
        vm.stopPrank();
        _deliver(vm.getRecordedLogs());
        _drain();
        // A tiny swap stays inside the band: delivered, decoded, no callback, low gas.
        vm.recordLogs();
        swapper.swap(IUniswapV3Pool(POOL), true, 0.001 ether);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == POOL && uint256(logs[i].topics[0]) == SWAP_TOPIC) {
                (bool ok, uint256 gasUsed) = _react(IReactive(payable(address(rc))), _record(8453, logs[i], 1, i));
                assertTrue(ok);
                assertLt(gasUsed, 20_000);
            }
        }
        assertEq(_pendingCount(), 0);
    }

    function test_fork_bandBelow12UsdRejected() public {
        (uint256 tokenId,,) = _mintNarrow();
        HedgeParams memory p = _params();
        (uint160 s,,,,,,) = IUniswapV3Pool(POOL).slot0();
        p.bandSz = uint64(DeltaMath.szForUsd6(11e6, s));
        vm.startPrank(user);
        INonfungiblePositionManager(NPM).approve(address(vault), tokenId);
        vm.expectRevert(StrategyVault.BandTooSmall.selector);
        vault.register(tokenId, p);
        vm.stopPrank();
    }
}
