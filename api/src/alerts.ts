// Alert rules from the plan's alert table. Pure: the worker gathers inputs, this decides which alerts are open.

export type Severity = "page" | "warn" | "info";

export interface AlertSpec {
  kind: string;
  severity: Severity;
  subject: string;
  strategyId: string | null;
  message: string;
  detail: Record<string, unknown>;
}

export interface RunwayInput {
  /** Spendable balance in wei (contract balance plus system or proxy reserves). */
  balanceWei: bigint;
  debtWei: bigint;
  /** Measured spend per day in wei, or null without enough history. */
  burnPerDayWei: bigint | null;
}

export interface StrategyInput {
  id: string;
  status: string;
  hedger: string;
  /** Target short size (positive, 1e8 ETH) at the current pool price. */
  targetSz: bigint | null;
  /** Live position from HyperCore (negative = short), 1e8 ETH. */
  sziSz: bigint | null;
  /** Effective band: max(bandSz, min order size at the current price), 1e8 ETH. */
  bandSz: bigint | null;
  accountValue: number | null;
  totalNtlPos: number | null;
  maxLevX100: number;
  /** Last Snapshot event from the Hedger (unix seconds). */
  lastSnapshotTs: number | null;
  funding24h: number | null;
}

export interface IncidentInput {
  id: string;
  kind: string;
  txHash: string;
  ts: number;
  subject: string | null;
  strategyId: string | null;
  /** True for CallbackFailure payloads whose rvm is not our reactive contract. */
  foreign: boolean;
}

export interface PendingOrderInput {
  strategyId: string;
  seq: number;
  cloid: string;
  sentMs: number;
  orderStatus: string | null;
}

export interface AlertInputs {
  nowMs: number;
  reactive: (RunwayInput & { address: string }) | null;
  hedgers: (RunwayInput & { address: string; strategyId: string })[];
  strategies: StrategyInput[];
  incidents: IncidentInput[];
  pendingOrders: PendingOrderInput[];
  /** Loop totals (ms) over the last hour. */
  loopTotalsLastHour: number[];
  /** Expected heartbeat period in seconds (Cron10000 blocks x Reactive block time). */
  heartbeatPeriodS: number | null;
  /** First time each strategy's drift exceeded two bands (ms), carried between evaluations. */
  driftSince: Map<string, number>;
}

export const THRESHOLDS = {
  reactRunwayDays: 7,
  hedgerRunwayDays: 3,
  callbackWindowMs: 60 * 60_000,
  unauthorizedPerHour: 10,
  driftBands: 2n,
  driftSustainMs: 5 * 60_000,
  missingFillMs: 15_000,
  latencyP95Ms: 10_000,
  latencyMinSamples: 5,
  marginShare: 0.8,
} as const;

export function runwayDays(r: RunwayInput): number | null {
  if (r.burnPerDayWei == null || r.burnPerDayWei <= 0n) return null;
  const spendable = r.balanceWei - r.debtWei;
  if (spendable <= 0n) return 0;
  return Number((spendable * 1000n) / r.burnPerDayWei) / 1000;
}

function p95(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)] ?? null;
}

const abs = (v: bigint) => (v < 0n ? -v : v);
const eth = (sz: bigint) => (Number(sz) / 1e8).toFixed(4);

export function evaluateAlerts(i: AlertInputs): { alerts: AlertSpec[]; driftSince: Map<string, number> } {
  const out: AlertSpec[] = [];
  const driftSince = new Map<string, number>();

  if (i.reactive) {
    const r = i.reactive;
    if (r.debtWei > 0n) {
      out.push({
        kind: "reactive_debt",
        severity: "page",
        subject: r.address,
        strategyId: null,
        message: `Reactive contract owes ${r.debtWei} wei; callbacks stop until depositTo clears it`,
        detail: { debtWei: r.debtWei.toString() },
      });
    }
    const days = runwayDays(r);
    if (days != null && days < THRESHOLDS.reactRunwayDays) {
      out.push({
        kind: "react_runway",
        severity: "page",
        subject: r.address,
        strategyId: null,
        message: `REACT runway ${days.toFixed(1)} d`,
        detail: { runwayDays: days, burnPerDayWei: r.burnPerDayWei?.toString() ?? null },
      });
    }
  }

  for (const h of i.hedgers) {
    if (h.debtWei > 0n) {
      out.push({
        kind: "hedger_debt",
        severity: "page",
        subject: h.address,
        strategyId: h.strategyId,
        message: `Hedger owes the callback proxy ${h.debtWei} wei; callbacks to it are blocked`,
        detail: { debtWei: h.debtWei.toString() },
      });
    }
    const days = runwayDays(h);
    if (days != null && days < THRESHOLDS.hedgerRunwayDays) {
      out.push({
        kind: "hedger_runway",
        severity: "warn",
        subject: h.address,
        strategyId: h.strategyId,
        message: `HYPE runway ${days.toFixed(1)} d`,
        detail: { runwayDays: days },
      });
    }
  }

  const recent = i.incidents.filter((x) => i.nowMs - x.ts * 1000 <= THRESHOLDS.callbackWindowMs);
  for (const x of recent) {
    if (x.kind === "callback_failure" && x.foreign) continue;
    out.push({
      kind: x.kind,
      severity: "page",
      subject: x.txHash,
      strategyId: x.strategyId,
      message:
        x.kind === "reactive_reverted" ? "Reactive contract reverted" : "Callback reverted on destination",
      detail: { txHash: x.txHash, ts: x.ts, subject: x.subject },
    });
  }
  const foreignByHedger = new Map<string, IncidentInput[]>();
  for (const x of recent) {
    if (x.kind !== "callback_failure" || !x.foreign || !x.subject) continue;
    foreignByHedger.set(x.subject, [...(foreignByHedger.get(x.subject) ?? []), x]);
  }
  for (const [hedger, xs] of foreignByHedger) {
    if (xs.length > THRESHOLDS.unauthorizedPerHour) {
      out.push({
        kind: "unauthorized_callbacks",
        severity: "warn",
        subject: hedger,
        strategyId: xs[0]?.strategyId ?? null,
        message: `${xs.length} foreign callbacks in 1 h`,
        detail: { count: xs.length, sample: xs.slice(0, 3).map((x) => x.txHash) },
      });
    }
  }

  for (const s of i.strategies) {
    if (s.status !== "active") continue;
    if (s.targetSz != null && s.sziSz != null && s.bandSz != null && s.bandSz > 0n) {
      const drift = abs(-s.sziSz - s.targetSz);
      if (drift > THRESHOLDS.driftBands * s.bandSz) {
        const since = i.driftSince.get(s.id) ?? i.nowMs;
        driftSince.set(s.id, since);
        if (i.nowMs - since >= THRESHOLDS.driftSustainMs) {
          out.push({
            kind: "hedge_drift",
            severity: "warn",
            subject: s.id,
            strategyId: s.id,
            message: `Hedge off target by ${eth(drift)} ETH for ${Math.round((i.nowMs - since) / 60_000)} min`,
            detail: { driftSz: drift.toString(), bandSz: s.bandSz.toString(), sinceMs: since },
          });
        }
      }
    }
    if (s.accountValue != null && s.totalNtlPos != null && s.accountValue > 0) {
      const lev = s.totalNtlPos / s.accountValue;
      const cap = (s.maxLevX100 / 100) * THRESHOLDS.marginShare;
      if (lev > cap) {
        out.push({
          kind: "margin",
          severity: "warn",
          subject: s.id,
          strategyId: s.id,
          message: `Leverage ${lev.toFixed(2)}× above ${cap.toFixed(2)}×`,
          detail: { leverage: lev, cap },
        });
      }
    }
    if (s.funding24h != null && s.funding24h < 0) {
      out.push({
        kind: "funding",
        severity: "info",
        subject: s.id,
        strategyId: s.id,
        message: `Short paid $${(-s.funding24h).toFixed(2)} funding in 24 h`,
        detail: { funding24h: s.funding24h },
      });
    }
    if (i.heartbeatPeriodS != null && s.lastSnapshotTs != null) {
      const age = i.nowMs / 1000 - s.lastSnapshotTs;
      if (age > 2 * i.heartbeatPeriodS) {
        out.push({
          kind: "heartbeat_gap",
          severity: "warn",
          subject: s.id,
          strategyId: s.id,
          message: `No snapshot for ${Math.round(age / 60)} min`,
          detail: { ageS: Math.round(age), periodS: i.heartbeatPeriodS },
        });
      }
    }
  }

  for (const o of i.pendingOrders) {
    if (i.nowMs - o.sentMs > THRESHOLDS.missingFillMs) {
      out.push({
        kind: "missing_fill",
        severity: "warn",
        subject: `${o.strategyId}-${o.seq}`,
        strategyId: o.strategyId,
        message: `No fill for cloid ${o.cloid} after ${Math.round((i.nowMs - o.sentMs) / 1000)} s`,
        detail: { cloid: o.cloid, seq: o.seq, orderStatus: o.orderStatus },
      });
    }
  }

  if (i.loopTotalsLastHour.length >= THRESHOLDS.latencyMinSamples) {
    const v = p95(i.loopTotalsLastHour);
    if (v != null && v > THRESHOLDS.latencyP95Ms) {
      out.push({
        kind: "loop_latency",
        severity: "warn",
        subject: "loops",
        strategyId: null,
        message: `Loop p95 ${(v / 1000).toFixed(2)} s over 1 h`,
        detail: { p95Ms: v, n: i.loopTotalsLastHour.length },
      });
    }
  }

  return { alerts: out, driftSince };
}
