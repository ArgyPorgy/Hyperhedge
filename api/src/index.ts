import { serve } from "@hono/node-server";
import { createBus } from "./bus";
import { createClients } from "./chain";
import { createDb, migrate } from "./db";
import { loadEnv } from "./env";
import { HyperliquidInfo } from "./hyperliquid";
import { createApp } from "./routes";
import { Workers } from "./workers";

const env = loadEnv();
const db = createDb(env.databaseUrl);
await migrate(db, env.apiSchema);

const bus = createBus(env.redisUrl);
const app = createApp({ db, env, bus });

const workers = env.workers
  ? new Workers(
      db,
      env,
      bus,
      createClients(env),
      env.hlApiUrl && !env.demo ? new HyperliquidInfo(env.hlApiUrl) : null,
    )
  : null;
workers?.start();

const server = serve({ fetch: app.fetch, port: env.port }, (info) => {
  console.log(
    `[api] ${env.network} on :${info.port}; indexer schema ${env.ponderSchema}, api schema ${env.apiSchema}, workers ${workers ? "on" : "off"}`,
  );
});

async function shutdown() {
  await workers?.stop();
  server.close();
  await bus.close();
  await db.end();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
