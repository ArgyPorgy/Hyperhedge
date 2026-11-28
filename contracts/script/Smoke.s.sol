// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { console2 } from "forge-std/Script.sol";
import { IPayable } from "@reactive/src/interfaces/IPayable.sol";

import { PingReactive } from "../src/smoke/PingReactive.sol";
import { PingReceiver } from "../src/smoke/PingReceiver.sol";
import { Addresses } from "./Addresses.sol";
import { DeployBase } from "./Deploy.s.sol";

/// @notice H0 smoke, step 1 (Reactive mainnet): PingReactive firing on Cron100 and on Base WETH/USDC swaps, 5 pings max.
contract DeployPingReactive is DeployBase {
    function run() external returns (PingReactive ping) {
        require(block.chainid == Addresses.REACTIVE_MAINNET, "not Reactive mainnet");
        vm.startBroadcast(_key());
        ping = new PingReactive{ value: vm.envOr("REACT_FUNDING", uint256(1 ether)) }(
            Addresses.HYPEREVM,
            Addresses.CRON100,
            Addresses.BASE,
            Addresses.BASE_WETH_USDC_500,
            0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67,
            uint64(vm.envOr("MAX_PINGS", uint256(5)))
        );
        vm.stopBroadcast();
        _write("pingReactive", address(ping));
        console2.log("PingReactive", address(ping));
    }
}

/// @notice H0 smoke, step 2 (HyperEVM): PingReceiver pinned to the proxy and PingReactive, funded with HYPE.
contract DeployPingReceiver is DeployBase {
    function run() external returns (PingReceiver receiver) {
        require(block.chainid == Addresses.HYPEREVM, "not HyperEVM");
        address ping = _read("pingReactive");
        vm.startBroadcast(_key());
        receiver = new PingReceiver{ value: vm.envOr("HYPE_FUNDING", uint256(0.05 ether)) }(
            IPayable(payable(Addresses.HYPEREVM_CALLBACK_PROXY)), ping
        );
        vm.stopBroadcast();
        require(address(receiver._SERVICE_PROVIDER()) == Addresses.HYPEREVM_CALLBACK_PROXY, "proxy");
        require(receiver._CALLBACK_SENDER() == ping, "callback sender");
        _write("pingReceiver", address(receiver));
        console2.log("PingReceiver", address(receiver));
    }
}

/// @notice H0 smoke, step 3 (Reactive mainnet): point PingReactive at the receiver and subscribe.
contract StartPing is DeployBase {
    function run() external {
        require(block.chainid == Addresses.REACTIVE_MAINNET, "not Reactive mainnet");
        PingReactive ping = PingReactive(payable(_read("pingReactive")));
        vm.startBroadcast(_key());
        ping.start(_read("pingReceiver"));
        vm.stopBroadcast();
        console2.log("pinging; watch Pong events on", _read("pingReceiver"));
    }
}
