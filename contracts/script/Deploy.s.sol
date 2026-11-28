// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Script, console2 } from "forge-std/Script.sol";

import { StrategyVault } from "../src/base/StrategyVault.sol";
import { HedgerFactory } from "../src/hyperevm/HedgerFactory.sol";
import { HyperHedger } from "../src/hyperevm/HyperHedger.sol";
import { INonfungiblePositionManager, IUniswapV3Pool } from "../src/interfaces/IUniswapV3.sol";
import { HedgeReactive } from "../src/reactive/HedgeReactive.sol";
import { Addresses } from "./Addresses.sol";

/// @notice Shared deployment record: deployments/<DEPLOYMENT>.json (default "mainnet").
abstract contract DeployBase is Script {
    function _file() internal view returns (string memory) {
        return string.concat(vm.projectRoot(), "/deployments/", vm.envOr("DEPLOYMENT", string("mainnet")), ".json");
    }

    function _read(string memory key) internal view returns (address) {
        string memory json = vm.readFile(_file());
        return vm.parseJsonAddress(json, string.concat(".", key));
    }

    function _readBytes32(string memory key) internal view returns (bytes32) {
        string memory json = vm.readFile(_file());
        return vm.parseJsonBytes32(json, string.concat(".", key));
    }

    function _write(string memory key, address value) internal {
        vm.writeJson(vm.toString(value), _file(), string.concat(".", key));
    }

    function _writeBytes32(string memory key, bytes32 value) internal {
        vm.writeJson(vm.toString(value), _file(), string.concat(".", key));
    }

    function _key() internal view returns (uint256) {
        return vm.envUint("PRIVATE_KEY");
    }
}

/// @notice Step 1, Reactive mainnet: HedgeReactive funded with REACT (REACT_FUNDING, default 5 REACT).
contract DeployReactive is DeployBase {
    function run() external returns (HedgeReactive rc) {
        require(
            block.chainid == Addresses.REACTIVE_MAINNET || block.chainid == Addresses.REACTIVE_LASNA, "not Reactive"
        );
        require(Addresses.REACTIVE_SYSTEM.code.length > 0, "system contract missing");
        uint256 destChainId = vm.envOr("DEST_CHAIN_ID", Addresses.HYPEREVM);
        uint256 funding = vm.envOr("REACT_FUNDING", uint256(5 ether));
        vm.startBroadcast(_key());
        rc = new HedgeReactive{ value: funding }(destChainId, Addresses.CRON10000);
        vm.stopBroadcast();
        require(rc.destChainId() == destChainId && rc.cronTopic() == Addresses.CRON10000, "config");
        _write("reactive", address(rc));
        console2.log("HedgeReactive", address(rc));
    }
}

/// @notice Step 2, HyperEVM: verify and record the HedgerFactory deployed with `forge create` (see deploy-mainnet.sh).
/// @dev The factory constructor reads the perpAssetInfo precompile, which exists only on HyperEVM nodes, so it cannot run
///      in forge script's local simulation. This script checks the deployed factory before anything depends on it:
///      every Hedger pins `callbackSender` immutably, so a wrong reactive address means redeploying.
contract VerifyHedgerFactory is DeployBase {
    function run() external {
        require(block.chainid == Addresses.HYPEREVM, "not HyperEVM");
        HedgerFactory factory = HedgerFactory(payable(vm.envAddress("HEDGER_FACTORY")));
        address reactive = _read("reactive");
        require(reactive != address(0), "deploy HedgeReactive first");
        require(address(factory).code.length > 0, "factory not deployed");
        require(factory.callbackProxy() == Addresses.HYPEREVM_CALLBACK_PROXY, "proxy");
        require(factory.reactive() == reactive, "callback sender");
        require(address(factory.usdc()) == Addresses.HYPEREVM_USDC, "usdc");
        require(factory.coreDepositWallet() == Addresses.HYPEREVM_CORE_DEPOSIT_WALLET, "core deposit wallet");
        require(factory.asset() == Addresses.ETH_PERP && factory.szDecimals() == 4, "ETH perp");
        require(factory.maxMarginUsdc() == Addresses.MAX_MARGIN_USDC, "margin cap");
        require(factory.INIT_CODE_HASH() == keccak256(type(HyperHedger).creationCode), "init code hash");
        _write("hedgerFactory", address(factory));
        _writeBytes32("hedgerInitCodeHash", factory.INIT_CODE_HASH());
        console2.log("HedgerFactory verified", address(factory));
    }
}

/// @notice Step 3, Base: StrategyVault pinned to the HyperEVM factory and Hedger init code hash.
contract DeployVault is DeployBase {
    function run() external returns (StrategyVault vault) {
        require(block.chainid == Addresses.BASE, "not Base");
        address factory = _read("hedgerFactory");
        bytes32 initHash = _readBytes32("hedgerInitCodeHash");
        require(initHash == keccak256(type(HyperHedger).creationCode), "init code hash differs from this build");
        require(INonfungiblePositionManager(Addresses.BASE_NPM).factory() == Addresses.BASE_UNI_FACTORY, "npm");
        IUniswapV3Pool pool = IUniswapV3Pool(Addresses.BASE_WETH_USDC_500);
        require(pool.token0() == Addresses.BASE_WETH && pool.token1() == Addresses.BASE_USDC, "token order");
        address admin = vm.envAddress("ADMIN");
        vm.startBroadcast(_key());
        vault = new StrategyVault(
            StrategyVault.Config({
                npm: Addresses.BASE_NPM,
                hedgeToken: Addresses.BASE_WETH,
                quoteToken: Addresses.BASE_USDC,
                hedgerFactory: factory,
                hedgerInitCodeHash: initHash,
                maxLpValue: Addresses.MAX_LP_VALUE_USDC,
                admin: admin,
                guardian: vm.envOr("GUARDIAN", admin),
                treasury: vm.envOr("TREASURY", admin),
                feeBps: uint16(vm.envOr("FEE_BPS", uint256(1000)))
            })
        );
        vm.stopBroadcast();
        _write("vault", address(vault));
        console2.log("StrategyVault", address(vault));
    }
}

/// @notice Step 4, Reactive mainnet: trust the vault (one shot) and subscribe to its events.
contract InitVaults is DeployBase {
    function run() external {
        require(block.chainid == Addresses.REACTIVE_MAINNET || block.chainid == Addresses.REACTIVE_LASNA, "not Reactive");
        HedgeReactive rc = HedgeReactive(payable(_read("reactive")));
        HedgeReactive.VaultConfig[] memory cfg = new HedgeReactive.VaultConfig[](1);
        cfg[0] = HedgeReactive.VaultConfig({
            chainId: vm.envOr("ORIGIN_CHAIN_ID", Addresses.BASE),
            vault: _read("vault"),
            npm: vm.envOr("ORIGIN_NPM", Addresses.BASE_NPM)
        });
        vm.startBroadcast(_key());
        rc.initVaults(cfg);
        vm.stopBroadcast();
        require(rc.vaultsInitialized(), "init");
        console2.log("vault trusted", cfg[0].vault);
    }
}
