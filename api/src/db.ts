import pg from "pg";

// numeric (NUMERIC, 1700) and int8 (20) stay strings; uint256 values do not fit a JS number.
pg.types.setTypeParser(1700, (v) => v);
pg.types.setTypeParser(20, (v) => v);

export type Db = pg.Pool;

export function createDb(url: string, max = 10): Db {
  const pool = new pg.Pool({ connectionString: url, max, idleTimeoutMillis: 30_000 });
  pool.on("error", (err) => console.error("[db] idle client error", err.message));
  return pool;
}

/** Tables owned by the API. Ponder's tables live in their own schema and are only read. */
export function apiDdl(s: string): string {
  return `
CREATE SCHEMA IF NOT EXISTS ${s};

CREATE TABLE IF NOT EXISTS ${s}.fill (
  id text PRIMARY KEY,
  hedger text NOT NULL,
  cloid numeric,
  coin text NOT NULL,
  side text NOT NULL,
  px double precision NOT NULL,
  sz double precision NOT NULL,
  time_ms bigint NOT NULL,
  hash text NOT NULL,
  oid numeric,
  fee double precision,
  fee_token text,
  closed_pnl double precision,
  dir text,
  start_position double precision,
  crossed boolean,
  seen_ms bigint,
  source text NOT NULL
);
CREATE INDEX IF NOT EXISTS fill_cloid_idx ON ${s}.fill (cloid);
CREATE INDEX IF NOT EXISTS fill_hedger_time_idx ON ${s}.fill (hedger, time_ms DESC);

CREATE TABLE IF NOT EXISTS ${s}.order_status (
  cloid numeric PRIMARY KEY,
  hedger text NOT NULL,
  status text NOT NULL,
  status_ms bigint,
  oid numeric,
  checked_ms bigint NOT NULL
);

CREATE TABLE IF NOT EXISTS ${s}.account (
  hedger text PRIMARY KEY,
  time_ms bigint NOT NULL,
  account_value double precision NOT NULL,
  total_ntl_pos double precision NOT NULL,
  margin_used double precision NOT NULL,
  withdrawable double precision NOT NULL,
  szi double precision NOT NULL,
  entry_px double precision,
  unrealized_pnl double precision,
  liquidation_px double precision,
  funding_since_open double precision,
  raw jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS ${s}.account_history (
  hedger text NOT NULL,
  time_ms bigint NOT NULL,
  account_value double precision NOT NULL,
  szi double precision NOT NULL,
  PRIMARY KEY (hedger, time_ms)
);

CREATE TABLE IF NOT EXISTS ${s}.funding (
  hedger text NOT NULL,
  time_ms bigint NOT NULL,
  coin text NOT NULL,
  usdc double precision NOT NULL,
  szi double precision NOT NULL,
  rate double precision NOT NULL,
  hash text,
  PRIMARY KEY (hedger, time_ms, coin)
);

CREATE TABLE IF NOT EXISTS ${s}.price (
  pool text NOT NULL,
  time_ms bigint NOT NULL,
  sqrt_p numeric NOT NULL,
  tick integer NOT NULL,
  oracle_px double precision,
  mark_px double precision,
  funding_rate double precision,
  PRIMARY KEY (pool, time_ms)
);

-- Receipts for loop transactions on every leg: origin block time when the indexer has no origin log, and gas.
CREATE TABLE IF NOT EXISTS ${s}.tx_receipt (
  chain_id integer NOT NULL,
  tx_hash text NOT NULL,
  block numeric,
  ts integer,
  gas_used bigint,
  fee_wei numeric,
  status text NOT NULL,
  checked_ms bigint NOT NULL,
  PRIMARY KEY (chain_id, tx_hash)
);

CREATE TABLE IF NOT EXISTS ${s}.block_seen (
  chain_id integer NOT NULL,
  block numeric NOT NULL,
  seen_ms bigint NOT NULL,
  source text NOT NULL,
  PRIMARY KEY (chain_id, block)
);

CREATE TABLE IF NOT EXISTS ${s}.chain_sample (
  key text NOT NULL,
  time_ms bigint NOT NULL,
  value numeric NOT NULL,
  PRIMARY KEY (key, time_ms)
);

CREATE TABLE IF NOT EXISTS ${s}.alert (
  id bigserial PRIMARY KEY,
  kind text NOT NULL,
  severity text NOT NULL,
  subject text NOT NULL,
  strategy_id text,
  message text NOT NULL,
  detail jsonb,
  opened_ms bigint NOT NULL,
  last_ms bigint NOT NULL,
  closed_ms bigint
);
CREATE UNIQUE INDEX IF NOT EXISTS alert_open_idx ON ${s}.alert (kind, subject) WHERE closed_ms IS NULL;
CREATE INDEX IF NOT EXISTS alert_opened_idx ON ${s}.alert (opened_ms DESC);

CREATE TABLE IF NOT EXISTS ${s}.worker (
  name text PRIMARY KEY,
  ok_ms bigint,
  error text,
  error_ms bigint,
  interval_ms integer NOT NULL
);
`;
}

export async function migrate(db: Db, apiSchema: string): Promise<void> {
  const client = await db.connect();
  try {
    // Serialize concurrent boots of several API processes.
    await client.query("SELECT pg_advisory_lock(hashtext('hyperhedge-api-migrate'))");
    await client.query(apiDdl(apiSchema));
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext('hyperhedge-api-migrate'))").catch(() => {});
    client.release();
  }
}

export async function ponderReady(db: Db, ponderSchema: string): Promise<boolean> {
  const { rows } = await db.query<{ n: string }>(
    "SELECT count(*)::text AS n FROM information_schema.tables WHERE table_schema = $1 AND table_name = 'loop'",
    [ponderSchema],
  );
  return rows[0]?.n === "1";
}
