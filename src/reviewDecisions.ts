import { normalizeWorkItem, workItemFromFinding, workItemFromIssues } from "./workItems";
import {
  uid, type DismissalReason, type FindingSeverity, type PsDocument, type PsFinding, type PsFindingAnalysis,
  type PsIssue, type ReviewDecision, type ReviewOutcome,
} from "./types";
import type { WorkItemType } from "../shared/adoContract";

export const OUTCOME_LABELS: Record<ReviewOutcome, string> = {
  fix: "Fix", "accept-risk": "Accept risk", "not-an-issue": "Not an issue",
};
export const DISMISSAL_LABELS: Record<DismissalReason, string> = {
  "false-positive": "False positive", duplicate: "Duplicate", "out-of-scope": "Out of scope",
};

export type FindingRef = { kind: "issue" | "ai"; id: string };
export type DecisionInput =
  | { outcome: "fix"; workItemType: WorkItemType; severity: FindingSeverity }
  | { outcome: "accept-risk"; reason: string; owner: string }
  | { outcome: "not-an-issue"; dismissal: DismissalReason; reason?: string };
type ReviewRecord = Pick<PsFinding, "status" | "decision" | "accepted">;
export type ReviewState = { decided: boolean; outcome?: ReviewOutcome | "earlier"; note?: string };

// Status can be changed by older clients and the CLI, so an Active record is never
// presented as an accepted risk or a dismissal.
export function reviewState(record: ReviewRecord, workItemIds: ReadonlySet<string>): ReviewState {
  const { decision } = record;
  if (!decision) {
    return record.status === "Resolved" || record.accepted ? { decided: true, outcome: "earlier" } : { decided: false };
  }
  const label = OUTCOME_LABELS[decision.outcome];
  if (decision.reopened === "evidence") return { decided: false, note: `Evidence changed since you chose ${label}.` };
  if (decision.reopened === "reviewer" || (decision.outcome !== "fix" && record.status === "Active")) {
    return { decided: false, note: `Reopened. The earlier decision was ${label}.` };
  }
  if (decision.outcome === "fix" && decision.workItemId && !workItemIds.has(decision.workItemId)) {
    return { decided: false, note: "You chose Fix, but the linked work item was deleted." };
  }
  return { decided: true, outcome: decision.outcome };
}

export function decisionSummary(decision: ReviewDecision): string {
  return [
    OUTCOME_LABELS[decision.outcome] + (decision.dismissal ? `: ${DISMISSAL_LABELS[decision.dismissal]}` : ""),
    ...(decision.owner ? [`Owner: ${decision.owner}`] : []),
    ...(decision.reason ? [`Reason: ${decision.reason}`] : []),
    ...(decision.reopened ? [decision.reopened === "evidence" ? "Reopened: evidence changed" : "Reopened by reviewer"] : []),
  ].join("\n");
}

export const effectiveSeverity = (finding: PsFinding): FindingSeverity => finding.reviewSeverity ?? finding.severity;

// Layout, color and catalog labels are presentation, not evidence.
const PRESENTATION_FIELDS = new Set([
  "position", "size", "color", "waypoints", "sourceHandle", "targetHandle", "compactLabel", "problem",
  "metadataFields", "dfdRoleLegacy",
]);

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonical).sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);
  }
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key, item]) => item !== undefined && !PRESENTATION_FIELDS.has(key))
    .sort(([a], [b]) => a < b ? -1 : 1).map(([key, item]) => [key, canonical(item)]));
}

// cyrb53: detects change only; it is not a security boundary.
function digest(value: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

// The model facts an AI finding points at. AI wording varies between runs, so it is not evidence.
export function evidenceFingerprint(doc: PsDocument, finding: Pick<PsFinding, "references" | "analyzed">): string {
  const scenario = doc.scenarios.find(item => item.id === finding.analyzed?.scenarioId);
  const data = (ids: readonly string[]) => ids.map(id => ({ id, classification: doc.data.find(item => item.id === id)?.classification }));
  return digest(JSON.stringify(canonical(finding.references.map(({ kind, id }) => {
    const item = (kind === "node" ? doc.nodes : kind === "edge" ? doc.edges : doc.boundaries).find(item => item.id === id);
    const stored = scenario?.nodeData[id] ?? {};
    return {
      kind, id, item: item ?? null,
      ...(kind === "node" ? { stored, data: data(Object.keys(stored)) } : {}),
      ...(kind === "edge" ? {
        request: data(scenario?.edgeRequestData[id] ?? []), response: data(scenario?.edgeResponseData[id] ?? []),
      } : {}),
    };
  }))));
}

const referenceKey = (finding: Pick<PsFinding, "references">) =>
  finding.references.map(item => `${item.kind}:${item.id}`).sort().join("|");
const categoryKey = (finding: Pick<PsFinding, "category">) =>
  finding.category.toLowerCase().replace(/^stride\s*:\s*/, "").split(/[,;/|+]/).map(part => part.trim()).sort().join("|");
const titleKey = (finding: Pick<PsFinding, "title">) => finding.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// Same category on the same elements. A different title may be a different problem, so this
// only offers the earlier decision; it never applies it.
export function similarConcern(left: PsFinding, right: PsFinding): boolean {
  return left.references.length > 0 && left.analyzed?.scenarioId === right.analyzed?.scenarioId
    && referenceKey(left) === referenceKey(right) && categoryKey(left) === categoryKey(right);
}
const sameConcern = (left: PsFinding, right: PsFinding) => titleKey(left) === titleKey(right)
  && referenceKey(left) === referenceKey(right) && categoryKey(left) === categoryKey(right);

const isReviewed = (finding: PsFinding) =>
  !!finding.decision || finding.status === "Resolved" || !!finding.accepted || !!finding.reviewSeverity;

const carryReview = (from: PsFinding, to: PsFinding): PsFinding => ({
  ...to, id: from.id, status: from.status,
  ...(from.decision ? { decision: from.decision } : {}),
  ...(from.reviewSeverity ? { reviewSeverity: from.reviewSeverity } : {}),
  ...(from.accepted !== undefined ? { accepted: from.accepted } : {}),
  ...(from.workItemType ? { workItemType: from.workItemType } : {}),
  ...(from.weaknessType !== undefined ? { weaknessType: from.weaknessType } : {}),
});

export function reopenForEvidence<T extends ReviewRecord>(record: T): T {
  return {
    ...record, status: "Active",
    ...(record.decision ? { decision: { ...record.decision, reopened: record.decision.reopened ?? "evidence" } } : {}),
  };
}

// A rerun replaces only this scenario's undecided findings. Decided findings and every
// finding from another existing scenario stay.
export function mergeAssistantReview(
  doc: PsDocument, reported: readonly PsFinding[], analysis: PsFindingAnalysis, newId = () => uid("f"),
): PsFinding[] {
  const last = doc.findingAnalysis;
  const previous = (doc.findings ?? []).map(finding => finding.analyzed || !last ? finding : {
    ...finding, analyzed: { scenarioId: last.scenarioId, scenarioName: last.scenarioName, at: last.createdAt },
  });
  const isOther = (finding: PsFinding) => !!finding.analyzed && finding.analyzed.scenarioId !== analysis.scenarioId;
  const others = previous.filter(finding => isOther(finding)
    && (isReviewed(finding) || doc.scenarios.some(scenario => scenario.id === finding.analyzed!.scenarioId)));
  const candidates = previous.filter(finding => !isOther(finding));
  const matched = new Set<string>();
  const current = reported.map(item => {
    const finding: PsFinding = { ...item,
      analyzed: { scenarioId: analysis.scenarioId, scenarioName: analysis.scenarioName, at: analysis.createdAt } };
    const earlier = candidates.find(candidate => !matched.has(candidate.id) && sameConcern(candidate, finding));
    if (!earlier) return { finding, carried: false };
    matched.add(earlier.id);
    const carried = carryReview(earlier, finding);
    const evidence = earlier.decision?.evidence;
    return { carried: true, finding: evidence && evidence !== evidenceFingerprint(doc, carried)
      ? reopenForEvidence(carried) : carried };
  });
  const retained = [...candidates.filter(finding => !matched.has(finding.id) && isReviewed(finding)), ...others];
  // Providers reuse short response IDs; a new finding must not take over a saved one's identity.
  const taken = new Set([...retained, ...current.filter(entry => entry.carried).map(entry => entry.finding)].map(item => item.id));
  return [...current.map(({ finding, carried }) => {
    if (carried) return finding;
    let { id } = finding;
    while (taken.has(id)) id = newId();
    taken.add(id);
    return id === finding.id ? finding : { ...finding, id };
  }), ...retained];
}

function updateRecords(
  doc: PsDocument, refs: readonly FindingRef[],
  change: { issue: (issue: PsIssue) => PsIssue; ai: (finding: PsFinding) => PsFinding },
): PsDocument {
  const issues = new Set(refs.filter(ref => ref.kind === "issue").map(ref => ref.id));
  const findings = new Set(refs.filter(ref => ref.kind === "ai").map(ref => ref.id));
  if (!refs.length || doc.issues.filter(item => issues.has(item.id)).length !== issues.size
    || (doc.findings ?? []).filter(item => findings.has(item.id)).length !== findings.size) {
    throw new Error("This finding is no longer available.");
  }
  return {
    ...doc,
    ...(issues.size ? { issues: doc.issues.map(item => issues.has(item.id) ? change.issue(item) : item) } : {}),
    ...(findings.size ? { findings: doc.findings!.map(item => findings.has(item.id) ? change.ai(item) : item) } : {}),
  };
}

const outcomeStatus = (outcome: ReviewOutcome) => outcome === "fix" ? "Active" as const : "Resolved" as const;

// Pure: the caller supplies identity and time so one decision is one replayable transition.
export function decideFindings(
  doc: PsDocument, refs: readonly FindingRef[], input: DecisionInput, stamp: { now: number; workItemId: string },
): PsDocument {
  if (input.outcome === "accept-risk" && (!input.reason.trim() || !input.owner.trim())) {
    throw new Error("Accepting a risk needs a reason and an owner.");
  }
  const decision: ReviewDecision = {
    outcome: input.outcome, decidedAt: stamp.now,
    ...(input.outcome === "fix" ? { workItemId: stamp.workItemId } : {}),
    ...(input.outcome === "accept-risk" ? { reason: input.reason.trim(), owner: input.owner.trim() } : {}),
    ...(input.outcome === "not-an-issue" ? {
      dismissal: input.dismissal, ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
    } : {}),
  };
  const status = outcomeStatus(input.outcome);
  const severity = input.outcome === "fix" ? input.severity : undefined;
  const next = updateRecords(doc, refs, {
    issue: issue => ({ ...issue, status, decision, ...(severity ? { severity } : {}) }),
    ai: ({ accepted, ...finding }) => ({
      ...finding, status, decision: { ...decision, evidence: evidenceFingerprint(doc, finding) },
      ...(severity && severity !== effectiveSeverity(finding) ? { reviewSeverity: severity } : {}),
    }),
  });
  if (input.outcome !== "fix") return next;
  const ids = new Set(refs.map(ref => `${ref.kind}:${ref.id}`));
  const issues = doc.issues.filter(issue => ids.has(`issue:${issue.id}`));
  const findings = (doc.findings ?? []).filter(finding => ids.has(`ai:${finding.id}`));
  if (findings.length > 1 || (findings.length && issues.length)) {
    throw new Error("Create a separate work item for each AI finding.");
  }
  const [ai] = findings;
  const draft = ai
    ? workItemFromFinding({ ...ai, severity: input.severity, workItemType: input.workItemType },
        ai.analyzed ?? doc.findingAnalysis ?? null)
    : workItemFromIssues(doc, issues, input.severity, input.workItemType);
  // Choosing Fix is the acceptance. ADO submission still needs its own explicit confirmation.
  return { ...next, workItems: [...next.workItems,
    normalizeWorkItem({ ...draft, id: stamp.workItemId, decision: "accepted" })] };
}

export function keepDecision(doc: PsDocument, refs: readonly FindingRef[], now: number): PsDocument {
  const confirm = (decision: ReviewDecision | undefined): ReviewDecision => {
    if (!decision) throw new Error("There is no earlier decision to keep.");
    const { reopened, ...kept } = decision;
    return { ...kept, decidedAt: now };
  };
  return updateRecords(doc, refs, {
    issue: issue => {
      const decision = confirm(issue.decision);
      return { ...issue, decision, status: outcomeStatus(decision.outcome) };
    },
    ai: finding => {
      const decision = { ...confirm(finding.decision), evidence: evidenceFingerprint(doc, finding) };
      return { ...finding, decision, status: outcomeStatus(decision.outcome) };
    },
  });
}

// The new wording replaces the earlier record but keeps its ID, decision and linked work.
export function adoptDecision(doc: PsDocument, id: string, earlierId: string, now: number): PsDocument {
  const finding = doc.findings?.find(item => item.id === id);
  const earlier = doc.findings?.find(item => item.id === earlierId);
  if (!finding || !earlier?.decision || id === earlierId || !similarConcern(finding, earlier)) {
    throw new Error("The earlier decision is no longer available.");
  }
  const merged = { ...doc, findings: doc.findings!.filter(item => item.id !== earlierId)
    .map(item => item.id === id ? carryReview(earlier, finding) : item) };
  return keepDecision(merged, [{ kind: "ai", id: earlierId }], now);
}

export function reopenFindings(doc: PsDocument, refs: readonly FindingRef[]): PsDocument {
  const reopen = <T extends ReviewRecord>(record: T): T => ({
    ...record, status: "Active",
    ...(record.decision ? { decision: { ...record.decision, reopened: "reviewer" } } : {}),
  });
  return updateRecords(doc, refs, { issue: reopen, ai: ({ accepted, ...finding }) => reopen(finding) });
}

export function rateFindings(doc: PsDocument, refs: readonly FindingRef[], severity: FindingSeverity | undefined): PsDocument {
  return updateRecords(doc, refs, {
    issue: ({ severity: previous, ...issue }) => ({ ...issue, ...(severity ? { severity } : {}) }),
    ai: ({ reviewSeverity, ...finding }) => ({
      ...finding, ...(severity && severity !== finding.severity ? { reviewSeverity: severity } : {}),
    }),
  });
}
