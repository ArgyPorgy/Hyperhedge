import type { ApiLoop } from "@hyperhedge/shared";
import { Pill } from "@/components/ui/pill";
import { reasonLabel, STATUS_LABEL, STATUS_TONE } from "@/lib/copy";

export function LoopStatus({ loop }: { loop: Pick<ApiLoop, "status" | "rejectReason" | "noopReason" | "orderStatus"> }) {
  const reason = loop.status === "filled" || loop.status === "pending" ? null : reasonLabel(loop);
  return (
    <Pill tone={STATUS_TONE[loop.status]} pulse={loop.status === "pending"} title={reason ?? undefined}>
      {STATUS_LABEL[loop.status]}
      {reason ? <span className="max-w-28 truncate opacity-80">{reason}</span> : null}
    </Pill>
  );
}
