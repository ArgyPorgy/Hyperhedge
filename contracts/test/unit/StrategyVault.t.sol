// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Test, Vm } from "forge-std/Test.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";

import { StrategyVault } from "../../src/base/StrategyVault.sol";
import { IStrategyVaultEvents } from "../../src/interfaces/IStrategyVaultEvents.sol";
import { DeltaMath } from "../../src/lib/DeltaMath.sol";
import { HedgeParams, StrategyIdLib } from "../../src/lib/HedgeTypes.sol";
import { MockERC20, MockFactory, MockNPM, MockPool } from "../harness/Mocks.sol";

contract StrategyVaultTest is Test {
    int24 internal constant TL = -203_000;
    int24 internal constant TU = -201_500;
    int24 internal constant T_MID = -202_254;
    uint128 internal constant L = 3e13; // ~$89 at $1,647
    address internal constant HEDGER_FACTORY = address(0xF00D);
    bytes32 internal constant INIT_HASH = keccak256("hedger init code");

    MockERC20 internal weth;
    MockERC20 internal usdc;
    MockPool internal pool;
    MockFactory internal uniFactory;
    MockNPM internal npm;
    StrategyVault internal vault;

    address internal user = makeAddr("user");
    address internal other = makeAddr("other");
    address internal admin = makeAddr("admin");
    address internal guardian = makeAddr("guardian");
    address internal treasury = makeAddr("treasury");

    function setUp() public {
        vm.warp(1_800_000_000);
        weth = new MockERC20("Wrapped Ether", "WETH", 18);
        usdc = new MockERC20("USD Coin", "USDC", 6);
        pool = new MockPool(address(weth), address(usdc), 500, TickMath.getSqrtPriceAtTick(T_MID));
        uniFactory = new MockFactory();
        uniFactory.setPool(address(weth), address(usdc), 500, address(pool));
        npm = new MockNPM(address(uniFactory));
        vault = _deployVault(treasury, 1000);
    }

    function _deployVault(address treasury_, uint16 feeBps) internal returns (StrategyVault) {
        return new StrategyVault(
            StrategyVault.Config({
                npm: address(npm),
                hedgeToken: address(weth),
                quoteToken: address(usdc),
                hedgerFactory: HEDGER_FACTORY,
                hedgerInitCodeHash: INIT_HASH,
                maxLpValue: 100e6,
                admin: admin,
                guardian: guardian,
                treasury: treasury_,
                feeBps: feeBps
            })
        );
    }

    function _params() internal pure returns (HedgeParams memory) {
        return HedgeParams({
            hedgeBps: 6_500,
            bandSz: 1_000_000,
            cooldown: 60,
            maxSlipBps: 30,
            maxLevX100: 300,
            closeOnPause: false
        });
    }

    function _mint(address to, uint128 liq) internal returns (uint256) {
        return npm.mintPosition(to, address(weth), address(usdc), 500, TL, TU, liq);
    }

    function _register(address who, uint128 liq) internal returns (uint256 tokenId, bytes32 id) {
        tokenId = _mint(who, liq);
        vm.startPrank(who);
        npm.approve(address(vault), tokenId);
        id = vault.register(tokenId, _params());
        vm.stopPrank();
    }

    // ------------------------------------------------------------------------------------------------
    // Registration
    // ------------------------------------------------------------------------------------------------

    function test_register_custodyEventAndBinding() public {
        uint256 tokenId = _mint(user, L);
        vm.prank(user);
        npm.approve(address(vault), tokenId);
        bytes32 expectedId = StrategyIdLib.compute(block.chainid, address(vault), tokenId, user);
        address expectedHedger = address(
            uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), HEDGER_FACTORY, expectedId, INIT_HASH))))
        );
        vm.expectEmit(true, true, false, true, address(vault));
        emit IStrategyVaultEvents.StrategyRegistered(
            expectedId,
            user,
            address(pool),
            tokenId,
            L,
            TL,
            TU,
            expectedHedger,
            _params(),
            TickMath.getSqrtPriceAtTick(T_MID)
        );
        vm.prank(user);
        bytes32 id = vault.register(tokenId, _params());
        assertEq(id, expectedId);
        assertEq(npm.ownerOf(tokenId), address(vault));
        assertEq(vault.hedgerFor(id), expectedHedger);
        assertEq(vault.poolStrategyCount(address(pool)), 1);
        assertEq(vault.strategiesOf(user)[0], id);
        StrategyVault.Strategy memory st = vault.getStrategy(id);
        assertEq(st.owner, user);
        assertEq(uint8(st.status), uint8(StrategyVault.Status.Active));
        assertEq(st.pool, address(pool));
    }

    function test_register_rejectsUnsupportedPair() public {
        MockERC20 dai = new MockERC20("Dai", "DAI", 18);
        uint256 tokenId = npm.mintPosition(user, address(weth), address(dai), 500, TL, TU, L);
        vm.prank(user);
        vm.expectRevert(StrategyVault.UnsupportedPair.selector);
        vault.register(tokenId, _params());
    }

    function test_register_rejectsUnknownPoolAndEmptyPosition() public {
        uint256 noPool = npm.mintPosition(user, address(weth), address(usdc), 3000, TL, TU, L);
        vm.prank(user);
        vm.expectRevert(StrategyVault.UnknownPool.selector);
        vault.register(noPool, _params());
        uint256 empty = _mint(user, 0);
        vm.prank(user);
        vm.expectRevert(StrategyVault.NoLiquidity.selector);
        vault.register(empty, _params());
    }

    function test_register_validatesParams() public {
        uint256 tokenId = _mint(user, L);
        vm.startPrank(user);
        npm.approve(address(vault), tokenId);
        HedgeParams memory p = _params();
        p.hedgeBps = 10_001;
        vm.expectRevert(StrategyVault.BadParams.selector);
        vault.register(tokenId, p);
        p = _params();
        p.cooldown = 5;
        vm.expectRevert(StrategyVault.BadParams.selector);
        vault.register(tokenId, p);
        p = _params();
        p.maxSlipBps = 0;
        vm.expectRevert(StrategyVault.BadParams.selector);
        vault.register(tokenId, p);
        p = _params();
        p.maxSlipBps = 301;
        vm.expectRevert(StrategyVault.BadParams.selector);
        vault.register(tokenId, p);
        p = _params();
        p.maxLevX100 = 99;
        vm.expectRevert(StrategyVault.BadParams.selector);
        vault.register(tokenId, p);
        p = _params();
        p.maxLevX100 = 1001;
        vm.expectRevert(StrategyVault.BadParams.selector);
        vault.register(tokenId, p);
        vm.stopPrank();
    }

    function test_register_bandMustBeAtLeast12Usd() public {
        uint256 tokenId = _mint(user, L);
        vm.startPrank(user);
        npm.approve(address(vault), tokenId);
        HedgeParams memory p = _params();
        p.bandSz = 600_000; // 0.006 ETH ~ $9.9
        vm.expectRevert(StrategyVault.BandTooSmall.selector);
        vault.register(tokenId, p);
        p.bandSz = 730_000; // ~$12.02
        vault.register(tokenId, p);
        vm.stopPrank();
    }

    function test_register_lpValueCap() public {
        uint256 tokenId = _mint(user, L * 2); // ~$178 > $100
        vm.startPrank(user);
        npm.approve(address(vault), tokenId);
        vm.expectRevert(StrategyVault.LpCap.selector);
        vault.register(tokenId, _params());
        vm.stopPrank();
        uint256 value = vault.positionValue(_mint(user, L));
        assertApproxEqRel(value, 89e6, 0.05e18);
    }

    function test_register_poolCap() public {
        for (uint256 i; i < 32; ++i) {
            _register(user, L);
        }
        uint256 tokenId = _mint(user, L);
        vm.startPrank(user);
        npm.approve(address(vault), tokenId);
        vm.expectRevert(StrategyVault.PoolFull.selector);
        vault.register(tokenId, _params());
        vm.stopPrank();
    }

    function test_register_blockedByGuardian() public {
        vm.prank(guardian);
        vault.setRegistrationsBlocked(true);
        uint256 tokenId = _mint(user, L);
        vm.prank(user);
        vm.expectRevert(StrategyVault.RegistrationsAreBlocked.selector);
        vault.register(tokenId, _params());
    }

    function test_unsolicitedNftRejected() public {
        uint256 tokenId = _mint(user, L);
        vm.prank(user);
        vm.expectRevert(StrategyVault.UnsolicitedNft.selector);
        npm.safeTransferFrom(user, address(vault), tokenId);
    }

    function test_register_requiresOwnershipOfNft() public {
        uint256 tokenId = _mint(user, L);
        vm.prank(other);
        vm.expectRevert();
        vault.register(tokenId, _params());
    }

    // ------------------------------------------------------------------------------------------------
    // Lifecycle
    // ------------------------------------------------------------------------------------------------

    function test_updateParams_ownerOnlyAndEmits() public {
        (, bytes32 id) = _register(user, L);
        HedgeParams memory p = _params();
        p.hedgeBps = 5_000;
        vm.expectEmit(true, false, false, true, address(vault));
        emit IStrategyVaultEvents.StrategyUpdated(id, L, p, TickMath.getSqrtPriceAtTick(T_MID));
        vm.prank(user);
        vault.updateParams(id, p);
        vm.prank(other);
        vm.expectRevert(StrategyVault.NotStrategyOwner.selector);
        vault.updateParams(id, p);
    }

    function test_pauseResumeClose() public {
        (, bytes32 id) = _register(user, L);
        vm.startPrank(user);
        vm.expectEmit(true, false, false, false, address(vault));
        emit IStrategyVaultEvents.StrategyPaused(id);
        vault.pause(id);
        vm.expectRevert(StrategyVault.BadStatus.selector);
        vault.pause(id);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IStrategyVaultEvents.StrategyResumed(id, TickMath.getSqrtPriceAtTick(T_MID));
        vault.resume(id);
        vault.close(id);
        assertEq(uint8(vault.getStrategy(id).status), uint8(StrategyVault.Status.Closed));
        assertEq(vault.poolStrategyCount(address(pool)), 0);
        vm.expectRevert(StrategyVault.BadStatus.selector);
        vault.close(id);
        vm.expectRevert(StrategyVault.BadStatus.selector);
        vault.updateParams(id, _params());
        vm.stopPrank();
    }

    function test_withdraw_fromActiveClosesThenReturnsNft() public {
        (uint256 tokenId, bytes32 id) = _register(user, L);
        vm.recordLogs();
        vm.prank(user);
        vault.withdraw(id);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool closed;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == IStrategyVaultEvents.StrategyClosed.selector) closed = true;
        }
        assertTrue(closed, "hedge close requested");
        assertEq(npm.ownerOf(tokenId), user);
        assertEq(uint8(vault.getStrategy(id).status), uint8(StrategyVault.Status.None));
        assertEq(vault.poolStrategyCount(address(pool)), 0);
        // Re-registering the same NFT gives the same id.
        vm.startPrank(user);
        npm.approve(address(vault), tokenId);
        assertEq(vault.register(tokenId, _params()), id);
        vm.stopPrank();
    }

    function test_withdraw_succeedsWhenFeeCollectionReverts() public {
        (uint256 tokenId, bytes32 id) = _register(user, L);
        npm.accrue(tokenId, 1e15, 2e6);
        usdc.setBlocked(true);
        vm.prank(user);
        vault.withdraw(id);
        assertEq(npm.ownerOf(tokenId), user);
    }

    function test_withdraw_skimsFeesWhenPossible() public {
        (uint256 tokenId, bytes32 id) = _register(user, L);
        npm.accrue(tokenId, 1e15, 10e6);
        vm.prank(user);
        vault.withdraw(id);
        assertEq(usdc.balanceOf(treasury), 1e6);
        assertEq(usdc.balanceOf(user), 9e6);
        assertEq(npm.ownerOf(tokenId), user);
    }

    function test_withdraw_onlyOwner() public {
        (, bytes32 id) = _register(user, L);
        vm.prank(other);
        vm.expectRevert(StrategyVault.NotStrategyOwner.selector);
        vault.withdraw(id);
        vm.prank(guardian);
        vm.expectRevert(StrategyVault.NotStrategyOwner.selector);
        vault.withdraw(id);
        vm.prank(admin);
        vm.expectRevert(StrategyVault.NotStrategyOwner.selector);
        vault.withdraw(id);
    }

    function test_collect_skimsTreasuryShare() public {
        (uint256 tokenId, bytes32 id) = _register(user, L);
        npm.accrue(tokenId, 2e15, 20e6);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IStrategyVaultEvents.FeesCollected(id, 2e15, 20e6, 2e14, 2e6);
        vm.prank(user);
        vault.collect(id);
        assertEq(weth.balanceOf(treasury), 2e14);
        assertEq(usdc.balanceOf(treasury), 2e6);
        assertEq(weth.balanceOf(user), 18e14);
        assertEq(usdc.balanceOf(user), 18e6);
    }

    function test_collect_noTreasuryMeansNoFee() public {
        vault = _deployVault(address(0), 1000);
        (uint256 tokenId, bytes32 id) = _register(user, L);
        npm.accrue(tokenId, 0, 10e6);
        vm.prank(user);
        vault.collect(id);
        assertEq(usdc.balanceOf(user), 10e6);
    }

    function test_increaseLiquidity_refundsAndEmits() public {
        (uint256 tokenId, bytes32 id) = _register(user, L);
        weth.mint(user, 1e10);
        usdc.mint(user, 2e6);
        vm.startPrank(user);
        weth.approve(address(vault), 1e10);
        usdc.approve(address(vault), 2e6);
        vault.increaseLiquidity(id, 1e10, 2e6, 0, 0, block.timestamp);
        vm.stopPrank();
        (,,,,,,, uint128 liq,,,,) = npm.positions(tokenId);
        assertEq(liq, L + 1e10 + 1e6);
        assertEq(usdc.balanceOf(user), 1e6, "unused half refunded");
        assertEq(usdc.allowance(address(vault), address(npm)), 0);
    }

    function test_increaseLiquidity_capped() public {
        (, bytes32 id) = _register(user, L);
        weth.mint(user, 1e18);
        vm.startPrank(user);
        weth.approve(address(vault), 1e18);
        vm.expectRevert(StrategyVault.LpCap.selector);
        vault.increaseLiquidity(id, 1e18, 0, 0, 0, block.timestamp);
        vm.stopPrank();
    }

    function test_decreaseLiquidity_feesSkimmedPrincipalNot() public {
        (uint256 tokenId, bytes32 id) = _register(user, L);
        npm.accrue(tokenId, 0, 10e6);
        vm.prank(user);
        (uint256 a0, uint256 a1) = vault.decreaseLiquidity(id, 2e6, 0, 0, block.timestamp);
        assertEq(a0 + a1, 2e6);
        assertEq(usdc.balanceOf(treasury), 1e6, "fee only on collected fees");
        assertEq(usdc.balanceOf(user), 9e6 + a1);
        (,,,,,,, uint128 liq,,,,) = npm.positions(tokenId);
        assertEq(liq, L - 2e6);
    }

    // ------------------------------------------------------------------------------------------------
    // Guardian
    // ------------------------------------------------------------------------------------------------

    function test_guardianPauseLocksResume() public {
        (, bytes32 id) = _register(user, L);
        vm.prank(guardian);
        vault.guardianPause(id);
        assertEq(uint8(vault.getStrategy(id).status), uint8(StrategyVault.Status.Paused));
        vm.prank(user);
        vm.expectRevert(StrategyVault.GuardianLocked.selector);
        vault.resume(id);
        // Owner keeps every exit.
        vm.prank(guardian);
        vault.guardianRelease(id);
        vm.prank(user);
        vault.resume(id);
        vm.prank(other);
        vm.expectRevert(StrategyVault.NotGuardian.selector);
        vault.guardianPause(id);
    }

    // ------------------------------------------------------------------------------------------------
    // Admin
    // ------------------------------------------------------------------------------------------------

    function test_admin_feeTimelockAndCap() public {
        vm.startPrank(admin);
        vm.expectRevert(StrategyVault.FeeTooHigh.selector);
        vault.proposeFeeBps(2001);
        vault.proposeFeeBps(2000);
        vm.expectRevert(StrategyVault.TimelockActive.selector);
        vault.executeFeeBps();
        vm.warp(block.timestamp + 48 hours);
        vault.executeFeeBps();
        assertEq(vault.feeBps(), 2000);
        vm.expectRevert(StrategyVault.NothingPending.selector);
        vault.executeFeeBps();
        vm.stopPrank();
        vm.prank(other);
        vm.expectRevert(StrategyVault.NotAdmin.selector);
        vault.proposeFeeBps(0);
    }

    function test_admin_treasuryGuardianAndCancel() public {
        address t2 = makeAddr("t2");
        address g2 = makeAddr("g2");
        vm.startPrank(admin);
        vault.proposeTreasury(t2);
        vault.proposeGuardian(g2);
        vault.cancelPending(3);
        vm.warp(block.timestamp + 48 hours);
        vault.executeTreasury();
        vm.expectRevert(StrategyVault.NothingPending.selector);
        vault.executeGuardian();
        vm.stopPrank();
        assertEq(vault.treasury(), t2);
        assertEq(vault.guardian(), guardian);
    }

    function test_admin_twoStepTransfer() public {
        address a2 = makeAddr("a2");
        vm.prank(admin);
        vault.transferAdmin(a2);
        vm.prank(other);
        vm.expectRevert(StrategyVault.NotAdmin.selector);
        vault.acceptAdmin();
        vm.prank(a2);
        vault.acceptAdmin();
        assertEq(vault.admin(), a2);
    }

    function test_adminHasNoPathToUserAssets() public {
        (uint256 tokenId, bytes32 id) = _register(user, L);
        vm.startPrank(admin);
        vm.expectRevert(StrategyVault.NotStrategyOwner.selector);
        vault.withdraw(id);
        vm.expectRevert(StrategyVault.NotStrategyOwner.selector);
        vault.collect(id);
        vm.expectRevert(StrategyVault.NotStrategyOwner.selector);
        vault.decreaseLiquidity(id, 1, 0, 0, block.timestamp);
        vm.stopPrank();
        assertEq(npm.ownerOf(tokenId), address(vault));
    }

    function test_constructorRejectsBadConfig() public {
        vm.expectRevert(StrategyVault.FeeTooHigh.selector);
        _deployVault(treasury, 2001);
    }

    function test_hedgerForMatchesMath() public view {
        bytes32 id = keccak256("id");
        address h = vault.hedgerFor(id);
        assertEq(h, address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), HEDGER_FACTORY, id, INIT_HASH))))));
    }

    function test_bandFloorUsesPoolPrice() public pure {
        uint256 px = DeltaMath.priceUsd6(TickMath.getSqrtPriceAtTick(T_MID));
        assertApproxEqRel(px, 1647e6, 0.002e18);
    }
}
