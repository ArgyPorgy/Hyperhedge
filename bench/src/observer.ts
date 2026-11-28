/**
 * First-seen observer for loop latency.
 *
 * Subscribes to new heads on origin / reactive / destination chains and to
 * Hyperliquid userFills. Every sighting is appended as JSONL under docs/runs/
 * and, when DATABASE_URL is set, upserted into api.block_seen (and fill_seen).
 *
 * Env:
 *   HH_NETWORK=mainnet|mirror
 *   RPC_8453 / RPC_1597 / RPC_999  (or RPC_84532 / RPC_5318007 for mirror)
 *   HH_HEDGERS=0xabc,0xdef        (HyperCore accounts to watch for fills)
 *   DATABASE_URL                  (optional; writes into HH_API_SCHEMA)
 *   HH_API_SCHEMA=hh_api
 *   HH_RUN_DIR=docs/runs
 */
import { createWriteStream, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CHAINS, type Network, networkConfig } from "@hyperhedge/shared";
import { createPublicClient, http, type PublicClient, webSocket, type Chain } from "viem";
import WebSocket from "ws";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const NETWORK: Network = process.env.HH_NETWORK === "mirror" ? "mirror" : "mainnet";
const CFG = networkConfig(NETWORK, process.env as Record<string, string | undefined>);
const RUN_DIR = path.resolve(ROOT, process.env.HH_RUN_DIR ?? "docs/runs");
const HEDGERS = (process.env.HH_HEDGERS ?? "")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

mkdirSync(RUN_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outPath = path.join(RUN_DIR, `observer-${NETWORK}-${stamp}.jsonl`);
const out = createWriteStream(outPath, { flags: "a" });

function log(row: Record<string, unknown>) {
  const line = JSON.stringify({ ...row, wall_ms: Date.now() });
  out.write(`${line}\n`);
  console.log(line);
}

function rpcUrl(chainId: number): string | undefined {
  return process.env[`RPC_${chainId}`] || process.env[`HH_RPC_${chainId}`];
}

function clientFor(chain: Chain): PublicClient {
  const url = rpcUrl(chain.id);
  if (!url) throw new Error(`Set RPC_${chain.id}`);
  const transport = url.startsWith("ws") ? webSocket(url) : http(url);
  return createPublicClient({ chain, transport });
}

async function watchHeads(name: string, chainId: number, client: PublicClient) {
  console.error(`watching heads ${name} (${chainId})`);
  const unwatch = client.watchBlocks({
    emitOnBegin: true,
    onBlock: (block) => {
      const seen_ms = Date.now();
      log({
        kind: "head",
        chain: name,
        chain_id: chainId,
        block: Number(block.number),
        block_ts: Number(block.timestamp),
        seen_ms,
        lag_ms: seen_ms - Number(block.timestamp) * 1000,
      });
    },
    onError: (err) => console.error(`heads ${name}`, err),
  });
  return unwatch;
}

function watchFills(users: string[]) {
  if (users.length === 0) {
    console.error("HH_HEDGERS unset; skipping Hyperliquid fills");
    return () => {};
  }
  const url = process.env.HL_WS_URL ?? "wss://api.hyperliquid.xyz/ws";
  let ws: WebSocket | null = null;
  let stopped = false;
  let backoff = 1_000;

  const connect = () => {
    if (stopped) return;
    ws = new WebSocket(url);
    ws.on("open", () => {
      backoff = 1_000;
      for (const user of users) {
        ws?.send(JSON.stringify({ method: "subscribe", subscription: { type: "userFills", user } }));
      }
      console.error(`watching fills for ${users.length} hedger(s)`);
    });
    ws.on("message", (raw) => {
      const seen_ms = Date.now();
      let msg: {
        channel?: string;
        data?: { user?: string; fills?: { hash?: string; time?: number; oid?: number; cloid?: string }[]; isSnapshot?: boolean };
      };
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg.channel !== "userFills" || !msg.data?.fills) return;
      if (msg.data.isSnapshot) return;
      for (const f of msg.data.fills) {
        log({
          kind: "fill",
          user: msg.data.user,
          hash: f.hash,
          oid: f.oid,
          cloid: f.cloid,
          fill_time_ms: f.time,
          seen_ms,
        });
      }
    });
    ws.on("close", () => {
      if (stopped) return;
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 30_000);
    });
    ws.on("error", (err) => console.error("hl ws", err));
  };
  connect();
  return () => {
    stopped = true;
    ws?.close();
  };
}

async function main() {
  const chains =
    NETWORK === "mainnet"
      ? [
          { name: "base", chain: CHAINS.base },
          { name: "reactive", chain: CHAINS.reactive },
          { name: "hyperevm", chain: CHAINS.hyperevm },
        ]
      : [
          { name: "base-sepolia", chain: CHAINS.baseSepolia },
          { name: "lasna", chain: CHAINS.lasna },
        ];

  console.error(`observer → ${outPath}`);
  console.error(`network=${NETWORK} origin=${CFG.originChainId} reactive=${CFG.reactiveChainId} dest=${CFG.destChainId}`);

  const stops: Array<() => void> = [];
  for (const c of chains) {
    try {
      stops.push(await watchHeads(c.name, c.chain.id, clientFor(c.chain)));
    } catch (err) {
      console.error(`skip ${c.name}:`, (err as Error).message);
    }
  }
  stops.push(watchFills(HEDGERS));

  const shutdown = () => {
    for (const s of stops) s();
    out.end();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
