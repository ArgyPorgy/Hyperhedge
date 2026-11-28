import { describe, expect, it } from "vitest";
import { type AlertInputs, evaluateAlerts, runwayDays, type StrategyInput, THRESHOLDS } from "../src/alerts";

const NOW = 1_800_000_000_000;
const DAY = 10n ** 18n;

function inputs(over: Partial<AlertInputs> = {}): AlertInputs {
  return {
    nowMs: NOW,
    reactive: null,
    hedgers: [],
    strategies: [],
    incidents: [],
    pendingOrders: [],
    loopTotalsLastHour: [],
    heartbeatPeriodS: null,
    driftSince: new Map(),
    ...over,
  };
}

function strategy(over: Partial<StrategyInput> = {}): StrategyInput {
  return {
    id: "0xs1",
    status: "active",
    hedger: "0xh1",
    targetSz: 2_000_000n,
    sziSz: -2_000_000n,
    bandSz: 1_000_000n,
    accountValue: 40,
    totalNtlPos: 33,
    maxLevX100: 300,
    lastSnapshotTs: NOW / 1000 - 60,
    funding24h: 0.12,
    ...over,
  };
}

const kinds = (i: AlertInputs) => evaluateAlerts(i).alerts.map((a) => a.kind);

describe("alerts", () => {
  it("is quiet for a healthy strategy", () => {
    expect(kinds(inputs({ strategies: [strategy()] }))).toEqual([]);
  });

  it("pages on reactive debt and on REACT runway under 7 days", () => {
    const reactive = { address: "0xr", balanceWei: 6n * DAY, debtWei: 0n, burnPerDayWei: DAY };
    expect(kinds(inputs({ reactive }))).toEqual(["react_runway"]);
    expect(kinds(inputs({ reactive: { ...reactive, balanceWei: 8n * DAY } }))).toEqual([]);
    expect(kinds(inputs({ reactive: { ...reactive, balanceWei: 8n * DAY, debtWei: 1n } }))).toEqual([
      "reactive_debt",
    ]);
  });

  it("needs measured burn before computing a runway", () => {
    expect(runwayDays({ balanceWei: DAY, debtWei: 0n, burnPerDayWei: null })).toBeNull();
    expect(runwayDays({ balanceWei: DAY, debtWei: 2n * DAY, burnPerDayWei: DAY })).toBe(0);
    expect(runwayDays({ balanceWei: 3n * DAY, debtWei: 0n, burnPerDayWei: 2n * DAY })).toBe(1.5);
  });

  it("warns on Hedger HYPE runway under 3 days and pages on proxy debt", () => {
    const h = { address: "0xh1", strategyId: "0xs1", balanceWei: 2n * DAY, debtWei: 0n, burnPerDayWei: DAY };
    expect(kinds(inputs({ hedgers: [h] }))).toEqual(["hedger_runway"]);
    expect(kinds(inputs({ hedgers: [{ ...h, balanceWei: 5n * DAY, debtWei: 3n }] }))).toEqual([
      "hedger_debt",
    ]);
  });

  it("alerts on own callback failures within an hour, and on foreign ones only above the rate", () => {
    const fail = (i: number, foreign: boolean, ageS = 60) => ({
      id: `x${i}`,
      kind: "callback_failure",
      txHash: `0xtx${i}`,
      ts: NOW / 1000 - ageS,
      subject: "0xh1",
      strategyId: "0xs1",
      foreign,
    });
    expect(kinds(inputs({ incidents: [fail(1, false)] }))).toEqual(["callback_failure"]);
    expect(kinds(inputs({ incidents: [fail(1, false, 3_700)] }))).toEqual([]);
    const ten = Array.from({ length: THRESHOLDS.unauthorizedPerHour }, (_, i) => fail(i, true));
    expect(kinds(inputs({ incidents: ten }))).toEqual([]);
    expect(kinds(inputs({ incidents: [...ten, fail(99, true)] }))).toEqual(["unauthorized_callbacks"]);
  });

  it("opens drift only after it persists for five minutes", () => {
    const off = strategy({ sziSz: -4_100_000n }); // over-hedged by 2.1 bands
    const first = evaluateAlerts(inputs({ strategies: [off] }));
    expect(first.alerts).toEqual([]);
    expect(first.driftSince.get("0xs1")).toBe(NOW);
    const later = evaluateAlerts(
      inputs({ nowMs: NOW + THRESHOLDS.driftSustainMs, strategies: [off], driftSince: first.driftSince }),
    );
    expect(later.alerts.map((a) => a.kind)).toEqual(["hedge_drift"]);
    const back = evaluateAlerts(
      inputs({ nowMs: NOW + 400_000, strategies: [strategy()], driftSince: first.driftSince }),
    );
    expect(back.driftSince.size).toBe(0);
    expect(back.alerts).toEqual([]);
  });

  it("ignores drift on paused strategies and exactly two bands", () => {
    const paused = strategy({ status: "paused", sziSz: -9_000_000n });
    const edge = strategy({ sziSz: -4_000_000n });
    const r = evaluateAlerts(inputs({ strategies: [paused, edge], driftSince: new Map([["0xs1", 0]]) }));
    expect(r.alerts).toEqual([]);
  });

  it("flags leverage above 80% of the cap, negative funding and heartbeat gaps", () => {
    const s = strategy({
      accountValue: 10,
      totalNtlPos: 25,
      funding24h: -0.4,
      lastSnapshotTs: NOW / 1000 - 20_000,
    });
    expect(kinds(inputs({ strategies: [s], heartbeatPeriodS: 7_800 })).sort()).toEqual([
      "funding",
      "heartbeat_gap",
      "margin",
    ]);
  });

  it("flags orders without a fill after 15 s", () => {
    const o = { strategyId: "0xs1", seq: 7, cloid: "0x1", sentMs: NOW - 14_000, orderStatus: null };
    expect(kinds(inputs({ pendingOrders: [o] }))).toEqual([]);
    expect(kinds(inputs({ pendingOrders: [{ ...o, sentMs: NOW - 16_000 }] }))).toEqual(["missing_fill"]);
  });

  it("flags loop p95 above 10 s once there are enough samples", () => {
    expect(kinds(inputs({ loopTotalsLastHour: [20_000, 20_000, 20_000, 20_000] }))).toEqual([]);
    expect(kinds(inputs({ loopTotalsLastHour: [3_000, 4_000, 5_000, 6_000, 12_000] }))).toEqual([
      "loop_latency",
    ]);
    expect(kinds(inputs({ loopTotalsLastHour: [3_000, 4_000, 5_000, 6_000, 9_000] }))).toEqual([]);
  });
});
