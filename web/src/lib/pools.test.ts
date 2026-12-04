import { getAddress, zeroAddress } from "viem";
import { describe, expect, it } from "vitest";
import type { HedgeAsset } from "@hyperhedge/shared";
import { classifyHedge } from "./pools";

const WETH = getAddress("0x4200000000000000000000000000000000000006");
const USDC = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
const CBBTC = getAddress("0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf");
const SOL = getAddress("0x311935Cd80B76769bF2ecC9D8Ab7635b2139cf82");
const CBETH = getAddress("0x2Ae3F1ec7F1F5012CFEAb0185bfc7aa3cf0dEc22");
const MEME = getAddress("0x1111111111111111111111111111111111111111");
const USDT = getAddress("0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2");
const VAULT = getAddress("0xB01fb15fb1675b2252eBaFe435009e79148373E5");
const FACTORY = getAddress("0x5a7E7B6e2B5dFeAbB956854E85B6949824cd2895");

const liveEth: HedgeAsset = {
  id: "ETH",
  label: "WETH",
  perp: "ETH",
  perpAssetId: 1,
  hedgeToken: WETH,
  quoteToken: USDC,
  vault: VAULT,
  hedgerFactory: FACTORY,
  hedgerInitCodeHash: "0xcff5f0c74479c25be0a698bcb311eff208f2622b8d514f80cfaed98ae93cddd9",
  reactive: VAULT,
};

const launchingBtc: HedgeAsset = {
  id: "BTC",
  label: "cbBTC",
  perp: "BTC",
  perpAssetId: 0,
  hedgeToken: CBBTC,
  quoteToken: USDC,
  vault: zeroAddress,
  hedgerFactory: zeroAddress,
  hedgerInitCodeHash: "0x0000000000000000000000000000000000000000000000000000000000000000",
  reactive: zeroAddress,
};

const launchingSol: HedgeAsset = {
  id: "SOL",
  label: "SOL",
  perp: "SOL",
  perpAssetId: 5,
  hedgeToken: SOL,
  quoteToken: USDC,
  vault: zeroAddress,
  hedgerFactory: zeroAddress,
  hedgerInitCodeHash: "0x0000000000000000000000000000000000000000000000000000000000000000",
  reactive: zeroAddress,
};

const ASSETS = [liveEth, launchingBtc, launchingSol];

describe("classifyHedge (multi-asset config)", () => {
  it("marks WETH/USDC hedgeable when ETH vault is live", () => {
    expect(classifyHedge(WETH, USDC, ASSETS)).toEqual({ kind: "hedgeable", assetId: "ETH" });
  });

  it("marks cbBTC/USDC as launching when BTC vault unset", () => {
    const r = classifyHedge(CBBTC, USDC, ASSETS);
    expect(r.kind).toBe("launching");
    if (r.kind === "launching") {
      expect(r.assetId).toBe("BTC");
      expect(r.reason).toBe("Launching");
    }
  });

  it("marks SOL/USDC as launching when SOL vault unset", () => {
    const r = classifyHedge(SOL, USDC, ASSETS);
    expect(r.kind).toBe("launching");
    if (r.kind === "launching") expect(r.assetId).toBe("SOL");
  });

  it("marks SOL/USDC hedgeable once SOL vault+factory are set (SOL is token0)", () => {
    const liveSol: HedgeAsset = {
      ...launchingSol,
      vault: VAULT,
      hedgerFactory: FACTORY,
    };
    // SOL address < USDC ⇒ Uniswap token0=SOL matches vault hedgeToken.
    expect(classifyHedge(SOL, USDC, [liveEth, launchingBtc, liveSol])).toEqual({
      kind: "hedgeable",
      assetId: "SOL",
    });
  });

  it("flags live BTC vault when Uniswap order is reversed (USDC token0)", () => {
    const liveBtc: HedgeAsset = {
      ...launchingBtc,
      vault: VAULT,
      hedgerFactory: FACTORY,
    };
    // cbBTC > USDC ⇒ token0=USDC, token1=cbBTC — vault wants hedge=token0.
    const r = classifyHedge(USDC, CBBTC, [liveEth, liveBtc, launchingSol]);
    expect(r.kind).toBe("needs_vault");
  });

  it("marks cbETH/USDC as needs vault (ETH family alias, not the WETH vault)", () => {
    const r = classifyHedge(CBETH, USDC, ASSETS);
    expect(r.kind).toBe("needs_vault");
  });

  it("marks long-tail with no HL perp", () => {
    expect(classifyHedge(MEME, USDC, ASSETS)).toEqual({ kind: "no_perp", reason: "No Hyperliquid perp" });
  });

  it("marks WETH/USDT as needs vault", () => {
    expect(classifyHedge(WETH, USDT, ASSETS).kind).toBe("needs_vault");
  });
});
