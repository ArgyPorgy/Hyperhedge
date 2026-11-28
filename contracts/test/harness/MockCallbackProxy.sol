// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Stand-in for a destination-chain callback proxy. Injects the requesting reactive contract's address into
///         the payload's first argument, then calls the recipient, emitting CallbackFailure on revert like the real
///         CallbackProxy. Also implements the IPayable surface Hedgers rely on.
contract MockCallbackProxy {
    /// @dev Gas the real proxy keeps for itself: _extraGas (80k) + _maxChargeGas (50k) on HyperEVM and Base.
    uint256 public constant OVERHEAD = 130_000;

    event CallbackFailure(address indexed target, bytes payload);

    mapping(address => uint256) public debt;
    mapping(address => uint256) public reserves;
    uint256 public lastGasUsed;

    receive() external payable {
        reserves[msg.sender] += msg.value;
    }

    function depositTo(address c) external payable {
        reserves[c] += msg.value;
    }

    function setDebt(address c, uint256 v) external {
        debt[c] = v;
    }

    /// @param gasLimit callback gas limit as requested on Reactive; the recipient receives gasLimit - OVERHEAD.
    function deliver(address rvm, address target, bytes memory payload, uint256 gasLimit) public returns (bool ok) {
        require(target.code.length > 0, "NotAContract");
        require(debt[target] == 0, "InDebt");
        require(payload.length >= 36, "payload");
        assembly ("memory-safe") {
            mstore(add(payload, 36), rvm)
        }
        uint256 forward = gasLimit > OVERHEAD ? gasLimit - OVERHEAD : 0;
        uint256 start = gasleft();
        (ok,) = target.call{ gas: forward }(payload);
        lastGasUsed = start - gasleft();
        if (!ok) emit CallbackFailure(target, payload);
    }
}
