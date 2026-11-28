import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  amount0,
  amount1,
  minOrderSz,
  NO_LOWER,
  NO_UPPER,
  priceUsd6,
  sqrtPriceAtTick,
  sqrtPriceFromUsd6,
  targetSz,
  triggers,
} from "../src/delta";

const vectors = JSON.parse(
  readFileSync(join(__dirname, "../../../contracts/test/vectors/delta_vectors.json"), "utf8"),
) as Record<string, string[]>;

const n = vectors.L!.length;
const at = (k: string, i: number) => vectors[k]![i]!;

describe("DeltaMath port agrees with the Solidity reference vectors", () => {
  it("has the vectors", () => expect(n).toBe(240));

  it("TickMath within one unit of the exact reference", () => {
    for (let i = 0; i < n; i++) {
      const sa = sqrtPriceAtTick(Number(at("tickLower", i)));
      const ref = BigInt(at("sqrtPa", i));
      expect(sa - ref <= 1n && ref - sa <= 1n).toBe(true);
    }
  });

  it("amounts, targets and prices are exact", () => {
    for (let i = 0; i < n; i++) {
      const L = BigInt(at("L", i));
      const sa = BigInt(at("sqrtPa", i));
      const sb = BigInt(at("sqrtPb", i));
      const s = BigInt(at("s", i));
      const h = Number(at("hedgeBps", i));
      expect(amount0(L, sa, sb, s)).toBe(BigInt(at("amount0", i)));
      expect(amount1(L, sa, sb, s)).toBe(BigInt(at("amount1", i)));
      expect(targetSz(L, sa, sb, s, h)).toBe(BigInt(at("target", i)));
      expect(priceUsd6(s)).toBe(BigInt(at("priceUsd6", i)));
    }
  });

  it("triggers are exact", () => {
    for (let i = 0; i < n; i++) {
      const r = {
        liquidity: BigInt(at("L", i)),
        sqrtPaX96: BigInt(at("sqrtPa", i)),
        sqrtPbX96: BigInt(at("sqrtPb", i)),
        hedgeBps: Number(at("hedgeBps", i)),
      };
      const held = BigInt(at("held", i));
      const { lower, upper } = triggers(r, held, BigInt(at("bandEff", i)), BigInt(at("minSz", i)));
      const up = at("upper", i);
      const lo = at("lower", i);
      const expUpper = up === "flat" ? (held > 0n ? 0n : NO_UPPER) : up === "none" ? NO_UPPER : BigInt(up);
      const expLower = lo === "flat" || lo === "none" ? NO_LOWER : BigInt(lo);
      expect(upper).toBe(expUpper);
      expect(lower).toBe(expLower);
    }
  });

  it("price helpers round-trip and the $12 floor matches the contract", () => {
    const s = sqrtPriceFromUsd6(1_647_510_000n);
    const px = priceUsd6(s);
    expect(px <= 1_647_510_000n && 1_647_510_000n - px <= 2n).toBe(true);
    const sz = minOrderSz(s);
    expect(sz).toBeGreaterThanOrEqual(728_371n);
    expect(sz).toBeLessThanOrEqual(728_375n);
  });
});
