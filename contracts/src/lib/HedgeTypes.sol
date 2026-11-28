// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Strategy parameters, set by the owner on the origin chain and relayed by the vault's events.
struct HedgeParams {
    /// Share of the position's token0 exposure to short, in bps (0..10_000).
    uint16 hedgeBps;
    /// Rehedge band in sz (1e8 units of token0). A rehedge fires once |target - hedged| >= band.
    uint64 bandSz;
    /// Minimum seconds between swap-driven rehedges, measured on Reactive Network's clock.
    uint32 cooldown;
    /// IOC limit price offset from the HyperCore oracle price, in bps.
    uint16 maxSlipBps;
    /// Notional cap as a multiple of HyperCore equity, x100 (300 = 3x).
    uint16 maxLevX100;
    /// Close the short on pause instead of switching to reduce-only.
    bool closeOnPause;
}

/// @notice Binds one Hedger to exactly one vault strategy.
struct Bind {
    uint256 originChainId;
    address vault;
    uint256 tokenId;
    address owner;
}

/// @notice Payload of a hedge or heartbeat callback.
/// @dev `refSqrtPX96` is the pool price behind the request. It is zero when the reactive contract has no
///      fresh pool price (heartbeat, liquidity events); the Hedger then sizes from the oracle alone.
struct HedgeTarget {
    uint8 kind;
    int64 target;
    uint64 bandSz;
    uint160 refSqrtPX96;
    uint128 liquidity;
    uint160 sqrtPaX96;
    uint160 sqrtPbX96;
    uint16 hedgeBps;
    uint16 maxSlipBps;
    uint16 maxLevX100;
}

/// @notice What caused a callback. Shared by the reactive contract and every Hedger.
library HedgeKind {
    uint8 internal constant SWAP = 0;
    uint8 internal constant REGISTER = 1;
    uint8 internal constant UPDATE = 2;
    uint8 internal constant RESUME = 3;
    uint8 internal constant LIQUIDITY = 4;
    uint8 internal constant HEARTBEAT = 5;
    uint8 internal constant PAUSE = 6;
    uint8 internal constant CLOSE = 7;
}

/// @notice Reasons the reactive contract did not request a callback.
library SkipReason {
    uint8 internal constant COOLDOWN = 1;
    uint8 internal constant CALLBACKS_PAUSED = 2;
    uint8 internal constant BATCH_FULL = 3;
    uint8 internal constant POOL_FULL = 4;
    uint8 internal constant BAD_STATE = 5;
    uint8 internal constant BAD_EVENT = 6;
    uint8 internal constant CALLBACK_FAILED = 7;
}

/// @notice Reasons a Hedger refused a callback or an order.
library RejectReason {
    uint8 internal constant BINDING = 1;
    uint8 internal constant STALE_SEQ = 2;
    uint8 internal constant MODE = 3;
    uint8 internal constant RATE_LIMIT = 4;
    uint8 internal constant PRECOMPILE = 5;
    uint8 internal constant PRICE_DIVERGENCE = 6;
    uint8 internal constant TARGET_DIVERGENCE = 7;
    uint8 internal constant BELOW_MIN_NOTIONAL = 8;
    uint8 internal constant NO_EQUITY = 9;
    uint8 internal constant CORE_WRITER = 10;
}

/// @notice Reasons a Hedger accepted a callback without trading.
library NoopReason {
    uint8 internal constant WITHIN_BAND = 1;
    uint8 internal constant ZERO_DELTA = 2;
    uint8 internal constant FLAT = 3;
}

library StrategyIdLib {
    /// @notice keccak256(originChainId, vault, tokenId, owner). Computed identically on every chain.
    function compute(Bind memory b) internal pure returns (bytes32) {
        return keccak256(abi.encode(b.originChainId, b.vault, b.tokenId, b.owner));
    }

    function compute(uint256 originChainId, address vault, uint256 tokenId, address owner)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(originChainId, vault, tokenId, owner));
    }
}
