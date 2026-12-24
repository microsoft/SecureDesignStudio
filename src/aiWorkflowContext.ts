import type { ChangeItem } from "./diff";
import type { PsDocument, PsFinding } from "./types";
import { MAX_CHANGE_REVIEW_ITEMS } from "../shared/workflowContract";
import { effectiveSeverity } from "./reviewDecisions";

export interface ChangeReviewContext {
  previousFile: string | null;
  scenarioId: string;
  totalChanges: number;
  truncated: boolean;
  changes: Array<{ category: string; description: string; targetKind?: string; targetId?: string; scenario?: string }>;
}

// Changes scoped to another scenario are excluded; model-wide changes stay.
export function buildChangeReviewContext(
  changes: readonly ChangeItem[], scenarioId: string, previousFile: string | null,
): ChangeReviewContext | null {
  const relevant = changes.filter(change => {
    const scope = change.target?.scenarioId ?? change.scenarioId;
    return scope === undefined || scope === scenarioId;
  });
  if (relevant.length === 0) return null;
  return {
    previousFile,
    scenarioId,
    totalChanges: relevant.length,
    truncated: relevant.length > MAX_CHANGE_REVIEW_ITEMS,
    changes: relevant.slice(0, MAX_CHANGE_REVIEW_ITEMS).map(change => ({
      category: change.category,
      description: change.description,
      ...(change.target ? { targetKind: change.target.kind, targetId: change.target.id } : {}),
      ...(change.scenarioName ? { scenario: change.scenarioName } : {}),
    })),
  };
}

// Compact open security state for the developer hand-off; titles only, no replies.
export function buildHandoffSecurityState(
  doc: Pick<PsDocument, "issues" | "workItems" | "findingAnalysis">, scenarioId: string, findings: readonly PsFinding[],
) {
  return {
    issues: (doc.issues ?? [])
      .filter(issue => issue.status === "Active" && (issue.scenarioIds.length === 0 || issue.scenarioIds.includes(scenarioId)))
      .slice(0, 100)
      .map(issue => ({ title: issue.title, description: issue.description.slice(0, 1_000),
        targetKind: issue.targetKind, targetId: issue.targetId, ...(issue.kind ? { rule: issue.kind } : {}),
        ...(issue.severity ? { severity: issue.severity } : {}) })),
    findings: findings.filter(finding =>
      (finding.analyzed?.scenarioId ?? doc.findingAnalysis?.scenarioId) === scenarioId && finding.status === "Active")
      .map(finding => ({ title: finding.title, severity: effectiveSeverity(finding), category: finding.category,
        recommendation: finding.recommendation.slice(0, 1_000),
        references: finding.references.map(({ kind, id }) => ({ kind, id })) })),
    workItems: (doc.workItems ?? []).filter(item => item.decision === "accepted").slice(0, 50)
      .map(item => ({ title: item.title ?? "", description: item.description.slice(0, 1_000),
        ...(item.severity ? { severity: item.severity } : {}) })),
  };
}
