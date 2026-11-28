import { type ApiLoop, cloidHex, HedgeKind, type LoopStatus, legTimes, loopStatus } from "@hyperhedge/shared";
import type { Db } from "./db";
import type { Env } from "./env";

export interface LoopQuery {
  strategyId?: string;
  owner?: string;
  kinds?: number[];
  /** Coarse SQL-side filter; exact status is computed per row. */
  status?: LoopStatus;
  /** Only loops whose reactive (or callback) timestamp is at or after this unix second. */
  sinceTs?: number;
  /** Keyset cursor from a previous page: "<sortTs>:<id>". */
  before?: string;
  limit?: number;
}

interface LoopSqlRow {
  id: string;
  strategy_id: string;
  seq: string;
  kind: number | null;
  target: string | null;
  sqrt_p: string | null;
  origin_chain_id: number | null;
  origin_tx: string | null;
  reactive_tx: string | null;
  reactive_block: string | null;
  reactive_ts: number | null;
  callback_chain_id: number | null;
  callback_tx: string | null;
  callback_block: string | null;
  callback_ts: number | null;
  callback_error: string | null;
  cloid: string | null;
  is_buy: boolean | null;
  order_sz: string | null;
  order_px: string | null;
  expected_szi: string | null;
  oracle_target: string | null;
  clamped: boolean | null;
  reject_reason: number | null;
  noop_reason: number | null;
  origin_block: string | null;
  origin_ts: number | null;
  origin_seen_ms: string | null;
  reactive_seen_ms: string | null;
  callback_seen_ms: string | null;
  fill_time_ms: string | null;
  fill_seen_ms: string | null;
  fill_px: number | null;
  fill_sz: number | null;
  fill_hash: string | null;
  order_status: string | null;
  origin_gas: string | null;
  reactive_gas: string | null;
  callback_gas: string | null;
  oracle_px6: string | null;
  sort_ts: number;
}

const num = (v: string | number | null | undefined): number | null => (v == null ? null : Number(v));

/** SQL for loops joined with callback posts, origin block times, observer timestamps, fills and order status. */
export function loopSql(env: Env, where: string, limitParam: string): string {
  const p = env.ponderSchema;
  const a = env.apiSchema;
  return `
SELECT l.id, l.strategy_id, l.seq, l.kind, l.target, l.sqrt_p, l.origin_chain_id, l.origin_tx,
  l.reactive_tx, l.reactive_block, l.reactive_ts,
  COALESCE(l.callback_chain_id, cp.dest_chain_id) AS callback_chain_id,
  COALESCE(l.callback_tx, cp.dest_tx) AS callback_tx, l.callback_block, l.callback_ts,
  COALESCE(l.callback_error, cp.error) AS callback_error,
  l.cloid, l.is_buy, l.order_sz, l.order_px, l.expected_szi, l.oracle_target, l.clamped,
  l.reject_reason, l.noop_reason,
  COALESCE(ol.block, ot.block) AS origin_block, COALESCE(ol.ts, ot.ts) AS origin_ts,
  ot.gas_used AS origin_gas, rt.gas_used AS reactive_gas, ct.gas_used AS callback_gas, snap.oracle_px6,
  bo.seen_ms AS origin_seen_ms, br.seen_ms AS reactive_seen_ms, bc.seen_ms AS callback_seen_ms,
  f.first_ms AS fill_time_ms, f.seen_ms AS fill_seen_ms, f.px AS fill_px, f.sz AS fill_sz, f.hash AS fill_hash,
  os.status AS order_status,
  COALESCE(l.reactive_ts, l.callback_ts, 0) AS sort_ts
FROM ${p}.loop l
LEFT JOIN ${p}.strategy s ON s.id = l.strategy_id
LEFT JOIN ${p}.callback_post cp ON cp.reactive_tx = l.reactive_tx AND cp.callback_ix = l.reactive_callback_ix
LEFT JOIN ${p}.origin_log ol ON ol.tx_hash = l.origin_tx AND ol.log_index = l.origin_log_index
LEFT JOIN ${a}.tx_receipt ot ON ot.tx_hash = l.origin_tx
  AND ot.chain_id = CASE WHEN l.kind = ${HedgeKind.HEARTBEAT} THEN $1::int ELSE $2::int END
LEFT JOIN ${a}.tx_receipt rt ON rt.chain_id = $1::int AND rt.tx_hash = l.reactive_tx
LEFT JOIN ${a}.tx_receipt ct ON ct.chain_id = COALESCE(l.callback_chain_id, cp.dest_chain_id)
  AND ct.tx_hash = COALESCE(l.callback_tx, cp.dest_tx)
LEFT JOIN LATERAL (
  SELECT sn.oracle_px6 FROM ${p}.snapshot sn
  WHERE sn.tx_hash = COALESCE(l.callback_tx, cp.dest_tx) AND sn.strategy_id = l.strategy_id LIMIT 1
) snap ON TRUE
LEFT JOIN ${a}.block_seen bo ON bo.block = COALESCE(ol.block, ot.block)
  AND bo.chain_id = CASE WHEN l.kind = ${HedgeKind.HEARTBEAT} THEN $1::int ELSE $2::int END
LEFT JOIN ${a}.block_seen br ON br.chain_id = $1::int AND br.block = l.reactive_block
LEFT JOIN ${a}.block_seen bc ON bc.chain_id = COALESCE(l.callback_chain_id, cp.dest_chain_id)
  AND bc.block = l.callback_block
LEFT JOIN LATERAL (
  SELECT MIN(time_ms) AS first_ms, MIN(seen_ms) AS seen_ms, SUM(sz) AS sz,
    SUM(px * sz) / NULLIF(SUM(sz), 0) AS px, (ARRAY_AGG(hash ORDER BY time_ms))[1] AS hash
  FROM ${a}.fill WHERE cloid = l.cloid
) f ON l.cloid IS NOT NULL
LEFT JOIN ${a}.order_status os ON os.cloid = l.cloid
WHERE ${where}
ORDER BY sort_ts DESC, l.id DESC
LIMIT ${limitParam}`;
}

export function toApiLoop(r: LoopSqlRow, env: Env, nowMs: number): ApiLoop {
  const heartbeat = r.kind === HedgeKind.HEARTBEAT;
  const base = {
    id: r.id,
    strategyId: r.strategy_id,
    seq: Number(r.seq),
    kind: r.kind,
    target: r.target,
    sqrtP: r.sqrt_p,
    originChainId: r.origin_chain_id ?? (heartbeat ? env.cfg.reactiveChainId : env.cfg.originChainId),
    originTx: r.origin_tx,
    originBlock: num(r.origin_block),
    originTs: r.origin_ts,
    originSeenMs: num(r.origin_seen_ms),
    reactiveTx: r.reactive_tx,
    reactiveBlock: num(r.reactive_block),
    reactiveTs: r.reactive_ts,
    reactiveSeenMs: num(r.reactive_seen_ms),
    callbackChainId: r.callback_chain_id,
    callbackTx: r.callback_tx,
    callbackBlock: num(r.callback_block),
    callbackTs: r.callback_ts,
    callbackSeenMs: num(r.callback_seen_ms),
    callbackError: r.callback_error,
    cloid: r.cloid != null ? cloidHex(BigInt(r.cloid)) : null,
    isBuy: r.is_buy,
    orderSz: r.order_sz,
    orderPx: r.order_px,
    expectedSzi: r.expected_szi,
    oracleTarget: r.oracle_target,
    clamped: r.clamped === true,
    rejectReason: r.reject_reason,
    noopReason: r.noop_reason,
    orderStatus: r.order_status,
    fillTimeMs: num(r.fill_time_ms),
    fillSeenMs: num(r.fill_seen_ms),
    fillPx: r.fill_px,
    fillSz: r.fill_sz,
    fillHash: r.fill_hash,
    oraclePx: r.oracle_px6 == null ? null : Number(r.oracle_px6) / 1e6,
    gas: { origin: num(r.origin_gas), reactive: num(r.reactive_gas), callback: num(r.callback_gas) },
  };
  const status = loopStatus({ ...base, nowMs });
  return { ...base, status, legs: legTimes(base) };
}

function statusClause(status: LoopStatus | undefined): string | null {
  switch (status) {
    case "failed":
      return "COALESCE(l.callback_error, cp.error) IS NOT NULL";
    case "rejected":
      return "l.reject_reason IS NOT NULL";
    case "skipped":
      return "l.noop_reason IS NOT NULL";
    case "filled":
    case "partial":
    case "missed":
      return "l.order_sz IS NOT NULL";
    case "pending":
      return "COALESCE(l.callback_error, cp.error) IS NULL AND l.reject_reason IS NULL AND l.noop_reason IS NULL";
    default:
      return null;
  }
}

export function encodeCursor(l: {
  reactiveTs: number | null;
  callbackTs: number | null;
  id: string;
}): string {
  return `${l.reactiveTs ?? l.callbackTs ?? 0}:${l.id}`;
}

export async function queryLoops(db: Db, env: Env, q: LoopQuery, nowMs = Date.now()) {
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 5_000);
  const params: unknown[] = [env.cfg.reactiveChainId, env.cfg.originChainId];
  const where: string[] = ["TRUE"];
  const add = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  if (q.strategyId) where.push(`l.strategy_id = ${add(q.strategyId.toLowerCase())}`);
  if (q.owner) where.push(`s.owner = ${add(q.owner.toLowerCase())}`);
  if (q.kinds?.length) where.push(`l.kind = ANY(${add(q.kinds)}::int[])`);
  if (q.sinceTs != null) where.push(`COALESCE(l.reactive_ts, l.callback_ts, 0) >= ${add(q.sinceTs)}`);
  if (q.before) {
    const i = q.before.indexOf(":");
    const ts = Number(q.before.slice(0, i));
    const id = q.before.slice(i + 1);
    if (i > 0 && Number.isFinite(ts) && id) {
      where.push(`(COALESCE(l.reactive_ts, l.callback_ts, 0), l.id) < (${add(ts)}, ${add(id)})`);
    }
  }
  const sc = statusClause(q.status);
  if (sc) where.push(sc);
  // Exact status depends on fills and time, so over-fetch when filtering on it.
  const fetchLimit = q.status ? Math.min(limit * 4, 5_000) : limit + 1;
  const sql = loopSql(env, where.join(" AND "), add(fetchLimit));
  const { rows } = await db.query<LoopSqlRow>(sql, params);
  let items = rows.map((r) => toApiLoop(r, env, nowMs));
  if (q.status) items = items.filter((l) => l.status === q.status);
  const more = items.length > limit;
  items = items.slice(0, limit);
  const last = items.at(-1);
  return { items, next: more && last ? encodeCursor(last) : null };
}

export async function queryLoop(db: Db, env: Env, strategyId: string, seq: number, nowMs = Date.now()) {
  const sql = loopSql(env, "l.strategy_id = $3 AND l.seq = $4", "1");
  const { rows } = await db.query<LoopSqlRow>(sql, [
    env.cfg.reactiveChainId,
    env.cfg.originChainId,
    strategyId.toLowerCase(),
    seq,
  ]);
  return rows[0] ? toApiLoop(rows[0], env, nowMs) : null;
}
