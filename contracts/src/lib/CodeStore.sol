// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @title CodeStore
/// @notice Stores bytes as the runtime code of a data contract and reads them back.
/// @dev Lets a factory deploy a large child with CREATE2 without embedding the child's creation code in its own
///      runtime code (EIP-170). The data contract's runtime is 0x00 || data, so it cannot be called meaningfully.
library CodeStore {
    error StoreFailed();

    /// @dev Init code: PUSH4 len | DUP1 | PUSH1 14 | PUSH1 0 | CODECOPY | PUSH1 0 | RETURN, then 0x00 || data.
    function write(bytes memory data) internal returns (address pointer) {
        bytes memory init = abi.encodePacked(
            hex"63", uint32(data.length + 1), hex"80600e6000396000f3", hex"00", data
        );
        assembly ("memory-safe") {
            pointer := create(0, add(init, 0x20), mload(init))
        }
        if (pointer == address(0)) revert StoreFailed();
    }

    function read(address pointer) internal view returns (bytes memory data) {
        uint256 size = pointer.code.length - 1;
        data = new bytes(size);
        assembly ("memory-safe") {
            extcodecopy(pointer, add(data, 0x20), 1, size)
        }
    }
}
