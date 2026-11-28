import { type Chain, defineChain } from "viem";
import { base, baseSepolia, unichain } from "viem/chains";

export const reactiveMainnet = defineChain({
  id: 1597,
  name: "Reactive",
  nativeCurrency: { name: "REACT", symbol: "REACT", decimals: 18 },
  rpcUrls: { default: { http: ["https://mainnet-rpc.rnk.dev"] } },
  blockExplorers: { default: { name: "Reactscan", url: "https://reactscan.net" } },
});

export const reactiveLasna = defineChain({
  id: 5318007,
  name: "Reactive Lasna",
  nativeCurrency: { name: "lREACT", symbol: "lREACT", decimals: 18 },
  rpcUrls: { default: { http: ["https://lasna-rpc.rnk.dev"] } },
  blockExplorers: { default: { name: "Reactscan", url: "https://lasna.reactscan.net" } },
  testnet: true,
});

export const hyperEvm = defineChain({
  id: 999,
  name: "HyperEVM",
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.hyperliquid.xyz/evm"] } },
  blockExplorers: { default: { name: "HyperEVMScan", url: "https://hyperevmscan.io" } },
});

export { base, baseSepolia, unichain };

export type ChainKey = "base" | "unichain" | "reactive" | "hyperevm" | "lasna" | "baseSepolia";

export const CHAINS: Record<ChainKey, Chain> = {
  base,
  unichain,
  reactive: reactiveMainnet,
  hyperevm: hyperEvm,
  lasna: reactiveLasna,
  baseSepolia,
};

export const CHAIN_BY_ID: Record<number, Chain> = Object.fromEntries(
  Object.values(CHAINS).map((c) => [c.id, c]),
) as Record<number, Chain>;

/** Leg labels used across the UI and API. HyperCore has no EVM chain id. */
export type Leg = "origin" | "reactive" | "callback" | "fill";

export function txUrl(chainId: number, hash: string): string | undefined {
  const explorer = CHAIN_BY_ID[chainId]?.blockExplorers?.default.url;
  return explorer ? `${explorer}/tx/${hash}` : undefined;
}

export function addressUrl(chainId: number, address: string): string | undefined {
  const explorer = CHAIN_BY_ID[chainId]?.blockExplorers?.default.url;
  return explorer ? `${explorer}/address/${address}` : undefined;
}

/** HyperCore transactions (fills) live in Hyperliquid's L1 explorer. */
export function hyperCoreTxUrl(hash: string): string {
  return `https://app.hyperliquid.xyz/explorer/tx/${hash}`;
}

export function hyperCoreAddressUrl(address: string): string {
  return `https://app.hyperliquid.xyz/explorer/address/${address}`;
}

export function chainName(chainId: number): string {
  return CHAIN_BY_ID[chainId]?.name ?? `Chain ${chainId}`;
}
