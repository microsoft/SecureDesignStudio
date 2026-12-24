import { useMemo } from "react";
import { useStore } from "../store";
import { collectFindings } from "../findingsView";
import { useReviewNavigation } from "../reviewNavigation";
import { IssueRow, reviewStateLabel } from "./IssueRow";
import { AddThreatNote } from "./AddThreatNote";

// Every finding recorded against the selected node or flow, from any source.
export function TargetFindingsSection({
  targetKind,
  targetId,
}: {
  targetKind: "node" | "edge";
  targetId: string;
}) {
  const store = useStore();
  const { visitFinding } = useReviewNavigation();
  const { doc, documentSessionId, assistantFindings, assistantAnalysis } = store;
  const matching = useMemo(() => collectFindings(store)
    .filter(finding => finding.target?.kind === targetKind && finding.target.id === targetId)
    .sort((a, b) => Number(a.review.decided) - Number(b.review.decided)
      || (b.issue?.createdAt ?? 0) - (a.issue?.createdAt ?? 0)),
  [doc, documentSessionId, assistantFindings, assistantAnalysis, targetKind, targetId]);
  const waiting = matching.filter(finding => !finding.review.decided).length;

  return (
    <fieldset className="ps-edge-data ps-target-findings">
      <legend>Findings {matching.length > 0 ? `(${waiting} ${waiting === 1 ? "needs" : "need"} triage)` : ""}</legend>
      <AddThreatNote targetKind={targetKind} targetId={targetId} />
      {matching.length === 0 ? (
        <p className="ps-empty" style={{ padding: 0, fontSize: 12 }}>
          No findings on this {targetKind === "edge" ? "flow" : "node"}.
        </p>
      ) : (
        <div className="ps-target-findings-list">
          {matching.map(finding => <div key={finding.key}
            data-review-kind="unified-finding" data-review-id={finding.key} data-finding-id={finding.identity.id}>
            {finding.issue ? <IssueRow issue={finding.issue} review={finding.review}
              onReview={trigger => visitFinding(finding.identity, trigger)} />
              : <div className={`ps-allcomments-row ps-allissues-row ps-allcomments-${finding.review.decided ? "resolved" : "active"}`}>
                <div className="ps-allissues-rowhead">
                  <div className="ps-allcomments-row-head">
                    <span className={`ps-comment-status ps-comment-status-${finding.review.decided ? "resolved" : "active"}`}>
                      {finding.deviation ? finding.deviation.status : reviewStateLabel(finding.review)}
                    </span>
                    <span className="ps-allcomments-scenario">{finding.ai ? "AI analysis" : "Service-model deviation"}</span>
                  </div>
                  <p className="ps-allissues-title">{finding.title}</p>
                </div>
                <div className="ps-allissues-actions">
                  <button type="button" onClick={event => visitFinding(finding.identity, event.currentTarget)}>Review finding</button>
                </div>
              </div>}
          </div>)}
        </div>
      )}
    </fieldset>
  );
}
