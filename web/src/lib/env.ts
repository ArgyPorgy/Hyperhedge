import { type Network, hedgeAssets, networkConfig } from "@hyperhedge/shared";

export const NETWORK: Network = process.env.NEXT_PUBLIC_HH_NETWORK === "mirror" ? "mirror" : "mainnet";
export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8787").replace(/\/$/, "");
export const WC_PROJECT_ID = process.env.NEXT_PUBLIC_WC_PROJECT_ID ?? "";

// Next inlines NEXT_PUBLIC_* only when referenced literally.
const ENV = {
  NEXT_PUBLIC_HH_VAULT: process.env.NEXT_PUBLIC_HH_VAULT,
  NEXT_PUBLIC_HH_REACTIVE: process.env.NEXT_PUBLIC_HH_REACTIVE,
  NEXT_PUBLIC_HH_HEDGER_FACTORY: process.env.NEXT_PUBLIC_HH_HEDGER_FACTORY,
  NEXT_PUBLIC_HH_HEDGER_INIT_CODE_HASH: process.env.NEXT_PUBLIC_HH_HEDGER_INIT_CODE_HASH,
  NEXT_PUBLIC_HH_POOL: process.env.NEXT_PUBLIC_HH_POOL,
  NEXT_PUBLIC_HH_HEDGE_TOKEN: process.env.NEXT_PUBLIC_HH_HEDGE_TOKEN,
  NEXT_PUBLIC_HH_QUOTE_TOKEN: process.env.NEXT_PUBLIC_HH_QUOTE_TOKEN,
  // Multi-asset (BTC / SOL) — drop addresses here when deployed; UI picks them up with no code change.
  NEXT_PUBLIC_HH_REACTIVE_MULTI: process.env.NEXT_PUBLIC_HH_REACTIVE_MULTI,
  NEXT_PUBLIC_HH_BTC_VAULT: process.env.NEXT_PUBLIC_HH_BTC_VAULT,
  NEXT_PUBLIC_HH_BTC_HEDGER_FACTORY: process.env.NEXT_PUBLIC_HH_BTC_HEDGER_FACTORY,
  NEXT_PUBLIC_HH_BTC_HEDGER_INIT_CODE_HASH: process.env.NEXT_PUBLIC_HH_BTC_HEDGER_INIT_CODE_HASH,
  NEXT_PUBLIC_HH_BTC_HEDGE_TOKEN: process.env.NEXT_PUBLIC_HH_BTC_HEDGE_TOKEN,
  NEXT_PUBLIC_HH_BTC_QUOTE_TOKEN: process.env.NEXT_PUBLIC_HH_BTC_QUOTE_TOKEN,
  NEXT_PUBLIC_HH_BTC_REACTIVE: process.env.NEXT_PUBLIC_HH_BTC_REACTIVE,
  NEXT_PUBLIC_HH_SOL_VAULT: process.env.NEXT_PUBLIC_HH_SOL_VAULT,
  NEXT_PUBLIC_HH_SOL_HEDGER_FACTORY: process.env.NEXT_PUBLIC_HH_SOL_HEDGER_FACTORY,
  NEXT_PUBLIC_HH_SOL_HEDGER_INIT_CODE_HASH: process.env.NEXT_PUBLIC_HH_SOL_HEDGER_INIT_CODE_HASH,
  NEXT_PUBLIC_HH_SOL_HEDGE_TOKEN: process.env.NEXT_PUBLIC_HH_SOL_HEDGE_TOKEN,
  NEXT_PUBLIC_HH_SOL_QUOTE_TOKEN: process.env.NEXT_PUBLIC_HH_SOL_QUOTE_TOKEN,
  NEXT_PUBLIC_HH_SOL_REACTIVE: process.env.NEXT_PUBLIC_HH_SOL_REACTIVE,
};

export const CFG = networkConfig(NETWORK, ENV);

/** Per-asset vault/hedger/perp map. ETH is live; BTC/SOL launch when vault addresses are set. */
export const ASSETS = hedgeAssets(NETWORK, ENV);

export const RPC: Record<number, string | undefined> = {
  8453: process.env.NEXT_PUBLIC_RPC_8453 || undefined,
  999: process.env.NEXT_PUBLIC_RPC_999 || undefined,
  84532: process.env.NEXT_PUBLIC_RPC_84532 || undefined,
};
