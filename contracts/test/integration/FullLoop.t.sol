// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Vm } from "forge-std/Test.sol";
import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";

import { StrategyVault } from "../../src/base/StrategyVault.sol";
import { HedgeEngine } from "../../src/hyperevm/HedgeEngine.sol";
import { HedgerFactory } from "../../src/hyperevm/HedgerFactory.sol";
import { HyperHedger } from "../../src/hyperevm/HyperHedger.sol";
import { IHedgerCallbacks } from "../../src/interfaces/IHedgerCallbacks.sol";
import { HedgerParams } from "../../src/interfaces/IHedgeEngine.sol";
import { DeltaMath } from "../../src/lib/DeltaMath.sol";
import { Bind, HedgeParams, HedgeTarget, RejectReason } from "../../src/lib/HedgeTypes.sol";
import { PxSz } from "../../src/lib/PxSz.sol";
import { HedgeReactive } from "../../src/reactive/HedgeReactive.sol";
import { HarnessBase } from "../harness/HarnessBase.sol";
import { MockCallbackProxy } from "../harness/MockCallbackProxy.sol";
import { MockCoreDepositWallet } from "../harness/MockCoreDepositWallet.sol";
import { MockERC20, MockFactory, MockNPM, MockPool } from "../harness/Mocks.sol";

/// @notice Vault event -> HedgeReactive -> callback proxy -> HyperHedger -> CoreWriter -> simulated HyperCore fill.
contract FullLoopTest is HarnessBase {
    int24 internal constant TL = -203_000;
    int24 internal constant TU = -201_500;
    int24 internal constant T_MID = -202_254;
    uint128 internal constant L = 3e13;
    uint256 internal constant GAS = 5_000_000;

    // origin chain
    MockERC20 internal weth;
    MockERC20 internal usdcBase;
    MockPool internal pool;
    MockNPM internal npm;
    StrategyVault internal vault;
    // reactive
    HedgeReactive internal rc;
    // destination
    MockCallbackProxy internal proxy;
    HedgerFactory internal factory;
    MockERC20 internal usdcHyper;

    address internal deployer = makeAddr("deployer");
    address internal user = makeAddr("user");
    address internal attacker = makeAddr("attacker");

    function setUp() public {
        vm.warp(1_800_000_000);
        _etchSystem();
        uint160 s = TickMath.getSqrtPriceAtTick(T_MID);
        _initCore(_rawFromSqrt(s));

        vm.startPrank(deployer);
        rc = new HedgeReactive(999, CRON10000);
        proxy = new MockCallbackProxy();
        usdcHyper = new MockERC20("USDC", "USDC", 6);
        MockCoreDepositWallet wallet = new MockCoreDepositWallet(usdcHyper);
        factory = new HedgerFactory(address(proxy), address(rc), address(usdcHyper), address(wallet), ETH_PERP, keccak256("ETH"), 50e6);

        weth = new MockERC20("WETH", "WETH", 18);
        usdcBase = new MockERC20("USDC", "USDC", 6);
        pool = new MockPool(address(weth), address(usdcBase), 500, s);
        MockFactory uni = new MockFactory();
        uni.setPool(address(weth), address(usdcBase), 500, address(pool));
        npm = new MockNPM(address(uni));
        vault = new StrategyVault(
            StrategyVault.Config({
                npm: address(npm),
                hedgeToken: address(weth),
                quoteToken: address(usdcBase),
                hedgerFactory: address(factory),
                hedgerInitCodeHash: factory.INIT_CODE_HASH(),
                maxLpValue: 100e6,
                admin: deployer,
                guardian: deployer,
                treasury: deployer,
                feeBps: 1000
            })
        );
        HedgeReactive.VaultConfig[] memory cfg = new HedgeReactive.VaultConfig[](1);
        cfg[0] = HedgeReactive.VaultConfig({ chainId: block.chainid, vault: address(vault), npm: address(npm) });
        _callAndAbsorb(address(rc), abi.encodeCall(HedgeReactive.initVaults, (cfg)));
        vm.stopPrank();
    }

    // ------------------------------------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------------------------------------

    /// @dev Oracle raw price (USD x 100 for szDecimals 4) matching a pool sqrt price.
    function _rawFromSqrt(uint160 s) internal pure returns (uint64) {
        return uint64(DeltaMath.priceUsd6(s) / 1e4);
    }

    function _params() internal pure returns (HedgeParams memory) {
        return HedgeParams({ hedgeBps: 6_500, bandSz: 750_000, cooldown: 30, maxSlipBps: 50, maxLevX100: 300, closeOnPause: false });
    }

    /// @dev Runs an origin-chain call, delivers its logs to the reactive contract, relays callbacks, settles Core.
    function _loop(address who, address target, bytes memory data) internal returns (uint256 callbacks) {
        vm.recordLogs();
        vm.prank(who);
        (bool ok, bytes memory ret) = target.call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
        _dispatch(IReactive(payable(address(rc))), block.chainid, vm.getRecordedLogs());
        (callbacks,) = _relay(proxy, GAS);
        _nextBlock();
    }

    function _setUpUser() internal returns (uint256 tokenId, bytes32 id, HyperHedger hedger) {
        tokenId = npm.mintPosition(user, address(weth), address(usdcBase), 500, TL, TU, L);
        id = vault.strategyId(tokenId, user);
        vm.prank(user);
        hedger = HyperHedger(
            payable(
                factory.create(
                    Bind({ originChainId: block.chainid, vault: address(vault), tokenId: tokenId, owner: user }),
                    0,
                    HedgerParams({ maxLevX100: 300, maxSlipBps: 50, divergenceBps: 75, maxOrdersPerHour: 60, inflightTtl: 10 })
                )
            )
        );
        _fundCoreAccount(address(hedger), 50e6);
        assertEq(vault.hedgerFor(id), address(hedger), "vault pins the CREATE2 hedger");
        vm.prank(user);
        npm.approve(address(vault), tokenId);
    }

    function _expected(uint160 s) internal pure returns (int256) {
        int64 t = DeltaMath.targetSz(L, TickMath.getSqrtPriceAtTick(TL), TickMath.getSqrtPriceAtTick(TU), s, 6_500);
        return -int256(PxSz.roundSzDown(uint256(uint64(t)), 4));
    }

    // ------------------------------------------------------------------------------------------------
    // Lifecycle
    // ------------------------------------------------------------------------------------------------

    function test_fullLoop_registerSwapPauseResumeCloseWithdraw() public {
        (uint256 tokenId, bytes32 id, HyperHedger hedger) = _setUpUser();
        uint160 s0 = TickMath.getSqrtPriceAtTick(T_MID);

        // Register: first hedge fires from the registry event.
        assertEq(_loop(user, address(vault), abi.encodeCall(vault.register, (tokenId, _params()))), 1);
        int256 opened = int256(_szi(address(hedger))) * 1e4;
        assertApproxEqAbs(opened, _expected(s0), 1e4, "short = 65% of LP token0");
        assertLt(opened, 0);
        assertEq(factory.stateOf(address(hedger)).lastSeq, 1);

        // Price falls ~2.5%: LP holds more ETH, the short grows.
        vm.warp(block.timestamp + 31);
        uint160 s1 = TickMath.getSqrtPriceAtTick(T_MID - 500);
        _setPx(_rawFromSqrt(s1));
        assertEq(_loop(user, address(pool), abi.encodeCall(pool.swapTo, (s1))), 1);
        int256 grown = int256(_szi(address(hedger))) * 1e4;
        assertLt(grown, opened, "short increased");
        assertApproxEqAbs(grown, _expected(s1), 1e4);

        // Swaps inside the band do nothing.
        assertEq(_loop(user, address(pool), abi.encodeCall(pool.swapTo, (s1 + 1))), 0);

        // Pause: reduce-only, swap subscription dropped.
        assertEq(_loop(user, address(vault), abi.encodeCall(vault.pause, (id))), 1);
        assertEq(uint8(factory.effectiveMode(address(hedger))), uint8(HedgeEngine.Mode.ReduceOnly));
        assertFalse(_isSub(address(rc), block.chainid, address(pool), uint256(0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67), REACTIVE_IGNORE));

        // Resume at the original price: the short shrinks back.
        vm.warp(block.timestamp + 31);
        _setPx(_rawFromSqrt(s0));
        pool.setPrice(s0);
        assertEq(_loop(user, address(vault), abi.encodeCall(vault.resume, (id))), 1);
        assertEq(uint8(factory.effectiveMode(address(hedger))), uint8(HedgeEngine.Mode.Active));
        assertApproxEqAbs(int256(_szi(address(hedger))) * 1e4, _expected(s0), 1e4);

        // Close: flat on HyperCore.
        assertEq(_loop(user, address(vault), abi.encodeCall(vault.close, (id))), 1);
        assertEq(_szi(address(hedger)), 0, "flat");

        // Withdraw: NFT back to the owner.
        vm.prank(user);
        vault.withdraw(id);
        assertEq(npm.ownerOf(tokenId), user);
        assertEq(factory.stateOf(address(hedger)).lastSeq, 5, "register, swap, pause, resume, close");
    }

    function test_fullLoop_withdrawWithoutCloseStillFlattens() public {
        (uint256 tokenId, bytes32 id, HyperHedger hedger) = _setUpUser();
        _loop(user, address(vault), abi.encodeCall(vault.register, (tokenId, _params())));
        assertLt(_szi(address(hedger)), 0);
        assertEq(_loop(user, address(vault), abi.encodeCall(vault.withdraw, (id))), 1);
        assertEq(_szi(address(hedger)), 0);
        assertEq(npm.ownerOf(tokenId), user);
    }

    function test_fullLoop_heartbeatReconcilesAfterRejectedOrder() public {
        (uint256 tokenId,, HyperHedger hedger) = _setUpUser();
        // The first order does not fill (market moves away before execution).
        vm.recordLogs();
        vm.prank(user);
        vault.register(tokenId, _params());
        _dispatch(IReactive(payable(address(rc))), block.chainid, vm.getRecordedLogs());
        _relay(proxy, GAS);
        uint64 raw = _rawFromSqrt(TickMath.getSqrtPriceAtTick(T_MID));
        hyperCore.setMarkPx(ETH_PERP, raw / 2);
        _nextBlock();
        assertEq(_szi(address(hedger)), 0, "order missed");
        _setPx(raw);
        // Heartbeat after the inflight TTL re-sends the target.
        vm.warp(block.timestamp + 3 hours);
        (bool ok,) = _react(IReactive(payable(address(rc))), _cronRecord());
        assertTrue(ok);
        _relay(proxy, GAS);
        _nextBlock();
        assertLt(_szi(address(hedger)), 0, "reconciled");
    }

    // ------------------------------------------------------------------------------------------------
    // Attacks
    // ------------------------------------------------------------------------------------------------

    /// @dev An attacker's strategy is bound to the attacker's own Hedger address; it can never reach the victim's.
    function test_crossBinding_attackerCannotDriveVictimHedger() public {
        (uint256 tokenId,, HyperHedger victim) = _setUpUser();
        _loop(user, address(vault), abi.encodeCall(vault.register, (tokenId, _params())));
        int64 before = _szi(address(victim));

        uint256 evilToken = npm.mintPosition(attacker, address(weth), address(usdcBase), 500, TL, TU, L);
        vm.startPrank(attacker);
        npm.approve(address(vault), evilToken);
        vm.recordLogs();
        bytes32 evilId = vault.register(evilToken, _params());
        vm.stopPrank();
        _dispatch(IReactive(payable(address(rc))), block.chainid, vm.getRecordedLogs());
        CallbackReq[] memory reqs = _drain();
        assertEq(reqs.length, 1);
        assertTrue(reqs[0].recipient != address(victim), "routed to the attacker's own hedger address");
        assertEq(reqs[0].recipient, vault.hedgerFor(evilId));

        // Forcing the attacker's payload onto the victim through the real proxy is rejected by the binding check.
        assertTrue(proxy.deliver(address(rc), address(victim), reqs[0].payload, GAS));
        _nextBlock();
        assertEq(_szi(address(victim)), before);
    }

    function test_replayedCallbackIsNoop() public {
        (uint256 tokenId,, HyperHedger hedger) = _setUpUser();
        vm.recordLogs();
        vm.prank(user);
        vault.register(tokenId, _params());
        _dispatch(IReactive(payable(address(rc))), block.chainid, vm.getRecordedLogs());
        CallbackReq[] memory reqs = _drain();
        proxy.deliver(reqs[0].sender, reqs[0].recipient, reqs[0].payload, GAS);
        _nextBlock();
        int64 once = _szi(address(hedger));
        vm.warp(block.timestamp + 60);
        proxy.deliver(reqs[0].sender, reqs[0].recipient, reqs[0].payload, GAS);
        _nextBlock();
        assertEq(_szi(address(hedger)), once, "duplicate callback did not trade");
    }

    function test_paramsCannotBeInjectedOnReactive() public {
        // The reactive owner has no function that touches strategies; only vault events do.
        (uint256 tokenId, bytes32 id,) = _setUpUser();
        _loop(user, address(vault), abi.encodeCall(vault.register, (tokenId, _params())));
        HedgeReactive.Strategy memory before = rc.getStrategy(id);
        vm.startPrank(deployer);
        rc.pause();
        rc.unpause();
        vm.stopPrank();
        HedgeReactive.Strategy memory afterOwner = rc.getStrategy(id);
        assertEq(afterOwner.hedgeBps, before.hedgeBps);
        assertEq(afterOwner.liquidity, before.liquidity);
        assertEq(afterOwner.hedger, before.hedger);
        assertEq(afterOwner.hedgedSz, before.hedgedSz);
    }
}
