// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";

import { IHedgerCallbacks } from "../../src/interfaces/IHedgerCallbacks.sol";
import { HedgerParams } from "../../src/interfaces/IHedgeEngine.sol";
import { DeltaMath } from "../../src/lib/DeltaMath.sol";
import { Bind, HedgeKind, HedgeTarget, StrategyIdLib } from "../../src/lib/HedgeTypes.sol";
import { HyperHedger } from "../../src/hyperevm/HyperHedger.sol";
import { MirrorHedgerFactory } from "../../src/mirror/MirrorHedgerFactory.sol";
import { PingReactive } from "../../src/smoke/PingReactive.sol";
import { PingReceiver } from "../../src/smoke/PingReceiver.sol";
import { HarnessBase } from "../harness/HarnessBase.sol";
import { MockCallbackProxy } from "../harness/MockCallbackProxy.sol";
import { MockPool } from "../harness/Mocks.sol";

contract MirrorHedgerTest is HarnessBase {
    MirrorHedgerFactory internal factory;
    MockCallbackProxy internal proxy;
    address internal rvm = makeAddr("lasna reactive");
    address internal owner = makeAddr("owner");

    function setUp() public {
        vm.warp(1_800_000_000);
        proxy = new MockCallbackProxy();
        factory = new MirrorHedgerFactory(address(proxy), rvm, 50e6);
    }

    function test_mirror_sameBindingAndSizingAsHyperHedger() public {
        Bind memory b = Bind({ originChainId: 84532, vault: address(0xBA5E), tokenId: 4, owner: owner });
        vm.prank(owner);
        HyperHedger h = HyperHedger(
            payable(factory.create(b, HedgerParams({ maxLevX100: 300, maxSlipBps: 50, divergenceBps: 75, maxOrdersPerHour: 60, inflightTtl: 10 })))
        );
        assertEq(address(h), factory.predict(StrategyIdLib.compute(b)));

        HedgeTarget memory t;
        t.kind = HedgeKind.REGISTER;
        t.liquidity = 3e13;
        t.sqrtPaX96 = TickMath.getSqrtPriceAtTick(-203_000);
        t.sqrtPbX96 = TickMath.getSqrtPriceAtTick(-201_500);
        t.hedgeBps = 6_500;
        t.bandSz = 750_000;
        t.maxSlipBps = 30;
        t.maxLevX100 = 300;
        t.refSqrtPX96 = TickMath.getSqrtPriceAtTick(-202_254);
        t.target = DeltaMath.targetSz(t.liquidity, t.sqrtPaX96, t.sqrtPbX96, t.refSqrtPX96, 6_500);
        bytes32 id = h.strategyId();
        assertTrue(proxy.deliver(rvm, address(h), abi.encodeCall(IHedgerCallbacks.applyHedge, (address(0), id, 1, t)), 2_000_000));
        // Instant simulated fill at the pool price, rounded to the 1e-4 ETH lot.
        assertEq(int256(factory.simSzi(address(h))) * 1e4, -int256(uint256(uint64(t.target)) / 1e4 * 1e4));
        // Close flattens.
        assertTrue(proxy.deliver(rvm, address(h), abi.encodeCall(IHedgerCallbacks.close, (address(0), id, 2)), 2_000_000));
        assertEq(factory.simSzi(address(h)), 0);
        // Foreign reactive rejected.
        assertFalse(
            proxy.deliver(makeAddr("x"), address(h), abi.encodeCall(IHedgerCallbacks.close, (address(0), id, 3)), 2_000_000)
        );
    }
}

contract PingTest is HarnessBase {
    PingReactive internal ping;
    PingReceiver internal receiver;
    MockCallbackProxy internal proxy;
    MockPool internal pool;
    address internal owner = makeAddr("owner");

    function setUp() public {
        _etchSystem();
        proxy = new MockCallbackProxy();
        pool = new MockPool(address(1), address(2), 500, TickMath.getSqrtPriceAtTick(-202_254));
        vm.prank(owner);
        ping = new PingReactive(999, CRON10000, 8453, address(pool), 0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67, 2);
        receiver = new PingReceiver(IPayable(payable(address(proxy))), address(ping));
        vm.prank(owner);
        _callAndAbsorb(address(ping), abi.encodeCall(PingReactive.start, (address(receiver))));
    }

    function test_ping_cronAndSwapDeliverThenStop() public {
        (bool ok,) = _react(IReactive(payable(address(ping))), _cronRecord());
        assertTrue(ok);
        vm.recordLogs();
        pool.swapTo(TickMath.getSqrtPriceAtTick(-202_000));
        _dispatch(IReactive(payable(address(ping))), 8453, vm.getRecordedLogs());
        (uint256 n, uint256 failures) = _relay(proxy, 0);
        assertEq(n, 2);
        assertEq(failures, 0);
        assertEq(receiver.received(), 2);
        assertEq(receiver.lastPing(), 2);
        assertTrue(ping.stopped());
        assertEq(_subCount(address(ping)), 0, "unsubscribed after max pings");
    }

    function test_ping_receiverAuth() public {
        vm.expectRevert();
        receiver.pong(address(ping), 1, 8453, 1);
        assertFalse(proxy.deliver(makeAddr("x"), address(receiver), abi.encodeCall(PingReceiver.pong, (address(0), 1, 1, 1)), 300_000));
    }
}
