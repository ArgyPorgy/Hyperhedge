import { type Address, getAddress, zeroAddress } from "viem";
import { DEPLOYMENTS } from "./deployments.generated";
import { isDeployed, type Network } from "./deployments";

/** One hedgeable market: Base Uni v3 pair + HyperEVM hedger + HL perp. */
export type HedgeAssetId = "ETH" | "BTC" | "SOL";

export interface HedgeAsset {
  id: HedgeAssetId;
  /** Display label for the hedge leg. */
  label: string;
  /** Hyperliquid perp coin name (keccak'd at factory deploy). */
  perp: string;
  /** Hyperliquid perp asset index. */
  perpAssetId: number;
  /** Must be Uniswap token0 for the deployed vault pattern. */
  hedgeToken: Address;
  /** Must be Uniswap token1 (USD quote). */
  quoteToken: Address;
  vault: Address;
  hedgerFactory: Address;
  hedgerInitCodeHash: `0x${string}`;
  /** Reactive that watches this vault (ETH uses mainnet reactive; BTC/SOL share the multi-asset reactive when set). */
  reactive: Address;
}

const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const BASE_WETH = "0x4200000000000000000000000000000000000006";
const BASE_CBBTC = "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf";
/** Native SOL wrapped on Base (Uniswap v3 SOL/USDC). */
const BASE_SOL = "0x311935Cd80B76769bF2ecC9D8Ab7635b2139cf82";

const ZERO_HASH =
  "0x0000000000000000000000000000000000000000000000000000000000000000" as `0x${string}`;

function a(value: string | undefined, fallback: string): Address {
  const v = value && value.length > 0 ? value : fallback;
  return getAddress(v);
}

function hash(value: string | undefined, fallback: `0x${string}`): `0x${string}` {
  const v = value && value.length > 0 ? value : fallback;
  return v as `0x${string}`;
}

/**
 * Per-asset addresses. Drop in vault / factory / init-code-hash / reactive via env
 * (`NEXT_PUBLIC_HH_BTC_VAULT`, …) without UI changes. Unset vault ⇒ "launching" in the picker.
 */
export function hedgeAssets(network: Network, env: Record<string, string | undefined> = {}): HedgeAsset[] {
  const e = (k: string) => env[`HH_${k}`] ?? env[`NEXT_PUBLIC_HH_${k}`];
  const rec = DEPLOYMENTS[network];

  if (network !== "mainnet") {
    // Mirror is ETH-only for now.
    return [
      {
        id: "ETH",
        label: "WETH",
        perp: "ETH",
        perpAssetId: 1,
        hedgeToken: a(e("HEDGE_TOKEN"), rec.mirrorEth),
        quoteToken: a(e("QUOTE_TOKEN"), rec.mirrorUsd),
        vault: a(e("VAULT"), rec.vault),
        hedgerFactory: a(e("HEDGER_FACTORY"), rec.hedgerFactory),
        hedgerInitCodeHash: hash(e("HEDGER_INIT_CODE_HASH"), rec.hedgerInitCodeHash),
        reactive: a(e("REACTIVE"), rec.reactive),
      },
    ];
  }

  const ethReactive = a(e("REACTIVE"), rec.reactive);
  // Shared multi-asset Reactive for BTC/SOL once deployed; falls back to unset.
  const multiReactive = a(e("REACTIVE_MULTI") ?? e("BTC_REACTIVE") ?? e("SOL_REACTIVE"), zeroAddress);

  return [
    {
      id: "ETH",
      label: "WETH",
      perp: "ETH",
      perpAssetId: 1,
      hedgeToken: a(e("HEDGE_TOKEN"), BASE_WETH),
      quoteToken: a(e("QUOTE_TOKEN"), BASE_USDC),
      vault: a(e("VAULT"), rec.vault),
      hedgerFactory: a(e("HEDGER_FACTORY"), rec.hedgerFactory),
      hedgerInitCodeHash: hash(e("HEDGER_INIT_CODE_HASH"), rec.hedgerInitCodeHash),
      reactive: ethReactive,
    },
    {
      id: "BTC",
      label: "cbBTC",
      perp: "BTC",
      perpAssetId: 0,
      hedgeToken: a(e("BTC_HEDGE_TOKEN"), BASE_CBBTC),
      quoteToken: a(e("BTC_QUOTE_TOKEN"), BASE_USDC),
      vault: a(e("BTC_VAULT"), zeroAddress),
      hedgerFactory: a(e("BTC_HEDGER_FACTORY"), zeroAddress),
      hedgerInitCodeHash: hash(e("BTC_HEDGER_INIT_CODE_HASH"), ZERO_HASH),
      reactive: a(e("BTC_REACTIVE"), multiReactive),
    },
    {
      id: "SOL",
      label: "SOL",
      perp: "SOL",
      perpAssetId: 5,
      hedgeToken: a(e("SOL_HEDGE_TOKEN"), BASE_SOL),
      quoteToken: a(e("SOL_QUOTE_TOKEN"), BASE_USDC),
      vault: a(e("SOL_VAULT"), zeroAddress),
      hedgerFactory: a(e("SOL_HEDGER_FACTORY"), zeroAddress),
      hedgerInitCodeHash: hash(e("SOL_HEDGER_INIT_CODE_HASH"), ZERO_HASH),
      reactive: a(e("SOL_REACTIVE"), multiReactive),
    },
  ];
}

export function assetLive(asset: HedgeAsset): boolean {
  return isDeployed(asset.vault) && isDeployed(asset.hedgerFactory);
}

/** Match a Uniswap pair to a configured asset (either token order). */
export function assetForPair(
  assets: HedgeAsset[],
  token0: Address,
  token1: Address,
): HedgeAsset | null {
  const t0 = token0.toLowerCase();
  const t1 = token1.toLowerCase();
  for (const asset of assets) {
    const h = asset.hedgeToken.toLowerCase();
    const q = asset.quoteToken.toLowerCase();
    if ((t0 === h && t1 === q) || (t0 === q && t1 === h)) return asset;
  }
  return null;
}

/** True when the pool token order matches the vault's hedgeToken=token0, quoteToken=token1. */
export function pairMatchesVaultOrder(asset: HedgeAsset, token0: Address, token1: Address): boolean {
  return (
    token0.toLowerCase() === asset.hedgeToken.toLowerCase() &&
    token1.toLowerCase() === asset.quoteToken.toLowerCase()
  );
}
