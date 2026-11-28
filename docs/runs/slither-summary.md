# Slither summary

Total detectors: 98

| Impact | Check | Count |
| --- | --- | ---: |
| Informational | `assembly` | 1 |
| Informational | `low-level-calls` | 6 |
| Informational | `naming-convention` | 6 |
| Informational | `too-many-digits` | 1 |
| Informational | `unindexed-event-address` | 6 |
| Low | `calls-loop` | 2 |
| Low | `missing-zero-check` | 3 |
| Low | `reentrancy-benign` | 5 |
| Low | `reentrancy-events` | 26 |
| Low | `timestamp` | 7 |
| Medium | `divide-before-multiply` | 2 |
| Medium | `incorrect-equality` | 1 |
| Medium | `locked-ether` | 1 |
| Medium | `reentrancy-no-eth` | 22 |
| Medium | `uninitialized-local` | 4 |
| Medium | `unused-return` | 4 |
| Optimization | `immutable-states` | 1 |

First-party High/Medium (src/):

- **Medium** `divide-before-multiply`: HedgeEngine._clamp(bytes32,uint64,int256,HedgeEngine.Market,uint16,bool) (src/hyperevm/HedgeEngine.sol#432-443) performs a multiplication on the result of a division:
- **Medium** `divide-before-multiply`: HedgeEngine._clamp(bytes32,uint64,int256,HedgeEngine.Market,uint16,bool) (src/hyperevm/HedgeEngine.sol#432-443) performs a multiplication on the result of a division:
- **Medium** `incorrect-equality`: HedgeReactive._requestHeartbeat(bytes32,HedgeReactive.Strategy,uint256,uint256) (src/reactive/HedgeReactive.sol#329-340) uses a dangerous strict equality:
- **Medium** `locked-ether`: Contract locking ether found:
- **Medium** `reentrancy-no-eth`: Reentrancy in HedgeReactive._onLiquidity(IReactive.LogRecord) (src/reactive/HedgeReactive.sol#346-375):
- **Medium** `reentrancy-no-eth`: Reentrancy in HedgeReactive._deactivate(bytes32,bytes32,HedgeReactive.Pool) (src/reactive/HedgeReactive.sol#693-700):
- **Medium** `reentrancy-no-eth`: Reentrancy in HedgeReactive._onCron(IReactive.LogRecord) (src/reactive/HedgeReactive.sol#315-327):
- **Medium** `reentrancy-no-eth`: Reentrancy in HedgeReactive._onResumed(IReactive.LogRecord,bytes32) (src/reactive/HedgeReactive.sol#490-513):
- **Medium** `reentrancy-no-eth`: Reentrancy in HedgeReactive.initVaults(HedgeReactive.VaultConfig[]) (src/reactive/HedgeReactive.sol#229-244):
- **Medium** `reentrancy-no-eth`: Reentrancy in HedgeReactive._onRegistered(IReactive.LogRecord,address,bytes32) (src/reactive/HedgeReactive.sol#391-442):
- **Medium** `reentrancy-no-eth`: Reentrancy in HedgeReactive._onClosed(IReactive.LogRecord,address,bytes32) (src/reactive/HedgeReactive.sol#515-541):
- **Medium** `reentrancy-no-eth`: Reentrancy in HedgeReactive._onResumed(IReactive.LogRecord,bytes32) (src/reactive/HedgeReactive.sol#490-513):
- **Medium** `reentrancy-no-eth`: Reentrancy in HedgeReactive._unsubscribe(uint256,address,uint256,uint256) (src/reactive/HedgeReactive.sol#765-774):
- **Medium** `reentrancy-no-eth`: Reentrancy in HedgeReactive._activate(bytes32,bytes32,HedgeReactive.Pool) (src/reactive/HedgeReactive.sol#682-691):
- **Medium** `reentrancy-no-eth`: Reentrancy in HedgeReactive._onRegistered(IReactive.LogRecord,address,bytes32) (src/reactive/HedgeReactive.sol#391-442):
- **Medium** `reentrancy-no-eth`: Reentrancy in HedgeReactive._onPaused(IReactive.LogRecord,bytes32) (src/reactive/HedgeReactive.sol#470-488):
- **Medium** `reentrancy-no-eth`: Reentrancy in StrategyVault.withdraw(bytes32) (src/base/StrategyVault.sol#252-266):
- **Medium** `reentrancy-no-eth`: Reentrancy in HedgeReactive._onClosed(IReactive.LogRecord,address,bytes32) (src/reactive/HedgeReactive.sol#515-541):
- **Medium** `reentrancy-no-eth`: Reentrancy in PingReactive.react(IReactive.LogRecord) (src/smoke/PingReactive.sol#65-82):
- **Medium** `reentrancy-no-eth`: Reentrancy in HedgeReactive._requestApply(bytes32,HedgeReactive.Strategy,HedgeReactive.Ctx,int64) (src/reactive/HedgeReactive.sol#585-598):
- **Medium** `reentrancy-no-eth`: Reentrancy in HedgeReactive._onUpdated(IReactive.LogRecord,bytes32) (src/reactive/HedgeReactive.sol#444-468):
- **Medium** `reentrancy-no-eth`: Reentrancy in HedgeReactive._onClosed(IReactive.LogRecord,address,bytes32) (src/reactive/HedgeReactive.sol#515-541):
- **Medium** `reentrancy-no-eth`: Reentrancy in HedgeReactive._onRegistered(IReactive.LogRecord,address,bytes32) (src/reactive/HedgeReactive.sol#391-442):
- **Medium** `reentrancy-no-eth`: Reentrancy in HedgeReactive._evaluate(bytes32,HedgeReactive.Strategy,HedgeReactive.Ctx) (src/reactive/HedgeReactive.sol#550-564):
- **Medium** `reentrancy-no-eth`: Reentrancy in HedgeReactive._subscribe(uint256,address,uint256,uint256) (src/reactive/HedgeReactive.sol#752-763):
- **Medium** `reentrancy-no-eth`: Reentrancy in HedgeReactive._requestControl(bytes32,HedgeReactive.Strategy,bytes,uint8,bool,IReactive.LogRecord) (src/reactive/HedgeReactive.sol#602-624):
- **Medium** `uninitialized-local`: HedgeReactive._onCrossing(bytes32,HedgeReactive.Pool,HedgeReactive.Ctx).sent (src/reactive/HedgeReactive.sol#287) is a local variable never initialized
- **Medium** `uninitialized-local`: HedgeEngine._closePosition(address,HedgeEngine.Config,HedgeEngine.State,uint64,uint64,bool).o (src/hyperevm/HedgeEngine.sol#459) is a local variable never initialized
- **Medium** `uninitialized-local`: PingReactive.react(IReactive.LogRecord).ok (src/smoke/PingReactive.sol#69) is a local variable never initialized
- **Medium** `uninitialized-local`: HedgeEngine._rebalance(address,HedgeEngine.Config,HedgeEngine.State,uint64,HedgeTarget,bool).o (src/hyperevm/HedgeEngine.sol#373) is a local variable never initialized
- **Medium** `unused-return`: StrategyVault.decreaseLiquidity(bytes32,uint128,uint256,uint256,uint256) (src/base/StrategyVault.sol#312-341) ignores return value by npm.decreaseLiquidity(INonfungiblePositionManager.DecreaseLiquidityParams({tokenId:st.tokenId,liquidity:li
- **Medium** `unused-return`: StrategyVault._sqrtPrice(address) (src/base/StrategyVault.sol#543-545) ignores return value by (s,None,None,None,None,None,None) = IUniswapV3Pool(pool).slot0() (src/base/StrategyVault.sol#544)
- **Medium** `unused-return`: StrategyVault._positionInfo(uint256) (src/base/StrategyVault.sol#525-537) ignores return value by (None,None,token0,token1,fee,tickLower,tickUpper,liquidity,None,None,None,None) = npm.positions(tokenId) (src/base/StrategyVault.sol#533)
- **Medium** `unused-return`: StrategyVault._liquidity(uint256) (src/base/StrategyVault.sol#539-541) ignores return value by (None,None,None,None,None,None,None,liquidity,None,None,None,None) = npm.positions(tokenId) (src/base/StrategyVault.sol#540)
