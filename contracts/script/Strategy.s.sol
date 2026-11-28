// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { console2 } from "forge-std/Script.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import { StrategyVault } from "../src/base/StrategyVault.sol";
import { HedgerFactory } from "../src/hyperevm/HedgerFactory.sol";
import { HyperHedger } from "../src/hyperevm/HyperHedger.sol";
import { HedgerParams } from "../src/interfaces/IHedgeEngine.sol";
import { INonfungiblePositionManager, IUniswapV3Pool } from "../src/interfaces/IUniswapV3.sol";
import { CoreReader } from "../src/lib/CoreReader.sol";
import { Bind, HedgeParams, StrategyIdLib } from "../src/lib/HedgeTypes.sol";
import { Addresses } from "./Addresses.sol";
import { DeployBase } from "./Deploy.s.sol";

/// @notice User step A, Base: mint a WETH/USDC 0.05% position around the current price.
/// @dev Env: WETH_IN (wei), USDC_IN (6 dp), HALF_WIDTH_TICKS (default 200, ~±2%).
contract MintPosition is DeployBase {
    function run() external returns (uint256 tokenId) {
        require(block.chainid == Addresses.BASE, "not Base");
        IUniswapV3Pool pool = IUniswapV3Pool(Addresses.BASE_WETH_USDC_500);
        (, int24 tick,,,,,) = pool.slot0();
        int24 half = int24(int256(vm.envOr("HALF_WIDTH_TICKS", uint256(200))));
        int24 tl = (tick - half) / 10 * 10;
        int24 tu = (tick + half) / 10 * 10;
        uint256 wethIn = vm.envUint("WETH_IN");
        uint256 usdcIn = vm.envUint("USDC_IN");
        address me = vm.addr(_key());
        vm.startBroadcast(_key());
        IERC20(Addresses.BASE_WETH).approve(Addresses.BASE_NPM, wethIn);
        IERC20(Addresses.BASE_USDC).approve(Addresses.BASE_NPM, usdcIn);
        (tokenId,,,) = INonfungiblePositionManager(Addresses.BASE_NPM).mint(
            INonfungiblePositionManager.MintParams({
                token0: Addresses.BASE_WETH,
                token1: Addresses.BASE_USDC,
                fee: 500,
                tickLower: tl,
                tickUpper: tu,
                amount0Desired: wethIn,
                amount1Desired: usdcIn,
                amount0Min: 0,
                amount1Min: 0,
                recipient: me,
                deadline: block.timestamp + 600
            })
        );
        vm.stopBroadcast();
        console2.log("position", tokenId);
        console2.log("ticks", vm.toString(tl), vm.toString(tu));
    }
}

/// @notice User step B, HyperEVM: create the strategy's Hedger and fund its HyperCore account.
/// @dev Env: TOKEN_ID, MARGIN_USDC (6 dp, <= 50e6), HYPE_FUNDING (default 0.1 HYPE). The Bind uses the vault from the
///      deployment record and the caller as owner, so the address equals vault.hedgerFor(id) on Base.
contract CreateHedger is DeployBase {
    function run() external returns (address hedger) {
        require(block.chainid == Addresses.HYPEREVM, "not HyperEVM");
        HedgerFactory factory = HedgerFactory(_read("hedgerFactory"));
        address me = vm.addr(_key());
        Bind memory b = Bind({
            originChainId: Addresses.BASE,
            vault: _read("vault"),
            tokenId: vm.envUint("TOKEN_ID"),
            owner: me
        });
        uint64 margin = uint64(vm.envUint("MARGIN_USDC"));
        HedgerParams memory p = HedgerParams({
            maxLevX100: uint16(vm.envOr("MAX_LEV_X100", uint256(300))),
            maxSlipBps: uint16(vm.envOr("MAX_SLIP_BPS", uint256(50))),
            divergenceBps: 75,
            maxOrdersPerHour: 30,
            inflightTtl: uint16(vm.envOr("INFLIGHT_TTL", uint256(10)))
        });
        bytes32 id = StrategyIdLib.compute(b);
        require(factory.predict(id) != address(0), "predict");
        vm.startBroadcast(_key());
        IERC20(Addresses.HYPEREVM_USDC).approve(address(factory), margin);
        hedger = factory.create{ value: vm.envOr("HYPE_FUNDING", uint256(0.1 ether)) }(b, margin, p);
        vm.stopBroadcast();
        console2.log("strategyId", vm.toString(id));
        console2.log("hedger", hedger);
        console2.log("next: wait one HyperEVM block, then run CheckCoreAccount");
    }
}

/// @notice HyperEVM: CoreWriter actions from a missing HyperCore account are rejected; register only once this is true.
contract CheckCoreAccount is DeployBase {
    function run() external view {
        require(block.chainid == Addresses.HYPEREVM, "not HyperEVM");
        address hedger = vm.envAddress("HEDGER");
        (bool ok, bool exists) = CoreReader.coreUserExists(hedger);
        require(ok, "precompile");
        console2.log("coreUserExists", exists);
        require(exists, "HyperCore account not created yet");
    }
}

/// @notice User step C, Base: move the position into the vault and register the strategy. The first hedge fires from
///         the StrategyRegistered event.
/// @dev Env: TOKEN_ID, HEDGE_BPS (6500), BAND_SZ (1e8 = 1 ETH units), COOLDOWN (60), MAX_SLIP_BPS (50), MAX_LEV_X100 (300).
contract RegisterStrategy is DeployBase {
    function run() external returns (bytes32 id) {
        require(block.chainid == Addresses.BASE, "not Base");
        StrategyVault vault = StrategyVault(_read("vault"));
        uint256 tokenId = vm.envUint("TOKEN_ID");
        HedgeParams memory p = HedgeParams({
            hedgeBps: uint16(vm.envOr("HEDGE_BPS", uint256(6500))),
            bandSz: uint64(vm.envOr("BAND_SZ", uint256(1_000_000))),
            cooldown: uint32(vm.envOr("COOLDOWN", uint256(60))),
            maxSlipBps: uint16(vm.envOr("MAX_SLIP_BPS", uint256(50))),
            maxLevX100: uint16(vm.envOr("MAX_LEV_X100", uint256(300))),
            closeOnPause: vm.envOr("CLOSE_ON_PAUSE", false)
        });
        vm.startBroadcast(_key());
        INonfungiblePositionManager(Addresses.BASE_NPM).approve(address(vault), tokenId);
        id = vault.register(tokenId, p);
        vm.stopBroadcast();
        console2.log("strategyId", vm.toString(id));
        console2.log("hedger (HyperEVM)", vault.hedgerFor(id));
    }
}
