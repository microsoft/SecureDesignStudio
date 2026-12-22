import { useState } from "react";
import type { AssistantAnalysisSnapshot } from "../designAssistant";
import { findingKey, type FindingIdentity } from "../findingsView";
import { useReviewNavigation } from "../reviewNavigation";
import type { PsFinding } from "../types";

const severities = ["critical", "high", "medium", "low"] as const;
const labels = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };

export function AnalysisSnapshot({ analysis, findings }: {
  analysis: AssistantAnalysisSnapshot;
  findings: readonly PsFinding[];
}) {
  const { visitFinding } = useReviewNavigation();
  const [expanded, setExpanded] = useState({ medium: false, low: false });
  const groups = severities.map(severity => ({
    severity, items: findings.filter(item => item.status === "Active" && item.severity === severity),
  })).filter(group => group.items.length);
  const first = groups[0]?.items[0];
  const lower = groups.map(group => group.severity).filter(severity => severity === "medium" || severity === "low");
  const showAll = lower.some(severity => !expanded[severity]);
  const { openQuestions = [], coverageNotes = [] } = analysis;

  return <details className="ps-assistant-analysis-summary" open>
    <summary>
      Analysis snapshot: {analysis.scenarioName}
      <span className="ps-snapshot-scope">
        {analysis.nodeCount !== undefined && <>
          {analysis.nodeCount} {analysis.nodeCount === 1 ? "node" : "nodes"} · {analysis.flowCount} {analysis.flowCount === 1 ? "flow" : "flows"} ·{" "}
        </>}
        {findings.length} AI {findings.length === 1 ? "finding" : "findings"}
      </span>
      {analysis.findingsTruncated && <strong className="ps-snapshot-warning">
        Partial review: the provider returned more findings than could be saved.
      </strong>}
      {first ? <>
        <span className="ps-snapshot-counts">Open:
          {groups.map(({ severity, items }) => <span key={severity}>{items.length} {labels[severity]}</span>)}
        </span>
        <span className={`ps-snapshot-lead is-${first.severity}`}>
          <small>Review first · {labels[first.severity]}</small>
          <strong>{first.title}</strong>
        </span>
      </> : <strong className="ps-snapshot-lead">No open AI findings</strong>}
    </summary>
    {first && <section>
      <div className="ps-snapshot-heading">
        <h3>Recommended actions</h3>
        {lower.length > 0 && <button type="button" onClick={() => setExpanded({ medium: showAll, low: showAll })}>
          {showAll ? "Show all actions" : `Collapse ${lower.map(severity => labels[severity]).join(" and ")}`}
        </button>}
      </div>
      {groups.map(({ severity, items }) => {
        const collapsible = severity === "medium" || severity === "low";
        const visible = !collapsible || expanded[severity];
        return <div key={severity}>
          {collapsible && <button type="button" className="ps-snapshot-toggle" aria-expanded={visible}
            onClick={() => setExpanded(current => ({ ...current, [severity]: !current[severity] }))}>
            {labels[severity]} · {items.length} {items.length === 1 ? "action" : "actions"}
          </button>}
          {visible && <ul className="ps-snapshot-actions">
            {items.map(item => {
              const identity: FindingIdentity = { kind: "ai", id: item.id, analysis, documentSessionId: analysis.documentSessionId };
              return <li key={item.id} className={`is-${severity}`} data-review-kind="unified-finding" data-review-id={findingKey(identity)}>
                <strong>{labels[severity]}</strong> {item.recommendation}
                <button type="button" aria-label={`View finding: ${item.title}`}
                  onClick={event => visitFinding(identity, event.currentTarget)}>View finding</button>
              </li>;
            })}
          </ul>}
        </div>;
      })}
    </section>}
    {openQuestions.length > 0 && <details open>
      <summary>Missing from the diagram · {openQuestions.length} {openQuestions.length === 1 ? "question" : "questions"}</summary>
      <p className="ps-field-help">Not documented does not mean not implemented.</p>
      <ul>{openQuestions.map((question, index) => <li key={index}>{question}</li>)}</ul>
    </details>}
    {coverageNotes.length > 0 && <details>
      <summary>Good to know · Review coverage</summary>
      <ul>{coverageNotes.map((note, index) => <li key={index}>{note}</li>)}</ul>
    </details>}
    <p className="ps-field-help">Results describe the analyzed snapshot. Re-analyze to reflect later model edits.</p>
  </details>;
}
