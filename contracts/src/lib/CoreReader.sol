// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @title CoreReader
/// @notice Gas-bounded, non-reverting reads of HyperEVM's HyperCore precompiles.
/// @dev A precompile called with invalid input consumes all gas forwarded to it, so every call forwards a fixed
///      budget. On-chain cost is 2000 + 65 * (input + output bytes), well under the budget. Values are those at
///      the start of the current HyperEVM block: CoreWriter actions sent earlier in the block are not visible.
library CoreReader {
    address internal constant POSITION = 0x0000000000000000000000000000000000000800;
    address internal constant SPOT_BALANCE = 0x0000000000000000000000000000000000000801;
    address internal constant ORACLE_PX = 0x0000000000000000000000000000000000000807;
    address internal constant PERP_ASSET_INFO = 0x000000000000000000000000000000000000080a;
    address internal constant ACCOUNT_MARGIN_SUMMARY = 0x000000000000000000000000000000000000080F;
    address internal constant CORE_USER_EXISTS = 0x0000000000000000000000000000000000000810;

    uint256 internal constant READ_GAS = 80_000;

    function oraclePx(uint32 perp) internal view returns (bool ok, uint64 px) {
        (bool success, bytes memory ret) = ORACLE_PX.staticcall{ gas: READ_GAS }(abi.encode(perp));
        if (!success || ret.length < 32) return (false, 0);
        uint256 w = _word(ret, 0);
        if (w == 0 || w > type(uint64).max) return (false, 0);
        return (true, uint64(w));
    }

    /// @return ok   false on a failed or malformed read.
    /// @return szi  signed position size in 10^-szDecimals units.
    function position(address user, uint32 perp) internal view returns (bool ok, int64 szi) {
        (bool success, bytes memory ret) = POSITION.staticcall{ gas: READ_GAS }(abi.encode(user, perp));
        if (!success || ret.length < 160) return (false, 0);
        (bool fits, int64 v) = _int64(_word(ret, 0));
        return (fits, v);
    }

    /// @return ok            false on a failed or malformed read.
    /// @return accountValue  perp equity in USD 6 dp (signed).
    /// @return ntlPos        total position notional in USD 6 dp.
    function marginSummary(uint32 dex, address user) internal view returns (bool ok, int64 accountValue, uint64 ntlPos) {
        (bool success, bytes memory ret) =
            ACCOUNT_MARGIN_SUMMARY.staticcall{ gas: READ_GAS }(abi.encode(dex, user));
        if (!success || ret.length < 128) return (false, 0, 0);
        (bool fitsAv, int64 av) = _int64(_word(ret, 0));
        uint256 ntl = _word(ret, 2);
        if (!fitsAv || ntl > type(uint64).max) return (false, 0, 0);
        return (true, av, uint64(ntl));
    }

    /// @return ok     false on a failed or malformed read.
    /// @return total  spot balance in the token's wei units (USDC: 8 decimals).
    function spotBalance(address user, uint64 token) internal view returns (bool ok, uint64 total) {
        (bool success, bytes memory ret) = SPOT_BALANCE.staticcall{ gas: READ_GAS }(abi.encode(user, token));
        if (!success || ret.length < 96) return (false, 0);
        uint256 w = _word(ret, 0);
        if (w > type(uint64).max) return (false, 0);
        return (true, uint64(w));
    }

    function coreUserExists(address user) internal view returns (bool ok, bool exists) {
        (bool success, bytes memory ret) = CORE_USER_EXISTS.staticcall{ gas: READ_GAS }(abi.encode(user));
        if (!success || ret.length < 32) return (false, false);
        return (true, _word(ret, 0) != 0);
    }

    /// @dev Construction-time only: decodes a dynamic string and reverts on malformed return data.
    /// @return ok          false on a failed read.
    /// @return szDecimals  size decimals of the perp.
    /// @return coinHash    keccak256 of the coin name.
    function perpAssetInfo(uint32 perp) internal view returns (bool ok, uint8 szDecimals, bytes32 coinHash) {
        (bool success, bytes memory ret) = PERP_ASSET_INFO.staticcall{ gas: READ_GAS }(abi.encode(perp));
        if (!success || ret.length < 224) return (false, 0, bytes32(0));
        PerpAssetInfo memory info = abi.decode(ret, (PerpAssetInfo));
        return (true, info.szDecimals, keccak256(bytes(info.coin)));
    }

    /// @dev Layout returned by the perpAssetInfo precompile (one ABI-encoded struct).
    struct PerpAssetInfo {
        string coin;
        uint32 marginTableId;
        uint8 szDecimals;
        uint8 maxLeverage;
        bool onlyIsolated;
    }

    function _word(bytes memory data, uint256 index) private pure returns (uint256 w) {
        assembly ("memory-safe") {
            w := mload(add(add(data, 0x20), mul(index, 0x20)))
        }
    }

    function _int64(uint256 w) private pure returns (bool fits, int64 v) {
        int256 s = int256(w);
        if (s < type(int64).min || s > type(int64).max) return (false, 0);
        return (true, int64(s));
    }
}
