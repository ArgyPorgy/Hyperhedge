import { type Address, getAddress, zeroAddress } from "viem";
import { DEPLOYMENTS } from "./deployments.generated";

export type Network = "mainnet" | "mirror";

export interface NetworkConfig {
  network: Network;
  /** Chain holding the vault and the Uniswap pool. */
  originChainId: number;
  /** Reactive Network chain. */
  reactiveChainId: number;
  /** Chain holding the HedgerFactory and Hedger accounts. */
  destChainId: number;
  reactive: Address;
  hedgerFactory: Address;
  hedgerInitCodeHash: `0x${string}`;
  vault: Address;
  npm: Address;
  pool: Address;
  hedgeToken: Address;
  quoteToken: Address;
  callbackProxy: Address;
  usdc: Address | null;
  pingReactive: Address;
  pingReceiver: Address;
}

const MAINNET_STATIC = {
  originChainId: 8453,
  reactiveChainId: 1597,
  destChainId: 999,
  npm: "0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1",
  pool: "0xd0b53D9277642d899DF5C87A3966A349A798F224",
  hedgeToken: "0x4200000000000000000000000000000000000006",
  quoteToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  callbackProxy: "0x754120EC7a6eF81E4c5c835AA603C63Da64693E6",
  usdc: "0xb88339CB7199b77E23DB6E890353E22632Ba630f",
} as const;

const MIRROR_STATIC = {
  originChainId: 84532,
  reactiveChainId: 5318007,
  destChainId: 84532,
  npm: "0x27F971cb582BF9E50F397e4d29a5C7A34f11faA2",
  callbackProxy: "0x476F44b11F5C942c58f4c8E3d0300E5710743585",
} as const;

function addr(value: string | undefined, fallback: string): Address {
  const v = value && value.length > 0 ? value : fallback;
  return getAddress(v);
}

/** Addresses from contracts/deployments, overridable per key with env vars (e.g. HH_VAULT, NEXT_PUBLIC_HH_VAULT). */
export function networkConfig(network: Network, env: Record<string, string | undefined> = {}): NetworkConfig {
  const rec = DEPLOYMENTS[network];
  const e = (k: string) => env[`HH_${k}`] ?? env[`NEXT_PUBLIC_HH_${k}`];
  if (network === "mainnet") {
    return {
      network,
      ...MAINNET_STATIC,
      npm: getAddress(MAINNET_STATIC.npm),
      pool: addr(e("POOL"), MAINNET_STATIC.pool),
      hedgeToken: getAddress(MAINNET_STATIC.hedgeToken),
      quoteToken: getAddress(MAINNET_STATIC.quoteToken),
      callbackProxy: getAddress(MAINNET_STATIC.callbackProxy),
      usdc: getAddress(MAINNET_STATIC.usdc),
      reactive: addr(e("REACTIVE"), rec.reactive),
      hedgerFactory: addr(e("HEDGER_FACTORY"), rec.hedgerFactory),
      hedgerInitCodeHash: (e("HEDGER_INIT_CODE_HASH") ?? rec.hedgerInitCodeHash) as `0x${string}`,
      vault: addr(e("VAULT"), rec.vault),
      pingReactive: addr(e("PING_REACTIVE"), rec.pingReactive),
      pingReceiver: addr(e("PING_RECEIVER"), rec.pingReceiver),
    };
  }
  return {
    network,
    ...MIRROR_STATIC,
    npm: getAddress(MIRROR_STATIC.npm),
    callbackProxy: getAddress(MIRROR_STATIC.callbackProxy),
    pool: addr(e("POOL"), rec.mirrorPool),
    hedgeToken: addr(e("HEDGE_TOKEN"), rec.mirrorEth),
    quoteToken: addr(e("QUOTE_TOKEN"), rec.mirrorUsd),
    usdc: null,
    reactive: addr(e("REACTIVE"), rec.reactive),
    hedgerFactory: addr(e("HEDGER_FACTORY"), rec.hedgerFactory),
    hedgerInitCodeHash: (e("HEDGER_INIT_CODE_HASH") ?? rec.hedgerInitCodeHash) as `0x${string}`,
    vault: addr(e("VAULT"), rec.vault),
    pingReactive: addr(e("PING_REACTIVE"), rec.pingReactive),
    pingReceiver: addr(e("PING_RECEIVER"), rec.pingReceiver),
  };
}

export function isDeployed(a: Address | null | undefined): a is Address {
  return a != null && a !== zeroAddress;
}

export function deploymentState(c: NetworkConfig): { complete: boolean; missing: string[] } {
  const missing = (["reactive", "hedgerFactory", "vault"] as const).filter((k) => !isDeployed(c[k]));
  return { complete: missing.length === 0, missing };
}
