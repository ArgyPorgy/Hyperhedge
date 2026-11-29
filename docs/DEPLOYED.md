# Deployed (mainnet canary)

Deployer, vault admin, guardian and treasury: `0x0d6840ee94b002891cdC3d64CA430248c851B214`.

## Contracts

| Chain | Contract | Address | Deploy tx | Block |
| --- | --- | --- | --- | --- |
| Reactive (1597) | HedgeReactive | [0xebd2696c575142Cabc228Ad8D54EaA8a331C747C](https://reactscan.net/address/0xebd2696c575142Cabc228Ad8D54EaA8a331C747C) | [0x26ca7854…22f8f8](https://reactscan.net/tx/0x26ca78548830c46787b50875968dcfb231b15d06df79054189026a597c22f8f8) | 10811386 |
| HyperEVM (999) | HedgerFactory | [0x5a7E7B6e2B5dFeAbB956854E85B6949824cd2895](https://hyperevmscan.io/address/0x5a7E7B6e2B5dFeAbB956854E85B6949824cd2895) | [0x3160d485…6e7aa5](https://hyperevmscan.io/tx/0x3160d4855f68b16369a54a3b76c2cda847a31967afcdbad21bba2a10936e7aa5) | 52548745 |
| Base (8453) | StrategyVault | [0xB01fb15fb1675b2252eBaFe435009e79148373E5](https://basescan.org/address/0xB01fb15fb1675b2252eBaFe435009e79148373E5) | [0x87addd91…cd92949](https://basescan.org/tx/0x87addd91b3e3b403fe35004a15ac07ec255d34c6e2557351d5a64cb81cd92949) | 63770166 |
| HyperEVM (999) | HyperHedger (strategy 1) | [0xF9d900D6585044cA1b410f193D1240eDFd73F6Cc](https://hyperevmscan.io/address/0xF9d900D6585044cA1b410f193D1240eDFd73F6Cc) | [0xf322fb30…82d0c14c](https://hyperevmscan.io/tx/0xf322fb300400c072635682d23aa4d7c5ca7ce8fc6ff7433bb906e4ed82d0c14c) | 52549012 |
| Reactive (1597) | PingReactive (H0) | [0x3Db2E5a16F2cbd929D329EF4F1D8A8F5E0766993](https://reactscan.net/address/0x3Db2E5a16F2cbd929D329EF4F1D8A8F5E0766993) | [0x188cff9e…250a801c](https://reactscan.net/tx/0x188cff9eef5b14525cbf50fcb2bad6888c453ddf7d4679d3f44c9899250a801c) | |
| HyperEVM (999) | PingReceiver (H0) | [0x774539D425eBb03495327b35352199fd0aa42880](https://hyperevmscan.io/address/0x774539D425eBb03495327b35352199fd0aa42880) | [0x59888dc5…22e454](https://hyperevmscan.io/tx/0x59888dc5b66100771c115d9f4d6e281a0b2496c7ae3ddc8c45cc3e4a86f86640) | |

Hedger init code hash: `0xcff5f0c74479c25be0a698bcb311eff208f2622b8d514f80cfaed98ae93cddd9`.
Indexer start blocks: `HH_START_BLOCK_ORIGIN=63770166`, `HH_START_BLOCK_REACTIVE=10811386`, `HH_START_BLOCK_DEST=52548745`.

## Strategy 1

- Strategy id: `0x5193f26e9971f29b137077e3cc9deb0fbda69d2f953fa0b5ca68b78d7b359ecb`
- LP: Uniswap v3 WETH/USDC 0.05% on Base, NFT #6703356, ticks −202610…−201600, 0.008635 WETH + 3.604 USDC (~$17.6)
- Params: hedgeBps 10000, band 0.01 ETH, cooldown 60 s, slippage 50 bps, max leverage 5x
- Hedger margin: 10.5 USDC deposited (1 USDC went to HyperCore account activation), so 9.5 USDC of perp equity

## Live loop (seq 1, REGISTER)

| Leg | Tx |
| --- | --- |
| Base `StrategyVault.register` → `StrategyRegistered` | [0x94704b7ade146b75a6868ceddd4eb82ceb19e750ff802f2791487531f1d666cb](https://basescan.org/tx/0x94704b7ade146b75a6868ceddd4eb82ceb19e750ff802f2791487531f1d666cb) |
| Reactive `react()` → `HedgeRequested` (685k gas) | [0xc171733ff40256a9ead209cca53c2428ba3452e661356ce5c7f83933e956e6db](https://reactscan.net/tx/0xc171733ff40256a9ead209cca53c2428ba3452e661356ce5c7f83933e956e6db) |
| HyperEVM `applyHedge` → `HedgeOrderSent` (233k gas) | [0x38d0fc91e3eabca24d13837f5aee8eefff192dbd213feff3f4826da209e37f42](https://hyperevmscan.io/tx/0x38d0fc91e3eabca24d13837f5aee8eefff192dbd213feff3f4826da209e37f42) |
| HyperCore fill: Open Short 0.0086 ETH @ 1619.6, cloid `0x00000000000000010000000000000001` | L1 hash `0xdbfcb803c72cb8cfdd760449d90c52000037cfe9622fd7a17fc56356862092ba` |

Timing: Base block timestamp 1795944957 (29 Nov 2026, 15:05:57 IST), Reactive block 1795944957, HyperEVM block 1795944959, fill at 1795944959.366. That is about 2.4 s from the origin block to the fill.

## $5 Core → EVM round trip

1. `syncMargin` (spot → perp): [0x569b21a9…0a90e](https://hyperevmscan.io/tx/0x569b21a956dcd9ed6fd54c686f1f0a59187d79c6515f81432bfbeba4a8d0a90e)
2. `withdrawMargin(5 USDC)` (perp → spot → Hedger EVM): [0x8e837dfe…885bf](https://hyperevmscan.io/tx/0x8e837dfe3323cd3438ac25015d5448c1779daad7156693fa021969c7438885bf)
3. `Hedger.sweep(USDC)` → owner received 5.000000 USDC: [0x44f7d7d3…226980](https://hyperevmscan.io/tx/0x44f7d7d302f0f73fb61b4c224aeba5dc8e19b45d07327b8eae4760da9f226980)
4. `depositMargin(5 USDC)` back: [0xb3f126dd…77618](https://hyperevmscan.io/tx/0xb3f126dd47c9a8528e5ab6ea8105a90378e6ced8ded45d858d4e6d203a377618), then `syncMargin`: [0x9f58fc52…0cc68](https://hyperevmscan.io/tx/0x9f58fc5289c7549d1a73dfcb03497437bc8007434896633f6ffa4fe1f3a0cc68)

## H0 smoke

PingReactive sent 5 callbacks and the proxy delivered all 5 to HyperEVM (e.g. [0x13f2bf4a…a1dc](https://hyperevmscan.io/tx/0x13f2bf4aa0ac6a98d2c5e6280f87fce1e61fb85c90b4f827177f440d3efea1dc)). Each one ended in `CallbackFailure`, because the 200k callback gas leaves only ~15k for `pong` once the proxy takes its ~185k overhead. A node-side replay of the same payload with ≥ 215k gas succeeds, so authentication is correct (`rvm` = PingReactive). The real loop above shows end-to-end delivery. See the notes in `docs/DEPLOY.md`.

## Every setup transaction (in order)

- Base approve USDC->CCTP TokenMessengerV2: 0x6be5468aa87bb5b007f44f9833d9497b670f9e5e5a9d1ac674c76c03e664b32b
- Base CCTP depositForBurn 12 USDC -> HyperEVM (domain 19), standard: 0xa5537dac83269846d8184e2813e4ee9345117ea90a2d7570d8d5bbeedf7c80d4
- HyperEVM 0.002 HYPE -> Core (0x2222) to activate deployer: 0x5c26567a2288313bed3b98a3456e3a766113a8708a98a186e54a7a47cb7645d7
- Reactive PingReactive deploy (0.5 REACT funded): 0x188cff9eef5b14525cbf50fcb2bad6888c453ddf7d4679d3f44c9899250a801c
- HyperEVM PingReceiver deploy (0.003 HYPE funded): 0x59888dc5b66100771c115d9f4d6e281a0b2496c7ae3ddc8c45cc3e4a86f86640
- Reactive PingReactive.start(receiver) subscribe Cron100 + Base swaps: 0xe235680be2155768ec80e6989f7e51b9180da9b5a5193ae95963066e58149366
- Reactive HedgeReactive deploy (10 REACT funded): 0x26ca78548830c46787b50875968dcfb231b15d06df79054189026a597c22f8f8
- HyperEVM smoke callbacks delivered by proxy but CallbackFailure (OOG: PingReactive CALLBACK_GAS 200k, proxy keeps ~185k): 0x13f2bf4aa0ac6a98d2c5e6280f87fce1e61fb85c90b4f827177f440d3efea1dc (+4 more)
- Reactive PingReactive.withdraw 0.43 REACT back: 0xed49f3a93f87832e230e04bbe62ed37608840234d725eb5e412b307dfc24966a
- HyperEVM PingReceiver.withdraw 0.0029 HYPE back: 0x8af097f15d40884058b898a095844e95536d916e7edd650b2564d8423522e454
- HyperEVM CCTP receiveMessage (mint 12 USDC to deployer): 0x281f6d134aa8d4fb9a10f366ae9fa946b7be701596c8d47eb56a3d37c7f16350
- HyperEVM approve USDC->CoreDepositWallet: 0x8b5ccd5db5a75386cc167bd132a8705bdf548ffefff4591431f8d48771610184
- HyperEVM CoreDepositWallet.deposit 1.5 USDC (activates deployer on HyperCore; 1 USDC activation fee): 0xf1d875120a61a3c9d13ef8d18368c90a5da90fb03c8e8c495e5141704fc850fd
- HyperEVM evmUserModify usingBigBlocks=true (HyperCore action, no EVM tx)
- HyperEVM HedgerFactory deploy (big block): 0x3160d4855f68b16369a54a3b76c2cda847a31967afcdbad21bba2a10936e7aa5
- HyperEVM evmUserModify usingBigBlocks=false (HyperCore action)
- Base StrategyVault deploy: 0x87addd91b3e3b403fe35004a15ac07ec255d34c6e2557351d5a64cb81cd92949
- Reactive HedgeReactive.initVaults(Base vault) + subscribe: 0xc34dbc35a24ecd891d9faf3e284d8d8784d1951696d6e2d4d8981c7027fe2ab1
- Base approve USDC->SwapRouter02: 0x3b7a09da847bb1b5d70254c7131d7fbfb789b40e7d1384a821f66ab4d5178c8a
- Base swap 4.6 USDC -> 0.002835 WETH (Uniswap v3 0.05%): 0xbeb9d13f21567003c5ca06cff7f8bc72afd891e9d6883a15565d48402ce8c49b
- Base wrap 0.0058 ETH -> WETH: 0xbfe84c6fdb97dfc99002a1dd89a96abc9002ff54bc1f897fc4d19b04274b723c
- Base approve WETH->NPM: 0x6640e387746f8c32d6968f9d88321508daf2652709c56e3103d1489c29087d50
- Base approve USDC->NPM: 0x529aaeb930f9940539c52139d5b34450810e0b6c8aa456e624a19c43814eccc2
- Base mint LP WETH/USDC 0.05% tokenId 6703356 (0.008635 WETH + 3.604 USDC, ticks -202610..-201600): 0xb2bf53201ea1f9d23ad8bfa5d03911b8c084cfcfdbdd4d519e3a305630df0a93
- HyperEVM approve USDC->HedgerFactory: 0x0f6d976deaa382503f80ef3bdd03728c6d092e2b88a571d77358361b8a97ec64
- HyperEVM HedgerFactory.create (Hedger 0xF9d900D6585044cA1b410f193D1240eDFd73F6Cc, 10.5 USDC margin, 0.01 HYPE): 0xf322fb300400c072635682d23aa4d7c5ca7ce8fc6ff7433bb906e4ed82d0c14c
- HyperEVM HedgerFactory.syncMargin (Core spot 9.5 USDC -> perp): 0x569b21a956dcd9ed6fd54c686f1f0a59187d79c6515f81432bfbeba4a8d0a90e
- HyperEVM HedgerFactory.withdrawMargin $5 (perp->spot->Hedger EVM, 0.0002 HYPE for Core->EVM fee): 0x8e837dfe3323cd3438ac25015d5448c1779daad7156693fa021969c7438885bf
- HyperEVM Hedger.sweep(USDC) $5 -> owner (completes Core->EVM round trip): 0x44f7d7d302f0f73fb61b4c224aeba5dc8e19b45d07327b8eae4760da9f226980
- HyperEVM approve USDC->factory: 0xfb741429eaa46eac739354015786bbce9429e829b375d07c7a96a9437cf665db
- HyperEVM HedgerFactory.depositMargin $5 back to Hedger Core: 0xb3f126dd47c9a8528e5ab6ea8105a90378e6ced8ded45d858d4e6d203a377618
- HyperEVM HedgerFactory.syncMargin (spot->perp, equity back to 9.5): 0x9f58fc5289c7549d1a73dfcb03497437bc8007434896633f6ffa4fe1f3a0cc68
- Base NPM.approve(vault, 6703356): 0xe8bccfc1af6d32a7bdafc1b09d8c1cbcb551f30adb46222842208ede39559629
- Base StrategyVault.register(6703356, hedgeBps 10000, band 0.01 ETH, cooldown 60, slip 50, lev 5x) [LOOP ORIGIN]: 0x94704b7ade146b75a6868ceddd4eb82ceb19e750ff802f2791487531f1d666cb
- Reactive react() on StrategyRegistered -> HedgeRequested (callback request): 0xc171733ff40256a9ead209cca53c2428ba3452e661356ce5c7f83933e956e6db
- HyperEVM callback Hedger.applyHedge -> HedgeOrderSent sell 0.0086 ETH IOC via CoreWriter: 0x38d0fc91e3eabca24d13837f5aee8eefff192dbd213feff3f4826da209e37f42
- HyperCore fill: Open Short 0.0086 ETH @1619.6, cloid 0x00000000000000010000000000000001, L1 hash 0xdbfcb803c72cb8cfdd760449d90c52000037cfe9622fd7a17fc56356862092ba (time 1795944959366 ms)
