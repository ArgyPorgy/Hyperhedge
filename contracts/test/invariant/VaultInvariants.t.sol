// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Test } from "forge-std/Test.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";

import { StrategyVault } from "../../src/base/StrategyVault.sol";
import { HedgeParams } from "../../src/lib/HedgeTypes.sol";
import { MockERC20, MockFactory, MockNPM, MockPool } from "../harness/Mocks.sol";

/// @notice Random owners register, edit, pause, resume, close, withdraw and collect; the guardian and admin act;
///         token transfers can start failing at any time.
contract VaultHandler is Test {
    int24 internal constant TL = -203_000;
    int24 internal constant TU = -201_500;

    StrategyVault public vault;
    MockNPM public npm;
    MockERC20 public weth;
    MockERC20 public usdc;
    address public pool;
    address public guardian;
    address public admin;
    address public treasury;
    address[3] public users;

    bytes32[] public ids;
    mapping(bytes32 => address) public ownerOfId;
    mapping(bytes32 => uint256) public tokenOfId;
    uint256 public collected0;
    uint256 public collected1;

    constructor(StrategyVault v, MockNPM n, MockERC20 w, MockERC20 u, address p, address g, address a, address t) {
        vault = v;
        npm = n;
        weth = w;
        usdc = u;
        pool = p;
        guardian = g;
        admin = a;
        treasury = t;
        users[0] = address(0x1111);
        users[1] = address(0x2222);
        users[2] = address(0x3333);
    }

    function idsLength() external view returns (uint256) {
        return ids.length;
    }

    function _params(uint256 seed) internal pure returns (HedgeParams memory p) {
        p.hedgeBps = uint16(seed % 10_001);
        p.bandSz = uint64(bound(seed >> 16, 800_000, 5_000_000));
        p.cooldown = uint32(bound(seed >> 80, 10, 86_400));
        p.maxSlipBps = uint16(bound(seed >> 112, 1, 300));
        p.maxLevX100 = uint16(bound(seed >> 128, 100, 1_000));
        p.closeOnPause = (seed >> 144) & 1 == 1;
    }

    function _pick(uint256 seed) internal view returns (bytes32 id, address owner) {
        if (ids.length == 0) return (bytes32(0), address(0));
        id = ids[seed % ids.length];
        owner = ownerOfId[id];
    }

    function register(uint8 userSeed, uint128 liqSeed, uint256 pSeed) external {
        address u = users[userSeed % 3];
        uint256 tokenId = npm.mintPosition(u, address(weth), address(usdc), 500, TL, TU, uint128(bound(liqSeed, 1e12, 3e13)));
        vm.startPrank(u);
        npm.approve(address(vault), tokenId);
        try vault.register(tokenId, _params(pSeed)) returns (bytes32 id) {
            ids.push(id);
            ownerOfId[id] = u;
            tokenOfId[id] = tokenId;
        } catch { }
        vm.stopPrank();
    }

    function update(uint256 seed, uint256 pSeed) external {
        (bytes32 id, address o) = _pick(seed);
        if (o == address(0)) return;
        vm.prank(o);
        try vault.updateParams(id, _params(pSeed)) { } catch { }
    }

    function pause(uint256 seed) external {
        (bytes32 id, address o) = _pick(seed);
        if (o == address(0)) return;
        vm.prank(o);
        try vault.pause(id) { } catch { }
    }

    function resume(uint256 seed) external {
        (bytes32 id, address o) = _pick(seed);
        if (o == address(0)) return;
        vm.prank(o);
        try vault.resume(id) { } catch { }
    }

    function close(uint256 seed) external {
        (bytes32 id, address o) = _pick(seed);
        if (o == address(0)) return;
        vm.prank(o);
        try vault.close(id) { } catch { }
    }

    function withdraw(uint256 seed) external {
        (bytes32 id, address o) = _pick(seed);
        if (o == address(0) || vault.getStrategy(id).status == StrategyVault.Status.None) return;
        vm.prank(o);
        vault.withdraw(id);
        // Re-registration is possible later through `register`; keep the id list as history.
    }

    function accrueAndCollect(uint256 seed, uint64 f0, uint64 f1) external {
        (bytes32 id, address o) = _pick(seed);
        if (o == address(0)) return;
        StrategyVault.Strategy memory st = vault.getStrategy(id);
        if (st.status == StrategyVault.Status.None) return;
        npm.accrue(st.tokenId, f0, f1);
        // Count at accrual: fees left uncollected are skimmed later by withdraw.
        collected0 += f0;
        collected1 += f1;
        vm.prank(o);
        try vault.collect(id) { } catch { }
    }

    function guardianPause(uint256 seed, bool release) external {
        (bytes32 id,) = _pick(seed);
        if (id == bytes32(0)) return;
        vm.prank(guardian);
        if (release) vault.guardianRelease(id);
        else try vault.guardianPause(id) { } catch { }
    }

    function adminFee(uint16 bps) external {
        vm.startPrank(admin);
        vault.proposeFeeBps(uint16(bound(bps, 0, 2000)));
        vm.warp(block.timestamp + 48 hours);
        vault.executeFeeBps();
        vm.stopPrank();
    }

    function breakTokens(bool b) external {
        usdc.setBlocked(b);
    }
}

contract VaultInvariantTest is Test {
    VaultHandler internal handler;
    StrategyVault internal vault;
    MockNPM internal npm;
    MockERC20 internal weth;
    MockERC20 internal usdc;
    MockPool internal pool;
    address internal admin = address(0xAD);
    address internal guardian = address(0x6A);
    address internal treasury = address(0x7E);

    function setUp() public {
        vm.warp(1_800_000_000);
        weth = new MockERC20("WETH", "WETH", 18);
        usdc = new MockERC20("USDC", "USDC", 6);
        pool = new MockPool(address(weth), address(usdc), 500, TickMath.getSqrtPriceAtTick(-202_254));
        MockFactory uni = new MockFactory();
        uni.setPool(address(weth), address(usdc), 500, address(pool));
        npm = new MockNPM(address(uni));
        vault = new StrategyVault(
            StrategyVault.Config({
                npm: address(npm),
                hedgeToken: address(weth),
                quoteToken: address(usdc),
                hedgerFactory: address(0xF00D),
                hedgerInitCodeHash: keccak256("init"),
                maxLpValue: 100e6,
                admin: admin,
                guardian: guardian,
                treasury: treasury,
                feeBps: 1000
            })
        );
        handler = new VaultHandler(vault, npm, weth, usdc, address(pool), guardian, admin, treasury);
        targetContract(address(handler));
    }

    /// @dev Invariant 5: every live or closed strategy can be withdrawn by its owner, in every reachable state.
    function invariant_ownerCanAlwaysWithdraw() public {
        uint256 n = handler.idsLength();
        for (uint256 i; i < n; ++i) {
            bytes32 id = handler.ids(i);
            StrategyVault.Strategy memory st = vault.getStrategy(id);
            if (st.status == StrategyVault.Status.None) continue;
            uint256 snap = vm.snapshotState();
            vm.prank(st.owner);
            (bool ok,) = address(vault).call(abi.encodeCall(StrategyVault.withdraw, (id)));
            bool returned = ok && npm.ownerOf(st.tokenId) == st.owner;
            vm.revertToState(snap);
            assertTrue(returned, "owner withdraw failed");
        }
    }

    /// @dev The vault holds a position NFT iff its strategy is registered.
    function invariant_custodyMatchesStatus() public view {
        uint256 n = handler.idsLength();
        for (uint256 i; i < n; ++i) {
            bytes32 id = handler.ids(i);
            StrategyVault.Strategy memory st = vault.getStrategy(id);
            uint256 tokenId = handler.tokenOfId(id);
            bool held = npm.ownerOf(tokenId) == address(vault);
            assertEq(held, st.status != StrategyVault.Status.None);
        }
    }

    /// @dev Pool counter equals live (active or paused) strategies, never above the cap.
    function invariant_poolCountConsistent() public view {
        uint256 live;
        uint256 n = handler.idsLength();
        for (uint256 i; i < n; ++i) {
            StrategyVault.Status s = vault.getStrategy(handler.ids(i)).status;
            if (s == StrategyVault.Status.Active || s == StrategyVault.Status.Paused) ++live;
        }
        assertEq(vault.poolStrategyCount(address(pool)), live);
        assertLe(live, vault.MAX_STRATEGIES_PER_POOL());
    }

    /// @dev Invariant 4: the treasury never receives more than MAX_FEE_BPS of collected fees; nobody else is paid.
    function invariant_feesCappedAndNoThirdParty() public view {
        assertLe(usdc.balanceOf(treasury), handler.collected1() * vault.MAX_FEE_BPS() / 10_000 + 1);
        assertLe(weth.balanceOf(treasury), handler.collected0() * vault.MAX_FEE_BPS() / 10_000 + 1);
        assertEq(usdc.balanceOf(admin) + usdc.balanceOf(guardian), 0);
        assertEq(weth.balanceOf(admin) + weth.balanceOf(guardian), 0);
        assertEq(usdc.balanceOf(address(vault)), 0, "vault holds no loose tokens");
        assertEq(weth.balanceOf(address(vault)), 0, "vault holds no loose tokens");
    }
}
