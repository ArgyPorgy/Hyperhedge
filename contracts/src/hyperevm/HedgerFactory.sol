// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import { ICoreDepositWallet } from "@hyper-evm-lib/src/interfaces/ICoreDepositWallet.sol";

import { HedgerConfig, HedgerParams, IHedgerDeployer } from "../interfaces/IHedgerDeployer.sol";
import { CoreActions } from "../lib/CoreActions.sol";
import { CoreReader } from "../lib/CoreReader.sol";
import { CodeStore } from "../lib/CodeStore.sol";
import { Bind, StrategyIdLib } from "../lib/HedgeTypes.sol";
import { HyperHedger } from "./HyperHedger.sol";

/// @title HedgerFactory
/// @notice Deploys one HyperHedger per strategy at a CREATE2 address derived from the strategy id, and funds its
///         HyperCore account. Ownerless: nothing here can touch an existing Hedger.
contract HedgerFactory is IHedgerDeployer, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint16 public constant MIN_LEV_X100 = 100;
    uint16 public constant MAX_LEV_X100 = 500;
    uint16 public constant MIN_SLIP_BPS = 5;
    uint16 public constant MAX_SLIP_BPS = 300;
    uint16 public constant MIN_DIVERGENCE_BPS = 10;
    uint16 public constant MAX_DIVERGENCE_BPS = 500;
    uint16 public constant MAX_ORDERS_PER_HOUR = 120;
    uint16 public constant MIN_INFLIGHT_TTL = 5;
    uint16 public constant MAX_INFLIGHT_TTL = 120;

    address public immutable override callbackProxy;
    address public immutable override reactive;
    IERC20 public immutable usdc;
    address public immutable coreDepositWallet;
    uint32 public immutable asset;
    uint8 public immutable szDecimals;
    /// @notice Per-strategy cap on net USDC margin (6 dp); zero means uncapped.
    uint64 public immutable maxMarginUsdc;
    bytes32 public immutable INIT_CODE_HASH;
    /// @notice Data contract holding the Hedger creation code (kept out of this contract's runtime for EIP-170).
    address public immutable hedgerCode;

    uint64 public hedgerCount;
    mapping(bytes32 strategyId => address hedger) public hedgerOf;

    HedgerConfig private _pending;

    error NotOwner();
    error BadParams();
    error MarginCap();
    error AlreadyCreated();
    error NotDeploying();
    error WrongAsset();
    error ZeroAddress();
    error DeployFailed();

    /// @param expectedCoin keccak256 of the perp's coin name, checked against the perpAssetInfo precompile.
    constructor(
        address callbackProxy_,
        address reactive_,
        address usdc_,
        address coreDepositWallet_,
        uint32 asset_,
        bytes32 expectedCoin,
        uint64 maxMarginUsdc_
    ) {
        if (
            callbackProxy_ == address(0) || reactive_ == address(0) || usdc_ == address(0)
                || coreDepositWallet_ == address(0)
        ) revert ZeroAddress();
        (bool ok, uint8 szd, bytes32 coin) = CoreReader.perpAssetInfo(asset_);
        if (!ok || coin != expectedCoin || szd > 6) revert WrongAsset();
        callbackProxy = callbackProxy_;
        reactive = reactive_;
        usdc = IERC20(usdc_);
        coreDepositWallet = coreDepositWallet_;
        asset = asset_;
        szDecimals = szd;
        maxMarginUsdc = maxMarginUsdc_;
        bytes memory init = type(HyperHedger).creationCode;
        INIT_CODE_HASH = keccak256(init);
        hedgerCode = CodeStore.write(init);
    }

    /// @notice Creates the caller's Hedger for `b` and deposits `usdcAmount` to its HyperCore spot balance.
    /// @dev The HyperCore account exists once the deposit is processed; register the strategy on the vault only
    ///      after `coreUserExists(hedger)` is true, since CoreWriter actions from a missing account are rejected.
    ///      `msg.value` (HYPE) funds callback fees.
    function create(Bind calldata b, uint64 usdcAmount, HedgerParams calldata p)
        external
        payable
        nonReentrant
        returns (address hedger)
    {
        if (b.owner != msg.sender) revert NotOwner();
        _validate(p);
        if (maxMarginUsdc != 0 && usdcAmount > maxMarginUsdc) revert MarginCap();
        bytes32 id = StrategyIdLib.compute(b);
        if (hedgerOf[id] != address(0)) revert AlreadyCreated();

        uint64 index = ++hedgerCount;
        _pending = HedgerConfig({
            strategyId: id,
            index: index,
            originChainId: b.originChainId,
            vault: b.vault,
            tokenId: b.tokenId,
            owner: b.owner,
            asset: asset,
            szDecimals: szDecimals,
            capLevX100: p.maxLevX100,
            capSlipBps: p.maxSlipBps,
            divergenceBps: p.divergenceBps,
            maxOrdersPerHour: p.maxOrdersPerHour,
            inflightTtl: p.inflightTtl,
            usdc: address(usdc),
            coreDepositWallet: coreDepositWallet,
            maxMarginUsdc: maxMarginUsdc,
            initialDeposit: usdcAmount
        });
        hedger = _deploy(id);
        delete _pending;
        hedgerOf[id] = hedger;

        if (usdcAmount > 0) {
            usdc.safeTransferFrom(msg.sender, address(this), usdcAmount);
            usdc.forceApprove(coreDepositWallet, usdcAmount);
            ICoreDepositWallet(coreDepositWallet).depositFor(hedger, usdcAmount, CoreActions.SPOT_DEX);
        }
        emit HedgerCreated(id, hedger, msg.sender, index, b, p, usdcAmount);
    }

    /// @inheritdoc IHedgerDeployer
    function deployConfig() external view returns (HedgerConfig memory) {
        if (_pending.strategyId == bytes32(0)) revert NotDeploying();
        return _pending;
    }

    function _deploy(bytes32 salt) internal returns (address hedger) {
        bytes memory init = CodeStore.read(hedgerCode);
        assembly ("memory-safe") {
            hedger := create2(callvalue(), add(init, 0x20), mload(init), salt)
        }
        if (hedger == address(0)) revert DeployFailed();
    }

    /// @inheritdoc IHedgerDeployer
    function predict(bytes32 strategyId) external view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), strategyId, INIT_CODE_HASH)))));
    }

    function _validate(HedgerParams calldata p) internal pure {
        if (
            p.maxLevX100 < MIN_LEV_X100 || p.maxLevX100 > MAX_LEV_X100 || p.maxSlipBps < MIN_SLIP_BPS
                || p.maxSlipBps > MAX_SLIP_BPS || p.divergenceBps < MIN_DIVERGENCE_BPS
                || p.divergenceBps > MAX_DIVERGENCE_BPS || p.maxOrdersPerHour == 0
                || p.maxOrdersPerHour > MAX_ORDERS_PER_HOUR || p.inflightTtl < MIN_INFLIGHT_TTL
                || p.inflightTtl > MAX_INFLIGHT_TTL
        ) revert BadParams();
    }
}
