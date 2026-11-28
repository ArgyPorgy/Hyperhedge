// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { HedgeEngine } from "../hyperevm/HedgeEngine.sol";
import { HedgerParams } from "../interfaces/IHedgeEngine.sol";
import { DeltaMath } from "../lib/DeltaMath.sol";
import { Bind } from "../lib/HedgeTypes.sol";
import { PxSz } from "../lib/PxSz.sol";

/// @title MirrorHedgerFactory
/// @notice Testnet stand-in for HedgerFactory on chains without HyperCore (Base Sepolia, reached from Lasna). Deploys
///         the same HyperHedger account with the same CREATE2 scheme and runs the same engine logic, but prices at the
///         pool price carried by the callback and fills orders instantly against a simulated ETH perp position.
contract MirrorHedgerFactory is HedgeEngine {
    /// @notice Simulated perp equity used by the leverage clamp, USD 6 dp.
    uint64 public immutable simEquity6;

    /// @notice Simulated position per Hedger in 10^-szDecimals units.
    mapping(address hedger => int64) public simSzi;
    /// @notice Last price seen per Hedger, USD 6 dp; used when a callback carries no pool price.
    mapping(address hedger => uint256) public lastPx6;

    event MirrorFill(bytes32 indexed id, uint128 cloid, int64 szi, uint64 px8);

    constructor(address callbackProxy_, address reactive_, uint64 simEquity6_)
        HedgeEngine(callbackProxy_, reactive_, 1, 4)
    {
        simEquity6 = simEquity6_;
    }

    function create(Bind calldata b, HedgerParams calldata p) external payable nonReentrant returns (address hedger) {
        (hedger,) = _create(b, p, 0);
    }

    function _readMarket(address account, uint160 refSqrtPX96) internal override returns (bool ok, Market memory m) {
        uint256 px6 = refSqrtPX96 != 0 ? DeltaMath.priceUsd6(refSqrtPX96) : lastPx6[account];
        if (px6 == 0) return (false, m);
        lastPx6[account] = px6;
        int64 szi = simSzi[account];
        int256 sz8 = PxSz.sziToSz8(szi, szDecimals);
        uint256 absSz8 = sz8 >= 0 ? uint256(sz8) : uint256(-sz8);
        m.px6 = px6;
        m.px8 = px6 * 100;
        m.szi = szi;
        m.accountValue = int64(uint64(simEquity6));
        m.ntlPos = uint64(absSz8 * px6 / DeltaMath.SZ_ONE);
        return (true, m);
    }

    function _sendOrder(address account, bool isBuy, uint64 px8, uint64 sz8, bool, uint128 cloid)
        internal
        override
        returns (bool)
    {
        int64 lots = int64(uint64(sz8 / PxSz.lot(szDecimals)));
        int64 next = simSzi[account] + (isBuy ? lots : -lots);
        simSzi[account] = next;
        emit MirrorFill(_config[account].strategyId, cloid, next, px8);
        return true;
    }

    function _syncMargin(address) internal override { }
}
