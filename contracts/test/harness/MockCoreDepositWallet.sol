// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { PrecompileLib } from "@hyper-evm-lib/src/PrecompileLib.sol";
import { HyperCore } from "@hyper-evm-lib/test/simulation/HyperCore.sol";

/// @notice Offline stand-in for Circle's CoreDepositWallet: pulls USDC and credits the simulated HyperCore spot
///         balance of the recipient (USDC wei on Core has 8 decimals, 2 more than on the EVM).
contract MockCoreDepositWallet {
    HyperCore internal constant CORE = HyperCore(payable(0x9999999999999999999999999999999999999999));
    IERC20 public immutable usdc;

    event Deposit(address indexed recipient, uint256 amount, uint32 destinationDex);

    constructor(IERC20 usdc_) {
        usdc = usdc_;
    }

    function deposit(uint256 amount, uint32 destinationDex) external {
        _credit(msg.sender, amount, destinationDex);
    }

    function depositFor(address recipient, uint256 amount, uint32 destinationDex) external {
        _credit(recipient, amount, destinationDex);
    }

    function _credit(address recipient, uint256 amount, uint32 destinationDex) internal {
        require(usdc.transferFrom(msg.sender, address(this), amount), "transferFrom");
        uint64 current = PrecompileLib.spotBalance(recipient, 0).total;
        CORE.forceSpotBalance(recipient, 0, current + uint64(amount) * 100);
        emit Deposit(recipient, amount, destinationDex);
    }
}
