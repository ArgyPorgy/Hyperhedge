// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { AbstractCallback } from "@reactive/src/base/AbstractCallback.sol";
import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { ICoreWriter } from "@hyper-evm-lib/src/interfaces/ICoreWriter.sol";

import { IHedgeEngine } from "../interfaces/IHedgeEngine.sol";
import { IHedgerCallbacks } from "../interfaces/IHedgerCallbacks.sol";
import { CoreActions } from "../lib/CoreActions.sol";
import { HedgeTarget } from "../lib/HedgeTypes.sol";

/// @title HyperHedger
/// @notice One strategy's HyperCore account and Reactive callback recipient. Kept small so HedgerFactory.create fits a
///         3M-gas HyperEVM small block.
/// @dev Security properties:
///      - Every callback entry point carries `onlyServiceProvider` (the callback proxy) and `onlyCallbackSender(rvm)`
///        (the HedgeReactive contract); both are immutable.
///      - Only the engine that deployed this account can make it act on HyperCore, and only with limit orders, USD
///        class transfers (spot <-> perp within this account) and USDC sendAsset to the USDC system address, which
///        returns USDC to this contract's own EVM balance. No action can send funds to another account.
///      - EVM funds leave only to `owner`.
contract HyperHedger is AbstractCallback, IHedgerCallbacks {
    using SafeERC20 for IERC20;

    uint24 internal constant LIMIT_ORDER = 1;
    uint24 internal constant USD_CLASS_TRANSFER = 7;
    uint24 internal constant SEND_ASSET = 13;

    IHedgeEngine public immutable engine;
    address public immutable owner;
    bytes32 public immutable strategyId;

    event Swept(address indexed token, uint256 amount);
    event NativeWithdrawn(uint256 amount);

    error NotEngine();
    error NotOwner();
    error ActionNotAllowed();

    constructor()
        payable
        AbstractCallback(IPayable(payable(IHedgeEngine(msg.sender).callbackProxy())), IHedgeEngine(msg.sender).reactive())
    {
        engine = IHedgeEngine(msg.sender);
        (owner, strategyId) = IHedgeEngine(msg.sender).pendingAccount();
    }

    // ------------------------------------------------------------------------------------------------
    // Reactive callbacks: authenticated here, decided by the engine
    // ------------------------------------------------------------------------------------------------

    /// @inheritdoc IHedgerCallbacks
    function applyHedge(address rvm, bytes32 id, uint64 seq, HedgeTarget calldata t)
        external
        onlyServiceProvider
        onlyCallbackSender(rvm)
    {
        engine.onHedge(id, seq, t, false);
    }

    /// @inheritdoc IHedgerCallbacks
    function heartbeat(address rvm, bytes32 id, uint64 seq, HedgeTarget calldata t)
        external
        onlyServiceProvider
        onlyCallbackSender(rvm)
    {
        engine.onHedge(id, seq, t, true);
    }

    /// @inheritdoc IHedgerCallbacks
    function pauseHedge(address rvm, bytes32 id, uint64 seq, bool closeOnPause)
        external
        onlyServiceProvider
        onlyCallbackSender(rvm)
    {
        engine.onPause(id, seq, closeOnPause);
    }

    /// @inheritdoc IHedgerCallbacks
    function close(address rvm, bytes32 id, uint64 seq) external onlyServiceProvider onlyCallbackSender(rvm) {
        engine.onClose(id, seq);
    }

    // ------------------------------------------------------------------------------------------------
    // Engine-only HyperCore access
    // ------------------------------------------------------------------------------------------------

    /// @notice Sends one CoreWriter action from this account.
    function execute(bytes calldata action) external returns (bool ok) {
        if (msg.sender != address(engine)) revert NotEngine();
        _checkAllowed(action);
        (ok,) = CoreActions.CORE_WRITER.call(abi.encodeCall(ICoreWriter.sendRawAction, (action)));
    }

    /// @notice Moves HYPE sent with the call to this account's HyperCore spot balance (pays Core -> EVM transfer gas).
    function bridgeHypeToCore() external payable {
        if (msg.sender != address(engine)) revert NotEngine();
        (bool ok,) = CoreActions.HYPE_SYSTEM.call{ value: msg.value }("");
        if (!ok) revert TransferFailed();
    }

    function _checkAllowed(bytes calldata action) internal pure {
        if (action.length < 4 || uint8(action[0]) != 1) revert ActionNotAllowed();
        uint24 id = uint24(bytes3(action[1:4]));
        if (id == SEND_ASSET) {
            (address dest, address sub, uint32 srcDex, uint32 dstDex, uint64 token,) =
                abi.decode(action[4:], (address, address, uint32, uint32, uint64, uint64));
            bool toOwnEvm = dest == CoreActions.USDC_SYSTEM && sub == address(0) && srcDex == CoreActions.SPOT_DEX
                && dstDex == CoreActions.SPOT_DEX && token == CoreActions.USDC_TOKEN;
            if (!toOwnEvm) revert ActionNotAllowed();
        } else if (id != LIMIT_ORDER && id != USD_CLASS_TRANSFER) {
            revert ActionNotAllowed();
        }
    }

    // ------------------------------------------------------------------------------------------------
    // Funds out: owner only
    // ------------------------------------------------------------------------------------------------

    /// @notice Sends this account's full EVM balance of `token` to the owner. Permissionless.
    function sweep(address token) external {
        uint256 bal = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransfer(owner, bal);
        emit Swept(token, bal);
    }

    /// @notice Withdraws HYPE held for callback fees.
    function withdrawNative(uint256 amount) external {
        if (msg.sender != owner) revert NotOwner();
        (bool ok,) = payable(owner).call{ value: amount }("");
        if (!ok) revert TransferFailed();
        emit NativeWithdrawn(amount);
    }

    /// @notice Settles debt to the callback proxy from this account's balance. Permissionless.
    function coverDebt() external {
        _coverDebt();
    }
}
