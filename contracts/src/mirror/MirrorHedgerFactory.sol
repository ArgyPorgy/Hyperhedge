// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import { HedgerConfig, HedgerParams, IHedgerDeployer } from "../interfaces/IHedgerDeployer.sol";
import { CodeStore } from "../lib/CodeStore.sol";
import { Bind, StrategyIdLib } from "../lib/HedgeTypes.sol";
import { MirrorHedger } from "./MirrorHedger.sol";

/// @title MirrorHedgerFactory
/// @notice CREATE2 factory for MirrorHedger with the same salt scheme as HedgerFactory, so a testnet vault pins
///         Hedger addresses exactly as the mainnet vault does.
contract MirrorHedgerFactory is IHedgerDeployer, ReentrancyGuard {
    uint32 public constant ASSET = 1;
    uint8 public constant SZ_DECIMALS = 4;

    address public immutable override callbackProxy;
    address public immutable override reactive;
    uint64 public immutable simEquity6;
    bytes32 public immutable INIT_CODE_HASH;
    /// @notice Data contract holding the Hedger creation code (kept out of this contract's runtime for EIP-170).
    address public immutable hedgerCode;

    uint64 public hedgerCount;
    mapping(bytes32 strategyId => address hedger) public hedgerOf;

    HedgerConfig private _pending;

    error NotOwner();
    error BadParams();
    error AlreadyCreated();
    error NotDeploying();
    error ZeroAddress();
    error DeployFailed();

    constructor(address callbackProxy_, address reactive_, uint64 simEquity6_) {
        if (callbackProxy_ == address(0) || reactive_ == address(0)) revert ZeroAddress();
        callbackProxy = callbackProxy_;
        reactive = reactive_;
        simEquity6 = simEquity6_;
        bytes memory init = type(MirrorHedger).creationCode;
        INIT_CODE_HASH = keccak256(init);
        hedgerCode = CodeStore.write(init);
    }

    function create(Bind calldata b, HedgerParams calldata p) external payable nonReentrant returns (address hedger) {
        if (b.owner != msg.sender) revert NotOwner();
        if (p.maxLevX100 < 100 || p.maxLevX100 > 500 || p.maxSlipBps == 0 || p.maxSlipBps > 300 || p.divergenceBps < 10
                || p.maxOrdersPerHour == 0 || p.maxOrdersPerHour > 120 || p.inflightTtl < 5 || p.inflightTtl > 120
        ) revert BadParams();
        bytes32 id = StrategyIdLib.compute(b);
        if (hedgerOf[id] != address(0)) revert AlreadyCreated();
        uint64 index = ++hedgerCount;
        _pending = HedgerConfig({
            strategyId: id,
            index: index,
            originChainId: b.originChainId,
            vault: b.vault,
            tokenId: b.tokenId,
            owner: b.owner,
            asset: ASSET,
            szDecimals: SZ_DECIMALS,
            capLevX100: p.maxLevX100,
            capSlipBps: p.maxSlipBps,
            divergenceBps: p.divergenceBps,
            maxOrdersPerHour: p.maxOrdersPerHour,
            inflightTtl: p.inflightTtl,
            usdc: address(0),
            coreDepositWallet: address(0),
            maxMarginUsdc: simEquity6,
            initialDeposit: 0
        });
        hedger = _deploy(id);
        delete _pending;
        hedgerOf[id] = hedger;
        emit HedgerCreated(id, hedger, msg.sender, index, b, p, 0);
    }

    function deployConfig() external view returns (HedgerConfig memory) {
        if (_pending.strategyId == bytes32(0)) revert NotDeploying();
        return _pending;
    }

    function _deploy(bytes32 salt) internal returns (address hedger) {
        bytes memory init = CodeStore.read(hedgerCode);
        assembly ("memory-safe") {
            hedger := create2(callvalue(), add(init, 0x20), mload(init), salt)
        }
        if (hedger == address(0)) revert DeployFailed();
    }

    function predict(bytes32 strategyId) external view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), strategyId, INIT_CODE_HASH)))));
    }
}
