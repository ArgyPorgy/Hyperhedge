// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { ICoreDepositWallet } from "@hyper-evm-lib/src/interfaces/ICoreDepositWallet.sol";

import { HedgerParams } from "../interfaces/IHedgeEngine.sol";
import { CoreActions } from "../lib/CoreActions.sol";
import { CoreReader } from "../lib/CoreReader.sol";
import { Bind } from "../lib/HedgeTypes.sol";
import { PxSz } from "../lib/PxSz.sol";
import { HedgeEngine } from "./HedgeEngine.sol";
import { HyperHedger } from "./HyperHedger.sol";

/// @title HedgerFactory
/// @notice HyperEVM hedging engine: deploys one HyperHedger (its own HyperCore account) per strategy, sizes and sends
///         its ETH perp orders through CoreWriter, and moves its margin: owner USDC -> Core spot -> perp, and back
///         perp -> spot -> the Hedger's EVM balance -> owner (HyperHedger.sweep).
contract HedgerFactory is HedgeEngine {
    using SafeERC20 for IERC20;

    IERC20 public immutable usdc;
    address public immutable coreDepositWallet;
    /// @notice Per-strategy cap on net USDC margin (6 dp); zero means uncapped.
    uint64 public immutable maxMarginUsdc;

    event MarginDeposited(bytes32 indexed id, uint256 amount);
    event MarginSynced(bytes32 indexed id, uint64 ntl);
    event MarginWithdrawRequested(bytes32 indexed id, uint64 usd6, uint256 hypeToCore);

    error MarginCap();
    error WrongAsset();
    error CoreWriterFailed();
    error ZeroAmount();

    /// @param expectedCoin keccak256 of the perp's coin name, checked against the perpAssetInfo precompile.
    constructor(
        address callbackProxy_,
        address reactive_,
        address usdc_,
        address coreDepositWallet_,
        uint32 asset_,
        bytes32 expectedCoin,
        uint64 maxMarginUsdc_
    ) HedgeEngine(callbackProxy_, reactive_, asset_, _readSzDecimals(asset_, expectedCoin)) {
        if (usdc_ == address(0) || coreDepositWallet_ == address(0)) revert ZeroAddress();
        usdc = IERC20(usdc_);
        coreDepositWallet = coreDepositWallet_;
        maxMarginUsdc = maxMarginUsdc_;
    }

    function _readSzDecimals(uint32 asset_, bytes32 expectedCoin) private view returns (uint8) {
        (bool ok, uint8 szd, bytes32 coin) = CoreReader.perpAssetInfo(asset_);
        if (!ok || coin != expectedCoin || szd > 6) revert WrongAsset();
        return szd;
    }

    /// @notice Creates the caller's Hedger for `b` and deposits `usdcAmount` to its HyperCore spot balance.
    /// @dev The HyperCore account exists once the deposit is processed; register the strategy on the vault only after
    ///      `coreUserExists(hedger)` is true, since CoreWriter actions from a missing account are rejected.
    ///      `msg.value` (HYPE) funds callback fees.
    function create(Bind calldata b, uint64 usdcAmount, HedgerParams calldata p)
        external
        payable
        nonReentrant
        returns (address hedger)
    {
        if (maxMarginUsdc != 0 && usdcAmount > maxMarginUsdc) revert MarginCap();
        (hedger,) = _create(b, p, usdcAmount);
        if (usdcAmount > 0) _deposit(hedger, usdcAmount);
    }

    // ------------------------------------------------------------------------------------------------
    // Margin paths (owner)
    // ------------------------------------------------------------------------------------------------

    /// @notice Deposits USDC from the owner into the Hedger's HyperCore spot balance; it moves to perp on the next
    ///         heartbeat or `syncMargin`.
    function depositMargin(address hedger, uint256 amount) external nonReentrant {
        (Config storage c, State storage s) = _owned(hedger);
        if (amount == 0) revert ZeroAmount();
        if (maxMarginUsdc != 0 && s.netDeposited + amount > maxMarginUsdc) revert MarginCap();
        s.netDeposited += amount;
        _deposit(hedger, amount);
        emit MarginDeposited(c.strategyId, amount);
    }

    /// @notice Moves idle spot USDC to the perp account.
    function syncMargin(address hedger) external {
        _owned(hedger);
        _syncMargin(hedger);
    }

    /// @notice Requests perp -> spot -> EVM for `usd6` USDC. Funds land on the Hedger's EVM balance one HyperEVM block
    ///         later; `HyperHedger.sweep(usdc)` sends them to the owner.
    /// @dev HyperCore charges the Core -> EVM transfer in HYPE from the spot balance; `msg.value` is bridged first.
    ///      EVM -> Core transfers are processed before CoreWriter actions in the same block.
    function withdrawMargin(address hedger, uint64 usd6) external payable nonReentrant {
        (Config storage c, State storage s) = _owned(hedger);
        if (usd6 == 0) revert ZeroAmount();
        if (msg.value > 0) HyperHedger(payable(hedger)).bridgeHypeToCore{ value: msg.value }();
        if (!_exec(hedger, CoreActions.usdClassTransfer(usd6, false))) revert CoreWriterFailed();
        if (!_exec(hedger, CoreActions.usdcToEvm(uint64(usd6) * 100))) revert CoreWriterFailed();
        s.netDeposited = usd6 >= s.netDeposited ? 0 : s.netDeposited - usd6;
        emit MarginWithdrawRequested(c.strategyId, usd6, msg.value);
    }

    function _deposit(address hedger, uint256 amount) internal {
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        usdc.forceApprove(coreDepositWallet, amount);
        ICoreDepositWallet(coreDepositWallet).depositFor(hedger, amount, CoreActions.SPOT_DEX);
    }

    // ------------------------------------------------------------------------------------------------
    // Venue hooks
    // ------------------------------------------------------------------------------------------------

    function _readMarket(address account, uint160) internal view override returns (bool ok, Market memory m) {
        (bool okPx, uint64 raw) = CoreReader.oraclePx(asset);
        (bool okPos, int64 szi) = CoreReader.position(account, asset);
        (bool okMargin, int64 av, uint64 ntl) = CoreReader.marginSummary(0, account);
        if (!(okPx && okPos && okMargin)) return (false, m);
        (bool okSpot, uint64 spot) = CoreReader.spotBalance(account, CoreActions.USDC_TOKEN);
        m.px6 = PxSz.oracleToUsd6(raw, szDecimals);
        m.px8 = PxSz.oracleToPx8(raw, szDecimals);
        m.szi = szi;
        m.accountValue = av;
        m.ntlPos = ntl;
        m.spotUsdcWei = okSpot ? spot : 0;
        return (true, m);
    }

    function _sendOrder(address account, bool isBuy, uint64 px8, uint64 sz8, bool reduceOnly, uint128 cloid)
        internal
        override
        returns (bool)
    {
        return _exec(account, CoreActions.limitOrder(asset, isBuy, px8, sz8, reduceOnly, CoreActions.TIF_IOC, cloid));
    }

    function _syncMargin(address account) internal override {
        (bool ok, uint64 spotWei) = CoreReader.spotBalance(account, CoreActions.USDC_TOKEN);
        // Leave dust below $1; HyperCore wei for USDC has 8 decimals, perp ntl has 6.
        if (!ok || spotWei < 1e8) return;
        uint64 ntl = spotWei / 100;
        if (_exec(account, CoreActions.usdClassTransfer(ntl, true))) emit MarginSynced(_config[account].strategyId, ntl);
    }

    function _exec(address account, bytes memory action) internal returns (bool ok) {
        try HyperHedger(payable(account)).execute(action) returns (bool sent) {
            ok = sent;
        } catch {
            ok = false;
        }
    }
}
