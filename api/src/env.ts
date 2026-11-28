import { type Network, type NetworkConfig, networkConfig } from "@hyperhedge/shared";

const IDENT = /^[a-z_][a-z0-9_]*$/;

function ident(name: string, value: string): string {
  if (!IDENT.test(value)) throw new Error(`${name} must match ${IDENT} (got "${value}")`);
  return value;
}

function int(value: string | undefined, fallback: number): number {
  if (value == null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`not a number: ${value}`);
  return n;
}

export interface Env {
  network: Network;
  cfg: NetworkConfig;
  port: number;
  databaseUrl: string;
  /** Schema Ponder writes to (ponder start --schema). Read-only for the API. */
  ponderSchema: string;
  /** Schema owned by the API: fills, account state, samples, alerts. */
  apiSchema: string;
  redisUrl: string | null;
  corsOrigin: string;
  /** Hyperliquid info API. Null on the mirror, which has no HyperCore. */
  hlApiUrl: string | null;
  hlWsUrl: string | null;
  rpc: { origin: string; reactive: string; dest: string };
  /** Run background workers in this process. Run exactly one worker process per database. */
  workers: boolean;
  /** Subset of workers to run (HH_WORKER_SET=feed,alerts); null runs all of them. */
  workerSet: Set<string> | null;
  /** Serving the seeded demo dataset; the UI labels it and links nothing to explorers. */
  demo: boolean;
  /** Cron10000 cadence on Reactive, used for the heartbeat-gap alert. */
  cronBlocks: number;
}

export function loadEnv(env: Record<string, string | undefined> = process.env): Env {
  const network = (env.HH_NETWORK ?? "mainnet") as Network;
  if (network !== "mainnet" && network !== "mirror") throw new Error("HH_NETWORK must be mainnet or mirror");
  const cfg = networkConfig(network, env);
  const mainnet = network === "mainnet";
  const rpcFor = (chainId: number, fallback: string) =>
    env[`RPC_URL_${chainId}`] || env[`PONDER_RPC_URL_${chainId}`] || fallback;
  return {
    network,
    cfg,
    port: int(env.PORT, 8787),
    databaseUrl: env.DATABASE_URL ?? "postgresql://hyperhedge:hyperhedge@localhost:5432/hyperhedge",
    ponderSchema: ident("PONDER_SCHEMA", env.PONDER_SCHEMA ?? "hh_indexer"),
    apiSchema: ident("API_SCHEMA", env.API_SCHEMA ?? "hh_api"),
    redisUrl: env.REDIS_URL || null,
    corsOrigin: env.CORS_ORIGIN ?? "*",
    hlApiUrl: mainnet ? (env.HL_API_URL ?? "https://api.hyperliquid.xyz") : null,
    hlWsUrl: mainnet ? (env.HL_WS_URL ?? "wss://api.hyperliquid.xyz/ws") : null,
    rpc: {
      origin: rpcFor(cfg.originChainId, mainnet ? "https://mainnet.base.org" : "https://sepolia.base.org"),
      reactive: rpcFor(
        cfg.reactiveChainId,
        mainnet ? "https://mainnet-rpc.rnk.dev" : "https://lasna-rpc.rnk.dev",
      ),
      dest: rpcFor(cfg.destChainId, mainnet ? "https://rpc.hyperliquid.xyz/evm" : "https://sepolia.base.org"),
    },
    workers: (env.HH_WORKERS ?? "1") === "1",
    workerSet: env.HH_WORKER_SET ? new Set(env.HH_WORKER_SET.split(",").map((w) => w.trim())) : null,
    demo: env.HH_DEMO === "1",
    cronBlocks: int(env.HH_CRON_BLOCKS, 10_000),
  };
}
