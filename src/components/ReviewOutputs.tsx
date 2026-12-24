import { useLayoutEffect, useRef, useState } from "react";
import { WORK_ITEM_TYPES, type WorkItemType } from "../../shared/adoContract";
import type { DeveloperHandoff, HandoffReference } from "../../shared/workflowContract";
import { useBreachSimulation } from "../breachSimulation";
import { downloadBlob } from "../reportExport";
import { effectiveSeverity, reviewState } from "../reviewDecisions";
import { reviewElementExists, useReviewNavigation } from "../reviewNavigation";
import { useStore } from "../store";
import { useUiShell } from "../uiShell";

export type ReviewOutput = "analysis" | "requirements" | "simulation";
export type Handoff = { result: DeveloperHandoff; markdown: string; fileName: string; scenarioId: string; scenarioName: string };
export type OutputRequest = { kind: ReviewOutput };

export function ReviewOutputs({ handoff, request }: {
  handoff: Handoff | null; request: OutputRequest | null;
}) {
  const { doc, activeScenarioId, assistantAnalysis: analysis, decideFindings } = useStore();
  const { openInspector, inspectorActiveTab, inspectorVisible } = useUiShell();
  const { visitElement, visitScenarioTriage } = useReviewNavigation();
  const preview = (ref: HandoffReference, trigger: HTMLElement, scenarioId?: string) =>
    visitElement(ref, { trigger, previewOnly: true, scenarioIds: scenarioId ? [scenarioId] : undefined });
  const simulation = useBreachSimulation();
  const root = useRef<HTMLElement>(null);
  const handled = useRef<OutputRequest | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const requirements = handoff?.scenarioId === activeScenarioId ? handoff : null;
  const plan = simulation.plan;
  useLayoutEffect(() => { setNotice(""); }, [requirements]);
  useLayoutEffect(() => { setError(""); }, [plan]);
  useLayoutEffect(() => {
    if (!request || request === handled.current || inspectorActiveTab !== "comments" || !inspectorVisible) return;
    const section = root.current?.querySelector<HTMLDetailsElement>(`[data-output="${request.kind}"]`);
    if (!section) return;
    const view = section.ownerDocument.defaultView;
    if (!view) return;
    const frame = view.requestAnimationFrame(() => {
      section.open = true;
      const summary = section.querySelector("summary");
      summary?.focus({ preventScroll: true });
      summary?.scrollIntoView({ block: "start" });
      handled.current = request;
    });
    return () => view.cancelAnimationFrame(frame);
  }, [request, inspectorActiveTab, inspectorVisible]);

  const workIds = new Set(doc.workItems.map(item => item.id));
  const pendingIds = [...new Set(plan?.mitigations.flatMap(item => item.findingIds) ?? [])].filter(id => {
    const finding = doc.findings?.find(item => item.id === id);
    return finding && !reviewState(finding, workIds).decided;
  });
  const createWork = (workItemType: WorkItemType) => {
    try {
      for (const id of pendingIds) {
        const finding = doc.findings!.find(item => item.id === id)!;
        decideFindings([{ kind: "ai", id }], { outcome: "fix", workItemType, severity: effectiveSeverity(finding) });
      }
      simulation.reset();
      openInspector("work");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create the work items.");
    }
  };
  return <section ref={root} className="ps-review-outputs" aria-labelledby="ps-review-outputs-title">
    <h3 id="ps-review-outputs-title" tabIndex={-1}>Review outputs</h3>
    {!analysis && !requirements && !plan && <p>No review outputs yet. Start a review from AI Assistant.</p>}
    {analysis && <details key={analysis.id} data-output="analysis" className="ps-assistant-analysis-summary">
      <summary>Analysis context: {analysis.scenarioName}</summary>
      {analysis.nodeCount !== undefined && <p>{analysis.nodeCount} nodes · {analysis.flowCount} flows</p>}
      {analysis.findingsTruncated && <p className="ps-snapshot-warning">Partial review: the provider returned more findings than could be saved.</p>}
      {analysis.answer && <p>{analysis.answer}</p>}
      {!!analysis.openQuestions?.length && <section><h3>Open questions</h3>
        <ul>{analysis.openQuestions.map((entry, i) => <li key={i}>{entry}</li>)}</ul></section>}
      {!!analysis.coverageNotes?.length && <section><h3>Review coverage</h3>
        <ul>{analysis.coverageNotes.map((entry, i) => <li key={i}>{entry}</li>)}</ul></section>}
      <p>AI findings from this review are in the triage list. Missing evidence does not establish that a control is absent.</p>
      <button type="button" onClick={event => visitScenarioTriage(analysis.scenarioId, event.currentTarget)}>Triage this scenario’s AI findings</button>
    </details>}
    {requirements && <details data-output="requirements" className="ps-assistant-analysis-summary">
      <summary>Security requirements: {requirements.scenarioName}</summary>
      <div className="ps-assistant-handoff-result">
        <p>{requirements.result.answer}</p>
        <ol>{requirements.result.requirements.map(item => <li key={item.id}><details>
          <summary>{item.id} · {item.priority.toUpperCase()} · {item.title}</summary>
          <p>{item.category} · {item.statement}</p><p>{item.rationale}</p>
          <h4>Acceptance criteria</h4><ul>{item.acceptanceCriteria.map((text, i) => <li key={i}>{text}</li>)}</ul>
          <h4>Verification</h4><ul>{item.verification.map((text, i) => {
            const ref = item.references.length === 1 ? item.references[0] : null;
            return <li key={i}>{ref && reviewElementExists(doc, ref)
              ? <button type="button" title={`Show ${ref.label || ref.id} on the diagram`}
                  onClick={event => preview(ref, event.currentTarget, requirements.scenarioId)}>{text}</button>
              : text}</li>;
          })}</ul>
          {item.references.length > 1 && <p>Choose an affected element to focus it on the diagram.</p>}
          {item.references.map(ref => <button key={`${ref.kind}:${ref.id}`} type="button" disabled={!reviewElementExists(doc, ref)}
            onClick={event => preview(ref, event.currentTarget, requirements.scenarioId)}>{ref.label || ref.id}</button>)}
        </details></li>)}</ol>
        {!requirements.result.requirements.length && <p>No requirements were returned.</p>}
        {(["assumptions", "openQuestions"] as const).map(key => requirements.result[key].length > 0 && <details key={key}>
          <summary>{key === "assumptions" ? "Assumptions" : "Open questions"} ({requirements.result[key].length})</summary>
          <ul>{requirements.result[key].map((text, i) => <li key={i}>{text}</li>)}</ul>
        </details>)}
        <p>AI-generated proposal. Not saved in the model; download a copy to keep it.</p>
        <div className="ps-assistant-actions">
          <button type="button" onClick={event => downloadBlob(new Blob([requirements.markdown], { type: "text/markdown;charset=utf-8" }),
            requirements.fileName, event.currentTarget.ownerDocument)}>Download Markdown</button>
          <button type="button" onClick={async event => {
            try {
              const clipboard = event.currentTarget.ownerDocument.defaultView?.navigator.clipboard;
              if (!clipboard) throw new Error("Clipboard unavailable");
              await clipboard.writeText(requirements.markdown);
              setNotice("Markdown copied to the clipboard.");
            } catch { setNotice("The clipboard is unavailable. Use Download Markdown instead."); }
          }}>Copy Markdown</button>
        </div>
        {notice && <p role="status">{notice}</p>}
      </div>
    </details>}
    {plan && <details data-output="simulation" className="ps-assistant-analysis-summary">
      <summary>Breach simulation: {plan.title}</summary>
      <section className="ps-breach-simulation" aria-label="Breach simulation">
        <p>Modeled path · {plan.severity} severity</p>
        <progress aria-label="Breach simulation progress" value={simulation.currentStepIndex + 1} max={plan.steps.length} />
        <ol className="ps-breach-steps">{plan.steps.map((step, i) => <li key={i}
          className={i === simulation.currentStepIndex ? "is-current" : i < simulation.currentStepIndex ? "is-complete" : ""}>
          <span>{i + 1}</span><button type="button" disabled={!reviewElementExists(doc, step)}
            onClick={event => preview(step, event.currentTarget)}>{step.label || step.kind}</button>
        </li>)}</ol>
        {simulation.status === "complete" && <p>Simulation complete: {plan.steps.at(-1)?.label}</p>}
        <div className="ps-assistant-actions">
          {simulation.status === "playing" && <button type="button" onClick={simulation.pause}>Pause</button>}
          {simulation.status === "paused" && <button type="button" onClick={simulation.resume}>Resume</button>}
          <button type="button" onClick={() => simulation.start(plan)}>Restart</button>
          <button type="button" onClick={simulation.reset}>Close</button>
        </div>
        {simulation.status === "complete" && plan.mitigations.length > 0 && <div className="ps-breach-mitigations">
          <strong>Recommended protections</strong>
          <ul>{plan.mitigations.map(({ text, findingIds }) => <li key={text}>{text}
            {findingIds.every(id => !pendingIds.includes(id)) && <em> (already triaged or unavailable)</em>}</li>)}</ul>
          {pendingIds.length ? <><p>Choosing Bug or Task marks these findings as Fix and links their work.</p>
            {WORK_ITEM_TYPES.map(type => <button key={type} type="button" onClick={() => createWork(type)}>
              Create {pendingIds.length} {type}{pendingIds.length === 1 ? "" : "s"}
            </button>)}</> : <button type="button" onClick={event => openInspector("work", event.currentTarget)}>Open Work</button>}
        </div>}
        {error && <p role="alert">{error}</p>}
      </section>
    </details>}
  </section>;
}
