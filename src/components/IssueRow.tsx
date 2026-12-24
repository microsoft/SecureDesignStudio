import { useEffect, useState } from "react";
import { useStore } from "../store";
import { ISSUE_NOT_EVALUATED_LABELS, type PsIssue } from "../types";
import { OUTCOME_LABELS, type ReviewState } from "../reviewDecisions";
import { safeNavigationHref } from "../urlSafety";
import { nodeDfdSummary, flowDfdSummary } from "../dfdSemantics";
import { isAuthoredThreatNote } from "../threatNotes";

export const reviewStateLabel = (review: ReviewState): string =>
  !review.decided ? "Needs triage" : review.outcome === "earlier" || !review.outcome ? "Resolved" : OUTCOME_LABELS[review.outcome];

// A recorded finding shown beside its selected node or flow. Decisions are made in Findings.
export function IssueRow({ issue, review, onReview }: {
  issue: PsIssue;
  review: ReviewState;
  onReview: (trigger: HTMLButtonElement) => void;
}) {
  const { doc, activeScenario } = useStore();
  const [expanded, setExpanded] = useState(false);
  const scenarioNames =
    issue.scenarioIds.length === 0
      ? "All scenarios containing this target"
      : issue.scenarioIds
          .map(
            (sid) =>
              doc.scenarios.find((s) => s.id === sid)?.name ?? "(deleted)"
          )
          .join(", ");
  const node = issue.targetKind === "node" ? doc.nodes.find(item => item.id === issue.targetId) : undefined;
  const edge = issue.targetKind === "edge" ? doc.edges.find(item => item.id === issue.targetId) : undefined;
  const scopeContext = node ? nodeDfdSummary(node, doc, activeScenario)
    : edge ? flowDfdSummary(edge, doc, activeScenario) : "";
  const resolution = issue.resolutionLink ? safeNavigationHref(issue.resolutionLink) : undefined;

  return (
    <div className={`ps-allcomments-row ps-allissues-row ps-allcomments-${review.decided ? "resolved" : "active"}`}>
      <div className="ps-allissues-rowhead">
        <div className="ps-allcomments-row-head">
          <span className={`ps-comment-status ps-comment-status-${review.decided ? "resolved" : "active"}`}>
            {reviewStateLabel(review)}
          </span>
          <span className="ps-allcomments-scenario">{scenarioNames}</span>
          <span className="ps-comment-date">{formatDate(issue.createdAt)}</span>
        </div>
        <p className="ps-allissues-title">{issue.title || "(untitled)"}</p>
        {isAuthoredThreatNote(issue) && <p className="ps-description-below">Authored threat note</p>}
        {scopeContext && <p className="ps-description-below">Scope context: {scopeContext}{issue.kind ? " Fixed checks unchanged." : ""}</p>}
        {issue.kind && issue.notEvaluatedReason && (
          <p className="ps-issue-evaluation">{ISSUE_NOT_EVALUATED_LABELS[issue.notEvaluatedReason]}</p>
        )}
        {!expanded && issue.description && (
          <p className="ps-allcomments-text">
            {truncate(issue.description, 200)}
          </p>
        )}
        {!expanded && issue.replies.length > 0 && (
          <div className="ps-allcomments-row-meta">
            💬 {issue.replies.length}{" "}
            {issue.replies.length === 1 ? "reply" : "replies"}
          </div>
        )}
      </div>
      {resolution && (
        <a className="ps-issue-resolution-link" href={resolution} target="_blank" rel="noopener noreferrer"
          title="Open remediation guidance in a new tab">
          🔗 Resolution guidance
        </a>
      )}
      <div className="ps-allissues-actions">
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded ? "Hide" : "Details"}
        </button>
        <button type="button" onClick={event => onReview(event.currentTarget)}>Review finding</button>
      </div>
      {expanded && <IssueEditor issue={issue} />}
    </div>
  );
}

// Text and discussion editing, shared by Findings and the selected element's Properties.
export function IssueEditor({ issue }: { issue: PsIssue }) {
  const { updateIssue, addIssueReply, updateIssueReply, deleteIssueReply } = useStore();
  const [editing, setEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState(issue.title);
  const [descDraft, setDescDraft] = useState(issue.description);
  const [justificationDraft, setJustificationDraft] = useState(issue.justification ?? "");
  useEffect(() => setJustificationDraft(issue.justification ?? ""), [issue.justification]);
  useEffect(() => setTitleDraft(issue.title), [issue.title]);
  useEffect(() => setDescDraft(issue.description), [issue.description]);
  const [replyDraft, setReplyDraft] = useState("");
  const [editError, setEditError] = useState("");
  // Analyzer text stays immutable so Analyze can keep it in sync.
  const canEdit = !issue.kind;

  const submitReply = () => {
    const txt = replyDraft.trim();
    if (!txt) return;
    addIssueReply(issue.id, txt);
    setReplyDraft("");
  };

  const saveEdits = () => {
    if (!canEdit) return;
    try {
      updateIssue(issue.id, {
        title: isAuthoredThreatNote(issue) ? titleDraft : titleDraft.trim() || "(untitled)",
        description: descDraft,
        ...(isAuthoredThreatNote(issue) ? { justification: justificationDraft } : {}),
      });
      setEditing(false);
      setEditError("");
    } catch (error) {
      setEditError(error instanceof Error ? error.message : "Unable to save the finding.");
    }
  };

  return (
    <div className="ps-allissues-detail">
      {editing && canEdit ? (
        <>
          <label className="ps-allissues-field">
            Title
            <input
              type="text"
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              autoFocus
            />
          </label>
          <label className="ps-allissues-field">
            {isAuthoredThreatNote(issue) ? "Threat / mitigation notes" : "Description"}
            <textarea
              value={descDraft}
              onChange={(e) => setDescDraft(e.target.value)}
              rows={4}
            />
          </label>
          {isAuthoredThreatNote(issue) && <label className="ps-allissues-field">
            Justification (optional)
            <textarea value={justificationDraft} onChange={event => setJustificationDraft(event.target.value)} rows={3} />
          </label>}
          {editError && <p role="alert">{editError}</p>}
          <div className="ps-comment-edit-actions">
            <button
              className="ps-modal-primary"
              onClick={saveEdits}
              disabled={!isAuthoredThreatNote(issue) && !titleDraft.trim()}
            >
              Save
            </button>
            <button onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </>
      ) : (
        <>
          <p className="ps-allcomments-text">
            {issue.description || "(no description)"}
          </p>
          {isAuthoredThreatNote(issue) && <p className="ps-allcomments-text">
            Justification: {issue.justification || "(not supplied)"}
          </p>}
          {canEdit && (
            <div className="ps-allissues-edit-row">
              <button onClick={() => setEditing(true)}>Edit</button>
            </div>
          )}
          {!canEdit && (
            <p className="ps-empty" style={{ padding: 0, fontSize: 11 }}>
              Auto-generated by Analyze ({issue.kind}).{" "}
              {issue.notEvaluatedReason
                ? "Coverage is incomplete. Saved evidence and status are retained; new findings may cover only evaluable portions. Restore the rule and required definitions, then re-run Analyze."
                : "Re-run Analyze to refresh or clear this issue when its rule and required definitions are available."}
            </p>
          )}
        </>
      )}

      {issue.replies.length > 0 && (
        <ol className="ps-comment-replies">
          {issue.replies.map((r) => (
            <ReplyItem
              key={r.id}
              replyText={r.text}
              createdAt={r.createdAt}
              onUpdate={(text) => updateIssueReply(issue.id, r.id, text)}
              onDelete={() => deleteIssueReply(issue.id, r.id)}
            />
          ))}
        </ol>
      )}

      <div className="ps-comment-reply-row">
        <input
          type="text"
          placeholder="Reply…"
          value={replyDraft}
          onChange={(e) => setReplyDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              submitReply();
            }
          }}
        />
        <button onClick={submitReply} disabled={!replyDraft.trim()}>
          Reply
        </button>
      </div>
    </div>
  );
}

function ReplyItem({
  replyText,
  createdAt,
  onUpdate,
  onDelete,
}: {
  replyText: string;
  createdAt: number;
  onUpdate: (text: string) => void;
  onDelete: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(replyText);
  useEffect(() => setDraft(replyText), [replyText]);

  return (
    <li className="ps-reply">
      <div className="ps-reply-head">
        <span className="ps-comment-date">{formatDate(createdAt)}</span>
        <div className="ps-reply-actions">
          <button onClick={() => setEditing((v) => !v)}>
            {editing ? "Cancel" : "Edit"}
          </button>
          <button className="ps-danger" onClick={onDelete}>
            Delete
          </button>
        </div>
      </div>
      {editing ? (
        <>
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={2}
            autoFocus
          />
          <div className="ps-comment-edit-actions">
            <button
              className="ps-modal-primary"
              onClick={() => {
                onUpdate(draft);
                setEditing(false);
              }}
              disabled={!draft.trim()}
            >
              Save
            </button>
          </div>
        </>
      ) : (
        <p>{replyText || "(empty)"}</p>
      )}
    </li>
  );
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max - 1).trimEnd() + "…";
}

function formatDate(ts: number): string {
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return "";
  }
}
