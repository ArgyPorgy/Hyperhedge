import { CHAIN_BY_ID, isDeployed } from "@hyperhedge/shared";
import { callbackProxyAbi, reactiveSystemAbi, uniswapV3PoolAbi } from "@hyperhedge/shared/abis";
import { type Address, createPublicClient, http, type PublicClient } from "viem";
import type { Env } from "./env";

const SYSTEM: Address = "0x8888888888888888888888888888888888888888";

export interface Clients {
  origin: PublicClient;
  reactive: PublicClient;
  dest: PublicClient;
}

export function createClients(env: Env): Clients {
  const make = (chainId: number, url: string) =>
    createPublicClient({
      chain: CHAIN_BY_ID[chainId],
      transport: http(url, { timeout: 10_000, retryCount: 2 }),
    }) as PublicClient;
  return {
    origin: make(env.cfg.originChainId, env.rpc.origin),
    reactive: make(env.cfg.reactiveChainId, env.rpc.reactive),
    dest: make(env.cfg.destChainId, env.rpc.dest),
  };
}

export interface ReactiveFunds {
  balance: bigint;
  reserves: bigint;
  debt: bigint;
}

/** REACT held by the reactive contract plus what it has deposited with the system contract. */
export async function reactiveFunds(c: Clients, reactive: Address): Promise<ReactiveFunds | null> {
  if (!isDeployed(reactive)) return null;
  const [balance, reserves, debt] = await Promise.all([
    c.reactive.getBalance({ address: reactive }),
    c.reactive.readContract({
      address: SYSTEM,
      abi: reactiveSystemAbi,
      functionName: "reserves",
      args: [reactive],
    }),
    c.reactive.readContract({
      address: SYSTEM,
      abi: reactiveSystemAbi,
      functionName: "debt",
      args: [reactive],
    }),
  ]);
  return { balance, reserves, debt };
}

/** Native balance of a Hedger plus its reserves and debt at the destination callback proxy. */
export async function hedgerFunds(c: Clients, proxy: Address, hedger: Address): Promise<ReactiveFunds> {
  const [balance, reserves, debt] = await Promise.all([
    c.dest.getBalance({ address: hedger }),
    c.dest.readContract({ address: proxy, abi: callbackProxyAbi, functionName: "reserves", args: [hedger] }),
    c.dest.readContract({ address: proxy, abi: callbackProxyAbi, functionName: "debt", args: [hedger] }),
  ]);
  return { balance, reserves, debt };
}

export async function poolSlot0(
  c: Clients,
  pool: Address,
): Promise<{ sqrtPriceX96: bigint; tick: number } | null> {
  if (!isDeployed(pool)) return null;
  const s = await c.origin.readContract({ address: pool, abi: uniswapV3PoolAbi, functionName: "slot0" });
  return { sqrtPriceX96: s[0], tick: s[1] };
}

/** Average block time over the last `span` blocks, in seconds. */
export async function blockTime(client: PublicClient, span = 1_000n): Promise<number> {
  const latest = await client.getBlock();
  const past = await client.getBlock({ blockNumber: latest.number - span });
  return Number(latest.timestamp - past.timestamp) / Number(span);
}
