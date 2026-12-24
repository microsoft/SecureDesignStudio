import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import { useUiShell } from "../uiShell";
import { reviewElementExists, useReviewNavigation, type ReviewSource } from "../reviewNavigation";
import {
  collectFindings, DEFAULT_FINDINGS_FILTER, filterFindings, findingKey, findingHasCategory, findingRef,
  findingScenarioLabel, findingSections, findingsInCell, FINDING_SOURCES, groupFindings, isDecidable, STRIDE_CATEGORIES,
  type Finding, type FindingCell, type FindingEntry, type FindingsFilter, type FindingsView,
} from "../findingsView";
import { decisionSummary, OUTCOME_LABELS, type DecisionInput } from "../reviewDecisions";
import { ISSUE_NOT_EVALUATED_LABELS, type FindingSeverity, type ReviewOutcome } from "../types";
import { formatGuidanceReferences } from "../aiDesignGuidance";
import { safeNavigationHref } from "../urlSafety";
import { AddThreatNote } from "./AddThreatNote";
import { DecisionForm, SeveritySelect, severityLabel } from "./FindingDecision";
import { IssueEditor, reviewStateLabel } from "./IssueRow";

const sourceLabel = (finding: Finding) =>
  FINDING_SOURCES.find(source => source.id === finding.source)?.label ?? "Source not recorded";
const categoryLabel = (id: string) => STRIDE_CATEGORIES.find(category => category.id === id)?.label ?? id;
const sourceFor = (finding: Finding): ReviewSource =>
  ({ kind: "unified-finding", id: finding.key, identity: finding.identity });
const decisionFor = (finding: Finding) => finding.ai?.decision ?? finding.issue?.decision;
const elementNoun = (members: readonly Finding[]) => {
  const kinds = new Set(members.map(member => member.target?.kind));
  return kinds.size > 1 ? "elements" : kinds.has("edge") ? "flows" : kinds.has("node") ? "nodes" : "elements";
};
const VIEW_LABELS: Record<FindingsView, string> = { untriaged: "Needs triage", triaged: "Triaged" };
const OUTCOMES: readonly ReviewOutcome[] = ["fix", "accept-risk", "not-an-issue"];

export function FindingsPanel() {
  const store = useStore();
  const { doc, assistantAnalysis, documentSessionId, collab } = store;
  const shell = useUiShell();
  const { visitFinding, visitElement, visitRecord, advanceFinding } = useReviewNavigation();
  const [filter, setFilter] = useState<FindingsFilter>({ ...DEFAULT_FINDINGS_FILTER });
  const [cell, setCell] = useState<FindingCell | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [hideZeros, setHideZeros] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState<{ key: string; outcome: ReviewOutcome } | null>(null);
  const formTrigger = useRef<HTMLButtonElement | null>(null);
  const [owner, setOwner] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  // Set when one element of a grouped rule is opened on its own; otherwise a decision covers the group.
  const [individual, setIndividual] = useState<string | null>(null);
  // Visited editors stay mounted so unsent text survives moving between findings.
  const [openedIssues, setOpenedIssues] = useState<readonly string[]>([]);
  const [selectedFindingKey, setSelectedFindingKey] = useState<string | null>(null);
  const errorElement = useRef<HTMLParagraphElement>(null);
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const readingPlaces = useRef(new Map<string, { content: number; chrome: number }>());
  const session = `${documentSessionId}:${collab.room ?? ""}`;
  const previousSession = useRef(session);
  const ratingId = useId();
  const cardDescriptionId = useId();
  const records = useMemo(() => collectFindings(store), [
    doc, documentSessionId, store.assistantFindings, assistantAnalysis,
  ]);
  const missingScope = filter.scope.startsWith("scenario:")
    && !doc.scenarios.some(scenario => `scenario:${scenario.id}` === filter.scope);
  const base = useMemo(() => missingScope ? [] : filterFindings(records, filter, store.activeScenarioId),
    [records, filter, store.activeScenarioId, missingScope]);
  const shown = useMemo(() => findingsInCell(base, cell), [base, cell]);
  const sections = useMemo(() => findingSections(shown, filter.view), [shown, filter.view]);
  // What Next steps through: one stop per decision, in the order shown.
  const queue = useMemo(() => sections.flatMap(section => section.entries)
    .filter(entry => isDecidable(entry.members[0])), [sections]);
  const viewCount = (view: FindingsView) => missingScope ? 0
    : groupFindings(filterFindings(records, { ...filter, view }, store.activeScenarioId).filter(isDecidable)).length;
  const counts: Record<FindingsView, number> = { untriaged: viewCount("untriaged"), triaged: viewCount("triaged") };
  const detail = shell.findingDetail && records.find(record => record.key === findingKey(shell.findingDetail!));
  const detailIndex = detail ? queue.findIndex(entry => entry.members.some(member => member.key === detail.key)) : -1;
  const detailEntry: FindingEntry | undefined = detailIndex >= 0 ? queue[detailIndex] : undefined;
  const wholeGroup = !!detail && !!detailEntry && detailEntry.members.length > 1 && individual !== detail.key;
  const detailMembers = detail ? wholeGroup ? detailEntry!.members : [detail] : [];
  const notEvaluated = doc.issues.filter(issue => issue.kind && issue.notEvaluatedReason).length;
  const readingKey = shell.findingDetail ? findingKey(shell.findingDetail) : "list";
  useEffect(() => {
    const target = records.find(finding => finding.key === selectedFindingKey)?.target;
    if (!target || !store.selection || store.selection.kind === "waypoint"
      || store.selection.kind !== target.kind || store.selection.id !== target.id) {
      setSelectedFindingKey(null);
    }
  }, [records, store.selection, selectedFindingKey]);
  useLayoutEffect(() => {
    if (!error) return;
    errorElement.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    errorElement.current?.focus({ preventScroll: true });
  }, [error]);
  useLayoutEffect(() => {
    const content = root.current;
    const inspector = content?.closest<HTMLElement>(".ps-inspector");
    if (!content || !inspector || shell.inspectorActiveTab !== "findings" || !shell.inspectorVisible) return;
    const saved = readingPlaces.current.get(readingKey);
    content.scrollTop = saved?.content ?? 0;
    inspector.scrollTop = saved?.chrome ?? 0;
    const remember = () => {
      if (content.clientHeight) readingPlaces.current.set(readingKey, { content: content.scrollTop, chrome: inspector.scrollTop });
    };
    content.addEventListener("scroll", remember);
    inspector.addEventListener("scroll", remember);
    return () => {
      content.removeEventListener("scroll", remember);
      inspector.removeEventListener("scroll", remember);
    };
  }, [readingKey, shell.inspectorActiveTab, shell.inspectorVisible, shell.inspectorPresentation]);

  useLayoutEffect(() => {
    if (previousSession.current === session) return;
    previousSession.current = session;
    setFilter({ ...DEFAULT_FINDINGS_FILTER });
    setCell(null);
    setCollapsed(false);
    setHideZeros(false);
    setError("");
    setNotice("");
    setForm(null);
    setExpanded(new Set());
    setIndividual(null);
    setOpenedIssues([]);
    setSelectedFindingKey(null);
    readingPlaces.current.clear();
  }, [session]);
  const request = shell.reviewNavigation.request;
  useLayoutEffect(() => {
    if (request?.kind !== "triage" || request.session !== session) return;
    setFilter({ scope: `scenario:${request.scenarioId}`, source: "ai", query: "", view: "untriaged" });
    setCell(null);
    setNotice("");
    setForm(null);
  }, [request, session]);
  useLayoutEffect(() => { setError(""); setForm(null); }, [shell.findingDetail]);
  const detailIssueId = detail?.issue?.id;
  useLayoutEffect(() => {
    if (detailIssueId) setOpenedIssues(current => current.includes(detailIssueId) ? current : [...current, detailIssueId]);
  }, [detailIssueId]);

  const updateFilter = (patch: Partial<FindingsFilter>) => {
    shell.endReviewNavigation();
    setFilter(current => ({ ...current, ...patch }));
    setCell(null);
    setForm(null);
    setNotice("");
  };
  const revealResults = () => {
    const heading = resultsHeading.current;
    heading?.scrollIntoView({ block: "start", inline: "nearest" });
    heading?.focus({ preventScroll: true });
  };
  const selectCell = (next: FindingCell | null) => {
    shell.endReviewNavigation();
    setCell(current => current?.category === next?.category && current?.source === next?.source ? null : next);
    const view = resultsHeading.current?.ownerDocument.defaultView;
    view?.requestAnimationFrame(revealResults);
  };
  const showList = () => {
    shell.endReviewNavigation();
    shell.setFindingDetail(null);
    resultsHeading.current?.ownerDocument.defaultView?.requestAnimationFrame(revealResults);
  };
  const visitTarget = (finding: Finding, trigger: HTMLButtonElement, target = finding.target) => {
    if (target) visitElement(target, {
      trigger, source: sourceFor(finding), scenarioIds: finding.scenarioIds,
    });
  };
  const focusCard = (finding: Finding, trigger: HTMLButtonElement) => {
    if (finding.target && visitElement(finding.target, {
      trigger, source: sourceFor(finding), scenarioIds: finding.scenarioIds,
    })) setSelectedFindingKey(finding.key);
  };
  const targetButton = (finding: Finding) => finding.target ? (
    <button type="button" className="ps-finding-place"
      disabled={!reviewElementExists(doc, finding.target)}
      aria-label={`View affected element: ${finding.targetLabel}`}
      onClick={event => visitTarget(finding, event.currentTarget)}>
      {finding.targetLabel} <span>/ {finding.target.kind === "edge" ? "flow" : finding.target.kind}</span>
    </button>
  ) : <p className="ps-findings-muted">{finding.targetLabel}</p>;
  const badges = (finding: Finding, severity: FindingSeverity | undefined) => <div className="ps-finding-badges">
    {severity ? <span className={`is-${severity}`}>{severityLabel(severity)}</span>
      : finding.section === "concern" && <span>Not rated</span>}
    {finding.review.decided && <span>{finding.deviation ? finding.deviation.status : reviewStateLabel(finding.review)}</span>}
  </div>;
  const tags = (finding: Finding) => <div className="ps-finding-tags">
    {(finding.mappings.length ? finding.mappings.map(mapping => mapping.category) : ["U"]).map(category =>
      <span key={category}>STRIDE <strong>{categoryLabel(category)}</strong></span>)}
  </div>;
  const metadata = (finding: Finding, group = false) => <div className="ps-finding-meta">
    <span>{sourceLabel(finding)}</span>
    {finding.issue?.kind && finding.issue.notEvaluatedReason && <span className="ps-issue-evaluation">
      {ISSUE_NOT_EVALUATED_LABELS[finding.issue.notEvaluatedReason]}</span>}
    {finding.notReported && <span>Not reported by the latest analysis of this scenario</span>}
    {!group && <><span>{findingScenarioLabel(finding, doc)}</span><code>{finding.identity.id}</code></>}
  </div>;

  const afterRender = (work: () => void) => root.current?.ownerDocument.defaultView?.requestAnimationFrame(() => {
    if (root.current?.getClientRects().length) work();
  });
  const focusEntry = (key: string | undefined) => afterRender(() => {
    const card = [...root.current!.querySelectorAll<HTMLElement>("[data-finding-entry]")]
      .find(row => row.dataset.findingEntry === key);
    const control = card?.querySelector<HTMLElement>(".ps-finding-card-main:not(:disabled), [data-finding-details]");
    control?.scrollIntoView({ block: "nearest", inline: "nearest" });
    (control ?? resultsHeading.current)?.focus({ preventScroll: true });
  });
  const openDetail = (finding: Finding, trigger: HTMLElement, single: boolean) => {
    setNotice("");
    setIndividual(single ? finding.key : null);
    visitFinding(finding.identity, trigger);
  };
  const advance = (finding: Finding, single = false) => {
    setIndividual(single ? finding.key : null);
    advanceFinding(finding.identity);
  };

  // Applies one review action, then moves to the next decision instead of leaving a gap.
  const applyReview = (members: readonly Finding[], message: string, action: () => void) => {
    const at = queue.findIndex(entry => entry.members.some(member => member.key === members[0].key));
    const entry = at >= 0 ? queue[at] : undefined;
    const remaining = entry?.members.filter(member => !members.includes(member)) ?? [];
    const following = remaining.find(member => entry!.members.indexOf(member) > entry!.members.indexOf(members[0])) ?? remaining[0];
    try {
      action();
    } catch (cause) {
      setNotice("");
      setError(cause instanceof Error ? cause.message : "Could not update the finding.");
      return;
    }
    setForm(null);
    setError("");
    setNotice(message);
    if (!detail) focusEntry(remaining.length ? entry!.key : (queue[at + 1] ?? queue[at - 1])?.key);
    else if (following) advance(following, true);
    else if (queue[at + 1]) advance(queue[at + 1].members[0]);
    else showList();
  };
  const decide = (members: readonly Finding[], input: DecisionInput) => {
    const scope = members.length > 1 ? ` for ${members.length} ${elementNoun(members)}` : "";
    if (input.outcome === "accept-risk") setOwner(input.owner.trim());
    applyReview(members, input.outcome === "fix" ? `${input.workItemType} added to Work${scope}. Undo reverses this decision.`
      : `${input.outcome === "accept-risk" ? "Risk accepted" : "Marked as not an issue"}${scope}. Undo reverses this decision.`,
    () => store.decideFindings(members.map(findingRef), input));
  };
  const reopen = (members: readonly Finding[]) => {
    const at = queue.findIndex(entry => entry.members.includes(members[0]));
    try {
      store.reopenFindings(members.map(findingRef));
      setError("");
      setNotice("Moved back to Needs triage. The earlier decision is kept for reference.");
      if (!detail) focusEntry((queue[at + 1] ?? queue[at - 1])?.key);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not reopen the finding.");
    }
  };
  const rate = (members: readonly Finding[], severity: FindingSeverity | undefined, entryKey?: string) => {
    try {
      store.rateFindings(members.map(findingRef), severity);
      setError("");
      if (entryKey) focusEntry(entryKey);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not rate the finding.");
    }
  };
  const deleteAuthored = (finding: Finding, trigger: HTMLButtonElement) => {
    if (!finding.issue || finding.issue.kind) return;
    if (!(trigger.ownerDocument.defaultView ?? window).confirm("Delete this finding and its replies?")) return;
    const { id } = finding.issue;
    applyReview([finding], "Finding deleted. Undo restores it.", () => store.deleteIssue(id));
  };

  const workItemFor = (finding: Finding) => doc.workItems.find(item => item.id === finding.workItemId);
  const reviewNote = (members: readonly Finding[]) => {
    const [finding] = members;
    const decision = decisionFor(finding);
    if (finding.review.note) return <p className="ps-finding-note">{finding.review.note}
      {decision?.reason && ` Reason given: ${decision.reason}`}</p>;
    if (finding.similar?.decision) return <p className="ps-finding-note">
      Similar to {"\u201c"}{finding.similar.title}{"\u201d"}, which you decided: {OUTCOME_LABELS[finding.similar.decision.outcome]}.
      {" "}Check that it is the same problem before you reuse that decision.</p>;
    if (finding.review.decided && decision) return <p className="ps-finding-note ps-finding-decided">{decisionSummary(decision)}</p>;
    return null;
  };
  const decisionActions = (members: readonly Finding[], place: string) => {
    const [finding] = members;
    if (!isDecidable(finding)) return null;
    const all = members.length > 1 ? ` all ${members.length}` : "";
    const workItem = workItemFor(finding);
    const canKeep = members.every(member => {
      const decision = decisionFor(member);
      return !member.review.decided && decision && (decision.outcome !== "fix" || workItemFor(member));
    });
    return <>
      {canKeep && <button type="button" className="ps-finding-primary"
        onClick={() => applyReview(members, "Earlier decision kept.", () => store.keepFindingDecision(members.map(findingRef)))}>
        Keep decision</button>}
      {!finding.review.decided && members.length === 1 && finding.ai && finding.similar && <button type="button"
        onClick={() => applyReview(members, "Earlier decision reused. The older wording was replaced.",
          () => store.adoptFindingDecision(finding.ai!.id, finding.similar!.id))}>Same problem: reuse decision</button>}
      {finding.review.decided
        ? <button type="button" onClick={() => reopen(members)}>Reopen{all}</button>
        : OUTCOMES.map(outcome => <button key={outcome} type="button" aria-expanded={form?.key === place && form.outcome === outcome}
          onClick={event => {
            formTrigger.current = event.currentTarget;
            setNotice("");
            setForm(current => current?.key === place && current.outcome === outcome ? null : { key: place, outcome });
          }}>{OUTCOME_LABELS[outcome]}{outcome === "fix" ? all : ""}</button>)}
      {workItem && <button type="button" onClick={event =>
        visitRecord({ kind: "work", id: workItem.id }, event.currentTarget, sourceFor(finding))}>Open work item</button>}
    </>;
  };
  const decisionForm = (members: readonly Finding[], place: string, severity: FindingSeverity | undefined) =>
    form?.key === place && <DecisionForm key={form.outcome} outcome={form.outcome} count={members.length} severity={severity} owner={owner}
      onSubmit={input => decide(members, input)}
      onCancel={() => { setForm(null); afterRender(() => formTrigger.current?.focus({ preventScroll: true })); }} />;

  const card = (entry: FindingEntry, sectionId: string, index: number) => {
    const { members, severity } = entry;
    const [finding] = members;
    const group = members.length > 1;
    const describedBy = `${cardDescriptionId}-${sectionId}-${index}`;
    const sameReason = members.every(member => member.why === finding.why);
    const heading = <div className="ps-finding-card-heading">
      <span className="ps-finding-title">{finding.title}</span>
      {badges(finding, severity)}
    </div>;
    const body = <>
      {!sameReason ? <p>The details differ. Open each one to compare them.</p>
        : finding.recorded.why ? <p><strong>Why:</strong> {finding.why}</p> : <p>{finding.found}</p>}
      {finding.recorded.next && <p><strong>Next:</strong> {finding.next}</p>}
      {tags(finding)}
      {metadata(finding, group)}
    </>;
    return <li key={entry.key} data-finding-entry={entry.key}
      className={`ps-finding-card${group ? " ps-finding-group" : ""}${selectedFindingKey === finding.key ? " ps-finding-card-selected" : ""}`}
      data-review-kind="unified-finding" data-review-id={finding.key}
      data-finding-id={finding.identity.id} data-finding-source={finding.source}>
      {group ? <div className="ps-finding-group-main">
        {heading}
        <span className="ps-finding-place">{members.length} {elementNoun(members)}</span>
        {body}
        <details open={expanded.has(entry.key)} onToggle={event => {
          const { open } = event.currentTarget;
          setExpanded(current => {
            if (current.has(entry.key) === open) return current;
            const next = new Set(current);
            if (open) next.add(entry.key); else next.delete(entry.key);
            return next;
          });
        }}>
          <summary>Show each of the {members.length} {elementNoun(members)}</summary>
          <ul className="ps-finding-members">{members.map(member => <li key={member.key}
            data-review-kind="unified-finding" data-review-id={member.key} data-finding-member={member.identity.id}>
            <button type="button" className="ps-finding-place" data-review-focus aria-pressed={selectedFindingKey === member.key}
              aria-label={`Focus finding: ${member.targetLabel}`}
              disabled={!member.target || !reviewElementExists(doc, member.target)}
              onClick={event => focusCard(member, event.currentTarget)}>{member.targetLabel}</button>
            <button type="button" aria-label={`Details for ${member.targetLabel}`}
              onClick={event => openDetail(member, event.currentTarget, true)}>Details</button>
          </li>)}</ul>
        </details>
      </div> : <button type="button" className="ps-finding-card-main" data-review-focus
        aria-label={`Focus finding: ${finding.title}`} aria-pressed={selectedFindingKey === finding.key}
        aria-describedby={describedBy}
        disabled={!finding.target || !reviewElementExists(doc, finding.target)}
        title={finding.target && reviewElementExists(doc, finding.target)
          ? `Focus ${finding.targetLabel}` : "No available diagram target; use Details to review this finding"}
        onClick={event => focusCard(finding, event.currentTarget)}>
        {heading}
        <div id={describedBy}>
          <span className="ps-finding-place">{finding.targetLabel}
            {finding.target && <span> / {finding.target.kind === "edge" ? "flow" : finding.target.kind}</span>}
          </span>
          {body}
        </div>
      </button>}
      {reviewNote(members)}
      <div className="ps-allissues-actions ps-finding-card-actions">
        <button type="button" data-finding-details
          onClick={event => openDetail(finding, event.currentTarget, false)}>Details</button>
        {decisionActions(members, entry.key)}
        {sectionId === "unrated" && <SeveritySelect id={`${ratingId}-${finding.identity.id}`}
          label={group ? `Severity for all ${members.length}` : "Severity"} value={severity}
          onChange={value => rate(members, value, entry.key)} />}
        {finding.deviation && <button type="button" onClick={event =>
          visitRecord({ kind: "deviation", id: finding.deviation!.id }, event.currentTarget, sourceFor(finding))}>Explain</button>}
      </div>
      {decisionForm(members, entry.key, severity)}
    </li>;
  };
  const otherView: FindingsView = filter.view === "untriaged" ? "triaged" : "untriaged";
  const nothingWaiting = filter.view === "untriaged" && !queue.length && !cell && !filter.query.trim()
    && filter.source === "all" && counts.triaged > 0;
  const nextEntry = detailIndex >= 0 ? queue[detailIndex + 1] : queue[0];

  return <div className="ps-findings" ref={root} tabIndex={0} data-assistant-scroll="findings">
    {error && <p ref={errorElement} tabIndex={-1} role="alert">{error}</p>}
    <p className={notice ? "ps-finding-notice" : undefined} role="status" data-finding-notice>{notice}</p>
    <div hidden={!!shell.findingDetail} data-findings-list>
      <div className="ps-findings-views" role="group" aria-label="Findings view">
        {(["untriaged", "triaged"] as const).map(view => <button key={view} type="button" aria-pressed={filter.view === view}
          onClick={() => updateFilter({ view })}>{VIEW_LABELS[view]} ({counts[view]})</button>)}
      </div>
      <div className="ps-findings-filters">
        <label>Scope<select aria-label="Findings scope" value={filter.scope} onChange={event => updateFilter({ scope: event.target.value })}>
          <option value="all">All scenarios</option>
          <option value="current">Current scenario</option>
          <option value="unscoped">No scenario assigned</option>
          {doc.scenarios.map(scenario => <option key={scenario.id} value={`scenario:${scenario.id}`}>{scenario.name}</option>)}
        </select></label>
        <label>Source<select aria-label="Findings source" value={filter.source}
          onChange={event => updateFilter({ source: event.target.value as FindingsFilter["source"] })}>
          <option value="all">All sources</option>
          {FINDING_SOURCES.map(source => <option key={source.id} value={source.id}>{source.label}</option>)}
        </select></label>
        <label>Search findings<input type="search" aria-label="Search findings" placeholder="Problem, element or ID" value={filter.query}
          onChange={event => updateFilter({ query: event.target.value })} /></label>
      </div>
      {filter.scope === "current" && <p className="ps-findings-muted" role="status">
        {store.activeScenario ? `Current scenario: ${store.activeScenario.name}` : "No current scenario is selected. Choose a scenario or All scenarios."}
      </p>}
      {missingScope && <p className="ps-findings-muted" role="status">The selected scenario no longer exists. Choose another scope; no scenario was substituted.</p>}
      {notEvaluated > 0 && <p className="ps-issue-evaluation" role="status">
        {notEvaluated} not re-evaluated across the model. A decision is a review record, not proof of a complete analysis.
      </p>}
      <div className="ps-findings-section-heading">
        <h3>STRIDE evidence</h3>
        <div>
          <button type="button" className="ps-findings-link" onClick={revealResults}>Findings ({shown.length})</button>
          <button type="button" className="ps-findings-link" aria-expanded={!collapsed} aria-controls="ps-stride-summary"
            onClick={() => setCollapsed(current => !current)}>{collapsed ? "Show STRIDE evidence" : "Collapse"}</button>
        </div>
      </div>
      <div id="ps-stride-summary" hidden={collapsed}>
        <div className="ps-findings-matrix">
          <div className="ps-findings-table-scroll" tabIndex={0} role="region" aria-label="STRIDE evidence table">
            <table aria-label="STRIDE evidence by source">
              <thead><tr><th scope="col">Category</th>{FINDING_SOURCES.map(source => <th key={source.id} scope="col">{source.label}</th>)}</tr></thead>
              <tbody>{STRIDE_CATEGORIES.filter(category => !hideZeros || base.some(finding => findingHasCategory(finding, category.id))).map(category =>
                <tr key={category.id}>
                  <th scope="row"><span className="ps-stride-code">{category.id}</span> {category.label}</th>
                  {FINDING_SOURCES.map(source => {
                    const count = findingsInCell(base, { category: category.id, source: source.id }).length;
                    return <td key={source.id}>{count ? <button type="button"
                      aria-label={`STRIDE ${category.label}, ${source.label}: ${count} ${count === 1 ? "finding" : "findings"}`}
                      aria-pressed={cell?.category === category.id && cell.source === source.id} aria-controls="ps-finding-results"
                      onClick={() => selectCell({ category: category.id, source: source.id })}>{count}</button>
                      : <span className="ps-findings-muted">0</span>}</td>;
                  })}
                </tr>)}</tbody>
            </table>
          </div>
          <div className="ps-findings-matrix-foot">
            <span>Counts filter this list; categories can overlap.</span>
            <button type="button" className="ps-findings-link" aria-pressed={hideZeros} onClick={() => setHideZeros(value => !value)}>
              {hideZeros ? "Show all category rows" : "Hide zero rows"}
            </button>
          </div>
        </div>
        <p className="ps-findings-hint">A zero is not a security pass.{!assistantAnalysis && (store.assistantFindings.length
          ? " Analysis context is not recorded for these saved findings." : " No AI analysis is retained.")}</p>
      </div>
      <div id="ps-finding-results">
        <div className="ps-findings-list-heading">
          <h3 ref={resultsHeading} tabIndex={-1} data-findings-results>
            {cell ? "Matching findings" : VIEW_LABELS[filter.view]} ({queue.length})</h3>
          <span>{shown.length}{cell ? ` of ${base.length}` : ""} {shown.length === 1 ? "finding" : "findings"} in this scope</span>
        </div>
        {cell && <div className="ps-findings-filter-chip">
          <span>STRIDE &middot; {categoryLabel(cell.category)} &middot; {FINDING_SOURCES.find(source => source.id === cell.source)?.label}</span>
          <button type="button" aria-label="Clear selected evidence count" onClick={() => selectCell(null)}>Clear</button>
        </div>}
        {nothingWaiting ? <div className="ps-findings-empty" role="status">
          <h3>Nothing left to triage</h3>
          <p>{counts.triaged} triaged in this scope. This does not establish that the design is safe.</p>
          {doc.workItems.length > 0 && <button type="button" onClick={event => shell.openInspector("work", event.currentTarget)}>Open Work</button>}
        </div> : !shown.length && <div className="ps-findings-empty" role="status">
          <h3>No matching findings</h3>
          <p>Change the filters to see other records. This does not establish that the design was assessed or is safe.</p>
        </div>}
        {!shown.length && !!filter.query.trim() && counts[otherView] > 0 && <button type="button" className="ps-findings-link"
          onClick={() => { shell.endReviewNavigation(); setFilter(current => ({ ...current, view: otherView })); }}>
          Show {counts[otherView]} matching in {VIEW_LABELS[otherView]}</button>}
        {sections.map(section => <section key={section.id} className="ps-finding-section" data-finding-section={section.id}
          aria-labelledby={`${cardDescriptionId}-${section.id}`}>
          <h4 id={`${cardDescriptionId}-${section.id}`}>{section.label} ({section.entries.length})</h4>
          <ul className="ps-finding-list">{section.entries.map((entry, index) => card(entry, section.id, index))}</ul>
        </section>)}
      </div>
      <details className="ps-findings-source-tools">
        <summary>Add a finding or open a source</summary>
        {store.selection?.kind === "node" || store.selection?.kind === "edge"
          ? <AddThreatNote targetKind={store.selection.kind} targetId={store.selection.id} />
          : <p className="ps-findings-muted">Select a node or flow to add a threat note.</p>}
        <div className="ps-finding-actions">
          <button type="button" onClick={event => shell.openInspector("assistant", event.currentTarget)}>AI Assistant</button>
          {doc.deviations.length > 0 && <button type="button" onClick={event => shell.openInspector("deviations", event.currentTarget)}>Deviation explanations</button>}
        </div>
      </details>
    </div>
    {shell.findingDetail && (detail ? <article className="ps-finding-detail" data-finding-detail
      data-review-kind="unified-finding" data-review-id={detail.key} data-finding-id={detail.identity.id}>
      <h2 ref={detailHeading} tabIndex={-1} data-finding-detail-heading data-review-focus>{detail.title}</h2>
      {badges(detail, detail.severity)}
      {targetButton(detail)}
      {metadata(detail)}
      {isDecidable(detail) && <div className="ps-finding-review" role="group" aria-label="Review decision">
        {detailEntry && detailEntry.members.length > 1 && <>
          <label className="ps-finding-scope"><input type="checkbox" checked={wholeGroup}
            onChange={() => { setForm(null); setIndividual(wholeGroup ? detail.key : null); }} />
            Apply to all {detailEntry.members.length} {elementNoun(detailEntry.members)} with this finding</label>
          <details><summary>Show each of the {detailEntry.members.length} {elementNoun(detailEntry.members)}</summary>
            <ul className="ps-finding-members">{detailEntry.members.map(member => <li key={member.key}>{targetButton(member)}</li>)}</ul>
          </details>
        </>}
        {reviewNote(detailMembers)}
        <div className="ps-finding-actions">
          {decisionActions(detailMembers, "detail")}
          <span className="ps-finding-step">
            {detailIndex >= 0 && <span>{detailIndex + 1} of {queue.length}</span>}
            <button type="button" disabled={!nextEntry} title={nextEntry ? undefined : "This is the last one in the list"}
              onClick={() => { setNotice(""); advance(nextEntry!.members[0]); }}>Next</button>
          </span>
        </div>
        {decisionForm(detailMembers, "detail", wholeGroup ? detailEntry!.severity : detail.severity)}
        <SeveritySelect id={`${ratingId}-detail`} value={wholeGroup ? detailEntry!.severity : detail.severity}
          label={wholeGroup ? `Severity for all ${detailEntry!.members.length}` : "Severity"}
          emptyLabel={detail.ai ? "Use the AI rating" : "Not rated"} onChange={value => rate(detailMembers, value)} />
        {detail.ai?.reviewSeverity && <p className="ps-findings-hint">You changed the severity. The AI rated it {severityLabel(detail.ai.severity)}.</p>}
      </div>}
      {!shown.some(finding => finding.key === detail.key) && <p className="ps-findings-hint">
        This finding is outside the current list filters. Your filters have been kept.
      </p>}
      <section><h3>What was found</h3><p>{detail.found}</p></section>
      <section><h3>Why it matters</h3><p>{detail.why}</p></section>
      <section className="ps-finding-next"><h3>What to do next</h3><p>{detail.next}</p></section>
      <section><h3>STRIDE classification</h3>
        {detail.mappings.length ? detail.mappings.map(mapping => <div className="ps-finding-mapping" key={mapping.category}>
          <strong>{mapping.category} &middot; {categoryLabel(mapping.category)}</strong>
          <p><strong>{mapping.basis}.</strong> {mapping.reason}</p>
        </div>) : <div className="ps-finding-mapping"><strong>Unclassified</strong><p>No supported STRIDE mapping is recorded. No threat category was inferred.</p></div>}
        <p className="ps-findings-hint">STRIDE organizes the evidence. A category label does not verify a threat.</p>
      </section>
      <section><details className="ps-finding-evidence">
        <summary>Evidence and source</summary>
        <p>{detail.sourceDescription}</p>
        <p>Record ID: <code>{detail.identity.id}</code></p>
        {detail.issue?.notEvaluatedReason && <p>{ISSUE_NOT_EVALUATED_LABELS[detail.issue.notEvaluatedReason]}</p>}
        {detail.ai && detail.identity.kind === "ai" && detail.identity.analysis && <>
          <p>Analysis snapshot: {detail.ai.analyzed?.scenarioName ?? detail.identity.analysis.scenarioName}. {
            new Date(detail.ai.analyzed?.at ?? detail.identity.analysis.createdAt).toLocaleString()}.</p>
          <p>Rationale and recommendation are retained AI suggestions, not updated by later model edits.</p>
          {(!detail.ai.analyzed || detail.ai.analyzed.at === detail.identity.analysis.createdAt)
            && <p>{detail.identity.analysis.answer || "No analysis summary was returned."}</p>}
          {detail.ai.references.length > 0 && <ul>{detail.ai.references.map((reference, index) =>
            <li key={`${reference.kind}:${reference.id}:${index}`}>
              {reference.label || "Unnamed reference"}: {reference.kind} <code>{reference.id}</code>
              {!reviewElementExists(doc, reference) && " (no longer available)"}
            </li>)}</ul>}
        </>}
        {detail.deviation && <>
          <p>Evidence IDs: {detail.deviation.evidenceIds.length ? detail.deviation.evidenceIds.join(", ") : "None recorded"}</p>
          <p>Comparison key: <code>{detail.deviation.key}</code></p>
          {!!detail.deviation.sampleCalls?.length && <p>{detail.deviation.sampleCalls.length} recorded sample calls available in source details.</p>}
        </>}
        {!!(detail.ai?.guidanceReferences ?? detail.issue?.guidanceReferences)?.length &&
          <p>{formatGuidanceReferences(detail.ai?.guidanceReferences ?? detail.issue?.guidanceReferences)}</p>}
        {detail.issue?.resolutionLink && safeNavigationHref(detail.issue.resolutionLink) &&
          <a href={safeNavigationHref(detail.issue.resolutionLink)!} target="_blank" rel="noopener noreferrer">Resolution guidance</a>}
      </details></section>
      {detail.ai && detail.ai.references.length > 1 && <div className="ps-finding-actions" aria-label="Exact diagram references">
        {detail.ai.references.map((reference, index) => <button key={`${reference.kind}:${reference.id}:${index}`} type="button"
          data-reference-kind={reference.kind} data-reference-id={reference.id}
          disabled={!reviewElementExists(doc, reference)} onClick={event => visitTarget(detail, event.currentTarget, reference)}>
          View {reference.label || reference.id} ({reference.kind})
        </button>)}
      </div>}
      <div className="ps-finding-actions">
        {detail.issue && !detail.issue.kind && <button type="button" className="ps-danger"
          onClick={event => deleteAuthored(detail, event.currentTarget)}>Delete</button>}
        {detail.deviation && <>
          <button type="button" onClick={event => visitRecord({ kind: "deviation", id: detail.deviation!.id }, event.currentTarget, sourceFor(detail))}>
            Explain and view source details
          </button>
        </>}
        <button type="button" onClick={showList}>Findings list</button>
      </div>
    </article> : <div role="status">
      <h3>This finding is no longer available</h3>
      <p>No other record was substituted. Return to the list to review the remaining findings.</p>
      <button type="button" onClick={showList}>Findings list</button>
    </div>)}
    {openedIssues.map(id => {
      const issue = doc.issues.find(issue => issue.id === id);
      return issue && <section key={id} className="ps-finding-editor" hidden={detailIssueId !== id}
        aria-label="Text and discussion" data-finding-editor={id}>
        <h3>Text and discussion</h3>
        <IssueEditor issue={issue} />
      </section>;
    })}
  </div>;
}
