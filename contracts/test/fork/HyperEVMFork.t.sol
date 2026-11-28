// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Vm } from "forge-std/Test.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { PrecompileLib } from "@hyper-evm-lib/src/PrecompileLib.sol";
import { CoreSimulatorLib } from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";

import { HedgeEngine } from "../../src/hyperevm/HedgeEngine.sol";
import { HedgerFactory } from "../../src/hyperevm/HedgerFactory.sol";
import { HyperHedger } from "../../src/hyperevm/HyperHedger.sol";
import { HedgerParams } from "../../src/interfaces/IHedgeEngine.sol";
import { CoreReader } from "../../src/lib/CoreReader.sol";
import { DeltaMath } from "../../src/lib/DeltaMath.sol";
import { Bind, HedgeKind, HedgeTarget } from "../../src/lib/HedgeTypes.sol";
import { PxSz } from "../../src/lib/PxSz.sol";
import { HarnessBase } from "../harness/HarnessBase.sol";

/// @notice HyperEVM mainnet fork with hyper-evm-lib's CoreSimulator reading live HyperCore state: real USDC, real
///         CoreDepositWallet, real perp metadata and oracle price, and the real Reactive callback proxy address.
contract HyperEVMForkTest is HarnessBase {
    address internal constant PROXY = 0x754120EC7a6eF81E4c5c835AA603C63Da64693E6;
    address internal constant USDC = 0xb88339CB7199b77E23DB6E890353E22632Ba630f;
    address internal constant CORE_DEPOSIT_WALLET = 0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24;

    HedgerFactory internal factory;
    HyperHedger internal hedger;
    address internal rvm = makeAddr("hedge reactive");
    address internal user = makeAddr("user");
    uint64 internal seq;

    function setUp() public {
        vm.createSelectFork(vm.envOr("HYPEREVM_RPC_URL", string("https://rpc.hyperliquid.xyz/evm")));
        assertEq(block.chainid, 999);
        hyperCore = CoreSimulatorLib.init();
        hyperCore.setPerpMakerFee(0);
        factory = new HedgerFactory(PROXY, rvm, USDC, CORE_DEPOSIT_WALLET, ETH_PERP, keccak256("ETH"), 50e6);
    }

    function _params() internal pure returns (HedgerParams memory) {
        return HedgerParams({ maxLevX100: 300, maxSlipBps: 50, divergenceBps: 75, maxOrdersPerHour: 60, inflightTtl: 10 });
    }

    function _create(uint64 usdcAmount) internal {
        deal(USDC, user, usdcAmount);
        vm.deal(user, 1 ether);
        vm.startPrank(user);
        IERC20(USDC).approve(address(factory), usdcAmount);
        hedger = HyperHedger(
            payable(
                factory.create{ value: 0.2 ether }(
                    Bind({ originChainId: 8453, vault: address(0xBA5E), tokenId: 1, owner: user }), usdcAmount, _params()
                )
            )
        );
        vm.stopPrank();
    }

    function _target(uint8 kind, uint128 liq) internal view returns (HedgeTarget memory t) {
        (bool ok, uint64 raw) = CoreReader.oraclePx(ETH_PERP);
        require(ok, "oracle");
        uint160 s = DeltaMath.sqrtPriceFromUsd6(PxSz.oracleToUsd6(raw, 4));
        int24 tick = TickMath.getTickAtSqrtPrice(s);
        t.kind = kind;
        t.liquidity = liq;
        t.sqrtPaX96 = TickMath.getSqrtPriceAtTick(tick - 1_000);
        t.sqrtPbX96 = TickMath.getSqrtPriceAtTick(tick + 500);
        t.hedgeBps = 6_500;
        t.bandSz = 750_000;
        t.maxSlipBps = 50;
        t.maxLevX100 = 300;
        t.refSqrtPX96 = s;
        t.target = DeltaMath.targetSz(liq, t.sqrtPaX96, t.sqrtPbX96, s, 6_500);
    }

    function test_fork_factoryReadsLivePerpMetadata() public view {
        assertEq(factory.szDecimals(), 4);
        assertEq(factory.asset(), 1);
        (bool ok, uint64 raw) = CoreReader.oraclePx(ETH_PERP);
        assertTrue(ok);
        assertGt(raw, 10_000, "ETH above $100");
    }

    function test_fork_depositHedgeCloseAndWithdrawToOwner() public {
        _create(30e6);
        // The EVM -> Core deposit is processed with the next block; the account is created by it.
        CoreSimulatorLib.nextBlock();
        assertTrue(PrecompileLib.coreUserExists(address(hedger)), "HyperCore account exists");
        uint64 spot = PrecompileLib.spotBalance(address(hedger), 0).total;
        assertEq(spot, 30e8 - 1e8, "30 USDC minus the 1 USDC activation fee");
        CoreSimulatorLib.forcePerpLeverage(address(hedger), ETH_PERP, 20);
        // Simulator quirk: for accounts absent at the fork block, the first perp order lazily resets the perp balance
        // to zero, erasing a class transfer made in the same block. Mark the dex initialized at its true balance (0).
        CoreSimulatorLib.forcePerpBalance(address(hedger), 0);

        // First hedge, delivered by the real callback proxy address: margin moves to perp and an IOC short is sent.
        HedgeTarget memory t = _target(HedgeKind.REGISTER, 3e13);
        bytes32 id = hedger.strategyId();
        vm.prank(PROXY);
        hedger.applyHedge(rvm, id, ++seq, t);
        CoreSimulatorLib.nextBlock();
        int64 szi = PrecompileLib.position(address(hedger), ETH_PERP).szi;
        assertLt(szi, 0, "short opened at the live oracle price");

        // Owner closes without Reactive.
        vm.prank(user);
        factory.ownerClose(address(hedger));
        CoreSimulatorLib.nextBlock();
        assertEq(PrecompileLib.position(address(hedger), ETH_PERP).szi, 0, "flat");

        // perp -> spot -> EVM -> owner.
        uint256 before = IERC20(USDC).balanceOf(user);
        vm.prank(user);
        factory.withdrawMargin{ value: 0.01 ether }(address(hedger), 20e6);
        CoreSimulatorLib.nextBlock();
        assertEq(IERC20(USDC).balanceOf(address(hedger)), 20e6, "USDC landed on the hedger's EVM balance");
        hedger.sweep(USDC);
        assertEq(IERC20(USDC).balanceOf(user), before + 20e6, "owner received USDC");
    }

    function test_fork_onlyRealProxyWithTheBoundReactive() public {
        _create(10e6);
        HedgeTarget memory t = _target(HedgeKind.SWAP, 3e13);
        bytes32 id = hedger.strategyId();
        address other = makeAddr("other reactive");
        vm.expectRevert();
        hedger.applyHedge(rvm, id, 1, t);
        vm.prank(PROXY);
        vm.expectRevert();
        hedger.applyHedge(other, id, 1, t);
        assertEq(address(hedger._SERVICE_PROVIDER()), PROXY);
        assertEq(hedger._CALLBACK_SENDER(), rvm);
    }

    function test_fork_heartbeatSnapshotsLiveState() public {
        _create(30e6);
        CoreSimulatorLib.nextBlock();
        CoreSimulatorLib.forcePerpLeverage(address(hedger), ETH_PERP, 20);
        HedgeTarget memory t = _target(HedgeKind.HEARTBEAT, 3e13);
        t.refSqrtPX96 = 0;
        bytes32 id = hedger.strategyId();
        vm.recordLogs();
        vm.prank(PROXY);
        hedger.heartbeat(rvm, id, ++seq, t);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool snap;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(factory) && logs[i].topics[0] == HedgeEngine.Snapshot.selector) snap = true;
        }
        assertTrue(snap);
        assertEq(factory.stateOf(address(hedger)).lastHeartbeatAt, block.timestamp);
    }
}
