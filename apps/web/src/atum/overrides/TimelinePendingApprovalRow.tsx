import { memo, use } from "react";

import { ComposerPendingApprovalActions } from "../../components/chat/ComposerPendingApprovalActions";
import { TimelinePendingApprovalRow as UpstreamTimelinePendingApprovalRow } from "../../components/chat/TimelinePendingApprovalRow";
import { TimelineRowCtx } from "../../components/chat/timelineRowContext";
import type { PendingApproval } from "../../session-logic";
import { useActiveAtumSurfaceMode } from "../surfaceMode";
import { WorkApprovalRow } from "../WorkPresentation";

export const TimelinePendingApprovalRow = memo(function TimelinePendingApprovalRow({
  approval,
}: {
  approval: PendingApproval;
}) {
  const { respondingRequestIds, canOperateThread, onRespondToApproval, activeThreadEnvironmentId } =
    use(TimelineRowCtx);
  const workMode = useActiveAtumSurfaceMode() === "work";
  if (workMode) {
    return (
      <WorkApprovalRow
        approval={approval}
        actions={
          onRespondToApproval ? (
            <ComposerPendingApprovalActions
              environmentId={activeThreadEnvironmentId}
              requestId={approval.requestId}
              disabled={!canOperateThread}
              isResponding={respondingRequestIds.includes(approval.requestId)}
              canRespond={approval.responseCapability === "live"}
              options={approval.options}
              onRespondToApproval={onRespondToApproval}
            />
          ) : null
        }
      />
    );
  }
  return <UpstreamTimelinePendingApprovalRow approval={approval} />;
});
