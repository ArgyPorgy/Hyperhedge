-- Ponder tables as created by `ponder start` for indexer/ponder.schema.ts (pg_dump --schema-only).
-- __PONDER__ is replaced with a per-run schema name. Regenerate when ponder.schema.ts changes.

CREATE TABLE __PONDER__._ponder_checkpoint (
    chain_name text NOT NULL,
    chain_id bigint NOT NULL,
    safe_checkpoint character varying(75) NOT NULL,
    latest_checkpoint character varying(75) NOT NULL,
    finalized_checkpoint character varying(75) NOT NULL
);

CREATE TABLE __PONDER__.activity (
    id text NOT NULL,
    chain_id integer NOT NULL,
    owner text,
    strategy_id text,
    action text NOT NULL,
    tx_hash text NOT NULL,
    ts integer NOT NULL,
    detail json
);

CREATE TABLE __PONDER__.callback_post (
    reactive_tx text NOT NULL,
    callback_ix integer NOT NULL,
    dest_chain_id integer NOT NULL,
    dest_tx text NOT NULL,
    error text,
    posted_block numeric(78,0) NOT NULL,
    posted_ts integer NOT NULL
);

CREATE TABLE __PONDER__.hedger (
    address text NOT NULL,
    strategy_id text NOT NULL,
    owner text NOT NULL,
    index numeric(78,0) NOT NULL,
    max_lev_x_100 integer NOT NULL,
    max_slip_bps integer NOT NULL,
    divergence_bps integer NOT NULL,
    max_orders_per_hour integer NOT NULL,
    inflight_ttl integer NOT NULL,
    initial_deposit numeric(78,0) NOT NULL,
    created_at integer NOT NULL,
    created_tx text NOT NULL
);

CREATE TABLE __PONDER__.incident (
    id text NOT NULL,
    kind text NOT NULL,
    chain_id integer NOT NULL,
    subject text,
    strategy_id text,
    tx_hash text NOT NULL,
    ts integer NOT NULL,
    detail json
);

CREATE TABLE __PONDER__.loop (
    id text NOT NULL,
    strategy_id text NOT NULL,
    seq numeric(78,0) NOT NULL,
    kind integer,
    target numeric(78,0),
    sqrt_p numeric(78,0),
    origin_chain_id integer,
    origin_tx text,
    origin_log_index integer,
    reactive_tx text,
    reactive_block numeric(78,0),
    reactive_ts integer,
    reactive_callback_ix integer,
    callback_chain_id integer,
    callback_tx text,
    callback_block numeric(78,0),
    callback_ts integer,
    callback_error text,
    cloid numeric(78,0),
    is_buy boolean,
    order_sz numeric(78,0),
    order_px numeric(78,0),
    expected_szi numeric(78,0),
    oracle_target numeric(78,0),
    clamped boolean,
    reject_reason integer,
    noop_reason integer,
    updated_at integer NOT NULL
);

CREATE TABLE __PONDER__.origin_log (
    chain_id integer NOT NULL,
    tx_hash text NOT NULL,
    log_index integer NOT NULL,
    block numeric(78,0) NOT NULL,
    ts integer NOT NULL,
    kind text NOT NULL,
    pool text,
    sqrt_p numeric(78,0),
    tick integer
);

CREATE TABLE __PONDER__.pool_bounds (
    pool_key text NOT NULL,
    max_lower numeric(78,0) NOT NULL,
    min_upper numeric(78,0) NOT NULL,
    active integer NOT NULL,
    updated_at integer NOT NULL
);

CREATE TABLE __PONDER__.reactive_state (
    id text NOT NULL,
    callbacks_paused boolean DEFAULT false NOT NULL,
    blacklisted boolean DEFAULT false NOT NULL,
    updated_at integer NOT NULL
);

CREATE TABLE __PONDER__.reactive_tx (
    hash text NOT NULL,
    callbacks integer NOT NULL
);

CREATE TABLE __PONDER__.skip (
    id text NOT NULL,
    strategy_id text NOT NULL,
    reason integer NOT NULL,
    tx_hash text NOT NULL,
    ts integer NOT NULL
);

CREATE TABLE __PONDER__.snapshot (
    id text NOT NULL,
    strategy_id text NOT NULL,
    tx_hash text NOT NULL,
    block numeric(78,0) NOT NULL,
    ts integer NOT NULL,
    szi numeric(78,0) NOT NULL,
    account_value numeric(78,0) NOT NULL,
    ntl_pos numeric(78,0) NOT NULL,
    oracle_px6 numeric(78,0) NOT NULL
);

CREATE TABLE __PONDER__.strategy (
    id text NOT NULL,
    owner text NOT NULL,
    origin_chain_id integer NOT NULL,
    vault text NOT NULL,
    pool text NOT NULL,
    token_id numeric(78,0) NOT NULL,
    liquidity numeric(78,0) NOT NULL,
    tick_lower integer NOT NULL,
    tick_upper integer NOT NULL,
    hedger text NOT NULL,
    hedge_bps integer NOT NULL,
    band_sz numeric(78,0) NOT NULL,
    cooldown integer NOT NULL,
    max_slip_bps integer NOT NULL,
    max_lev_x_100 integer NOT NULL,
    close_on_pause boolean NOT NULL,
    status text NOT NULL,
    guardian_locked boolean DEFAULT false NOT NULL,
    last_sqrt_p numeric(78,0),
    fees0 numeric(78,0) DEFAULT 0 NOT NULL,
    fees1 numeric(78,0) DEFAULT 0 NOT NULL,
    protocol_fees0 numeric(78,0) DEFAULT 0 NOT NULL,
    protocol_fees1 numeric(78,0) DEFAULT 0 NOT NULL,
    created_at integer NOT NULL,
    created_tx text NOT NULL,
    updated_at integer NOT NULL,
    reactive_status integer,
    hedged_sz numeric(78,0),
    lower_trigger numeric(78,0),
    upper_trigger numeric(78,0),
    reactive_synced_at integer,
    reactive_mode integer,
    owner_mode integer,
    szi numeric(78,0),
    account_value numeric(78,0),
    ntl_pos numeric(78,0),
    oracle_px6 numeric(78,0),
    snapshot_at integer,
    margin_low_at integer,
    net_deposited numeric(78,0)
);

CREATE TABLE __PONDER__.subscription (
    id text NOT NULL,
    chain_id numeric(78,0) NOT NULL,
    contract text NOT NULL,
    topic0 numeric(78,0) NOT NULL,
    topic1 numeric(78,0) NOT NULL,
    active boolean NOT NULL,
    updated_at integer NOT NULL
);

ALTER TABLE ONLY __PONDER__._ponder_checkpoint
    ADD CONSTRAINT _ponder_checkpoint_pkey PRIMARY KEY (chain_name);

ALTER TABLE ONLY __PONDER__.activity
    ADD CONSTRAINT activity_pkey PRIMARY KEY (id);

ALTER TABLE ONLY __PONDER__.callback_post
    ADD CONSTRAINT callback_post_reactive_tx_callback_ix_pk PRIMARY KEY (reactive_tx, callback_ix);

ALTER TABLE ONLY __PONDER__.hedger
    ADD CONSTRAINT hedger_pkey PRIMARY KEY (address);

ALTER TABLE ONLY __PONDER__.incident
    ADD CONSTRAINT incident_pkey PRIMARY KEY (id);

ALTER TABLE ONLY __PONDER__.loop
    ADD CONSTRAINT loop_pkey PRIMARY KEY (id);

ALTER TABLE ONLY __PONDER__.origin_log
    ADD CONSTRAINT origin_log_chain_id_tx_hash_log_index_pk PRIMARY KEY (chain_id, tx_hash, log_index);

ALTER TABLE ONLY __PONDER__.pool_bounds
    ADD CONSTRAINT pool_bounds_pkey PRIMARY KEY (pool_key);

ALTER TABLE ONLY __PONDER__.reactive_state
    ADD CONSTRAINT reactive_state_pkey PRIMARY KEY (id);

ALTER TABLE ONLY __PONDER__.reactive_tx
    ADD CONSTRAINT reactive_tx_pkey PRIMARY KEY (hash);

ALTER TABLE ONLY __PONDER__.skip
    ADD CONSTRAINT skip_pkey PRIMARY KEY (id);

ALTER TABLE ONLY __PONDER__.snapshot
    ADD CONSTRAINT snapshot_pkey PRIMARY KEY (id);

ALTER TABLE ONLY __PONDER__.strategy
    ADD CONSTRAINT strategy_pkey PRIMARY KEY (id);

ALTER TABLE ONLY __PONDER__.subscription
    ADD CONSTRAINT subscription_pkey PRIMARY KEY (id);

CREATE INDEX activity_owner_index ON __PONDER__.activity USING btree (owner);

CREATE INDEX activity_strategy_id_index ON __PONDER__.activity USING btree (strategy_id);

CREATE INDEX incident_kind_index ON __PONDER__.incident USING btree (kind);

CREATE INDEX incident_ts_index ON __PONDER__.incident USING btree (ts);

CREATE INDEX loop_callback_tx_index ON __PONDER__.loop USING btree (callback_tx);

CREATE INDEX loop_cloid_index ON __PONDER__.loop USING btree (cloid);

CREATE INDEX loop_reactive_tx_index ON __PONDER__.loop USING btree (reactive_tx);

CREATE INDEX loop_strategy_id_index ON __PONDER__.loop USING btree (strategy_id);

CREATE INDEX origin_log_ts_index ON __PONDER__.origin_log USING btree (ts);

CREATE INDEX skip_strategy_id_index ON __PONDER__.skip USING btree (strategy_id);

CREATE INDEX snapshot_strategy_id_index ON __PONDER__.snapshot USING btree (strategy_id);

CREATE INDEX snapshot_tx_hash_index ON __PONDER__.snapshot USING btree (tx_hash);

CREATE INDEX strategy_owner_index ON __PONDER__.strategy USING btree (owner);

CREATE INDEX strategy_pool_index ON __PONDER__.strategy USING btree (pool);
