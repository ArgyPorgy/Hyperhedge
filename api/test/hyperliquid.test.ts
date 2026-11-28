import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  accountRow,
  cloidToDecimal,
  fillRow,
  type HlClearinghouse,
  type HlFill,
  HyperliquidInfo,
} from "../src/hyperliquid";

// Captured from api.hyperliquid.xyz (a public account's ETH activity); see test/fixtures.
const fixture = <T>(name: string): T =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")) as T;

describe("hyperliquid parsing", () => {
  it("maps fills with cloids to decimal strings matching the indexer's uint128 column", () => {
    const fills = fixture<HlFill[]>("hl-user-fills.json");
    const f = fills[0] as HlFill;
    const row = fillRow("0xABCDEF0000000000000000000000000000000001", f, "ws", 123);
    expect(row.id).toBe(`hl:0xabcdef0000000000000000000000000000000001:${f.tid}`);
    expect(row.cloid).toBe(BigInt(f.cloid as string).toString());
    expect(row.px).toBe(Number(f.px));
    expect(row.sz).toBe(Number(f.sz));
    expect(row.timeMs).toBe(f.time);
    expect(row.seenMs).toBe(123);
  });

  it("rejects malformed cloids", () => {
    expect(cloidToDecimal(null)).toBeNull();
    expect(cloidToDecimal("0x")).toBeNull();
    expect(cloidToDecimal(`0x${"f".repeat(33)}`)).toBeNull();
    expect(cloidToDecimal("0x00000000000000010000000000000003")).toBe(((1n << 64n) | 3n).toString());
  });

  it("reads the ETH position and flips funding to received-positive", () => {
    const state = fixture<HlClearinghouse>("hl-clearinghouse.json");
    const pos = state.assetPositions[0]?.position;
    const row = accountRow("0xAA", state);
    expect(row.hedger).toBe("0xaa");
    expect(row.szi).toBe(Number(pos?.szi));
    expect(row.accountValue).toBe(Number(state.marginSummary.accountValue));
    expect(row.fundingSinceOpen).toBe(-Number(pos?.cumFunding.sinceOpen));
    expect(accountRow("0xAA", { ...state, assetPositions: [] }).szi).toBe(0);
  });

  it("posts the documented request bodies", async () => {
    const calls: Record<string, unknown>[] = [];
    const responses: Record<string, unknown> = {
      orderStatus: fixture<{ found: unknown }>("hl-order-status.json").found,
      metaAndAssetCtxs: fixture("hl-meta-ctxs.json"),
      userFunding: fixture("hl-user-funding.json"),
    };
    const fake = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      calls.push(body);
      return new Response(JSON.stringify(responses[String(body.type)] ?? []), { status: 200 });
    }) as unknown as typeof fetch;
    const hl = new HyperliquidInfo("https://api.example", fake);

    const st = await hl.orderStatus("0xaa", "0x0000000000000000000000000000000a");
    expect(st.status).toBe("order");
    const eth = await hl.assetCtx("ETH");
    expect(Number(eth?.oraclePx)).toBeGreaterThan(0);
    expect(await hl.assetCtx("NOPE")).toBeNull();
    await hl.userFillsByTime("0xaa", 5);
    expect(calls[0]).toEqual({
      type: "orderStatus",
      user: "0xaa",
      oid: "0x0000000000000000000000000000000a",
    });
    expect(calls[1]).toEqual({ type: "metaAndAssetCtxs" });
    expect(calls.at(-1)).toEqual({
      type: "userFillsByTime",
      user: "0xaa",
      startTime: 5,
      aggregateByTime: false,
    });
  });

  it("surfaces HTTP errors", async () => {
    const fake = (async () => new Response("rate limited", { status: 429 })) as unknown as typeof fetch;
    await expect(new HyperliquidInfo("https://api.example", fake).clearinghouseState("0xaa")).rejects.toThrow(
      "HTTP 429",
    );
  });
});
