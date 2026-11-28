import { KIND_LABEL, type LoopStatus, NOOP_LABEL, REJECT_LABEL, SKIP_LABEL } from "@hyperhedge/shared";

export const STATUS_LABEL: Record<LoopStatus, string> = {
  pending: "Pending",
  filled: "Filled",
  partial: "Partial",
  rejected: "Rejected",
  skipped: "Skipped",
  failed: "Failed",
  missed: "Missed",
};

export type Tone = "positive" | "negative" | "warning" | "neutral" | "accent";

export const STATUS_TONE: Record<LoopStatus, Tone> = {
  pending: "accent",
  filled: "positive",
  partial: "warning",
  rejected: "negative",
  skipped: "neutral",
  failed: "negative",
  missed: "warning",
};

export function kindLabel(kind: number | null): string {
  return kind == null ? "—" : (KIND_LABEL[kind] ?? `Kind ${kind}`);
}

export function reasonLabel(l: { rejectReason: number | null; noopReason: number | null; orderStatus: string | null }) {
  if (l.rejectReason != null) return REJECT_LABEL[l.rejectReason] ?? `Reason ${l.rejectReason}`;
  if (l.noopReason != null) return NOOP_LABEL[l.noopReason] ?? `Reason ${l.noopReason}`;
  if (l.orderStatus && l.orderStatus !== "filled") return l.orderStatus === "unknownOid" ? "Not on HyperCore" : l.orderStatus;
  return null;
}

export const skipLabel = (reason: number) => SKIP_LABEL[reason] ?? `Reason ${reason}`;

export const STRATEGY_TONE: Record<string, Tone> = {
  active: "positive",
  paused: "warning",
  closed: "neutral",
  withdrawn: "neutral",
};

export const MODE_TEXT = ["Active", "Reduce-only", "Closed"];

/** What failed and the next action, per alert kind. */
export const ALERT_COPY: Record<string, { title: string; action: string }> = {
  callback_failure: { title: "Callback failed on HyperEVM.", action: "Retry at next heartbeat." },
  reactive_reverted: { title: "Reactive contract reverted.", action: "The next event retries; check REACT balance." },
  reactive_debt: { title: "Reactive contract in debt; callbacks stopped.", action: "Deposit REACT with depositTo." },
  react_runway: { title: "REACT runway below 7 days.", action: "Top up the reactive contract." },
  hedger_debt: { title: "Hedger owes the callback proxy; callbacks blocked.", action: "Send HYPE to the Hedger and call coverDebt." },
  hedger_runway: { title: "HYPE runway below 3 days.", action: "Send HYPE to the Hedger." },
  unauthorized_callbacks: {
    title: "Another contract is sending callbacks to this Hedger.",
    action: "They revert; each one is charged to the Hedger's HYPE.",
  },
  hedge_drift: { title: "Hedge off target for over 5 min.", action: "Next heartbeat reconciles; close from HyperEVM if it persists." },
  margin: { title: "Leverage above 80% of the cap.", action: "Deposit margin on HyperEVM." },
  funding: { title: "Short paid funding in the last 24 h.", action: "No action needed unless it persists." },
  heartbeat_gap: { title: "No Hedger snapshot for two heartbeat periods.", action: "Check REACT balance and subscriptions." },
  missing_fill: { title: "Order not filled on HyperCore.", action: "Next heartbeat resizes the hedge." },
  loop_latency: { title: "Loop p95 above 10 s over 1 h.", action: "Check RPC and Reactive status." },
};

export const ACTION_LABEL: Record<string, string> = {
  register: "Registered",
  update: "Updated params",
  pause: "Paused",
  resume: "Resumed",
  close: "Closed",
  withdraw: "Withdrew position",
  guardian_pause: "Guardian paused",
  guardian_release: "Guardian released",
  collect: "Collected fees",
  create_hedger: "Created Hedger",
  owner_order: "Owner order",
  owner_close: "Closed hedge",
  deposit_margin: "Deposited margin",
  sync_margin: "Moved margin to perp",
  withdraw_margin: "Withdrew margin",
  mirror_fill: "Mirror fill",
  sweep: "Swept to owner",
  withdraw_native: "Withdrew HYPE",
  callback_failure: "Callback reverted",
  reactive_reverted: "Reactive reverted",
  margin_low: "Margin low",
};
