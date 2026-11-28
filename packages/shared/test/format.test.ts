import { describe, expect, it } from "vitest";
import { cloidHex, makeCloid, parseCloid } from "../src/constants";
import { fmtEth, fmtLev, fmtMs, fmtSz, fmtUsd, shortHex } from "../src/format";
import { histogram, legStats, legTimes, loopStatus, percentile } from "../src/loops";
import { predictHedger, strategyId } from "../src/strategy";

describe("copy rules", () => {
  it("ETH 4 dp, USD 2 dp, signed minus", () => {
    expect(fmtEth(0.12345)).toBe("0.1235");
    expect(fmtEth(-0.5)).toBe("−0.5000");
    expect(fmtSz(730_000n)).toBe("0.0073");
    expect(fmtUsd(1647.512)).toBe("$1,647.51");
    expect(fmtUsd(-3, { sign: true })).toBe("−$3.00");
  });

  it("ms integers below one second, seconds with two decimals above", () => {
    expect(fmtMs(842.4)).toBe("842 ms");
    expect(fmtMs(1840)).toBe("1.84 s");
    expect(fmtMs(null)).toBe("—");
  });

  it("leverage and hashes", () => {
    expect(fmtLev(300)).toBe("3×");
    expect(fmtLev(250)).toBe("2.5×");
    expect(shortHex("0x1234567890abcdef1234")).toBe("0x1234…1234");
  });
});

describe("cloid", () => {
  it("packs index and seq, flags owner orders", () => {
    const c = makeCloid(3n, 17n);
    expect(parseCloid(c)).toEqual({ index: 3n, nonce: 17n, owner: false, seq: 17n });
    const o = makeCloid(3n, (1n << 63n) | 2n);
    expect(parseCloid(o).owner).toBe(true);
    expect(cloidHex(c)).toBe("0x00000000000000030000000000000011");
  });
});

describe("loops", () => {
  it("prefers observer milliseconds and falls back to chain seconds", () => {
    const t = legTimes({
      originSeenMs: 1_000,
      originTs: 1,
      reactiveSeenMs: 2_400,
      reactiveTs: 2,
      callbackSeenMs: null,
      callbackTs: 5,
      fillTimeMs: 8_100,
    });
    expect(t.originToReactive).toBe(1_400);
    expect(t.reactiveToCallback).toBe(2_600);
    expect(t.callbackToFill).toBe(3_100);
    expect(t.total).toBe(7_100);
    expect(t.observed).toBe(false);
  });

  it("derives status from the furthest leg", () => {
    const base = {
      callbackTx: "0x1",
      callbackError: null,
      reactiveTs: 0,
      rejectReason: null,
      noopReason: null,
    };
    expect(loopStatus({ ...base, orderSz: "730000", fillSz: 0.0073 })).toBe("filled");
    expect(loopStatus({ ...base, orderSz: "730000", fillSz: 0.002 })).toBe("partial");
    expect(loopStatus({ ...base, orderSz: "730000", fillSz: null })).toBe("pending");
    expect(loopStatus({ ...base, orderSz: null, fillSz: null, rejectReason: 6 })).toBe("rejected");
    expect(loopStatus({ ...base, orderSz: null, fillSz: null, noopReason: 1 })).toBe("skipped");
    expect(loopStatus({ ...base, callbackError: "0x", orderSz: null, fillSz: null })).toBe("failed");
  });

  it("marks orders HyperCore ended or never saw as missed", () => {
    const sent = {
      callbackTx: "0x1",
      callbackError: null,
      reactiveTs: 1_000,
      callbackTs: 1_002,
      rejectReason: null,
      noopReason: null,
      orderSz: "730000",
      fillSz: null,
    };
    expect(loopStatus({ ...sent, orderStatus: "iocCancelRejected", nowMs: 1_005_000 })).toBe("missed");
    expect(loopStatus({ ...sent, orderStatus: null, nowMs: 1_002_000 + 59_000 })).toBe("pending");
    expect(loopStatus({ ...sent, orderStatus: "unknownOid", nowMs: 1_002_000 + 61_000 })).toBe("missed");
    expect(loopStatus({ ...sent, orderStatus: "filled", nowMs: 1_002_000 + 61_000 })).toBe("pending");
    expect(loopStatus({ ...sent, fillSz: 0.0073, orderStatus: "canceled" })).toBe("filled");
  });

  it("percentiles and histogram", () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 100], 95)).toBe(100);
    expect(legStats([1, null, 3]).n).toBe(2);
    const h = histogram([100, 300, 900, 70_000]);
    expect(h[0]!.count).toBe(1);
    expect(h.at(-1)!.count).toBe(1);
  });
});

describe("strategy id and Hedger address", () => {
  it("matches the contract formula", () => {
    const id = strategyId(
      8453,
      "0x0000000000000000000000000000000000000001",
      7n,
      "0x0000000000000000000000000000000000000002",
    );
    // Expected values computed independently with `cast keccak $(cast abi-encode ...)` and `cast create2`.
    expect(id).toBe("0xcbe94ac92970a7007e841f4b104fe4ef7aea88ba9d6cd1d657304da98ba3d69d");
    const h = predictHedger("0x0000000000000000000000000000000000000003", id, `0x${"11".repeat(32)}`);
    expect(h).toBe("0x8F1b05CC300092214A697B0a22f829294348d6fa");
  });
});
