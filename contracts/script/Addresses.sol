// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice External addresses, each read back on-chain while building this repo.
library Addresses {
    // Reactive Network (mainnet 1597, Lasna 5318007): system contract at the same address on both.
    uint256 internal constant REACTIVE_MAINNET = 1597;
    uint256 internal constant REACTIVE_LASNA = 5318007;
    address internal constant REACTIVE_SYSTEM = 0x8888888888888888888888888888888888888888;
    uint256 internal constant CRON100 = 0xb49937fb8970e19fd46d48f7e3fb00d659deac0347f79cd7cb542f0fc1503c70;
    uint256 internal constant CRON1000 = 0xe20b31294d84c3661ddc8f423abb9c70310d0cf172aa2714ead78029b325e3f4;
    uint256 internal constant CRON10000 = 0xd214e1d84db704ed42d37f538ea9bf71e44ba28bc1cc088b2f5deca654677a56;

    // HyperEVM mainnet (999)
    uint256 internal constant HYPEREVM = 999;
    address internal constant HYPEREVM_CALLBACK_PROXY = 0x754120EC7a6eF81E4c5c835AA603C63Da64693E6;
    address internal constant HYPEREVM_USDC = 0xb88339CB7199b77E23DB6E890353E22632Ba630f;
    address internal constant HYPEREVM_CORE_DEPOSIT_WALLET = 0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24;
    uint32 internal constant ETH_PERP = 1;

    // Base mainnet (8453)
    uint256 internal constant BASE = 8453;
    address internal constant BASE_CALLBACK_PROXY = 0xCc780DdE33f56f55dE778D42c930959374a4a068;
    address internal constant BASE_NPM = 0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1;
    address internal constant BASE_UNI_FACTORY = 0x33128a8fC17869897dcE68Ed026d694621f6FDfD;
    address internal constant BASE_WETH = 0x4200000000000000000000000000000000000006;
    address internal constant BASE_USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address internal constant BASE_WETH_USDC_500 = 0xd0b53D9277642d899DF5C87A3966A349A798F224;

    // Unichain mainnet (130): same callback proxy as HyperEVM.
    uint256 internal constant UNICHAIN = 130;
    address internal constant UNICHAIN_CALLBACK_PROXY = 0x754120EC7a6eF81E4c5c835AA603C63Da64693E6;

    // Base Sepolia (84532): Lasna mirror origin and destination.
    uint256 internal constant BASE_SEPOLIA = 84532;
    address internal constant BASE_SEPOLIA_CALLBACK_PROXY = 0x476F44b11F5C942c58f4c8E3d0300E5710743585;
    address internal constant BASE_SEPOLIA_NPM = 0x27F971cb582BF9E50F397e4d29a5C7A34f11faA2;
    address internal constant BASE_SEPOLIA_UNI_FACTORY = 0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24;

    // Hackathon caps, enforced in constructor arguments.
    uint256 internal constant MAX_LP_VALUE_USDC = 100e6;
    uint64 internal constant MAX_MARGIN_USDC = 50e6;
}
