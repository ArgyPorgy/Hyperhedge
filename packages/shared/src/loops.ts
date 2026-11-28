// Loop model shared by the API and the web app. A loop is one (strategyId, seq): origin log -> reactive tx ->
// destination callback tx -> HyperCore fill. Legs use observer first-seen milliseconds when available and fall back
// to chain timestamps (second resolution), which are lower bounds.

export type LoopStatus = "pending" | "filled" | "partial" | "rejected" | "skipped" | "failed" | "missed";

export interface LoopRow {
  strategyId: string;
  seq: number;
  kind: number;
  target: string;
  sqrtP: string;
  originChainId: number;
  originTx: string | null;
  originBlock: number | null;
  originTs: number | null;
  originSeenMs: number | null;
  reactiveTx: string;
  reactiveBlock: number;
  reactiveTs: number;
  reactiveSeenMs: number | null;
  callbackChainId: number | null;
  callbackTx: string | null;
  callbackBlock: number | null;
  callbackTs: number | null;
  callbackSeenMs: number | null;
  callbackError: string | null;
  cloid: string | null;
  orderSz: string | null;
  orderPx: string | null;
  isBuy: boolean | null;
  oracleTarget: string | null;
  oraclePx6: string | null;
  rejectReason: number | null;
  noopReason: number | null;
  fillTimeMs: number | null;
  fillPx: number | null;
  fillSz: number | null;
  fillHash: string | null;
  status: LoopStatus;
}

export interface LegTimes {
  originToReactive: number | null;
  reactiveToCallback: number | null;
  callbackToFill: number | null;
  total: number | null;
  /** True when every available leg came from observer milliseconds rather than chain timestamps. */
  observed: boolean;
}

function pick(seen: number | null, chainTsSeconds: number | null): number | null {
  if (seen != null) return seen;
  return chainTsSeconds != null ? chainTsSeconds * 1000 : null;
}

function diff(a: number | null, b: number | null): number | null {
  return a != null && b != null ? Math.max(0, b - a) : null;
}

export function legTimes(
  l: Pick<
    LoopRow,
    | "originSeenMs"
    | "originTs"
    | "reactiveSeenMs"
    | "reactiveTs"
    | "callbackSeenMs"
    | "callbackTs"
    | "fillTimeMs"
  >,
): LegTimes {
  const o = pick(l.originSeenMs, l.originTs);
  const r = pick(l.reactiveSeenMs, l.reactiveTs);
  const c = pick(l.callbackSeenMs, l.callbackTs);
  const f = l.fillTimeMs;
  const originToReactive = diff(o, r);
  const reactiveToCallback = diff(r, c);
  const callbackToFill = diff(c, f);
  const end = f ?? c ?? r;
  return {
    originToReactive,
    reactiveToCallback,
    callbackToFill,
    total: diff(o, end),
    observed:
      (l.originSeenMs != null || l.originTs == null) &&
      l.reactiveSeenMs != null &&
      (l.callbackSeenMs != null || l.callbackTs == null),
  };
}

/** Status from the furthest leg reached. */
export function loopStatus(l: {
  callbackTx: string | null;
  callbackError: string | null;
  orderSz: string | null;
  rejectReason: number | null;
  noopReason: number | null;
  fillSz: number | null;
  reactiveTs: number;
  nowMs?: number;
}): LoopStatus {
  if (l.callbackError) return "failed";
  if (l.rejectReason != null) return "rejected";
  if (l.noopReason != null) return "skipped";
  if (l.orderSz != null) {
    if (l.fillSz == null) return "pending";
    const ordered = Number(BigInt(l.orderSz)) / 1e8;
    return l.fillSz + 1e-9 >= ordered ? "filled" : "partial";
  }
  return "pending";
}

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? null;
}

export interface LegStats {
  n: number;
  p50: number | null;
  p95: number | null;
  max: number | null;
}

export function legStats(values: (number | null)[]): LegStats {
  const v = values.filter((x): x is number => x != null && Number.isFinite(x));
  return {
    n: v.length,
    p50: percentile(v, 50),
    p95: percentile(v, 95),
    max: v.length ? Math.max(...v) : null,
  };
}

/** Log-spaced histogram bins in milliseconds. */
export function histogram(values: number[], edges = [250, 500, 1000, 2000, 4000, 8000, 16000, 32000, 64000]) {
  const bins = edges.map((upper, i) => ({ lower: i === 0 ? 0 : edges[i - 1]!, upper, count: 0 }));
  const overflow = { lower: edges[edges.length - 1]!, upper: Number.POSITIVE_INFINITY, count: 0 };
  for (const x of values) {
    const bin = bins.find((b) => x < b.upper);
    if (bin) bin.count++;
    else overflow.count++;
  }
  return [...bins, overflow];
}
