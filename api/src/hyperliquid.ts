// Hyperliquid info API (REST) and userFills stream (WebSocket). Shapes follow api.hyperliquid.xyz responses;
// see test/fixtures for captured examples.

export interface HlFill {
  coin: string;
  px: string;
  sz: string;
  side: "A" | "B";
  time: number;
  startPosition: string;
  dir: string;
  closedPnl: string;
  hash: string;
  oid: number;
  crossed: boolean;
  fee: string;
  tid: number;
  cloid?: string | null;
  feeToken: string;
}

export interface HlPosition {
  coin: string;
  szi: string;
  entryPx: string | null;
  positionValue: string;
  unrealizedPnl: string;
  liquidationPx: string | null;
  marginUsed: string;
  leverage: { type: string; value: number };
  cumFunding: { allTime: string; sinceOpen: string; sinceChange: string };
}

export interface HlClearinghouse {
  marginSummary: { accountValue: string; totalNtlPos: string; totalRawUsd: string; totalMarginUsed: string };
  withdrawable: string;
  assetPositions: { type: string; position: HlPosition }[];
  time: number;
}

export interface HlFunding {
  time: number;
  hash: string;
  delta: { type: string; coin: string; usdc: string; szi: string; fundingRate: string };
}

export type HlOrderStatus =
  | { status: "unknownOid" }
  | {
      status: "order";
      order: {
        order: { coin: string; side: string; oid: number; cloid?: string | null; sz: string; origSz: string };
        status: string;
        statusTimestamp: number;
      };
    };

export interface HlAssetCtx {
  funding: string;
  oraclePx: string;
  markPx: string;
  openInterest: string;
}

export interface FillRow {
  id: string;
  hedger: string;
  cloid: string | null;
  coin: string;
  side: string;
  px: number;
  sz: number;
  timeMs: number;
  hash: string;
  oid: string;
  fee: number;
  feeToken: string;
  closedPnl: number;
  dir: string;
  startPosition: number;
  crossed: boolean;
  seenMs: number | null;
  source: "ws" | "rest";
}

/** cloid hex (0x + 32 hex chars) to its decimal string, matching the indexer's uint128 column. */
export function cloidToDecimal(cloid: string | null | undefined): string | null {
  if (!cloid || !/^0x[0-9a-fA-F]{1,32}$/.test(cloid)) return null;
  return BigInt(cloid).toString();
}

export function fillRow(hedger: string, f: HlFill, source: "ws" | "rest", seenMs: number | null): FillRow {
  return {
    id: `hl:${hedger.toLowerCase()}:${f.tid}`,
    hedger: hedger.toLowerCase(),
    cloid: cloidToDecimal(f.cloid),
    coin: f.coin,
    side: f.side,
    px: Number(f.px),
    sz: Number(f.sz),
    timeMs: f.time,
    hash: f.hash,
    oid: String(f.oid),
    fee: Number(f.fee),
    feeToken: f.feeToken,
    closedPnl: Number(f.closedPnl),
    dir: f.dir,
    startPosition: Number(f.startPosition),
    crossed: f.crossed,
    seenMs,
    source,
  };
}

export interface AccountRow {
  hedger: string;
  timeMs: number;
  accountValue: number;
  totalNtlPos: number;
  marginUsed: number;
  withdrawable: number;
  szi: number;
  entryPx: number | null;
  unrealizedPnl: number | null;
  liquidationPx: number | null;
  fundingSinceOpen: number | null;
}

export function accountRow(hedger: string, s: HlClearinghouse, coin = "ETH"): AccountRow {
  const p = s.assetPositions.find((a) => a.position.coin === coin)?.position;
  const num = (v: string | null | undefined) => (v == null ? null : Number(v));
  return {
    hedger: hedger.toLowerCase(),
    timeMs: s.time,
    accountValue: Number(s.marginSummary.accountValue),
    totalNtlPos: Number(s.marginSummary.totalNtlPos),
    marginUsed: Number(s.marginSummary.totalMarginUsed),
    withdrawable: Number(s.withdrawable),
    szi: p ? Number(p.szi) : 0,
    entryPx: num(p?.entryPx),
    unrealizedPnl: num(p?.unrealizedPnl),
    liquidationPx: num(p?.liquidationPx),
    // Hyperliquid reports funding paid as positive; flip so received funding is positive.
    fundingSinceOpen: p ? -Number(p.cumFunding.sinceOpen) : null,
  };
}

export class HyperliquidInfo {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async post<T>(body: Record<string, unknown>): Promise<T> {
    const res = await this.fetchImpl(`${this.baseUrl}/info`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`hyperliquid ${String(body.type)}: HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  userFillsByTime(user: string, startTime: number): Promise<HlFill[]> {
    return this.post({ type: "userFillsByTime", user, startTime, aggregateByTime: false });
  }

  /** Accepts a numeric oid or a cloid hex string. */
  orderStatus(user: string, oid: number | string): Promise<HlOrderStatus> {
    return this.post({ type: "orderStatus", user, oid });
  }

  clearinghouseState(user: string): Promise<HlClearinghouse> {
    return this.post({ type: "clearinghouseState", user });
  }

  userFunding(user: string, startTime: number): Promise<HlFunding[]> {
    return this.post({ type: "userFunding", user, startTime });
  }

  async assetCtx(coin: string): Promise<HlAssetCtx | null> {
    const [meta, ctxs] = await this.post<[{ universe: { name: string }[] }, HlAssetCtx[]]>({
      type: "metaAndAssetCtxs",
    });
    const i = meta.universe.findIndex((u) => u.name === coin);
    return i >= 0 ? (ctxs[i] ?? null) : null;
  }
}

type FillsHandler = (user: string, fills: HlFill[], isSnapshot: boolean, seenMs: number) => void;

/**
 * One WebSocket carrying a userFills subscription per Hedger. Reconnects with backoff and resubscribes; the REST
 * poller reconciles anything missed while disconnected.
 */
export class HyperliquidStream {
  private ws: WebSocket | null = null;
  private users = new Set<string>();
  private backoffMs = 1_000;
  private ping: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  connected = false;

  constructor(
    private readonly url: string,
    private readonly onFills: FillsHandler,
    private readonly log: (msg: string) => void = () => {},
  ) {}

  start(): void {
    this.connect();
  }

  setUsers(users: string[]): void {
    const next = new Set(users.map((u) => u.toLowerCase()));
    for (const u of next) if (!this.users.has(u)) this.send("subscribe", u);
    for (const u of this.users) if (!next.has(u)) this.send("unsubscribe", u);
    this.users = next;
  }

  stop(): void {
    this.closed = true;
    if (this.ping) clearInterval(this.ping);
    this.ws?.close();
  }

  private send(method: "subscribe" | "unsubscribe", user: string): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ method, subscription: { type: "userFills", user } }));
  }

  private connect(): void {
    if (this.closed) return;
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.addEventListener("open", () => {
      this.connected = true;
      this.backoffMs = 1_000;
      for (const u of this.users) this.send("subscribe", u);
      // The server drops connections idle for 60 s.
      this.ping = setInterval(() => ws.send(JSON.stringify({ method: "ping" })), 30_000);
    });
    ws.addEventListener("message", (ev) => {
      const seenMs = Date.now();
      let msg: { channel?: string; data?: { user?: string; fills?: HlFill[]; isSnapshot?: boolean } };
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.channel !== "userFills" || !msg.data?.user || !msg.data.fills) return;
      this.onFills(msg.data.user.toLowerCase(), msg.data.fills, msg.data.isSnapshot === true, seenMs);
    });
    ws.addEventListener("close", () => {
      this.connected = false;
      if (this.ping) clearInterval(this.ping);
      if (this.closed) return;
      this.log(`userFills stream closed; reconnecting in ${this.backoffMs} ms`);
      setTimeout(() => this.connect(), this.backoffMs);
      this.backoffMs = Math.min(this.backoffMs * 2, 30_000);
    });
    ws.addEventListener("error", () => ws.close());
  }
}
