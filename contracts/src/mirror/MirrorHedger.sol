// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { HedgerBase } from "../hyperevm/HedgerBase.sol";
import { HedgerConfig, IHedgerDeployer } from "../interfaces/IHedgerDeployer.sol";
import { DeltaMath } from "../lib/DeltaMath.sol";
import { PxSz } from "../lib/PxSz.sol";

/// @title MirrorHedger
/// @notice Testnet stand-in for HyperHedger on chains without HyperCore (Base Sepolia, reached from Lasna).
///         Runs the same authentication, binding, sequencing, sizing and clamping code, prices at the pool price
///         carried by the callback, and fills orders instantly against a simulated position.
contract MirrorHedger is HedgerBase {
    /// @notice Simulated perp equity used by the leverage clamp, USD 6 dp.
    uint64 public immutable simEquity6;

    /// @notice Simulated position in 10^-szDecimals units.
    int64 public simSzi;
    /// @notice Last price seen, USD 6 dp. Used when a callback carries no pool price.
    uint256 public lastPx6;

    event MirrorFill(bytes32 indexed id, uint128 cloid, int64 szi, uint64 px8);


    constructor() payable HedgerBase(IHedgerDeployer(msg.sender)) {
        HedgerConfig memory cfg = IHedgerDeployer(msg.sender).deployConfig();
        simEquity6 = cfg.maxMarginUsdc;
    }

    /// @notice Withdraws native balance held for callback fees.
    function withdrawNative(uint256 amount) external onlyOwner nonReentrant {
        (bool ok,) = payable(owner).call{ value: amount }("");
        if (!ok) revert TransferFailed();
    }

    function _readMarket(uint160 refSqrtPX96) internal override returns (bool ok, Market memory m) {
        uint256 px6 = refSqrtPX96 != 0 ? DeltaMath.priceUsd6(refSqrtPX96) : lastPx6;
        if (px6 == 0) return (false, m);
        lastPx6 = px6;
        int256 sz8 = PxSz.sziToSz8(simSzi, szDecimals);
        uint256 absSz8 = sz8 >= 0 ? uint256(sz8) : uint256(-sz8);
        m.px6 = px6;
        m.px8 = px6 * 100;
        m.szi = simSzi;
        m.accountValue = int64(uint64(simEquity6));
        m.ntlPos = uint64(absSz8 * px6 / DeltaMath.SZ_ONE);
        return (true, m);
    }

    function _sendOrder(bool isBuy, uint64 px8, uint64 sz8, bool, uint128 cloid) internal override returns (bool) {
        int64 lots = int64(uint64(sz8 / PxSz.lot(szDecimals)));
        simSzi += isBuy ? lots : -lots;
        emit MirrorFill(strategyId, cloid, simSzi, px8);
        return true;
    }

    function _syncMargin() internal override { }
}
