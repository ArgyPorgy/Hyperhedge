// Response shapes of the HyperHedge API (api/). Integers wider than 2^53 are decimal strings.

import type { ApiLoop, LegStats, LoopStatus } from "./loops";

export interface ApiConfig {
  network: "mainnet" | "mirror";
  /** Served from the seeded demo dataset (api/scripts/seed-demo.ts): nothing in it is on-chain. */
  demo: boolean;
  originChainId: number;
  reactiveChainId: number;
  destChainId: number;
  addresses: Record<string, string>;
  deployment: { complete: boolean; missing: string[] };
}

export interface ApiStrategy {
  id: string;
  owner: string;
  originChainId: number;
  vault: string;
  pool: string;
  tokenId: string;
  liquidity: string;
  tickLower: number;
  tickUpper: number;
  hedger: string;
  params: {
    hedgeBps: number;
    bandSz: string;
    cooldown: number;
    maxSlipBps: number;
    maxLevX100: number;
    closeOnPause: boolean;
  };
  status: "active" | "paused" | "closed" | "withdrawn";
  guardianLocked: boolean;
  createdAt: number;
  createdTx: string;
  updatedAt: number;
  reactive: {
    status: number | null;
    hedgedSz: string | null;
    lowerTrigger: string | null;
    upperTrigger: string | null;
    syncedAt: number | null;
  };
  /** Hedger mode as enforced on HyperEVM: max(reactiveMode, ownerMode). */
  mode: { reactive: number | null; owner: number | null; effective: number | null };
  /** Latest on-chain Snapshot from the Hedger: szi in 10^-szDecimals units, USD values with 6 decimals. */
  snapshot: {
    szi: string | null;
    accountValue: string | null;
    ntlPos: string | null;
    oraclePx6: string | null;
    at: number | null;
  };
  /** Live HyperCore account via the info API (mainnet only). */
  account: {
    timeMs: number;
    accountValue: number;
    totalNtlPos: number;
    marginUsed: number;
    withdrawable: number;
    szi: number;
    entryPx: number | null;
    unrealizedPnl: number | null;
    liquidationPx: number | null;
    fundingSinceOpen: number | null;
  } | null;
  /** Computed at the latest sampled pool price. */
  delta: {
    sqrtP: string | null;
    priceUsd: number | null;
    /** ETH held by the LP position. */
    lpEth: number | null;
    /** LP position value in USD. */
    lpUsd: number | null;
    targetEth: number | null;
    /** Size of the short. */
    hedgeEth: number | null;
    /** lpEth - hedgeEth: the strategy's remaining ETH exposure. */
    netEth: number | null;
    /** hedgeEth - targetEth: positive when over-hedged. */
    driftEth: number | null;
    bandEth: number | null;
    inRange: boolean | null;
    /** Pool prices at which the next rehedge becomes due (null when none). */
    triggerLowUsd: number | null;
    triggerHighUsd: number | null;
    rangeLowUsd: number;
    rangeHighUsd: number;
  };
  fees: { amount0: string; amount1: string; protocol0: string; protocol1: string };
  funding24h: number | null;
  lastLoop: { seq: number; status: LoopStatus; ts: number | null } | null;
  loops24h: number;
  marginLowAt: number | null;
  openAlerts: number;
}

export interface ApiSeries {
  price: { t: number; px: number }[];
  hedge: { t: number; szi: number }[];
  target: { t: number; eth: number }[];
  equity: { t: number; usd: number }[];
  loops: { t: number; seq: number; status: LoopStatus; kind: number | null }[];
}

export interface ApiLoopStats {
  window: string;
  count: number;
  byStatus: Record<string, number>;
  legs: {
    originToReactive: LegStats;
    reactiveToCallback: LegStats;
    callbackToFill: LegStats;
    total: LegStats;
  };
  /** The last bin is open-ended (upper = null). */
  histogram: { lower: number; upper: number | null; count: number }[];
  observedShare: number;
}

export interface ApiAlert {
  id: string;
  kind: string;
  severity: "page" | "warn" | "info";
  subject: string;
  strategyId: string | null;
  message: string;
  detail: Record<string, unknown> | null;
  openedMs: number;
  lastMs: number;
  closedMs: number | null;
}

export interface ApiHealth {
  network: string;
  nowMs: number;
  deployment: { complete: boolean; missing: string[] };
  indexer: {
    ready: boolean;
    delayed: boolean;
    chains: { name: string; chainId: number; block: number; timestamp: number; lagS: number }[];
  };
  workers: {
    name: string;
    okMs: number | null;
    error: string | null;
    errorMs: number | null;
    stale: boolean;
  }[];
  reactive: {
    address: string;
    balance: string | null;
    reserves: string | null;
    debt: string | null;
    burnPerDay: string | null;
    runwayDays: number | null;
    callbacksPaused: boolean;
    blacklisted: boolean;
    subscriptions: number;
  };
  hedgers: {
    address: string;
    strategyId: string;
    balance: string | null;
    proxyReserves: string | null;
    proxyDebt: string | null;
    burnPerDay: string | null;
    runwayDays: number | null;
  }[];
  alerts: { open: ApiAlert[]; recent: ApiAlert[] };
}

export interface ApiOverview {
  network: string;
  deployment: { complete: boolean; missing: string[] };
  strategies: { active: number; paused: number; closed: number; total: number };
  hedgedEth: number;
  hedgedUsd: number | null;
  /** Sum of lpEth - hedgeEth over live strategies. */
  netDeltaEth: number;
  /** LP value plus hedge account equity over live strategies. */
  equityUsd: number | null;
  pnl24h: {
    /** LP fees collected in the window, valued at the current price. */
    feesUsd: number | null;
    hedgeRealizedUsd: number;
    hedgeUnrealizedUsd: number;
    tradingFeesUsd: number;
    fundingUsd: number;
  };
  priceUsd: number | null;
  loops24h: number;
  latency24h: { p50: number | null; p95: number | null; n: number };
  lastLoop: ApiLoop | null;
  openAlerts: number;
  indexerDelayed: boolean;
}

export interface ApiActivity {
  id: string;
  chainId: number;
  owner: string | null;
  strategyId: string | null;
  action: string;
  txHash: string;
  ts: number;
  detail: Record<string, unknown> | null;
}

export interface ApiMarket {
  pool: string;
  priceUsd: number | null;
  tick: number | null;
  oraclePx: number | null;
  markPx: number | null;
  fundingRate: number | null;
  /** Sampled pool price, oldest first. */
  series: { t: number; px: number }[];
}

export interface Page<T> {
  items: T[];
  next: string | null;
}
