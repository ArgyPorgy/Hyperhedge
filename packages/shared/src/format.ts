// Copy rules: ETH 4 dp, USD 2 dp, ms as integers, latencies as `1.84 s` from 1,000 ms. Values only, no adjectives.

const usd2 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const int0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export const DASH = "—";

export function fmtEth(value: number | null | undefined, opts: { sign?: boolean } = {}): string {
  if (value == null || !Number.isFinite(value)) return DASH;
  const s = Math.abs(value).toFixed(4);
  const sign = value < 0 ? "−" : opts.sign && value > 0 ? "+" : "";
  return `${sign}${s}`;
}

/** sz is 1e8 units of ETH (HyperCore order size units). */
export function szToEth(sz: bigint | number | string | null | undefined): number | null {
  if (sz == null) return null;
  return Number(BigInt(sz)) / 1e8;
}

export function fmtSz(
  sz: bigint | number | string | null | undefined,
  opts: { sign?: boolean } = {},
): string {
  return fmtEth(szToEth(sz), opts);
}

export function fmtUsd(value: number | null | undefined, opts: { sign?: boolean } = {}): string {
  if (value == null || !Number.isFinite(value)) return DASH;
  const sign = value < 0 ? "−" : opts.sign && value > 0 ? "+" : "";
  return `${sign}$${usd2.format(Math.abs(value))}`;
}

/** USD with 6 decimals (USDC raw, HyperCore ntl) to dollars. */
export function usd6(value: bigint | number | string | null | undefined): number | null {
  if (value == null) return null;
  return Number(BigInt(value)) / 1e6;
}

export function fmtMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return DASH;
  if (Math.abs(ms) >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  return `${int0.format(Math.round(ms))} ms`;
}

export function fmtPct(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return DASH;
  return `${(value * 100).toFixed(digits)}%`;
}

export function fmtBps(bps: number | null | undefined): string {
  if (bps == null || !Number.isFinite(bps)) return DASH;
  return `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 2)}%`;
}

export function fmtLev(levX100: number | null | undefined): string {
  if (levX100 == null) return DASH;
  return `${(levX100 / 100).toFixed(levX100 % 100 === 0 ? 0 : 1)}×`;
}

export function fmtInt(value: number | bigint | null | undefined): string {
  if (value == null) return DASH;
  return int0.format(typeof value === "bigint" ? Number(value) : value);
}

export function shortHex(value: string | null | undefined, head = 6, tail = 4): string {
  if (!value) return DASH;
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

export function fmtDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return DASH;
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86_400) return `${(s / 3600).toFixed(1)} h`;
  return `${(s / 86_400).toFixed(1)} d`;
}

export function fmtAgo(timestampMs: number | null | undefined, nowMs: number = Date.now()): string {
  if (timestampMs == null) return DASH;
  return `${fmtDuration((nowMs - timestampMs) / 1000)} ago`;
}

export function fmtTime(timestampMs: number | null | undefined): string {
  if (timestampMs == null) return DASH;
  const d = new Date(timestampMs);
  return d.toISOString().slice(11, 19);
}
