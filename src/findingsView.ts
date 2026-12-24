import type { AssistantAnalysisSnapshot, AssistantReference } from "./designAssistant";
import { ISSUE_NOT_EVALUATED_LABELS, type FindingSeverity, type PsDeviation, type PsDocument, type PsFinding, type PsIssue } from "./types";
import { MODEL_GAP_KINDS } from "./IssueManager";
import { effectiveSeverity, reviewState, similarConcern, type FindingRef, type ReviewState } from "./reviewDecisions";

export const STRIDE_CATEGORIES = [
  { id: "S", label: "Spoofing" },
  { id: "T", label: "Tampering" },
  { id: "R", label: "Repudiation" },
  { id: "I", label: "Information disclosure" },
  { id: "D", label: "Denial of service" },
  { id: "E", label: "Elevation of privilege" },
  { id: "U", label: "Unclassified" },
] as const;
export type StrideCategory = typeof STRIDE_CATEGORIES[number]["id"];
export const FINDING_SOURCES = [
  { id: "ai", label: "AI analysis" },
  { id: "rules", label: "Analyzer rules" },
  { id: "review", label: "Saved notes / issues" },
  { id: "service", label: "Service-model deviations" },
] as const;
export type FindingSource = typeof FINDING_SOURCES[number]["id"];
export type FindingIdentity =
  | { kind: "issue" | "deviation"; id: string }
  | { kind: "ai"; id: string; analysis: AssistantAnalysisSnapshot | null; documentSessionId: number };
export type StrideMapping = {
  category: Exclude<StrideCategory, "U">;
  basis: "AI suggestion" | "Rule mapping" | "Recorded category";
  reason: string;
};
export type Finding = {
  key: string;
  identity: FindingIdentity;
  source: FindingSource;
  sourceDescription: string;
  title: string;
  found: string;
  why: string;
  next: string;
  // Whether why/next hold recorded text rather than a placeholder; lists omit placeholders.
  recorded: { why: boolean; next: boolean };
  review: ReviewState;
  severity?: FindingSeverity;
  section: FindingSection;
  scenarioIds: string[];
  modelWide: boolean;
  target?: AssistantReference;
  targetLabel: string;
  mappings: StrideMapping[];
  ai?: PsFinding;
  issue?: PsIssue;
  deviation?: PsDeviation;
  workItemId?: string;
  // A decided AI finding with the same category and elements but different wording.
  similar?: PsFinding;
  // Decided earlier and absent from the newest analysis of its scenario.
  notReported?: boolean;
};
export type FindingSection = "concern" | "gap" | "deviation";
export type FindingsInput = {
  doc: PsDocument;
  documentSessionId: number;
  assistantFindings: readonly PsFinding[];
  assistantAnalysis: AssistantAnalysisSnapshot | null;
};
export type FindingsView = "untriaged" | "triaged";
export type FindingsFilter = {
  scope: string;
  source: "all" | FindingSource;
  view: FindingsView;
  query: string;
};
export type FindingCell = { category: StrideCategory; source: FindingSource };
export const DEFAULT_FINDINGS_FILTER: FindingsFilter = {
  scope: "all", source: "all", view: "untriaged", query: "",
};

const analysisKeys = new WeakMap<AssistantAnalysisSnapshot, number>();
let nextAnalysisKey = 0;
export function findingKey(identity: FindingIdentity): string {
  if (identity.kind !== "ai") return JSON.stringify([identity.kind, identity.id]);
  if (!identity.analysis) return JSON.stringify(["ai", identity.documentSessionId, null, identity.id]);
  // Snapshot object identity, not timestamps or reused provider IDs, defines a generation.
  if (!analysisKeys.has(identity.analysis)) analysisKeys.set(identity.analysis, ++nextAnalysisKey);
  return JSON.stringify(["ai", identity.documentSessionId, analysisKeys.get(identity.analysis), identity.id]);
}

export function findingExists(identity: FindingIdentity, input: FindingsInput): boolean {
  if (identity.kind === "issue") return input.doc.issues.some(issue => issue.id === identity.id);
  if (identity.kind === "deviation") return input.doc.deviations.some(deviation => deviation.id === identity.id);
  return identity.kind === "ai" && identity.analysis === input.assistantAnalysis
    && identity.documentSessionId === input.documentSessionId
    && input.assistantFindings.some(finding => finding.id === identity.id);
}

export function explicitStride(value: string): Exclude<StrideCategory, "U">[] {
  const parts = value.replace(/^STRIDE\s*:\s*/i, "").split(/[,;/|+\n]/)
    .map(part => part.trim().replace(/^[STRIDE]\s*[-:]\s*/i, "").toLowerCase());
  return STRIDE_CATEGORIES.flatMap(category =>
    category.id !== "U" && parts.includes(category.label.toLowerCase()) ? [category.id] : []);
}

function issueMappings(issue: PsIssue): StrideMapping[] {
  if (issue.kind === "Edge_auth_not_accepted") return [{
    category: "S", basis: "Rule mapping",
    reason: "Edge_auth_not_accepted reports an authentication method rejected or deprecated by the target policy. The Spoofing mapping is a review aid, not a demonstrated exploit.",
  }];
  const declarations = `${issue.title}\n${issue.description}`.split(/\r?\n/)
    .filter(line => /^\s*STRIDE\s*:/i.test(line));
  return [...new Set(declarations.flatMap(line => explicitStride(line.trim())))].map(category => ({
    category, basis: "Recorded category",
    reason: "Explicit STRIDE declaration in the saved record. No category was inferred from its problem text.",
  }));
}

function targetLabel(doc: PsDocument, reference?: AssistantReference): string {
  if (!reference) return "No affected element recorded";
  const item = (reference.kind === "node" ? doc.nodes : reference.kind === "edge" ? doc.edges : doc.boundaries)
    .find(item => item.id === reference.id);
  if (!item) return `${reference.label || reference.id} (no longer available)`;
  if (reference.kind !== "edge") return item.title || `Untitled ${reference.kind}`;
  const edge = doc.edges.find(edge => edge.id === reference.id)!;
  const nodeName = (id: string) => doc.nodes.find(node => node.id === id)?.title || id;
  return `${edge.title || "Untitled flow"} (${nodeName(edge.source)} \u2192 ${nodeName(edge.target)})`;
}

function targetScenarios(doc: PsDocument, target: AssistantReference): string[] {
  return doc.scenarios.filter(scenario =>
    (target.kind === "node" ? scenario.nodeIds : target.kind === "edge" ? scenario.edgeIds : scenario.boundaryIds)
      .includes(target.id)).map(scenario => scenario.id);
}

function issueScenarios(doc: PsDocument, issue: PsIssue): string[] {
  return issue.scenarioIds.length ? [...issue.scenarioIds]
    : targetScenarios(doc, { kind: issue.targetKind, id: issue.targetId, label: issue.targetId });
}

export function collectFindings(input: FindingsInput): Finding[] {
  const { doc, assistantAnalysis: analysis } = input;
  const records: Finding[] = [];
  const workItemIds = new Set(doc.workItems.map(item => item.id));
  if (!analysis || analysis.documentSessionId === input.documentSessionId) {
    const decided = input.assistantFindings.filter(finding => finding.decision && reviewState(finding, workItemIds).decided);
    for (const ai of input.assistantFindings) {
      const review = reviewState(ai, workItemIds);
      const scenarioId = ai.analyzed?.scenarioId ?? analysis?.scenarioId;
      const similar = review.decided || ai.decision ? undefined : decided.find(earlier => similarConcern(earlier, ai));
      const identity: FindingIdentity = { kind: "ai", id: ai.id, analysis, documentSessionId: input.documentSessionId };
      const target = ai.focusReference;
      records.push({
        key: findingKey(identity), identity, source: "ai",
        sourceDescription: "Saved AI finding; suggestions have not been independently verified.",
        title: ai.title || "Untitled finding",
        found: ai.rationale.trim() || "No description was returned.",
        why: ai.rationale.trim() || "No rationale was returned.",
        next: ai.recommendation.trim() || "No recommendation was returned.",
        recorded: { why: !!ai.rationale.trim(), next: !!ai.recommendation.trim() },
        review, severity: effectiveSeverity(ai), section: "concern", workItemId: ai.decision?.workItemId,
        ...(similar ? { similar } : {}),
        ...(ai.analyzed && analysis?.scenarioId === ai.analyzed.scenarioId && ai.analyzed.at < analysis.createdAt
          ? { notReported: true } : {}),
        scenarioIds: scenarioId ? [scenarioId] : [],
        modelWide: false, target,
        targetLabel: !target && ai.references.length ? "No available diagram reference" : targetLabel(doc, target),
        mappings: explicitStride(ai.category).map(category => ({
          category, basis: "AI suggestion",
          reason: `The retained AI category explicitly names ${STRIDE_CATEGORIES.find(item => item.id === category)!.label}.`,
        })),
        ai,
      });
    }
  }
  for (const issue of doc.issues) {
    const identity: FindingIdentity = { kind: "issue", id: issue.id };
    const target = { kind: issue.targetKind, id: issue.targetId, label: issue.targetId };
    records.push({
      key: findingKey(identity), identity,
      source: issue.kind ? "rules" : "review",
      sourceDescription: issue.kind ? `Recorded analyzer rule: ${issue.kind}.`
        : issue.origin === "authored-threat" ? "Authored threat note." : "Saved finding; original source not recorded.",
      title: issue.title || "Untitled finding",
      found: issue.description.trim() || "No description is recorded.",
      why: issue.justification?.trim() || (issue.kind ? issue.description.trim() : "") || "No separate rationale is recorded.",
      next: issue.kind === "Edge_auth_not_accepted"
        ? "Update the edge's auth selection or adjust the target node's type policy."
        : "No separate recommendation is recorded. Review the saved description and discussion.",
      recorded: { why: !!(issue.justification?.trim() || (issue.kind && issue.description.trim())),
        next: issue.kind === "Edge_auth_not_accepted" },
      review: reviewState(issue, workItemIds), severity: issue.severity, workItemId: issue.decision?.workItemId,
      section: issue.kind && MODEL_GAP_KINDS.has(issue.kind) ? "gap" : "concern",
      scenarioIds: issueScenarios(doc, issue),
      modelWide: false, target, targetLabel: targetLabel(doc, target), mappings: issueMappings(issue), issue,
    });
  }
  for (const deviation of doc.deviations) {
    const identity: FindingIdentity = { kind: "deviation", id: deviation.id };
    const target = deviation.targetKind && deviation.targetId
      ? { kind: deviation.targetKind, id: deviation.targetId, label: deviation.targetId } : undefined;
    records.push({
      key: findingKey(identity), identity, source: "service",
      sourceDescription: "Saved service-model comparison record, not a live scan or telemetry feed.",
      title: deviation.title || "Untitled deviation", found: deviation.description.trim() || "No description is recorded.",
      why: deviation.explanation.trim() || "No explanation is recorded.",
      next: "No separate recommendation is recorded. Review the explanation and cited evidence.",
      recorded: { why: !!deviation.explanation.trim(), next: false },
      review: deviation.status === "Active" ? { decided: false } : { decided: true, outcome: "earlier" }, section: "deviation",
      scenarioIds: [...deviation.scenarioIds], modelWide: deviation.scenarioIds.length === 0,
      target, targetLabel: targetLabel(doc, target), mappings: [], deviation,
    });
  }
  return records;
}

export function findingHasCategory(finding: Finding, category: StrideCategory): boolean {
  return category === "U" ? finding.mappings.length === 0 : finding.mappings.some(mapping => mapping.category === category);
}

export function filterFindings(records: readonly Finding[], filter: FindingsFilter, activeScenarioId: string | null): Finding[] {
  const query = filter.query.trim().toLowerCase();
  return records.filter(finding => {
    if (filter.scope === "current" || filter.scope.startsWith("scenario:")) {
      const id = filter.scope === "current" ? activeScenarioId : filter.scope.slice("scenario:".length);
      if (id === null || (!finding.modelWide && !finding.scenarioIds.includes(id))) return false;
    } else if (filter.scope === "unscoped" && finding.scenarioIds.length !== 0) return false;
    if (filter.source !== "all" && finding.source !== filter.source) return false;
    if (finding.review.decided !== (filter.view === "triaged")) return false;
    const { issue } = finding;
    const decision = finding.ai?.decision ?? issue?.decision;
    return !query || [finding.title, finding.found, finding.why, finding.next, finding.targetLabel, finding.identity.id,
      issue?.notEvaluatedReason ? ISSUE_NOT_EVALUATED_LABELS[issue.notEvaluatedReason] : "",
      decision?.reason ?? "", decision?.owner ?? "", ...(issue?.replies.map(reply => reply.text) ?? [])]
      .some(value => value.toLowerCase().includes(query));
  });
}

export function findingsInCell(records: readonly Finding[], cell: FindingCell | null): Finding[] {
  return cell ? records.filter(finding => finding.source === cell.source && findingHasCategory(finding, cell.category)) : [...records];
}

// Deviations are explanation-only, so they are listed but never counted as needing triage.
export const isDecidable = (finding: Finding): boolean => !!(finding.ai || finding.issue);
export const findingRef = (finding: Finding): FindingRef => {
  if (finding.ai) return { kind: "ai", id: finding.ai.id };
  if (finding.issue) return { kind: "issue", id: finding.issue.id };
  throw new Error("Deviations support explanations, not review decisions.");
};

export type FindingEntry = { key: string; members: Finding[]; severity?: FindingSeverity };
export type FindingEntrySection = { id: string; label: string; entries: FindingEntry[] };
const SEVERITY_RANK: Record<FindingSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

// Only an exact analyzer rule groups records; similar wording never does.
export function groupFindings(records: readonly Finding[]): FindingEntry[] {
  const entries = new Map<string, FindingEntry>();
  for (const finding of records) {
    const key = finding.issue?.kind
      ? JSON.stringify(["rule", finding.issue.kind, finding.review.outcome ?? null, finding.workItemId ?? null]) : finding.key;
    const entry = entries.get(key);
    if (entry) entry.members.push(finding);
    else entries.set(key, { key, members: [finding] });
  }
  return [...entries.values()].map(entry => {
    // Show a group at its highest rating so grouping cannot hide a severe member.
    const severity = entry.members.flatMap(member => member.severity ? [member.severity] : [])
      .sort((a, b) => SEVERITY_RANK[a] - SEVERITY_RANK[b])[0];
    return severity ? { ...entry, severity } : entry;
  });
}

export function findingSections(records: readonly Finding[], view: FindingsView): FindingEntrySection[] {
  const bySeverity = (left: FindingEntry, right: FindingEntry) =>
    (left.severity ? SEVERITY_RANK[left.severity] : 4) - (right.severity ? SEVERITY_RANK[right.severity] : 4);
  const entries = groupFindings(records).sort(bySeverity);
  const section = (id: string, label: string, include: (finding: Finding, entry: FindingEntry) => boolean) =>
    ({ id, label, entries: entries.filter(entry => include(entry.members[0], entry)) });
  const sections = view === "untriaged" ? [
    section("rated", "Security concerns", (finding, entry) => finding.section === "concern" && !!entry.severity),
    section("unrated", "Security concerns not rated yet", (finding, entry) => finding.section === "concern" && !entry.severity),
    section("gap", "Gaps in the diagram", finding => finding.section === "gap"),
    section("deviation", "Service-model deviations (explain only)", finding => finding.section === "deviation"),
  ] : [
    section("fix", "Fix", finding => finding.review.outcome === "fix"),
    section("accept-risk", "Accepted risk", finding => finding.review.outcome === "accept-risk"),
    section("not-an-issue", "Not an issue", finding => finding.review.outcome === "not-an-issue"),
    section("earlier", "Resolved before triage was recorded", finding => finding.review.outcome === "earlier"),
  ];
  return sections.filter(item => item.entries.length);
}

export function findingScenarioLabel(finding: Finding, doc: PsDocument): string {
  if (finding.modelWide) return "All scenarios (model-wide)";
  if (!finding.scenarioIds.length) return "No scenario assigned";
  return finding.scenarioIds.map(id => doc.scenarios.find(scenario => scenario.id === id)?.name
    || `${finding.ai?.analyzed?.scenarioName
      ?? (finding.identity.kind === "ai" && finding.identity.analysis ? finding.identity.analysis.scenarioName : id)} (removed)`).join(", ");
}
