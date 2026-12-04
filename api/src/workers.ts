import {
  cloidHex,
  ETH_SZ_DECIMALS,
  HedgeKind,
  isDeployed,
  MAX_CALLBACKS_PER_REACT,
  MISSING_FILL_MS,
  TERMINAL_UNFILLED,
} from "@hyperhedge/shared";
import type { Address, Hex } from "viem";
import { type AlertSpec, evaluateAlerts, type IncidentInput, type StrategyInput } from "./alerts";
import type { Bus } from "./bus";
import { blockTime, type Clients, hedgerFunds, poolSlot0, reactiveFunds } from "./chain";
import { type Db, ponderReady } from "./db";
import type { Env } from "./env";
import { accountRow, type FillRow, fillRow, type HyperliquidInfo, HyperliquidStream } from "./hyperliquid";
import { queryLoops } from "./loops";
import { queryStrategies } from "./strategies";

interface HedgerRow {
  address: string;
  strategy_id: string;
  created_at: number;
  status: string | null;
}

const RECENT_LOOPS_S = 15 * 60;
/** The Reactive contract's burn tracks swap volume, so measure it over a short, recent window. */
export const REACT_BURN_WINDOW_MS = 6 * 3_600_000;

const SAMPLE_KEYS = {
  reactBalance: "react:balance",
  reactReserves: "react:reserves",
  reactDebt: "react:debt",
  reactiveBlockTime: "reactive:block_time_ms",
} as const;
export const hedgerKey = (hedger: string, field: "balance" | "reserves" | "debt") =>
  `hype:${hedger.toLowerCase()}:${field}`;

export class Workers {
  private timers: ReturnType<typeof setInterval>[] = [];
  private stopped = false;
  private ready = false;
  private hedgers: HedgerRow[] = [];
  private driftSince = new Map<string, number>();
  private feed = new Map<string, string>();
  private readonly stream: HyperliquidStream | null;

  constructor(
    private readonly db: Db,
    private readonly env: Env,
    private readonly bus: Bus,
    private readonly clients: Clients,
    private readonly hl: HyperliquidInfo | null,
    private readonly log: (msg: string) => void = (m) => console.log(`[workers] ${m}`),
  ) {
    this.stream = env.hlWsUrl
      ? new HyperliquidStream(env.hlWsUrl, this.onStreamFills, (m) => log(`hl-ws: ${m}`))
      : null;
  }

  start(): void {
    const mainnet = this.env.network === "mainnet";
    this.schedule("indexer", 10_000, () => this.refreshHedgers());
    this.schedule("prices", 15_000, () => this.samplePrice());
    this.schedule("receipts", 5_000, () => this.resolveReceipts());
    this.schedule("funds", 60_000, () => this.sampleFunds());
    this.schedule("alerts", 15_000, () => this.runAlerts());
    this.schedule("feed", 1_000, () => this.publishFeed());
    if (mainnet && this.hl) {
      this.schedule("fills", 10_000, () => this.syncFills());
      this.schedule("orders", 5_000, () => this.checkOrders());
      this.schedule("accounts", 15_000, () => this.syncAccounts());
      this.schedule("funding", 300_000, () => this.syncFunding());
      this.stream?.start();
    } else {
      this.schedule("fills", 5_000, () => this.syncMirrorFills());
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    this.stream?.stop();
  }

  private schedule(name: string, intervalMs: number, fn: () => Promise<void>): void {
    if (this.env.workerSet && !this.env.workerSet.has(name) && name !== "indexer") return;
    let running = false;
    const needsIndexer = name !== "prices" && name !== "funds";
    const tick = async () => {
      if (running || this.stopped) return;
      if (needsIndexer && !this.ready && name !== "indexer") return;
      running = true;
      try {
        await fn();
        await this.beat(name, intervalMs, null);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.log(`${name}: ${msg}`);
        await this.beat(name, intervalMs, msg).catch(() => {});
      } finally {
        running = false;
      }
    };
    this.timers.push(setInterval(tick, intervalMs));
    void tick();
  }

  private async beat(name: string, intervalMs: number, error: string | null): Promise<void> {
    const now = Date.now();
    await this.db.query(
      `INSERT INTO ${this.env.apiSchema}.worker (name, ok_ms, error, error_ms, interval_ms)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (name) DO UPDATE SET
         ok_ms = COALESCE(EXCLUDED.ok_ms, worker.ok_ms),
         error = CASE WHEN EXCLUDED.error IS NULL THEN NULL ELSE EXCLUDED.error END,
         error_ms = COALESCE(EXCLUDED.error_ms, worker.error_ms),
         interval_ms = EXCLUDED.interval_ms`,
      [name, error ? null : now, error, error ? now : null, intervalMs],
    );
  }

  // ---------------------------------------------------------------------------------------------
  // Indexer state
  // ---------------------------------------------------------------------------------------------

  private async refreshHedgers(): Promise<void> {
    this.ready = await ponderReady(this.db, this.env.ponderSchema);
    if (!this.ready) throw new Error(`indexer tables not found in schema ${this.env.ponderSchema}`);
    const { rows } = await this.db.query<HedgerRow>(
      `SELECT h.address, h.strategy_id, h.created_at, s.status
       FROM ${this.env.ponderSchema}.hedger h
       LEFT JOIN ${this.env.ponderSchema}.strategy s ON s.id = h.strategy_id`,
    );
    this.hedgers = rows;
    this.stream?.setUsers(rows.filter((h) => h.status !== "withdrawn").map((h) => h.address));
  }

  // ---------------------------------------------------------------------------------------------
  // HyperCore: fills, order status, account, funding
  // ---------------------------------------------------------------------------------------------

  /** userFills stream handler: first-seen milliseconds for live fills, none for snapshot replays. */
  onStreamFills = (
    user: string,
    fills: Parameters<typeof fillRow>[1][],
    isSnapshot: boolean,
    seenMs: number,
  ) => {
    const rows = fills.map((f) => fillRow(user, f, "ws", isSnapshot ? null : seenMs));
    this.insertFills(rows).catch((err: Error) => this.log(`stream fills: ${err.message}`));
  };

  async insertFills(rows: (FillRow | (Omit<FillRow, "source"> & { source: "mirror" }))[]): Promise<void> {
    if (rows.length === 0) return;
    const cols = 18;
    const values: unknown[] = [];
    const tuples = rows.map((r, i) => {
      values.push(
        r.id,
        r.hedger,
        r.cloid,
        r.coin,
        r.side,
        r.px,
        r.sz,
        r.timeMs,
        r.hash,
        r.oid,
        r.fee,
        r.feeToken,
        r.closedPnl,
        r.dir,
        r.startPosition,
        r.crossed,
        r.seenMs,
        r.source,
      );
      return `(${Array.from({ length: cols }, (_, j) => `$${i * cols + j + 1}`).join(", ")})`;
    });
    await this.db.query(
      `INSERT INTO ${this.env.apiSchema}.fill (id, hedger, cloid, coin, side, px, sz, time_ms, hash, oid, fee,
         fee_token, closed_pnl, dir, start_position, crossed, seen_ms, source)
       VALUES ${tuples.join(", ")}
       ON CONFLICT (id) DO UPDATE SET seen_ms = LEAST(COALESCE(fill.seen_ms, EXCLUDED.seen_ms), EXCLUDED.seen_ms)`,
      values,
    );
  }

  private async syncFills(): Promise<void> {
    if (!this.hl) return;
    for (const h of this.hedgers) {
      const { rows } = await this.db.query<{ t: string | null }>(
        `SELECT MAX(time_ms)::text AS t FROM ${this.env.apiSchema}.fill WHERE hedger = $1`,
        [h.address],
      );
      const last = rows[0]?.t ? Number(rows[0].t) : null;
      const start = last != null ? last - 5 * 60_000 : h.created_at * 1000 - 60_000;
      const fills = await this.hl.userFillsByTime(h.address, start);
      await this.insertFills(fills.map((f) => fillRow(h.address, f, "rest", null)));
    }
  }

  private async syncMirrorFills(): Promise<void> {
    const p = this.env.ponderSchema;
    const { rows } = await this.db.query<{
      id: string;
      strategy_id: string;
      tx_hash: string;
      ts: number;
      detail: { cloid: string; szi: string; px8: string };
      hedger: string | null;
      order_sz: string | null;
    }>(
      `SELECT a.id, a.strategy_id, a.tx_hash, a.ts, a.detail, h.address AS hedger, l.order_sz
       FROM ${p}.activity a
       LEFT JOIN ${p}.hedger h ON h.strategy_id = a.strategy_id
       LEFT JOIN ${p}.loop l ON l.cloid = (a.detail->>'cloid')::numeric
       WHERE a.action = 'mirror_fill'
         AND NOT EXISTS (SELECT 1 FROM ${this.env.apiSchema}.fill f WHERE f.id = 'mirror:' || a.id)
       ORDER BY a.ts LIMIT 200`,
    );
    await this.insertFills(
      rows
        .filter((r) => r.hedger)
        .map((r) => ({
          id: `mirror:${r.id}`,
          hedger: r.hedger as string,
          cloid: r.detail.cloid,
          coin: "ETH",
          side: "",
          px: Number(r.detail.px8) / 1e8,
          sz: r.order_sz ? Number(r.order_sz) / 1e8 : 0,
          timeMs: r.ts * 1000,
          hash: r.tx_hash,
          oid: "0",
          fee: 0,
          feeToken: "",
          closedPnl: 0,
          dir: "",
          startPosition: 0,
          crossed: true,
          seenMs: null,
          source: "mirror" as const,
        })),
    );
  }

  private async checkOrders(): Promise<void> {
    if (!this.hl) return;
    const p = this.env.ponderSchema;
    const a = this.env.apiSchema;
    const now = Date.now();
    const { rows } = await this.db.query<{ cloid: string; hedger: string }>(
      `SELECT l.cloid::text AS cloid, s.hedger
       FROM ${p}.loop l JOIN ${p}.strategy s ON s.id = l.strategy_id
       LEFT JOIN ${a}.order_status os ON os.cloid = l.cloid
       WHERE l.cloid IS NOT NULL AND l.order_sz IS NOT NULL
         AND l.callback_ts >= $1 AND l.callback_ts <= $2
         AND NOT EXISTS (SELECT 1 FROM ${a}.fill f WHERE f.cloid = l.cloid)
         AND (os.cloid IS NULL OR (os.status <> ALL($3::text[]) AND os.checked_ms < $4))
       ORDER BY l.callback_ts DESC LIMIT 20`,
      [
        Math.floor(now / 1000) - 30 * 60,
        Math.floor((now - MISSING_FILL_MS) / 1000),
        [...TERMINAL_UNFILLED, "filled"],
        now - 10_000,
      ],
    );
    for (const r of rows) {
      const res = await this.hl.orderStatus(r.hedger, cloidHex(BigInt(r.cloid)));
      const status = res.status === "order" ? res.order.status : "unknownOid";
      const statusMs = res.status === "order" ? res.order.statusTimestamp : null;
      const oid = res.status === "order" ? String(res.order.order.oid) : null;
      await this.db.query(
        `INSERT INTO ${a}.order_status (cloid, hedger, status, status_ms, oid, checked_ms)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (cloid) DO UPDATE SET status = EXCLUDED.status, status_ms = EXCLUDED.status_ms,
           oid = COALESCE(EXCLUDED.oid, order_status.oid), checked_ms = EXCLUDED.checked_ms`,
        [r.cloid, r.hedger, status, statusMs, oid, Date.now()],
      );
    }
  }

  private async syncAccounts(): Promise<void> {
    if (!this.hl) return;
    const a = this.env.apiSchema;
    for (const h of this.hedgers) {
      if (h.status === "withdrawn") continue;
      const state = await this.hl.clearinghouseState(h.address);
      const r = accountRow(h.address, state);
      await this.db.query(
        `INSERT INTO ${a}.account (hedger, time_ms, account_value, total_ntl_pos, margin_used, withdrawable, szi,
           entry_px, unrealized_pnl, liquidation_px, funding_since_open, raw)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (hedger) DO UPDATE SET time_ms = EXCLUDED.time_ms, account_value = EXCLUDED.account_value,
           total_ntl_pos = EXCLUDED.total_ntl_pos, margin_used = EXCLUDED.margin_used,
           withdrawable = EXCLUDED.withdrawable, szi = EXCLUDED.szi, entry_px = EXCLUDED.entry_px,
           unrealized_pnl = EXCLUDED.unrealized_pnl, liquidation_px = EXCLUDED.liquidation_px,
           funding_since_open = EXCLUDED.funding_since_open, raw = EXCLUDED.raw`,
        [
          r.hedger,
          r.timeMs,
          r.accountValue,
          r.totalNtlPos,
          r.marginUsed,
          r.withdrawable,
          r.szi,
          r.entryPx,
          r.unrealizedPnl,
          r.liquidationPx,
          r.fundingSinceOpen,
          JSON.stringify(state),
        ],
      );
      // One history point per minute for the equity and position charts.
      await this.db.query(
        `INSERT INTO ${a}.account_history (hedger, time_ms, account_value, szi)
         SELECT $1::text, $2::bigint, $3::double precision, $4::double precision
         WHERE NOT EXISTS (SELECT 1 FROM ${a}.account_history WHERE hedger = $1::text AND time_ms > $2::bigint - 60000)`,
        [r.hedger, r.timeMs, r.accountValue, r.szi],
      );
      this.bus.publish({
        type: "snapshot",
        strategyId: h.strategy_id,
        data: { strategyId: h.strategy_id, ...r },
      });
    }
  }

  private async syncFunding(): Promise<void> {
    if (!this.hl) return;
    const a = this.env.apiSchema;
    for (const h of this.hedgers) {
      const { rows } = await this.db.query<{ t: string | null }>(
        `SELECT MAX(time_ms)::text AS t FROM ${a}.funding WHERE hedger = $1`,
        [h.address],
      );
      const start = rows[0]?.t ? Number(rows[0].t) + 1 : h.created_at * 1000;
      const items = await this.hl.userFunding(h.address, start);
      for (const f of items) {
        await this.db.query(
          `INSERT INTO ${a}.funding (hedger, time_ms, coin, usdc, szi, rate, hash)
           VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
          [
            h.address,
            f.time,
            f.delta.coin,
            Number(f.delta.usdc),
            Number(f.delta.szi),
            Number(f.delta.fundingRate),
            f.hash,
          ],
        );
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Chains: pool price, origin block times, funds
  // ---------------------------------------------------------------------------------------------

  private async samplePrice(): Promise<void> {
    const pool = this.env.cfg.pool;
    const slot = await poolSlot0(this.clients, pool);
    if (!slot) return;
    const ctx = this.hl ? await this.hl.assetCtx("ETH").catch(() => null) : null;
    await this.db.query(
      `INSERT INTO ${this.env.apiSchema}.price (pool, time_ms, sqrt_p, tick, oracle_px, mark_px, funding_rate)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
      [
        pool.toLowerCase(),
        Date.now(),
        slot.sqrtPriceX96.toString(),
        slot.tick,
        ctx ? Number(ctx.oraclePx) : null,
        ctx ? Number(ctx.markPx) : null,
        ctx ? Number(ctx.funding) : null,
      ],
    );
  }

  /**
   * Receipts for each loop's origin, reactive and callback transactions (last 48 h): block time for origins the
   * indexer has no log for, and gas on every leg.
   */
  private async resolveReceipts(): Promise<void> {
    const p = this.env.ponderSchema;
    const a = this.env.apiSchema;
    const { cfg } = this.env;
    const since = Math.floor(Date.now() / 1000) - 48 * 3600;
    const { rows } = await this.db.query<{ tx: string; chain_id: number }>(
      `WITH legs AS (
         SELECT l.origin_tx AS tx,
           CASE WHEN l.kind = ${HedgeKind.HEARTBEAT} THEN $1::int ELSE $2::int END AS chain_id,
           COALESCE(l.reactive_ts, l.callback_ts) AS ts
         FROM ${p}.loop l WHERE l.origin_tx IS NOT NULL AND l.kind IS NOT NULL
         UNION ALL
         SELECT l.reactive_tx, $1::int, l.reactive_ts FROM ${p}.loop l WHERE l.reactive_tx IS NOT NULL
         UNION ALL
         SELECT l.callback_tx, l.callback_chain_id, l.callback_ts FROM ${p}.loop l
         WHERE l.callback_tx IS NOT NULL AND l.callback_chain_id IS NOT NULL
       )
       SELECT DISTINCT legs.tx, legs.chain_id FROM legs
       LEFT JOIN ${a}.tx_receipt t ON t.chain_id = legs.chain_id AND t.tx_hash = legs.tx
       WHERE legs.ts >= $3 AND (t.tx_hash IS NULL OR (t.status = 'missing' AND t.checked_ms < $4))
       LIMIT 30`,
      [cfg.reactiveChainId, cfg.originChainId, since, Date.now() - 5 * 60_000],
    );
    const clientFor = (chainId: number) =>
      chainId === cfg.reactiveChainId
        ? this.clients.reactive
        : chainId === cfg.originChainId
          ? this.clients.origin
          : this.clients.dest;
    for (const r of rows) {
      const client = clientFor(r.chain_id);
      let found: { block: bigint; ts: number; gas: bigint; fee: bigint } | null = null;
      try {
        const receipt = await client.getTransactionReceipt({ hash: r.tx as Hex });
        const b = await client.getBlock({ blockNumber: receipt.blockNumber });
        found = {
          block: b.number,
          ts: Number(b.timestamp),
          gas: receipt.gasUsed,
          fee: receipt.gasUsed * receipt.effectiveGasPrice,
        };
      } catch {
        // Not found (yet) on this RPC; retried after five minutes.
      }
      await this.db.query(
        `INSERT INTO ${a}.tx_receipt (chain_id, tx_hash, block, ts, gas_used, fee_wei, status, checked_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (chain_id, tx_hash) DO UPDATE SET block = EXCLUDED.block, ts = EXCLUDED.ts,
           gas_used = EXCLUDED.gas_used, fee_wei = EXCLUDED.fee_wei, status = EXCLUDED.status,
           checked_ms = EXCLUDED.checked_ms`,
        [
          r.chain_id,
          r.tx,
          found?.block.toString() ?? null,
          found?.ts ?? null,
          found?.gas.toString() ?? null,
          found?.fee.toString() ?? null,
          found ? "ok" : "missing",
          Date.now(),
        ],
      );
    }
  }

  private async sample(key: string, value: bigint | number): Promise<void> {
    await this.db.query(
      `INSERT INTO ${this.env.apiSchema}.chain_sample (key, time_ms, value) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [key, Date.now(), value.toString()],
    );
  }

  private async sampleFunds(): Promise<void> {
    const { cfg } = this.env;
    const funds = await reactiveFunds(this.clients, cfg.reactive);
    if (funds) {
      await this.sample(SAMPLE_KEYS.reactBalance, funds.balance);
      await this.sample(SAMPLE_KEYS.reactReserves, funds.reserves);
      await this.sample(SAMPLE_KEYS.reactDebt, funds.debt);
    }
    const bt = await blockTime(this.clients.reactive, 1_000n).catch(() => null);
    if (bt != null) await this.sample(SAMPLE_KEYS.reactiveBlockTime, Math.round(bt * 1000));
    for (const h of this.hedgers) {
      if (h.status === "withdrawn") continue;
      const f = await hedgerFunds(this.clients, cfg.callbackProxy, h.address as Address);
      await this.sample(hedgerKey(h.address, "balance"), f.balance);
      await this.sample(hedgerKey(h.address, "reserves"), f.reserves);
      await this.sample(hedgerKey(h.address, "debt"), f.debt);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Alerts and live feed
  // ---------------------------------------------------------------------------------------------

  private async runAlerts(): Promise<void> {
    const now = Date.now();
    const { cfg } = this.env;
    const p = this.env.ponderSchema;
    const a = this.env.apiSchema;

    const reactive = isDeployed(cfg.reactive)
      ? await runwayInput(
          this.db,
          a,
          [SAMPLE_KEYS.reactBalance, SAMPLE_KEYS.reactReserves],
          SAMPLE_KEYS.reactDebt,
          REACT_BURN_WINDOW_MS,
        )
      : null;
    const hedgers = [];
    for (const h of this.hedgers) {
      if (h.status === "withdrawn") continue;
      const r = await runwayInput(
        this.db,
        a,
        [hedgerKey(h.address, "balance"), hedgerKey(h.address, "reserves")],
        hedgerKey(h.address, "debt"),
      );
      if (r) hedgers.push({ ...r, address: h.address, strategyId: h.strategy_id });
    }

    const strategies: StrategyInput[] = (await queryStrategies(this.db, this.env, {}, { nowMs: now })).map(
      (s) => {
        const toSz = (eth: number | null) => (eth == null ? null : BigInt(Math.round(eth * 1e8)));
        const szi = s.account
          ? toSz(s.account.szi)
          : s.snapshot.szi != null
            ? BigInt(s.snapshot.szi) * 10n ** BigInt(8 - ETH_SZ_DECIMALS)
            : null;
        return {
          id: s.id,
          status: s.status,
          hedger: s.hedger,
          targetSz: toSz(s.delta.targetEth),
          sziSz: szi,
          bandSz: toSz(s.delta.bandEth),
          accountValue:
            s.account?.accountValue ??
            (s.snapshot.accountValue ? Number(s.snapshot.accountValue) / 1e6 : null),
          totalNtlPos: s.account?.totalNtlPos ?? (s.snapshot.ntlPos ? Number(s.snapshot.ntlPos) / 1e6 : null),
          maxLevX100: s.params.maxLevX100,
          lastSnapshotTs: s.snapshot.at,
          funding24h: s.funding24h,
        };
      },
    );

    const { rows: incidentRows } = await this.db.query<{
      id: string;
      kind: string;
      tx_hash: string;
      ts: number;
      subject: string | null;
      strategy_id: string | null;
      detail: { rvm?: string | null } | null;
    }>(`SELECT id, kind, tx_hash, ts, subject, strategy_id, detail FROM ${p}.incident WHERE ts >= $1`, [
      Math.floor(now / 1000) - 3600,
    ]);
    const incidents: IncidentInput[] = incidentRows.map((r) => ({
      id: r.id,
      kind: r.kind,
      txHash: r.tx_hash,
      ts: r.ts,
      subject: r.subject,
      strategyId: r.strategy_id,
      foreign:
        r.kind === "callback_failure" &&
        r.detail?.rvm != null &&
        r.detail.rvm.toLowerCase() !== cfg.reactive.toLowerCase(),
    }));

    const recent = await queryLoops(
      this.db,
      this.env,
      { sinceTs: Math.floor(now / 1000) - 3600, limit: 500 },
      now,
    );
    const pendingOrders = recent.items
      .filter((l) => l.cloid && l.orderSz && l.callbackTs && (l.fillSz ?? 0) <= 0)
      .filter((l) => now - (l.callbackTs ?? 0) * 1000 <= 30 * 60_000)
      .map((l) => ({
        strategyId: l.strategyId,
        seq: l.seq,
        cloid: l.cloid as string,
        sentMs: (l.callbackTs ?? 0) * 1000,
        orderStatus: l.orderStatus,
      }));
    const totals = recent.items
      .filter((l) => l.status === "filled" || l.status === "partial")
      .map((l) => l.legs.total)
      .filter((v): v is number => v != null);

    const { rows: bt } = await this.db.query<{ value: string }>(
      `SELECT value FROM ${a}.chain_sample WHERE key = $1 ORDER BY time_ms DESC LIMIT 1`,
      [SAMPLE_KEYS.reactiveBlockTime],
    );
    // Each cron tick heartbeats at most MAX_CALLBACKS_PER_REACT strategies, round robin.
    const active = strategies.filter((s) => s.status === "active").length;
    const rounds = Math.max(1, Math.ceil(active / MAX_CALLBACKS_PER_REACT));
    const heartbeatPeriodS = bt[0] ? (Number(bt[0].value) / 1000) * this.env.cronBlocks * rounds : null;

    const { alerts, driftSince } = evaluateAlerts({
      nowMs: now,
      reactive: reactive ? { ...reactive, address: cfg.reactive } : null,
      hedgers,
      strategies,
      incidents,
      pendingOrders,
      loopTotalsLastHour: totals,
      heartbeatPeriodS,
      driftSince: this.driftSince,
    });
    this.driftSince = driftSince;
    await this.reconcileAlerts(alerts, now);
  }

  private async reconcileAlerts(specs: AlertSpec[], now: number): Promise<void> {
    const a = this.env.apiSchema;
    const keys = new Set<string>();
    for (const s of specs) {
      keys.add(`${s.kind}|${s.subject}`);
      const { rows } = await this.db.query<{ id: string; inserted: boolean }>(
        `INSERT INTO ${a}.alert (kind, severity, subject, strategy_id, message, detail, opened_ms, last_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
         ON CONFLICT (kind, subject) WHERE closed_ms IS NULL DO UPDATE SET severity = EXCLUDED.severity,
           message = EXCLUDED.message, detail = EXCLUDED.detail, last_ms = EXCLUDED.last_ms
         RETURNING id::text, (xmax = 0) AS inserted`,
        [s.kind, s.severity, s.subject, s.strategyId, s.message, JSON.stringify(s.detail), now],
      );
      if (rows[0]?.inserted) {
        this.bus.publish({
          type: "alert",
          strategyId: s.strategyId,
          data: { ...s, id: rows[0].id, openedMs: now },
        });
      }
    }
    const { rows: open } = await this.db.query<{
      id: string;
      kind: string;
      subject: string;
      strategy_id: string;
    }>(`SELECT id::text, kind, subject, strategy_id FROM ${a}.alert WHERE closed_ms IS NULL`);
    const stale = open.filter((o) => !keys.has(`${o.kind}|${o.subject}`));
    if (stale.length) {
      await this.db.query(`UPDATE ${a}.alert SET closed_ms = $1 WHERE id = ANY($2::bigint[])`, [
        now,
        stale.map((s) => s.id),
      ]);
      for (const s of stale) {
        this.bus.publish({
          type: "alert",
          strategyId: s.strategy_id,
          data: { id: s.id, kind: s.kind, subject: s.subject, closedMs: now },
        });
      }
    }
  }

  private async publishFeed(): Promise<void> {
    const now = Date.now();
    const { items } = await queryLoops(
      this.db,
      this.env,
      { sinceTs: Math.floor(now / 1000) - RECENT_LOOPS_S, limit: 200 },
      now,
    );
    const seen = new Set<string>();
    for (const l of items) {
      seen.add(l.id);
      const fp = JSON.stringify(l);
      if (this.feed.get(l.id) !== fp) {
        this.feed.set(l.id, fp);
        this.bus.publish({ type: "loop", strategyId: l.strategyId, data: l });
      }
    }
    for (const id of this.feed.keys()) if (!seen.has(id)) this.feed.delete(id);
  }
}

/**
 * Spendable balance and measured burn from chain samples: sums decreases between samples inside the window.
 * Halted (in-debt) intervals do not count toward the rate, so a halt or a top-up does not dilute it.
 */
export async function runwayInput(
  db: Db,
  schema: string,
  balanceKeys: string[],
  debtKey: string,
  windowMs = 7 * 86_400_000,
) {
  const since = Date.now() - windowMs;
  const { rows } = await db.query<{ key: string; time_ms: string; value: string }>(
    `SELECT key, time_ms::text, value FROM ${schema}.chain_sample
     WHERE key = ANY($1::text[]) AND time_ms >= $2 ORDER BY time_ms`,
    [[...balanceKeys, debtKey], since],
  );
  if (rows.length === 0) return null;
  // Each key is sampled with its own timestamp, so carry the latest known value of every key forward.
  const cur = new Map<string, bigint>();
  const points: { t: number; total: bigint; debt: bigint }[] = [];
  for (const r of rows) {
    cur.set(r.key, BigInt(r.value));
    if (![...balanceKeys, debtKey].every((k) => cur.has(k))) continue;
    points.push({
      t: Number(r.time_ms),
      total: balanceKeys.reduce((acc, k) => acc + (cur.get(k) ?? 0n), 0n),
      debt: cur.get(debtKey) ?? 0n,
    });
  }
  const last = points.at(-1);
  if (!last) return null;
  // Only intervals where the contract was funded and debt-free count, so a halt does not dilute the rate.
  let spent = 0n;
  let activeMs = 0;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1] as (typeof points)[number];
    const next = points[i] as (typeof points)[number];
    if (prev.debt > 0n || next.debt > 0n) continue;
    activeMs += next.t - prev.t;
    if (next.total < prev.total) spent += prev.total - next.total;
  }
  const burnPerDayWei = activeMs >= 900_000 ? (spent * 86_400_000n) / BigInt(activeMs) : null;
  return { balanceWei: last.total, debtWei: last.debt, burnPerDayWei };
}
