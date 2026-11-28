import type { ApiConfig, LoopStatus } from "@hyperhedge/shared";
import { deploymentState } from "@hyperhedge/shared";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import type { Bus } from "./bus";
import type { Db } from "./db";
import type { Env } from "./env";
import { queryLoop, queryLoops } from "./loops";
import { queryStrategies } from "./strategies";
import {
  activityFeed,
  health,
  loopStats,
  market,
  overview,
  queryAlerts,
  strategySeries,
  WINDOWS,
  type Window,
} from "./views";

const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const STATUSES: LoopStatus[] = ["pending", "filled", "partial", "rejected", "skipped", "failed", "missed"];
const STRATEGY_STATUSES = ["active", "paused", "closed", "withdrawn"];

function bad(message: string): never {
  throw new HTTPException(400, { message });
}

function optional<T>(
  value: string | undefined,
  check: (v: string) => T | undefined,
  name: string,
): T | undefined {
  if (value == null || value === "") return undefined;
  const v = check(value);
  if (v === undefined) bad(`invalid ${name}`);
  return v;
}

const hex32 = (v: string) => (HEX32.test(v) ? v.toLowerCase() : undefined);
const address = (v: string) => (ADDRESS.test(v) ? v.toLowerCase() : undefined);
const limit = (v: string) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 200 ? n : undefined;
};
const cursor = (v: string) => (/^\d+:[\w-]+$/.test(v) ? v : undefined);
const window = (v: string) => (v in WINDOWS ? (v as Window) : undefined);
const status = (v: string) => (STATUSES.includes(v as LoopStatus) ? (v as LoopStatus) : undefined);
const kinds = (v: string) => {
  const xs = v.split(",").map(Number);
  return xs.every((x) => Number.isInteger(x) && x >= 0 && x <= 7) ? xs : undefined;
};

export function createApp(deps: { db: Db; env: Env; bus: Bus }) {
  const { db, env, bus } = deps;
  const app = new Hono();

  app.use("*", cors({ origin: env.corsOrigin === "*" ? "*" : env.corsOrigin.split(","), maxAge: 600 }));
  app.onError((err, c) => {
    if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
    console.error("[api]", err);
    return c.json({ error: "internal error" }, 500);
  });
  app.notFound((c) => c.json({ error: "not found" }, 404));

  app.get("/healthz", (c) => c.text("ok"));

  app.get("/v1/config", (c) => {
    const { cfg } = env;
    const body: ApiConfig = {
      network: env.network,
      demo: env.demo,
      originChainId: cfg.originChainId,
      reactiveChainId: cfg.reactiveChainId,
      destChainId: cfg.destChainId,
      addresses: {
        vault: cfg.vault,
        reactive: cfg.reactive,
        hedgerFactory: cfg.hedgerFactory,
        pool: cfg.pool,
        npm: cfg.npm,
        hedgeToken: cfg.hedgeToken,
        quoteToken: cfg.quoteToken,
        callbackProxy: cfg.callbackProxy,
        ...(cfg.usdc ? { usdc: cfg.usdc } : {}),
      },
      deployment: deploymentState(cfg),
    };
    return c.json(body);
  });

  app.get("/v1/overview", async (c) => c.json(await overview(db, env)));

  app.get("/v1/market", async (c) => c.json(await market(db, env)));

  app.get("/v1/health", async (c) => c.json(await health(db, env)));

  app.get("/v1/alerts", async (c) => {
    const open = c.req.query("open");
    const strategyId = optional(c.req.query("strategy"), hex32, "strategy");
    return c.json(
      await queryAlerts(db, env, {
        open: open === "1" ? true : open === "0" ? false : undefined,
        strategyId,
      }),
    );
  });

  app.get("/v1/strategies", async (c) => {
    const owner = optional(c.req.query("owner"), address, "owner");
    const st = optional(
      c.req.query("status"),
      (v) => (STRATEGY_STATUSES.includes(v) ? v : undefined),
      "status",
    );
    return c.json(await queryStrategies(db, env, { owner, status: st }, { withLastLoop: true }));
  });

  app.get("/v1/strategies/:id", async (c) => {
    const id = optional(c.req.param("id"), hex32, "strategy id") as string;
    const [s] = await queryStrategies(db, env, { id }, { withLastLoop: true });
    if (!s) throw new HTTPException(404, { message: "strategy not found" });
    return c.json(s);
  });

  app.get("/v1/strategies/:id/series", async (c) => {
    const id = optional(c.req.param("id"), hex32, "strategy id") as string;
    const w = optional(c.req.query("window"), window, "window") ?? "24h";
    const series = await strategySeries(db, env, id, w);
    if (!series) throw new HTTPException(404, { message: "strategy not found" });
    return c.json(series);
  });

  app.get("/v1/loops", async (c) => {
    const q = c.req.query();
    return c.json(
      await queryLoops(db, env, {
        strategyId: optional(q.strategy, hex32, "strategy"),
        owner: optional(q.owner, address, "owner"),
        status: optional(q.status, status, "status"),
        kinds: optional(q.kind, kinds, "kind"),
        before: optional(q.before, cursor, "before"),
        limit: optional(q.limit, limit, "limit") ?? 50,
      }),
    );
  });

  app.get("/v1/loops/stats", async (c) => {
    const w = optional(c.req.query("window"), window, "window") ?? "24h";
    const strategyId = optional(c.req.query("strategy"), hex32, "strategy");
    return c.json(await loopStats(db, env, w, strategyId));
  });

  app.get("/v1/loops/:strategyId/:seq", async (c) => {
    const id = optional(c.req.param("strategyId"), hex32, "strategy id") as string;
    const seq = Number(c.req.param("seq"));
    if (!Number.isSafeInteger(seq) || seq < 1) bad("invalid seq");
    const loop = await queryLoop(db, env, id, seq);
    if (!loop) throw new HTTPException(404, { message: "loop not found" });
    return c.json(loop);
  });

  app.get("/v1/activity", async (c) => {
    const q = c.req.query();
    return c.json(
      await activityFeed(db, env, {
        owner: optional(q.owner, address, "owner"),
        strategyId: optional(q.strategy, hex32, "strategy"),
        before: optional(q.before, cursor, "before"),
        limit: optional(q.limit, limit, "limit") ?? 50,
      }),
    );
  });

  /** Server-sent events: loop, alert and snapshot updates; optionally scoped to one strategy. */
  app.get("/v1/stream", (c) => {
    const strategy = optional(c.req.query("strategy"), hex32, "strategy");
    return streamSSE(c, async (stream) => {
      let n = 0;
      const unsubscribe = bus.subscribe((e) => {
        if (strategy && e.strategyId && e.strategyId.toLowerCase() !== strategy) return;
        void stream
          .writeSSE({ event: e.type, data: JSON.stringify(e.data), id: String(++n) })
          .catch(() => {});
      });
      stream.onAbort(unsubscribe);
      while (!stream.aborted) {
        await stream.writeSSE({ event: "ping", data: String(Date.now()) });
        await stream.sleep(15_000);
      }
      unsubscribe();
    });
  });

  return app;
}
