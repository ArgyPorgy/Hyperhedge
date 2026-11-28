import { index, onchainTable, primaryKey } from "ponder";

/** One row per strategy; vault fields from Base, reactive fields from HedgeReactive, hedger fields from HyperEVM. */
export const strategy = onchainTable(
  "strategy",
  (t) => ({
    id: t.hex().primaryKey(),
    owner: t.hex().notNull(),
    originChainId: t.integer().notNull(),
    vault: t.hex().notNull(),
    pool: t.hex().notNull(),
    tokenId: t.bigint().notNull(),
    liquidity: t.bigint().notNull(),
    tickLower: t.integer().notNull(),
    tickUpper: t.integer().notNull(),
    hedger: t.hex().notNull(),
    hedgeBps: t.integer().notNull(),
    bandSz: t.bigint().notNull(),
    cooldown: t.integer().notNull(),
    maxSlipBps: t.integer().notNull(),
    maxLevX100: t.integer().notNull(),
    closeOnPause: t.boolean().notNull(),
    status: t.text().notNull(),
    guardianLocked: t.boolean().notNull().default(false),
    lastSqrtP: t.bigint(),
    fees0: t.bigint().notNull().default(0n),
    fees1: t.bigint().notNull().default(0n),
    protocolFees0: t.bigint().notNull().default(0n),
    protocolFees1: t.bigint().notNull().default(0n),
    createdAt: t.integer().notNull(),
    createdTx: t.hex().notNull(),
    updatedAt: t.integer().notNull(),
    // HedgeReactive view
    reactiveStatus: t.integer(),
    hedgedSz: t.bigint(),
    lowerTrigger: t.bigint(),
    upperTrigger: t.bigint(),
    reactiveSyncedAt: t.integer(),
    // HyperEVM view
    reactiveMode: t.integer(),
    ownerMode: t.integer(),
    szi: t.bigint(),
    accountValue: t.bigint(),
    ntlPos: t.bigint(),
    oraclePx6: t.bigint(),
    snapshotAt: t.integer(),
    marginLowAt: t.integer(),
    netDeposited: t.bigint(),
  }),
  (table) => ({ ownerIdx: index().on(table.owner), poolIdx: index().on(table.pool) }),
);

export const hedger = onchainTable("hedger", (t) => ({
  address: t.hex().primaryKey(),
  strategyId: t.hex().notNull(),
  owner: t.hex().notNull(),
  index: t.bigint().notNull(),
  maxLevX100: t.integer().notNull(),
  maxSlipBps: t.integer().notNull(),
  divergenceBps: t.integer().notNull(),
  maxOrdersPerHour: t.integer().notNull(),
  inflightTtl: t.integer().notNull(),
  initialDeposit: t.bigint().notNull(),
  createdAt: t.integer().notNull(),
  createdTx: t.hex().notNull(),
}));

/** One row per (strategyId, seq): origin log -> reactive tx -> callback tx; fills are joined by the API. */
export const loop = onchainTable(
  "loop",
  (t) => ({
    id: t.text().primaryKey(),
    strategyId: t.hex().notNull(),
    seq: t.bigint().notNull(),
    kind: t.integer(),
    target: t.bigint(),
    sqrtP: t.bigint(),
    originChainId: t.integer(),
    originTx: t.hex(),
    originLogIndex: t.integer(),
    reactiveTx: t.hex(),
    reactiveBlock: t.bigint(),
    reactiveTs: t.integer(),
    reactiveCallbackIx: t.integer(),
    callbackChainId: t.integer(),
    callbackTx: t.hex(),
    callbackBlock: t.bigint(),
    callbackTs: t.integer(),
    callbackError: t.hex(),
    cloid: t.bigint(),
    isBuy: t.boolean(),
    orderSz: t.bigint(),
    orderPx: t.bigint(),
    expectedSzi: t.bigint(),
    oracleTarget: t.bigint(),
    clamped: t.boolean(),
    rejectReason: t.integer(),
    noopReason: t.integer(),
    updatedAt: t.integer().notNull(),
  }),
  (table) => ({
    strategyIdx: index().on(table.strategyId),
    reactiveTxIdx: index().on(table.reactiveTx),
    callbackTxIdx: index().on(table.callbackTx),
    cloidIdx: index().on(table.cloid),
  }),
);

/** Number of callbacks requested per reactive transaction, to map CallbackPosted.callbackIx to a loop. */
export const reactiveTx = onchainTable("reactive_tx", (t) => ({
  hash: t.hex().primaryKey(),
  callbacks: t.integer().notNull(),
}));

export const callbackPost = onchainTable(
  "callback_post",
  (t) => ({
    reactiveTx: t.hex().notNull(),
    callbackIx: t.integer().notNull(),
    destChainId: t.integer().notNull(),
    destTx: t.hex().notNull(),
    error: t.hex(),
    postedBlock: t.bigint().notNull(),
    postedTs: t.integer().notNull(),
  }),
  (table) => ({ pk: primaryKey({ columns: [table.reactiveTx, table.callbackIx] }) }),
);

/** Origin logs (vault events, pool swaps) with their block time, keyed by tx hash and log index. */
export const originLog = onchainTable(
  "origin_log",
  (t) => ({
    chainId: t.integer().notNull(),
    txHash: t.hex().notNull(),
    logIndex: t.integer().notNull(),
    block: t.bigint().notNull(),
    ts: t.integer().notNull(),
    kind: t.text().notNull(),
    pool: t.hex(),
    sqrtP: t.bigint(),
    tick: t.integer(),
  }),
  (table) => ({
    pk: primaryKey({ columns: [table.chainId, table.txHash, table.logIndex] }),
    tsIdx: index().on(table.ts),
  }),
);

export const snapshot = onchainTable(
  "snapshot",
  (t) => ({
    id: t.text().primaryKey(),
    strategyId: t.hex().notNull(),
    txHash: t.hex().notNull(),
    block: t.bigint().notNull(),
    ts: t.integer().notNull(),
    szi: t.bigint().notNull(),
    accountValue: t.bigint().notNull(),
    ntlPos: t.bigint().notNull(),
    oraclePx6: t.bigint().notNull(),
  }),
  (table) => ({ strategyIdx: index().on(table.strategyId), txIdx: index().on(table.txHash) }),
);

export const skip = onchainTable(
  "skip",
  (t) => ({
    id: t.text().primaryKey(),
    strategyId: t.hex().notNull(),
    reason: t.integer().notNull(),
    txHash: t.hex().notNull(),
    ts: t.integer().notNull(),
  }),
  (table) => ({ strategyIdx: index().on(table.strategyId) }),
);

/** Owner and protocol actions across chains, for the activity feed. */
export const activity = onchainTable(
  "activity",
  (t) => ({
    id: t.text().primaryKey(),
    chainId: t.integer().notNull(),
    owner: t.hex(),
    strategyId: t.hex(),
    action: t.text().notNull(),
    txHash: t.hex().notNull(),
    ts: t.integer().notNull(),
    detail: t.json(),
  }),
  (table) => ({ ownerIdx: index().on(table.owner), strategyIdx: index().on(table.strategyId) }),
);

export const poolBounds = onchainTable("pool_bounds", (t) => ({
  poolKey: t.hex().primaryKey(),
  maxLower: t.bigint().notNull(),
  minUpper: t.bigint().notNull(),
  active: t.integer().notNull(),
  updatedAt: t.integer().notNull(),
}));

export const subscription = onchainTable("subscription", (t) => ({
  id: t.text().primaryKey(),
  chainId: t.bigint().notNull(),
  contract: t.hex().notNull(),
  topic0: t.bigint().notNull(),
  topic1: t.bigint().notNull(),
  active: t.boolean().notNull(),
  updatedAt: t.integer().notNull(),
}));

/** Network-level incidents: reactive reverts, blacklisting, callback failures on the destination proxy. */
export const incident = onchainTable(
  "incident",
  (t) => ({
    id: t.text().primaryKey(),
    kind: t.text().notNull(),
    chainId: t.integer().notNull(),
    subject: t.hex(),
    strategyId: t.hex(),
    txHash: t.hex().notNull(),
    ts: t.integer().notNull(),
    detail: t.json(),
  }),
  (table) => ({ kindIdx: index().on(table.kind), tsIdx: index().on(table.ts) }),
);

export const reactiveState = onchainTable("reactive_state", (t) => ({
  id: t.text().primaryKey(),
  callbacksPaused: t.boolean().notNull().default(false),
  blacklisted: t.boolean().notNull().default(false),
  updatedAt: t.integer().notNull(),
}));
