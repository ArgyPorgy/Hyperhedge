import { type Network, networkConfig } from "@hyperhedge/shared";

export const NETWORK: Network = process.env.NEXT_PUBLIC_HH_NETWORK === "mirror" ? "mirror" : "mainnet";
export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8787").replace(/\/$/, "");
export const WC_PROJECT_ID = process.env.NEXT_PUBLIC_WC_PROJECT_ID ?? "";

// Next inlines NEXT_PUBLIC_* only when referenced literally.
export const CFG = networkConfig(NETWORK, {
  NEXT_PUBLIC_HH_VAULT: process.env.NEXT_PUBLIC_HH_VAULT,
  NEXT_PUBLIC_HH_REACTIVE: process.env.NEXT_PUBLIC_HH_REACTIVE,
  NEXT_PUBLIC_HH_HEDGER_FACTORY: process.env.NEXT_PUBLIC_HH_HEDGER_FACTORY,
  NEXT_PUBLIC_HH_HEDGER_INIT_CODE_HASH: process.env.NEXT_PUBLIC_HH_HEDGER_INIT_CODE_HASH,
  NEXT_PUBLIC_HH_POOL: process.env.NEXT_PUBLIC_HH_POOL,
  NEXT_PUBLIC_HH_HEDGE_TOKEN: process.env.NEXT_PUBLIC_HH_HEDGE_TOKEN,
  NEXT_PUBLIC_HH_QUOTE_TOKEN: process.env.NEXT_PUBLIC_HH_QUOTE_TOKEN,
});

export const RPC: Record<number, string | undefined> = {
  8453: process.env.NEXT_PUBLIC_RPC_8453 || undefined,
  999: process.env.NEXT_PUBLIC_RPC_999 || undefined,
  84532: process.env.NEXT_PUBLIC_RPC_84532 || undefined,
};
