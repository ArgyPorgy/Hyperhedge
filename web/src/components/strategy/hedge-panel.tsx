"use client";

import { type ApiStrategy, fmtEth, fmtUsd, shortHex } from "@hyperhedge/shared";
import { CopyText } from "@/components/ui/hash-chip";
import { Row } from "@/components/ui/stat";
import { MODE_TEXT } from "@/lib/copy";

export function HedgePanel({ strategy: s }: { strategy: ApiStrategy }) {
  const margin = s.account?.accountValue ?? (s.snapshot.accountValue ? Number(s.snapshot.accountValue) / 1e6 : null);
  const liq = s.account?.liquidationPx ?? null;
  const funding = s.account?.fundingSinceOpen ?? s.funding24h;
  const lev =
    margin && s.delta.hedgeEth != null && s.delta.priceUsd
      ? (s.delta.hedgeEth * s.delta.priceUsd) / margin
      : null;

  return (
    <div className="px-5 py-2">
      <Row label="Short" value={`${fmtEth(s.delta.hedgeEth)} ETH`} />
      <Row label="Target" value={`${fmtEth(s.delta.targetEth)} ETH`} />
      <Row label="Drift" value={`${fmtEth(s.delta.driftEth, { sign: true })} ETH`} />
      <Row label="Ratio" value={`${(s.params.hedgeBps / 100).toFixed(0)}%`} />
      <Row label="Band" value={`${fmtEth(s.delta.bandEth)} ETH`} />
      <Row label="Margin" value={fmtUsd(margin)} />
      <Row label="Leverage" value={lev == null ? "—" : `${lev.toFixed(2)}×`} />
      <Row label="Liq px" value={fmtUsd(liq)} />
      <Row label="Funding" value={fmtUsd(funding, { sign: true })} />
      <Row
        label="Mode"
        value={s.mode.effective == null ? "—" : (MODE_TEXT[s.mode.effective] ?? String(s.mode.effective))}
      />
      <Row
        label="Hedger"
        value={<CopyText value={s.hedger} display={shortHex(s.hedger, 8, 6)} className="text-sm" />}
      />
      <Row
        label="Triggers"
        value={
          s.delta.triggerLowUsd == null && s.delta.triggerHighUsd == null
            ? "—"
            : `${fmtUsd(s.delta.triggerLowUsd)} – ${fmtUsd(s.delta.triggerHighUsd)}`
        }
      />
    </div>
  );
}
