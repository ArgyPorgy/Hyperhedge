import { ponder } from "ponder:registry";
import {
  activity,
  callbackPost,
  hedger,
  incident,
  loop,
  originLog,
  poolBounds,
  reactiveState,
  reactiveTx,
  skip,
  snapshot,
  strategy,
  subscription,
} from "ponder:schema";
import { HedgeKind, type Network, networkConfig } from "@hyperhedge/shared";
import { type Hex, toHex } from "viem";

const cfg = networkConfig((process.env.HH_NETWORK ?? "mainnet") as Network, process.env);
const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const loopId = (id: Hex, seq: bigint) => `${id}-${seq}`;
const uintToHash = (v: bigint) => toHex(v, { size: 32 });
const ts = (t: bigint) => Number(t);

const STATUS = { active: "active", paused: "paused", closed: "closed", withdrawn: "withdrawn" } as const;

// ------------------------------------------------------------------------------------------------
// Origin chain: StrategyVault and the pool
// ------------------------------------------------------------------------------------------------

ponder.on("StrategyVault:StrategyRegistered", async ({ event, context }) => {
  const a = event.args;
  const now = ts(event.block.timestamp);
  const fields = {
    owner: a.owner,
    originChainId: context.chain.id,
    vault: event.log.address,
    pool: a.pool,
    tokenId: a.tokenId,
    liquidity: a.liquidity,
    tickLower: a.tickLower,
    tickUpper: a.tickUpper,
    hedger: a.hedger,
    hedgeBps: a.params.hedgeBps,
    bandSz: a.params.bandSz,
    cooldown: a.params.cooldown,
    maxSlipBps: a.params.maxSlipBps,
    maxLevX100: a.params.maxLevX100,
    closeOnPause: a.params.closeOnPause,
    status: STATUS.active,
    guardianLocked: false,
    lastSqrtP: a.sqrtPriceX96,
    createdAt: now,
    createdTx: event.transaction.hash,
    updatedAt: now,
  };
  await context.db
    .insert(strategy)
    .values({ id: a.id, ...fields })
    .onConflictDoUpdate(fields);
  await recordOrigin(event, context, "register", null, a.sqrtPriceX96, null);
  await recordActivity(event, context, a.owner, a.id, "register", { tokenId: a.tokenId.toString() });
});

ponder.on("StrategyVault:StrategyUpdated", async ({ event, context }) => {
  const a = event.args;
  const row = await context.db.find(strategy, { id: a.id });
  if (row) {
    await context.db.update(strategy, { id: a.id }).set({
      liquidity: a.liquidity,
      hedgeBps: a.params.hedgeBps,
      bandSz: a.params.bandSz,
      cooldown: a.params.cooldown,
      maxSlipBps: a.params.maxSlipBps,
      maxLevX100: a.params.maxLevX100,
      closeOnPause: a.params.closeOnPause,
      lastSqrtP: a.sqrtPriceX96,
      updatedAt: ts(event.block.timestamp),
    });
  }
  await recordOrigin(event, context, "update", null, a.sqrtPriceX96, null);
  await recordActivity(event, context, row?.owner ?? null, a.id, "update", {
    hedgeBps: a.params.hedgeBps,
    bandSz: a.params.bandSz.toString(),
  });
});

ponder.on("StrategyVault:StrategyPaused", async ({ event, context }) => {
  const row = await setStatus(event, context, event.args.id, STATUS.paused);
  await recordOrigin(event, context, "pause", null, null, null);
  await recordActivity(event, context, row?.owner ?? null, event.args.id, "pause", null);
});

ponder.on("StrategyVault:StrategyResumed", async ({ event, context }) => {
  const row = await setStatus(event, context, event.args.id, STATUS.active);
  await recordOrigin(event, context, "resume", null, event.args.sqrtPriceX96, null);
  await recordActivity(event, context, row?.owner ?? null, event.args.id, "resume", null);
});

ponder.on("StrategyVault:StrategyClosed", async ({ event, context }) => {
  const row = await setStatus(event, context, event.args.id, STATUS.closed);
  await recordOrigin(event, context, "close", null, null, null);
  await recordActivity(event, context, row?.owner ?? null, event.args.id, "close", null);
});

ponder.on("StrategyVault:StrategyWithdrawn", async ({ event, context }) => {
  await setStatus(event, context, event.args.id, STATUS.withdrawn);
  await recordActivity(event, context, event.args.owner, event.args.id, "withdraw", {
    tokenId: event.args.tokenId.toString(),
  });
});

ponder.on("StrategyVault:GuardianPaused", async ({ event, context }) => {
  const row = await context.db.find(strategy, { id: event.args.id });
  if (row) {
    await context.db.update(strategy, { id: event.args.id }).set({ guardianLocked: event.args.locked });
  }
  await recordActivity(
    event,
    context,
    row?.owner ?? null,
    event.args.id,
    event.args.locked ? "guardian_pause" : "guardian_release",
    null,
  );
});

ponder.on("StrategyVault:FeesCollected", async ({ event, context }) => {
  const a = event.args;
  const row = await context.db.find(strategy, { id: a.id });
  if (row) {
    await context.db.update(strategy, { id: a.id }).set({
      fees0: row.fees0 + a.amount0,
      fees1: row.fees1 + a.amount1,
      protocolFees0: row.protocolFees0 + a.fee0,
      protocolFees1: row.protocolFees1 + a.fee1,
    });
  }
  await recordActivity(event, context, row?.owner ?? null, a.id, "collect", {
    amount0: a.amount0.toString(),
    amount1: a.amount1.toString(),
    fee0: a.fee0.toString(),
    fee1: a.fee1.toString(),
  });
});

ponder.on("Pool:Swap", async ({ event, context }) => {
  await recordOrigin(event, context, "swap", event.log.address, event.args.sqrtPriceX96, event.args.tick);
});

// ------------------------------------------------------------------------------------------------
// Reactive Network: HedgeReactive and the system contract
// ------------------------------------------------------------------------------------------------

ponder.on("HedgeReactive:HedgeRequested", async ({ event, context }) => {
  const a = event.args;
  const tx = await context.db
    .insert(reactiveTx)
    .values({ hash: event.transaction.hash, callbacks: 1 })
    .onConflictDoUpdate((row) => ({ callbacks: row.callbacks + 1 }));
  const fields = {
    kind: a.kind,
    target: a.target,
    sqrtP: a.sqrtP,
    // Heartbeats originate from the cron log on Reactive itself.
    originChainId: a.kind === HedgeKind.HEARTBEAT ? context.chain.id : null,
    originTx: uintToHash(a.originTx),
    originLogIndex: Number(a.logIndex),
    reactiveTx: event.transaction.hash,
    reactiveBlock: event.block.number,
    reactiveTs: ts(event.block.timestamp),
    reactiveCallbackIx: tx.callbacks - 1,
    updatedAt: ts(event.block.timestamp),
  };
  await context.db
    .insert(loop)
    .values({ id: loopId(a.id, a.seq), strategyId: a.id, seq: a.seq, ...fields })
    .onConflictDoUpdate(fields);
});

ponder.on("HedgeReactive:HedgeSkipped", async ({ event, context }) => {
  await context.db
    .insert(skip)
    .values({
      id: event.id,
      strategyId: event.args.id,
      reason: event.args.reason,
      txHash: event.transaction.hash,
      ts: ts(event.block.timestamp),
    })
    .onConflictDoNothing();
});

ponder.on("HedgeReactive:StrategySynced", async ({ event, context }) => {
  const a = event.args;
  const row = await context.db.find(strategy, { id: a.id });
  if (!row) return;
  await context.db.update(strategy, { id: a.id }).set({
    reactiveStatus: a.status,
    hedgedSz: a.hedgedSz,
    lowerTrigger: a.lowerTrigger,
    upperTrigger: a.upperTrigger,
    reactiveSyncedAt: ts(event.block.timestamp),
  });
});

ponder.on("HedgeReactive:PoolBounds", async ({ event, context }) => {
  const a = event.args;
  const fields = {
    maxLower: a.maxLower,
    minUpper: a.minUpper,
    active: a.active,
    updatedAt: ts(event.block.timestamp),
  };
  await context.db
    .insert(poolBounds)
    .values({ poolKey: a.pool, ...fields })
    .onConflictDoUpdate(fields);
});

ponder.on("HedgeReactive:Subscribed", async ({ event, context }) => {
  await upsertSubscription(event, context, true);
});

ponder.on("HedgeReactive:Unsubscribed", async ({ event, context }) => {
  await upsertSubscription(event, context, false);
});

ponder.on("HedgeReactive:CallbacksPaused", async ({ event, context }) => {
  const now = ts(event.block.timestamp);
  await context.db
    .insert(reactiveState)
    .values({ id: "reactive", callbacksPaused: event.args.paused, updatedAt: now })
    .onConflictDoUpdate({ callbacksPaused: event.args.paused, updatedAt: now });
});

ponder.on("ReactiveSystem:CallbackPosted", async ({ event, context }) => {
  const a = event.args;
  await context.db
    .insert(callbackPost)
    .values({
      reactiveTx: uintToHash(a.rvmTxHash_),
      callbackIx: Number(a.callbackIx_),
      destChainId: Number(a.destChainId_),
      destTx: uintToHash(a.destTxHash_),
      error: a.err === "0x" ? null : a.err,
      postedBlock: event.block.number,
      postedTs: ts(event.block.timestamp),
    })
    .onConflictDoNothing();
});

ponder.on("ReactiveSystem:BlacklistContract", async ({ event, context }) => {
  await setBlacklisted(event, context, true);
});

ponder.on("ReactiveSystem:WhitelistContract", async ({ event, context }) => {
  await setBlacklisted(event, context, false);
});

ponder.on("ReactiveSystem:ReactiveContractReverted", async ({ event, context }) => {
  await context.db
    .insert(incident)
    .values({
      id: event.id,
      kind: "reactive_reverted",
      chainId: context.chain.id,
      subject: event.args.reactive_,
      strategyId: null,
      txHash: event.transaction.hash,
      ts: ts(event.block.timestamp),
      detail: { error: event.args.error_, topic0: event.args.log_.topic0.toString() },
    })
    .onConflictDoNothing();
});

// ------------------------------------------------------------------------------------------------
// Destination chain: HedgerFactory engine, HyperHedger accounts, callback proxy
// ------------------------------------------------------------------------------------------------

ponder.on("HedgerFactory:HedgerCreated", async ({ event, context }) => {
  const a = event.args;
  await context.db
    .insert(hedger)
    .values({
      address: a.hedger,
      strategyId: a.strategyId,
      owner: a.owner,
      index: a.index,
      maxLevX100: a.params.maxLevX100,
      maxSlipBps: a.params.maxSlipBps,
      divergenceBps: a.params.divergenceBps,
      maxOrdersPerHour: a.params.maxOrdersPerHour,
      inflightTtl: a.params.inflightTtl,
      initialDeposit: a.initialDeposit,
      createdAt: ts(event.block.timestamp),
      createdTx: event.transaction.hash,
    })
    .onConflictDoNothing();
  await recordActivity(event, context, a.owner, a.strategyId, "create_hedger", {
    hedger: a.hedger,
    deposit: a.initialDeposit.toString(),
  });
});

ponder.on("HedgerFactory:HedgeOrderSent", async ({ event, context }) => {
  const a = event.args;
  if (a.seq === 0n) {
    await recordActivity(event, context, null, a.id, "owner_order", {
      cloid: a.cloid.toString(),
      isBuy: a.isBuy,
      sz: a.sz.toString(),
      px: a.limitPx.toString(),
    });
    return;
  }
  await upsertCallback(event, context, a.id, a.seq, {
    cloid: a.cloid,
    isBuy: a.isBuy,
    orderSz: a.sz,
    orderPx: a.limitPx,
    expectedSzi: a.expectedSzi,
  });
});

ponder.on("HedgerFactory:HedgeRejected", async ({ event, context }) => {
  await upsertCallback(event, context, event.args.id, event.args.seq, { rejectReason: event.args.reason });
});

ponder.on("HedgerFactory:HedgeNoop", async ({ event, context }) => {
  await upsertCallback(event, context, event.args.id, event.args.seq, { noopReason: event.args.reason });
});

ponder.on("HedgerFactory:HedgeClamped", async ({ event, context }) => {
  await upsertCallback(event, context, event.args.id, event.args.seq, { clamped: true });
});

ponder.on("HedgerFactory:Evaluated", async ({ event, context }) => {
  await upsertCallback(event, context, event.args.id, event.args.seq, {
    oracleTarget: event.args.oracleTarget,
  });
});

ponder.on("HedgerFactory:Snapshot", async ({ event, context }) => {
  const a = event.args;
  const now = ts(event.block.timestamp);
  await context.db
    .insert(snapshot)
    .values({
      id: event.id,
      strategyId: a.id,
      txHash: event.transaction.hash,
      block: event.block.number,
      ts: now,
      szi: a.szi,
      accountValue: a.accountValue,
      ntlPos: a.ntlPos,
      oraclePx6: a.oraclePx,
    })
    .onConflictDoNothing();
  if (await context.db.find(strategy, { id: a.id })) {
    await context.db.update(strategy, { id: a.id }).set({
      szi: a.szi,
      accountValue: a.accountValue,
      ntlPos: a.ntlPos,
      oraclePx6: a.oraclePx,
      snapshotAt: now,
    });
  }
});

ponder.on("HedgerFactory:MarginLow", async ({ event, context }) => {
  const a = event.args;
  if (await context.db.find(strategy, { id: a.id })) {
    await context.db.update(strategy, { id: a.id }).set({ marginLowAt: ts(event.block.timestamp) });
  }
  await context.db
    .insert(incident)
    .values({
      id: event.id,
      kind: "margin_low",
      chainId: context.chain.id,
      subject: null,
      strategyId: a.id,
      txHash: event.transaction.hash,
      ts: ts(event.block.timestamp),
      detail: { accountValue: a.accountValue.toString(), ntlPos: a.ntlPos.toString() },
    })
    .onConflictDoNothing();
});

ponder.on("HedgerFactory:ModeChanged", async ({ event, context }) => {
  const a = event.args;
  if (await context.db.find(strategy, { id: a.id })) {
    await context.db
      .update(strategy, { id: a.id })
      .set({ reactiveMode: a.reactiveMode, ownerMode: a.ownerMode });
  }
});

ponder.on("HedgerFactory:OwnerClose", async ({ event, context }) => {
  await recordActivity(event, context, null, event.args.id, "owner_close", {
    nonce: event.args.nonce.toString(),
  });
});

ponder.on("HedgerFactory:MarginDeposited", async ({ event, context }) => {
  await recordActivity(event, context, null, event.args.id, "deposit_margin", {
    amount: event.args.amount.toString(),
  });
});

ponder.on("HedgerFactory:MarginSynced", async ({ event, context }) => {
  await recordActivity(event, context, null, event.args.id, "sync_margin", {
    ntl: event.args.ntl.toString(),
  });
});

ponder.on("HedgerFactory:MarginWithdrawRequested", async ({ event, context }) => {
  await recordActivity(event, context, null, event.args.id, "withdraw_margin", {
    usd: event.args.usd6.toString(),
    hype: event.args.hypeToCore.toString(),
  });
});

ponder.on("HedgerFactory:MirrorFill", async ({ event, context }) => {
  await recordActivity(event, context, null, event.args.id, "mirror_fill", {
    cloid: event.args.cloid.toString(),
    szi: event.args.szi.toString(),
    px8: event.args.px8.toString(),
  });
});

ponder.on("HyperHedger:Swept", async ({ event, context }) => {
  const h = await context.db.find(hedger, { address: event.log.address });
  await recordActivity(event, context, h?.owner ?? null, h?.strategyId ?? null, "sweep", {
    token: event.args.token,
    amount: event.args.amount.toString(),
  });
});

ponder.on("HyperHedger:NativeWithdrawn", async ({ event, context }) => {
  const h = await context.db.find(hedger, { address: event.log.address });
  await recordActivity(event, context, h?.owner ?? null, h?.strategyId ?? null, "withdraw_native", {
    amount: event.args.amount.toString(),
  });
});

ponder.on("CallbackProxy:CallbackFailure", async ({ event, context }) => {
  const h = await context.db.find(hedger, { address: event.args.target_ });
  if (!h) return;
  const payload = event.args.payload_;
  // applyHedge/heartbeat/pauseHedge/close(address rvm, bytes32 id, uint64 seq, ...). Reactive overwrites the
  // first argument with the requesting contract, so a foreign rvm means someone else targeted this Hedger.
  const full = payload.length >= 2 + 2 * 100;
  const rvm = full ? (`0x${payload.slice(2 + 8 + 24, 2 + 8 + 64)}` as Hex) : null;
  const seq = full ? BigInt(`0x${payload.slice(2 + 8 + 128, 2 + 8 + 192)}`) : null;
  await context.db
    .insert(incident)
    .values({
      id: event.id,
      kind: "callback_failure",
      chainId: context.chain.id,
      subject: event.args.target_,
      strategyId: h.strategyId,
      txHash: event.transaction.hash,
      ts: ts(event.block.timestamp),
      detail: { selector: payload.slice(0, 10), rvm, seq: seq?.toString() ?? null },
    })
    .onConflictDoNothing();
  if (seq != null && rvm != null && sameAddress(rvm, cfg.reactive)) {
    await upsertCallback(event, context, h.strategyId, seq, { callbackError: event.transaction.hash });
  }
});

// ------------------------------------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------------------------------------

type Db = Parameters<Parameters<typeof ponder.on<"StrategyVault:StrategyPaused">>[1]>[0]["context"]["db"];
type Ctx = { db: Db; chain: { id: number } };
type AnyEvent = {
  id: string;
  block: { number: bigint; timestamp: bigint };
  transaction: { hash: Hex };
  log: { logIndex: number; address: Hex };
};

async function setStatus(event: AnyEvent, context: Ctx, id: Hex, status: string) {
  const row = await context.db.find(strategy, { id });
  if (row) await context.db.update(strategy, { id }).set({ status, updatedAt: ts(event.block.timestamp) });
  return row;
}

async function recordOrigin(
  event: AnyEvent,
  context: Ctx,
  kind: string,
  pool: Hex | null,
  sqrtP: bigint | null,
  tick: number | null,
) {
  await context.db
    .insert(originLog)
    .values({
      chainId: context.chain.id,
      txHash: event.transaction.hash,
      logIndex: event.log.logIndex,
      block: event.block.number,
      ts: ts(event.block.timestamp),
      kind,
      pool,
      sqrtP,
      tick,
    })
    .onConflictDoNothing();
}

async function recordActivity(
  event: AnyEvent,
  context: Ctx,
  owner: Hex | null,
  strategyId: Hex | null,
  action: string,
  detail: Record<string, unknown> | null,
) {
  await context.db
    .insert(activity)
    .values({
      id: event.id,
      chainId: context.chain.id,
      owner,
      strategyId,
      action,
      txHash: event.transaction.hash,
      ts: ts(event.block.timestamp),
      detail,
    })
    .onConflictDoNothing();
}

async function upsertCallback(
  event: AnyEvent,
  context: Ctx,
  id: Hex,
  seq: bigint,
  extra: Partial<typeof loop.$inferInsert>,
) {
  const fields = {
    callbackChainId: context.chain.id,
    callbackTx: event.transaction.hash,
    callbackBlock: event.block.number,
    callbackTs: ts(event.block.timestamp),
    updatedAt: ts(event.block.timestamp),
    ...extra,
  };
  await context.db
    .insert(loop)
    .values({ id: loopId(id, seq), strategyId: id, seq, ...fields })
    .onConflictDoUpdate(fields);
}

async function upsertSubscription(
  event: AnyEvent & { args: { chainId: bigint; c: Hex; t0: bigint; t1: bigint } },
  context: Ctx,
  active: boolean,
) {
  const a = event.args;
  const id = `${a.chainId}-${a.c.toLowerCase()}-${a.t0}-${a.t1}`;
  const fields = { active, updatedAt: ts(event.block.timestamp) };
  await context.db
    .insert(subscription)
    .values({ id, chainId: a.chainId, contract: a.c, topic0: a.t0, topic1: a.t1, ...fields })
    .onConflictDoUpdate(fields);
}

async function setBlacklisted(event: AnyEvent, context: Ctx, blacklisted: boolean) {
  const now = ts(event.block.timestamp);
  await context.db
    .insert(reactiveState)
    .values({ id: "reactive", blacklisted, updatedAt: now })
    .onConflictDoUpdate({ blacklisted, updatedAt: now });
}
