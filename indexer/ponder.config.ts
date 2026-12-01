import { isDeployed, type Network, networkConfig } from "@hyperhedge/shared";
import {
  callbackProxyAbi,
  hedgeReactiveAbi,
  hedgerFactoryAbi,
  hyperHedgerAbi,
  mirrorHedgerFactoryAbi,
  reactiveSystemAbi,
  strategyVaultAbi,
  uniswapV3PoolAbi,
} from "@hyperhedge/shared/abis";
import { createConfig, factory, mergeAbis } from "ponder";
import { getAbiItem, zeroAddress } from "viem";

// HH_NETWORK=mainnet: origin Base, reactive Reactive mainnet, dest HyperEVM.
// HH_NETWORK=mirror:  origin Base Sepolia, reactive Lasna, dest Base Sepolia.
const network = (process.env.HH_NETWORK ?? "mainnet") as Network;
const cfg = networkConfig(network, process.env);
const SYSTEM = "0x8888888888888888888888888888888888888888" as const;
const mirror = network === "mirror";

const start = (key: string): number | "latest" => {
  const v = process.env[`HH_START_BLOCK_${key}`];
  return v ? Number(v) : "latest";
};
// PONDER_RPC_URL_<chainId> may list several comma-separated endpoints; Ponder load-balances across them.
const rpc = (chainId: number, fallback: string): string | string[] => {
  const urls = (process.env[`PONDER_RPC_URL_${chainId}`] || fallback)
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean);
  return urls.length === 1 ? (urls[0] as string) : urls;
};
// eth_getLogs block range for the destination chain. Free HyperEVM RPC plans cap it (e.g. 5 blocks).
const destLogsRange = Number(process.env.HH_DEST_LOGS_RANGE ?? 1000);
const indexSwaps = (process.env.HH_INDEX_SWAPS ?? (mirror ? "1" : "0")) === "1";

const ids = mirror
  ? { origin: 84532, reactive: 5318007, dest: 84532 }
  : { origin: 8453, reactive: 1597, dest: 999 };
const rpcs = mirror
  ? {
      origin: "https://sepolia.base.org",
      reactive: "https://lasna-rpc.rnk.dev",
      dest: "https://sepolia.base.org",
    }
  : {
      origin: "https://mainnet.base.org",
      reactive: "https://mainnet-rpc.rnk.dev",
      dest: "https://rpc.hyperliquid.xyz/evm",
    };

/** Engine events for both the HyperEVM factory and the testnet mirror factory. */
const engineAbi = mergeAbis([hedgerFactoryAbi, mirrorHedgerFactoryAbi]);

const missing = (["vault", "reactive", "hedgerFactory"] as const).filter((k) => !isDeployed(cfg[k]));
if (missing.length > 0) {
  console.warn(
    `[indexer] ${network}: not deployed yet: ${missing.join(", ")} (contracts/deployments/${network}.json)`,
  );
}

export default createConfig({
  database: process.env.DATABASE_URL
    ? { kind: "postgres", connectionString: process.env.DATABASE_URL }
    : { kind: "pglite" },
  ordering: "multichain",
  // Reactive (CometBFT) and HyperEVM (HyperBFT) finalize on commit. A zero reorg window also keeps Ponder's
  // finality search off pruned history: Reactive's public RPC does not serve pre-migration blocks.
  chains: {
    origin: { id: ids.origin, rpc: rpc(ids.origin, rpcs.origin) },
    reactive: { id: ids.reactive, rpc: rpc(ids.reactive, rpcs.reactive), reorgWindow: 0 },
    // On the mirror the destination is the origin chain; a second entry for the same chain id is not needed.
    ...(mirror
      ? {}
      : {
          dest: {
            id: ids.dest,
            rpc: rpc(ids.dest, rpcs.dest),
            reorgWindow: 0,
            ethGetLogsBlockRange: destLogsRange,
          },
        }),
  } as {
    origin: { id: number; rpc: string | string[] };
    reactive: { id: number; rpc: string | string[]; reorgWindow?: number };
    dest: { id: number; rpc: string | string[]; reorgWindow?: number; ethGetLogsBlockRange?: number };
  },
  contracts: {
    StrategyVault: {
      chain: "origin",
      abi: strategyVaultAbi,
      address: cfg.vault,
      startBlock: start("ORIGIN"),
    },
    // Every swap on a busy mainnet pool is a lot of rows for little value; loops resolve their origin block from
    // the origin tx instead. The mirror pool is quiet, so its swaps double as a price series.
    Pool: {
      chain: "origin",
      abi: uniswapV3PoolAbi,
      address: indexSwaps ? cfg.pool : zeroAddress,
      startBlock: start("ORIGIN"),
    },
    HedgeReactive: {
      chain: "reactive",
      abi: hedgeReactiveAbi,
      address: cfg.reactive,
      startBlock: start("REACTIVE"),
    },
    ReactiveSystem: {
      chain: "reactive",
      abi: reactiveSystemAbi,
      address: SYSTEM,
      startBlock: start("REACTIVE"),
      filter: [
        { event: "CallbackPosted", args: { reactiveContract_: cfg.reactive } },
        { event: "BlacklistContract", args: { callback_: cfg.reactive } },
        { event: "WhitelistContract", args: { callback_: cfg.reactive } },
        { event: "ReactiveContractReverted", args: { reactive_: cfg.reactive } },
      ],
    },
    HedgerFactory: {
      chain: (mirror ? "origin" : "dest") as "dest",
      abi: engineAbi,
      address: cfg.hedgerFactory,
      startBlock: start("DEST"),
    },
    HyperHedger: {
      chain: (mirror ? "origin" : "dest") as "dest",
      abi: hyperHedgerAbi,
      address: factory({
        address: cfg.hedgerFactory,
        event: getAbiItem({ abi: hedgerFactoryAbi, name: "HedgerCreated" }),
        parameter: "hedger",
      }),
      startBlock: start("DEST"),
    },
    CallbackProxy: {
      chain: (mirror ? "origin" : "dest") as "dest",
      abi: callbackProxyAbi,
      address: cfg.callbackProxy,
      startBlock: start("DEST"),
    },
  },
});
