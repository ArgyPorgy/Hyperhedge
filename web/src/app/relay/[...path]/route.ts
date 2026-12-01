import { getCache } from "@vercel/functions";

/**
 * Read-only relay for the HyperHedge API.
 *
 * The indexer and API run next to their Postgres database and cannot accept inbound traffic. A pusher
 * (api/scripts/relay-push.ts) fetches API responses locally and POSTs them here over HTTPS; this route
 * keeps the latest snapshot in the Vercel Runtime Cache and serves it to the browser under the same paths
 * as the API (`/relay/v1/...`). Keys the browser asks for that the pusher does not cover yet are recorded
 * and returned to the pusher, which adds them to its next push.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

interface Entry {
  status: number;
  body: string;
}
interface RelayEvent {
  seq: number;
  type: string;
  data: string;
}
interface Snapshot {
  at: number;
  entries: Record<string, Entry>;
  events: RelayEvent[];
}

const SNAPSHOT = "snapshot";
const WANTED = "wanted";
const MAX_WANTED = 200;
const MAX_EVENTS = 200;
const WANTED_TTL_MS = 30 * 60_000;
const STREAM_MS = 240_000;

const cache = () => getCache({ namespace: "hyperhedge-relay" });

/** `/v1/loops?limit=30&strategy=0x..` with query params sorted, so browser and pusher agree on keys. */
function keyOf(path: string[], search: URLSearchParams): string {
  const params = [...search.entries()].sort(([a], [b]) => a.localeCompare(b));
  const qs = new URLSearchParams(params).toString();
  return `/${path.join("/")}${qs ? `?${qs}` : ""}`;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

async function readSnapshot(): Promise<Snapshot | undefined> {
  return (await cache().get(SNAPSHOT)) as Snapshot | undefined;
}

async function want(key: string): Promise<void> {
  const c = cache();
  const now = Date.now();
  const wanted = ((await c.get(WANTED)) as Record<string, number> | undefined) ?? {};
  if (wanted[key] && now - wanted[key] < 60_000) return;
  wanted[key] = now;
  const fresh = Object.entries(wanted)
    .filter(([, t]) => now - t < WANTED_TTL_MS)
    .sort(([, a], [, b]) => b - a)
    .slice(0, MAX_WANTED);
  await c.set(WANTED, Object.fromEntries(fresh), { ttl: 3600 });
}

export async function GET(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const url = new URL(req.url);
  if (path.join("/") === "v1/stream") return stream(req);
  if (path[0] !== "v1" && path[0] !== "healthz") return json({ error: "not found" }, 404);

  const key = keyOf(path, url.searchParams);
  const snap = await readSnapshot();
  const hit = snap?.entries[key];
  if (hit) {
    await touch(key);
    return new Response(hit.body, {
      status: hit.status,
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
        "x-relay-age-ms": String(Date.now() - (snap?.at ?? 0)),
      },
    });
  }
  await want(key);
  return json({ error: "warming up: this view reaches the relay on the next push (≈10 s)" }, 503);
}

/** Keeps keys the browser actually reads in the pusher's set. */
async function touch(key: string): Promise<void> {
  const c = cache();
  const wanted = ((await c.get(WANTED)) as Record<string, number> | undefined) ?? {};
  if (wanted[key] && Date.now() - wanted[key] < 5 * 60_000) return;
  await want(key);
}

export async function POST(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  if (path.join("/") !== "_push") return json({ error: "not found" }, 404);
  const secret = process.env.RELAY_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`)
    return json({ error: "unauthorized" }, 401);

  const body = (await req.json()) as { at: number; entries: Record<string, Entry>; events?: RelayEvent[] };
  const c = cache();
  const prev = await readSnapshot();
  const events = [...(prev?.events ?? []), ...(body.events ?? [])]
    .filter((e, i, all) => all.findIndex((x) => x.seq === e.seq) === i)
    .sort((a, b) => a.seq - b.seq)
    .slice(-MAX_EVENTS);
  const snap: Snapshot = { at: body.at, entries: { ...(prev?.entries ?? {}), ...body.entries }, events };
  await c.set(SNAPSHOT, snap, { ttl: 86_400 });

  const wanted = ((await c.get(WANTED)) as Record<string, number> | undefined) ?? {};
  return json({ ok: true, wanted: Object.keys(wanted), events: events.length });
}

/** SSE built from the events the pusher forwards. Closes after a few minutes; EventSource reconnects. */
function stream(req: Request): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(ctrl) {
      const send = (s: string) => ctrl.enqueue(enc.encode(s));
      const started = Date.now();
      let cursor = (await readSnapshot())?.events.at(-1)?.seq ?? 0;
      let lastPing = 0;
      send("retry: 2000\n\n");
      while (!req.signal.aborted && Date.now() - started < STREAM_MS) {
        const snap = await readSnapshot();
        for (const e of snap?.events ?? []) {
          if (e.seq <= cursor) continue;
          cursor = e.seq;
          send(`id: ${e.seq}\nevent: ${e.type}\ndata: ${e.data}\n\n`);
        }
        if (Date.now() - lastPing > 15_000) {
          lastPing = Date.now();
          send(`event: ping\ndata: ${Date.now()}\n\n`);
        }
        await new Promise((r) => setTimeout(r, 2_000));
      }
      ctrl.close();
    },
  });
  return new Response(body, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" },
  });
}
