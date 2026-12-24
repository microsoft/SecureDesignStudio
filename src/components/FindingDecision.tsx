import { useId, useLayoutEffect, useRef, useState } from "react";
import { DISMISSAL_LABELS, type DecisionInput } from "../reviewDecisions";
import { WORK_ITEM_TYPES } from "../../shared/adoContract";
import type { DismissalReason, FindingSeverity, ReviewOutcome } from "../types";

export const FINDING_SEVERITIES: readonly FindingSeverity[] = ["critical", "high", "medium", "low"];
export const severityLabel = (severity: FindingSeverity) => severity[0].toUpperCase() + severity.slice(1);

export function SeveritySelect({ id, label = "Severity", value, emptyLabel = "Not rated", describedBy, onChange }: {
  id: string;
  label?: string;
  value: FindingSeverity | undefined;
  emptyLabel?: string;
  describedBy?: string;
  onChange: (severity: FindingSeverity | undefined) => void;
}) {
  return <div className="ps-finding-rate"><label htmlFor={id}>{label}</label>
    <select id={id} value={value ?? ""} aria-describedby={describedBy}
      onChange={event => onChange(FINDING_SEVERITIES.find(severity => severity === event.target.value))}>
      <option value="">{emptyLabel}</option>
      {FINDING_SEVERITIES.map(severity => <option key={severity} value={severity}>{severityLabel(severity)}</option>)}
    </select>
  </div>;
}

// Collects only what one decision needs. The caller applies it and moves focus afterwards.
export function DecisionForm({ outcome, count, severity: initialSeverity, owner: initialOwner, onSubmit, onCancel }: {
  outcome: ReviewOutcome;
  count: number;
  severity: FindingSeverity | undefined;
  owner: string;
  onSubmit: (input: DecisionInput) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const root = useRef<HTMLFieldSetElement>(null);
  const [severity, setSeverity] = useState(initialSeverity);
  const [reason, setReason] = useState("");
  const [owner, setOwner] = useState(initialOwner);
  const scope = count > 1 ? ` for all ${count} findings` : "";
  useLayoutEffect(() => {
    root.current?.querySelector<HTMLElement>("select, textarea, input")?.focus({ preventScroll: true });
    root.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, []);

  return <fieldset ref={root} className="ps-finding-decision" onKeyDown={event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    onCancel();
  }}>
    {outcome === "fix" ? <>
      <legend>Fix{scope}</legend>
      <SeveritySelect id={`${id}-severity`} value={severity} emptyLabel="Choose severity" describedBy={`${id}-help`} onChange={setSeverity} />
      <p id={`${id}-help`}>{severity
        ? `Creates one work item in Work${count > 1 ? ` that lists all ${count} elements` : ""}. Nothing is sent to ADO until you submit it there.`
        : "Choose a severity first. ADO requires one."}</p>
    </> : outcome === "accept-risk" ? <>
      <legend>Accept risk{scope}</legend>
      <label htmlFor={`${id}-reason`}>Reason
        <textarea id={`${id}-reason`} rows={2} value={reason} onChange={event => setReason(event.target.value)} />
      </label>
      <label htmlFor={`${id}-owner`}>Risk owner
        <input id={`${id}-owner`} type="text" value={owner} onChange={event => setOwner(event.target.value)} />
      </label>
    </> : <>
      <legend>Not an issue{scope}</legend>
      <label htmlFor={`${id}-note`}>Note (optional)
        <input id={`${id}-note`} type="text" value={reason} onChange={event => setReason(event.target.value)} />
      </label>
      <p>Choose why:</p>
    </>}
    <div className="ps-finding-decision-actions">
      {outcome === "fix" && WORK_ITEM_TYPES.map(workItemType => <button key={workItemType} type="button" className="ps-finding-primary"
        disabled={!severity} onClick={() => severity && onSubmit({ outcome, workItemType, severity })}>Create {workItemType}</button>)}
      {outcome === "accept-risk" && <button type="button" className="ps-finding-primary"
        disabled={!reason.trim() || !owner.trim()} onClick={() => onSubmit({ outcome, reason, owner })}>Save accepted risk</button>}
      {outcome === "not-an-issue" && (Object.keys(DISMISSAL_LABELS) as DismissalReason[]).map(dismissal =>
        <button key={dismissal} type="button" className="ps-finding-primary"
          onClick={() => onSubmit({ outcome, dismissal, reason })}>{DISMISSAL_LABELS[dismissal]}</button>)}
      <button type="button" onClick={onCancel}>Cancel</button>
    </div>
  </fieldset>;
}
