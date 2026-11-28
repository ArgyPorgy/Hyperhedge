// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { ICoreDepositWallet } from "@hyper-evm-lib/src/interfaces/ICoreDepositWallet.sol";

import { HedgerConfig, IHedgerDeployer } from "../interfaces/IHedgerDeployer.sol";
import { CoreActions } from "../lib/CoreActions.sol";
import { CoreReader } from "../lib/CoreReader.sol";
import { PxSz } from "../lib/PxSz.sol";
import { HedgerBase } from "./HedgerBase.sol";

/// @title HyperHedger
/// @notice One strategy's HyperCore account. Holds the ETH perp short through CoreWriter and exposes owner-only
///         margin paths that work without Reactive Network: deposit (EVM -> Core spot -> perp), withdraw
///         (perp -> spot -> EVM) and sweep (EVM -> owner).
/// @dev Deployed by HedgerFactory with CREATE2 (salt = strategyId, no constructor arguments).
contract HyperHedger is HedgerBase {
    using SafeERC20 for IERC20;

    IERC20 public immutable usdc;
    address public immutable coreDepositWallet;
    /// @notice Cap on net USDC deposited (6 dp). Zero means uncapped.
    uint64 public immutable maxMarginUsdc;

    /// @notice USDC deposited minus withdrawals requested, 6 dp.
    uint256 public netDeposited;

    event MarginDeposited(uint256 amount);
    event MarginSynced(uint64 ntl);
    event MarginWithdrawRequested(uint64 usd6, uint256 hypeToCore);
    event Swept(address indexed token, uint256 amount);
    event HypeWithdrawn(uint256 amount);

    error MarginCap();
    error CoreWriterFailed();
    error ZeroAmount();

    constructor() payable HedgerBase(IHedgerDeployer(msg.sender)) {
        HedgerConfig memory cfg = IHedgerDeployer(msg.sender).deployConfig();
        usdc = IERC20(cfg.usdc);
        coreDepositWallet = cfg.coreDepositWallet;
        maxMarginUsdc = cfg.maxMarginUsdc;
        netDeposited = cfg.initialDeposit;
    }

    // ------------------------------------------------------------------------------------------------
    // Margin paths (owner)
    // ------------------------------------------------------------------------------------------------

    /// @notice Deposits USDC from the owner into this account's HyperCore spot balance.
    /// @dev Spot USDC is moved to perp on the next heartbeat or `syncMargin`.
    function depositMargin(uint256 amount) external onlyOwner nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (maxMarginUsdc != 0 && netDeposited + amount > maxMarginUsdc) revert MarginCap();
        netDeposited += amount;
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        usdc.forceApprove(coreDepositWallet, amount);
        ICoreDepositWallet(coreDepositWallet).deposit(amount, CoreActions.SPOT_DEX);
        emit MarginDeposited(amount);
    }

    /// @notice Moves idle spot USDC to the perp account.
    function syncMargin() external onlyOwner {
        _syncMargin();
    }

    /// @notice Requests perp -> spot -> EVM for `usd6` USDC. Funds land on this contract's EVM balance one HyperEVM
    ///         block later; `sweep(usdc)` then sends them to the owner.
    /// @dev HyperCore charges the EVM transfer in HYPE from the spot balance; `msg.value` is bridged to Core first.
    ///      EVM -> Core transfers are processed before CoreWriter actions in the same block.
    function withdrawMargin(uint64 usd6) external payable onlyOwner nonReentrant {
        if (usd6 == 0) revert ZeroAmount();
        if (msg.value > 0) {
            (bool sent,) = CoreActions.HYPE_SYSTEM.call{ value: msg.value }("");
            if (!sent) revert TransferFailed();
        }
        if (!CoreActions.usdClassTransfer(usd6, false)) revert CoreWriterFailed();
        if (
            !CoreActions.sendAsset(
                CoreActions.USDC_SYSTEM,
                CoreActions.SPOT_DEX,
                CoreActions.SPOT_DEX,
                CoreActions.USDC_TOKEN,
                uint64(usd6) * 100
            )
        ) revert CoreWriterFailed();
        netDeposited = usd6 >= netDeposited ? 0 : netDeposited - usd6;
        emit MarginWithdrawRequested(usd6, msg.value);
    }

    /// @notice Sends this contract's full EVM balance of `token` to the owner. Permissionless.
    function sweep(address token) external nonReentrant {
        uint256 bal = IERC20(token).balanceOf(address(this));
        if (bal == 0) revert ZeroAmount();
        IERC20(token).safeTransfer(owner, bal);
        emit Swept(token, bal);
    }

    /// @notice Withdraws HYPE held for callback fees.
    function withdrawHype(uint256 amount) external onlyOwner nonReentrant {
        (bool ok,) = payable(owner).call{ value: amount }("");
        if (!ok) revert TransferFailed();
        emit HypeWithdrawn(amount);
    }

    // ------------------------------------------------------------------------------------------------
    // Venue hooks
    // ------------------------------------------------------------------------------------------------

    function _readMarket(uint160) internal view override returns (bool ok, Market memory m) {
        (bool okPx, uint64 raw) = CoreReader.oraclePx(asset);
        (bool okPos, int64 szi) = CoreReader.position(address(this), asset);
        (bool okMargin, int64 av, uint64 ntl) = CoreReader.marginSummary(0, address(this));
        if (!(okPx && okPos && okMargin)) return (false, m);
        (bool okSpot, uint64 spot) = CoreReader.spotBalance(address(this), CoreActions.USDC_TOKEN);
        m.px6 = PxSz.oracleToUsd6(raw, szDecimals);
        m.px8 = PxSz.oracleToPx8(raw, szDecimals);
        m.szi = szi;
        m.accountValue = av;
        m.ntlPos = ntl;
        m.spotUsdcWei = okSpot ? spot : 0;
        return (true, m);
    }

    function _sendOrder(bool isBuy, uint64 px8, uint64 sz8, bool reduceOnly, uint128 cloid)
        internal
        override
        returns (bool)
    {
        return CoreActions.limitOrder(asset, isBuy, px8, sz8, reduceOnly, CoreActions.TIF_IOC, cloid);
    }

    function _syncMargin() internal override {
        (bool ok, uint64 spotWei) = CoreReader.spotBalance(address(this), CoreActions.USDC_TOKEN);
        // Leave dust below $1; HyperCore wei for USDC has 8 decimals, perp ntl has 6.
        if (!ok || spotWei < 1e8) return;
        uint64 ntl = spotWei / 100;
        if (CoreActions.usdClassTransfer(ntl, true)) emit MarginSynced(ntl);
    }
}
