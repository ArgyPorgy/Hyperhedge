/**
 * Pushes API responses to the web app's relay route (web/src/app/relay) so a deployment without inbound
 * access to the API can still serve live data. Read-only: it only GETs the local API.
 *
 *   RELAY_URL=https://<app>/relay RELAY_SECRET=... [LOCAL_API=http://127.0.0.1:8787] tsx scripts/relay-push.ts
 */

export {};

const RELAY_URL = (process.env.RELAY_URL ?? "").replace(/\/$/, "");
const SECRET = process.env.RELAY_SECRET ?? "";
const LOCAL = (process.env.LOCAL_API ?? "http://127.0.0.1:8787").replace(/\/$/, "");
const INTERVAL_MS = Number(process.env.RELAY_INTERVAL_MS ?? 10_000);
/** Substrings that must never leave the box (e.g. a keyed RPC host). Comma-separated. */
const DENY = (process.env.RELAY_DENY ?? "quiknode,alchemy.com/v2,infura.io/v3")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

if (!RELAY_URL || !SECRET) {
  console.error("[relay] RELAY_URL and RELAY_SECRET are required");
  process.exit(1);
}

const BASE = [
  "/v1/config",
  "/v1/overview",
  "/v1/market",
  "/v1/health",
  "/v1/alerts",
  "/v1/strategies",
  "/v1/loops?limit=30",
  "/v1/loops/stats?window=24h",
  "/v1/activity?limit=40",
];

const norm = (key: string): string => {
  const u = new URL(key, "http://x");
  const params = [...u.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
  const qs = new URLSearchParams(params).toString();
  return `${u.pathname}${qs ? `?${qs}` : ""}`;
};

let wanted = new Set<string>();
const events: { seq: number; type: string; data: string }[] = [];
let seq = Date.now();

/** Forward the local SSE stream as relay events. */
async function followStream(): Promise<never> {
  for (;;) {
    try {
      const res = await fetch(`${LOCAL}/v1/stream`);
      if (!res.body) throw new Error("no body");
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let i = buf.indexOf("\n\n");
        while (i >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          let type = "message";
          let data = "";
          for (const line of block.split("\n")) {
            if (line.startsWith("event:")) type = line.slice(6).trim();
            else if (line.startsWith("data:")) data += line.slice(5).trim();
          }
          if (type !== "ping" && data && !denied(data)) events.push({ seq: ++seq, type, data });
          i = buf.indexOf("\n\n");
        }
      }
    } catch (err) {
      console.warn("[relay] stream:", (err as Error).message);
    }
    await new Promise((r) => setTimeout(r, 3_000));
  }
}

const denied = (s: string) => {
  const l = s.toLowerCase();
  return DENY.some((d) => l.includes(d));
};

async function strategyKeys(): Promise<string[]> {
  try {
    const list = (await (await fetch(`${LOCAL}/v1/strategies`)).json()) as { id: string }[];
    return list.flatMap((s) => [
      `/v1/strategies/${s.id}`,
      `/v1/strategies/${s.id}/series?window=24h`,
      `/v1/loops?limit=30&strategy=${s.id}`,
      `/v1/activity?limit=40&strategy=${s.id}`,
    ]);
  } catch {
    return [];
  }
}

async function pushOnce(): Promise<void> {
  const keys = new Set([...BASE, ...(await strategyKeys()), ...wanted].map(norm));
  const entries: Record<string, { status: number; body: string }> = {};
  await Promise.all(
    [...keys].map(async (key) => {
      try {
        const res = await fetch(`${LOCAL}${key}`, { signal: AbortSignal.timeout(8_000) });
        const body = await res.text();
        if (denied(body)) {
          console.error(`[relay] refusing to push ${key}: response contains a denied string`);
          return;
        }
        entries[key] = { status: res.status, body };
      } catch (err) {
        console.warn(`[relay] ${key}:`, (err as Error).message);
      }
    }),
  );
  const batch = events.splice(0, events.length);
  const res = await fetch(`${RELAY_URL}/_push`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${SECRET}` },
    body: JSON.stringify({ at: Date.now(), entries, events: batch }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    events.unshift(...batch);
    throw new Error(`push HTTP ${res.status}`);
  }
  const out = (await res.json()) as { wanted?: string[] };
  wanted = new Set((out.wanted ?? []).filter((k) => k.startsWith("/v1/") && k !== "/v1/stream"));
}

void followStream();
let failures = 0;
for (;;) {
  const t0 = Date.now();
  try {
    await pushOnce();
    if (failures) console.log("[relay] recovered");
    failures = 0;
  } catch (err) {
    failures++;
    console.warn(`[relay] push failed (${failures}):`, (err as Error).message);
  }
  await new Promise((r) => setTimeout(r, Math.max(1_000, INTERVAL_MS - (Date.now() - t0))));
}
