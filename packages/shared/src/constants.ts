/** Mirrors contracts/src/lib/HedgeTypes.sol. */
export const HedgeKind = {
  SWAP: 0,
  REGISTER: 1,
  UPDATE: 2,
  RESUME: 3,
  LIQUIDITY: 4,
  HEARTBEAT: 5,
  PAUSE: 6,
  CLOSE: 7,
} as const;

export const KIND_LABEL: Record<number, string> = {
  0: "Swap",
  1: "Register",
  2: "Update",
  3: "Resume",
  4: "Liquidity",
  5: "Heartbeat",
  6: "Pause",
  7: "Close",
};

/** HedgeReactive.HedgeSkipped reasons. */
export const SKIP_LABEL: Record<number, string> = {
  1: "Cooldown",
  2: "Callbacks paused",
  3: "Batch full",
  4: "Pool full",
  5: "Bad state",
  6: "Bad event",
  7: "Callback request failed",
};

/** HedgeEngine.HedgeRejected reasons. */
export const REJECT_LABEL: Record<number, string> = {
  1: "Binding",
  2: "Stale seq",
  3: "Mode",
  4: "Rate limit",
  5: "Precompile",
  6: "Price divergence",
  7: "Target divergence",
  8: "Below $12",
  9: "No equity",
  10: "CoreWriter",
};

/** HedgeEngine.HedgeNoop reasons. */
export const NOOP_LABEL: Record<number, string> = {
  1: "Within band",
  2: "Zero delta",
  3: "Flat",
};

export const MODE_LABEL = ["Active", "Reduce-only", "Closed"] as const;
export const STRATEGY_STATUS = ["None", "Active", "Paused", "Closed"] as const;
export type StrategyStatus = (typeof STRATEGY_STATUS)[number];

/** HedgeReactive.MAX_CALLBACKS_PER_REACT: callbacks one react() may request (heartbeats are batched by this). */
export const MAX_CALLBACKS_PER_REACT = 8;

export const ETH_PERP = 1;
export const ETH_SZ_DECIMALS = 4;
export const MIN_ORDER_USD = 12;

export const CRON10000_TOPIC = "0xd214e1d84db704ed42d37f538ea9bf71e44ba28bc1cc088b2f5deca654677a56";
export const SWAP_TOPIC = "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67";

/** Hackathon caps enforced in constructor arguments. */
export const MAX_LP_VALUE_USD = 100;
export const MAX_MARGIN_USD = 50;

export const OWNER_NONCE_FLAG = 1n << 63n;

/** cloid = uint128(strategyIndex) << 64 | seq; owner orders set bit 63 of the low word. */
export function makeCloid(index: bigint, nonce: bigint): bigint {
  return (index << 64n) | nonce;
}

export function parseCloid(cloid: bigint): { index: bigint; nonce: bigint; owner: boolean; seq: bigint } {
  const index = cloid >> 64n;
  const nonce = cloid & ((1n << 64n) - 1n);
  const owner = (nonce & OWNER_NONCE_FLAG) !== 0n;
  return { index, nonce, owner, seq: owner ? 0n : nonce };
}

/** Hyperliquid API represents cloids as 0x-prefixed 32-hex-char strings. */
export function cloidHex(cloid: bigint): `0x${string}` {
  return `0x${cloid.toString(16).padStart(32, "0")}`;
}
