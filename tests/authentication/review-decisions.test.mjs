import "./collaboration-loader.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { modelFixture } from "../browser/fixture.mjs";
import { IDS, withPolicy } from "./catalog-fixtures.mjs";

const {
  adoptDecision, decideFindings, evidenceFingerprint, keepDecision, mergeAssistantReview, rateFindings, reopenFindings, reviewState,
} = await import("../../src/reviewDecisions.ts");
const { captureFindings } = await import("../../src/findings.ts");
const { collectFindings, filterFindings, findingSections, DEFAULT_FINDINGS_FILTER } = await import("../../src/findingsView.ts");
const { IssueManager } = await import("../../src/IssueManager.ts");
const { normalizeDoc } = await import("../../src/store.tsx");
const { createYShape } = await import("../../src/collab/yDoc.ts");
const { reconcileLocalToY, buildDocFromY } = await import("../../src/collab/reconcile.ts");
const { workItemEligibility } = await import("../../src/workSubmission.ts");

const api = { kind: "node", id: "n_api", label: "API" };
const response = (id, title, patch = {}) => ({
  id, title, category: "Spoofing", severity: "high", rationale: `${title} rationale.`,
  recommendation: `Fix ${title}.`, references: [api], ...patch,
});
const analysis = (scenarioId, at) => ({ id: `fa_${at}`, scenarioId, scenarioName: `Scenario ${scenarioId}`, createdAt: at, answer: "" });
let nextId = 0;
const rerun = (doc, scenarioId, at, responses) => {
  const snapshot = analysis(scenarioId, at);
  return { ...doc, findings: mergeAssistantReview(doc, captureFindings(responses, doc), snapshot, () => `f_new_${++nextId}`), findingAnalysis: snapshot };
};
const base = () => normalizeDoc(modelFixture().doc);
const stamp = { now: 100, workItemId: "wi_one" };
const ai = id => [{ kind: "ai", id }];
const dismiss = { outcome: "not-an-issue", dismissal: "false-positive" };
const byTitle = (doc, title) => doc.findings.filter(finding => finding.title === title);
const states = doc => Object.fromEntries(collectFindings({
  doc, documentSessionId: 1, assistantFindings: doc.findings ?? [],
  assistantAnalysis: doc.findingAnalysis ? { ...doc.findingAnalysis, documentSessionId: 1 } : null,
}).map(record => [record.identity.id, record]));

test("AI rerun keeps decisions and other scenarios, and replaces only this scenario's undecided findings", () => {
  let doc = rerun(base(), "s_archive", 1, [response("one", "Archive concern")]);
  doc = rerun(doc, "s_primary", 2, [response("one", "Dismissed"), response("two", "Undecided"), response("three", "Rated")]);
  assert.equal(new Set(doc.findings.map(finding => finding.id)).size, 4, "A reused response ID never replaces another scenario's finding");
  const dismissed = byTitle(doc, "Dismissed")[0].id;
  doc = decideFindings(doc, ai(dismissed), dismiss, stamp);
  doc = rateFindings(doc, ai(byTitle(doc, "Rated")[0].id), "critical");
  const after = rerun(doc, "s_primary", 3, [response("nine", "dismissed."), response("one", "New concern")]);
  assert.equal(after.findings.find(finding => finding.id === dismissed).decision.outcome, "not-an-issue");
  assert.equal(after.findings.find(finding => finding.id === dismissed).title, "dismissed.", "Punctuation and case do not make a new problem");
  assert.equal(byTitle(after, "Undecided").length, 0);
  assert.equal(byTitle(after, "Rated")[0].reviewSeverity, "critical", "A reviewer rating is reviewer input and is retained");
  assert.equal(byTitle(after, "Archive concern").length, 1);
  assert.equal(states(after)[byTitle(after, "Rated")[0].id].notReported, true);
  assert.deepEqual(normalizeDoc(JSON.parse(JSON.stringify(after))).findings, after.findings);
  const removed = { ...after, scenarios: after.scenarios.filter(scenario => scenario.id !== "s_archive") };
  assert.equal(byTitle(rerun(removed, "s_primary", 4, []), "Archive concern").length, 0,
    "Undecided findings do not outlive their deleted scenario forever");
});

test("AI rerun reopens a decision only when the referenced model facts changed", () => {
  let doc = rerun(base(), "s_primary", 1, [response("one", "Concern")]);
  doc = decideFindings(doc, ai("one"), { outcome: "accept-risk", reason: "Internal only", owner: "Dana" }, stamp);
  const moved = structuredClone(doc);
  const node = moved.nodes.find(item => item.id === "n_api");
  node.position = { x: 900, y: 900 }; node.color = "#fecaca"; node.size = { width: 400, height: 80 };
  const same = rerun(moved, "s_primary", 2, [response("one", "Concern", { rationale: "Reworded.", severity: "critical" })]);
  assert.equal(reviewState(same.findings[0], new Set()).decided, true, "Layout and AI wording are not evidence");
  node.endpoints = ["https://public.example.invalid"];
  const changed = rerun(moved, "s_primary", 2, [response("one", "Concern")]);
  assert.equal(changed.findings[0].status, "Active");
  assert.equal(changed.findings[0].decision.reason, "Internal only", "The earlier decision stays readable");
  assert.match(reviewState(changed.findings[0], new Set()).note, /Evidence changed since you chose Accept risk/);
  const kept = keepDecision(changed, ai("one"), 300);
  assert.equal(kept.findings[0].status, "Resolved");
  assert.equal(reviewState(rerun(kept, "s_primary", 4, [response("one", "Concern")]).findings[0], new Set()).decided, true);
});

test("evidence covers attached data and its classification, independent of stored order", () => {
  const doc = base();
  doc.data = [{ id: "d1", name: "A", classification: "EUII", sample: "" }, { id: "d2", name: "B", classification: "EUPI", sample: "" }];
  const finding = { references: [{ kind: "edge", id: "e_request", label: "" }], analyzed: { scenarioId: "s_primary", scenarioName: "", at: 1 } };
  const scenario = doc.scenarios.find(item => item.id === "s_primary");
  scenario.edgeRequestData.e_request = ["d1", "d2"];
  const before = evidenceFingerprint(doc, finding);
  scenario.edgeRequestData.e_request = ["d2", "d1"];
  doc.edges.reverse();
  assert.equal(evidenceFingerprint(doc, finding), before);
  doc.data[0].classification = "CustomerContent";
  assert.notEqual(evidenceFingerprint(doc, finding), before);
});

test("a reworded AI finding offers the earlier decision but never applies it", () => {
  let doc = rerun(base(), "s_primary", 1, [response("one", "Audience is not validated")]);
  doc = decideFindings(doc, ai("one"), { outcome: "fix", workItemType: "Bug", severity: "high" }, stamp);
  doc = rerun(doc, "s_primary", 2, [response("one", "Missing audience check"),
    response("other", "Unrelated", { category: "Tampering" })]);
  const reworded = byTitle(doc, "Missing audience check")[0];
  assert.equal(states(doc)[reworded.id].review.decided, false);
  assert.equal(states(doc)[reworded.id].similar.id, "one");
  assert.equal(states(doc)[byTitle(doc, "Unrelated")[0].id].similar, undefined);
  assert.throws(() => adoptDecision(doc, byTitle(doc, "Unrelated")[0].id, "one", 5), /no longer available/);
  const adopted = adoptDecision(doc, reworded.id, "one", 5);
  assert.equal(adopted.findings.length, 2);
  assert.equal(adopted.findings.find(finding => finding.id === "one").title, "Missing audience check");
  assert.equal(adopted.findings.find(finding => finding.id === "one").decision.workItemId, "wi_one", "Linked work is reused");
});

const ruleDoc = () => {
  const doc = withPolicy([], ["ApiKey"]);
  doc.edges.push({ ...structuredClone(doc.edges[0]), id: "e_second", title: "Second" });
  doc.scenarios[0].edgeIds.push("e_second");
  doc.scenarios[0].edgeNumbers.e_second = 2;
  return new IssueManager().analyze(doc);
};
const ofKind = (doc, kind) => doc.issues.filter(issue => issue.kind === kind);
const refs = issues => issues.map(issue => ({ kind: "issue", id: issue.id }));

test("analyzer rerun keeps a decision until the rule reports different evidence", () => {
  let doc = ruleDoc();
  const [auth] = ofKind(doc, "Edge_auth_not_accepted");
  assert.ok(auth);
  doc = rateFindings(doc, refs([auth]), "low");
  doc = decideFindings(doc, refs([auth]), { outcome: "accept-risk", reason: "Lab only", owner: "Dana" }, stamp);
  const find = value => value.issues.find(issue => issue.id === auth.id);
  assert.deepEqual(find(new IssueManager().analyze(doc)), find(doc), "An unchanged result changes nothing");
  const changed = structuredClone(doc);
  changed.edges.find(edge => edge.id === auth.targetId).authenticationTypes = ["AnonymousAccess"];
  const reopened = find(new IssueManager().analyze(changed));
  assert.equal(reopened.status, "Active");
  assert.equal(reopened.decision.reopened, "evidence");
  assert.equal(reopened.severity, "low");
  const legacy = structuredClone(changed);
  delete find(legacy).decision;
  assert.equal(find(legacy).status, "Resolved");
  assert.equal(find(new IssueManager().analyze(legacy)).status, "Active", "Older Resolved records also return when evidence changes");
  const gap = ofKind(doc, "Edge_must_have_data")[0];
  const accepted = decideFindings(doc, refs([gap]), dismiss, stamp);
  const scenario = structuredClone(accepted.scenarios[0]);
  accepted.scenarios.push({ ...scenario, id: "s_new", name: "New" });
  assert.equal(new IssueManager().analyze(accepted).issues.find(issue => issue.id === gap.id).decision.reopened, "evidence",
    "The rule now also applies in a scenario nobody reviewed");
});

test("one grouped decision creates one accepted work item that lists every element", () => {
  const doc = ruleDoc();
  const gaps = ofKind(doc, "Edge_must_have_data");
  assert.equal(gaps.length, 2);
  const sections = findingSections(filterFindings(Object.values(states(doc)), DEFAULT_FINDINGS_FILTER, null), "untriaged");
  assert.deepEqual(sections.find(section => section.id === "gap").entries.find(entry =>
    entry.members[0].issue.kind === "Edge_must_have_data").members.length, 2);
  assert.ok(sections.find(section => section.id === "unrated").entries.some(entry =>
    entry.members[0].issue.kind === "Edge_auth_not_accepted"), "An unrated policy conflict is not filed as a diagram gap");
  const next = decideFindings(doc, refs(gaps), { outcome: "fix", workItemType: "Task", severity: "medium" }, stamp);
  assert.equal(next.workItems.length, doc.workItems.length + 1);
  const item = next.workItems.at(-1);
  assert.equal(item.severity, "3 - Medium");
  assert.equal(workItemEligibility(item, {}), "eligible");
  for (const gap of gaps) assert.ok(item.description.includes(gap.targetId) && item.description.includes(gap.id));
  for (const issue of ofKind(next, "Edge_must_have_data")) {
    assert.equal(issue.status, "Active", "Work is planned, not proven complete");
    assert.equal(issue.decision.workItemId, item.id);
  }
  const severe = rateFindings(doc, refs([gaps[1]]), "critical");
  const entry = findingSections(Object.values(states(severe)).filter(record => !record.review.decided), "untriaged")
    .find(section => section.id === "gap").entries[0];
  assert.equal(entry.severity, "critical", "Grouping shows its most severe member first");
  const deleted = { ...next, workItems: [] };
  assert.match(states(deleted)[gaps[0].id].review.note, /linked work item was deleted/);
  assert.throws(() => keepDecision(doc, refs(gaps), 1), /no earlier decision/);
});

test("invalid decisions reject before changing the model; manual reopen keeps the record", () => {
  const doc = rerun(base(), "s_primary", 1, [response("one", "Concern"), response("two", "Second")]);
  const before = structuredClone(doc);
  assert.throws(() => decideFindings(doc, ai("missing"), dismiss, stamp), /no longer available/);
  assert.throws(() => decideFindings(doc, ai("one"), { outcome: "accept-risk", reason: " ", owner: "Dana" }, stamp), /reason and an owner/);
  assert.throws(() => decideFindings(doc, [...ai("one"), ...ai("two")],
    { outcome: "fix", workItemType: "Bug", severity: "high" }, stamp), /separate work item/);
  assert.deepEqual(doc, before);
  const reopened = reopenFindings(decideFindings(doc, ai("one"), dismiss, stamp), ai("one")).findings[0];
  assert.equal(reopened.status, "Active");
  assert.match(reviewState(reopened, new Set()).note, /earlier decision was Not an issue/);
  const external = { ...decideFindings(doc, ai("one"), dismiss, stamp).findings[0], status: "Active" };
  assert.equal(reviewState(external, new Set()).decided, false, "An older client that reactivates a finding is respected");
});

test("decisions and severity survive native files and synthetic peers; malformed values reject", t => {
  let doc = rerun(ruleDoc(), IDS.scenario, 1, [response("one", "Concern", { references: [{ kind: "node", id: IDS.target, label: "" }] })]);
  doc = decideFindings(doc, ai("one"), { outcome: "accept-risk", reason: "Lab", owner: "Dana" }, stamp);
  doc = decideFindings(doc, refs(ofKind(doc, "Edge_must_have_data")), { outcome: "fix", workItemType: "Bug", severity: "low" }, stamp);
  doc = normalizeDoc(doc);
  assert.deepEqual(normalizeDoc(JSON.parse(JSON.stringify(doc))), doc);
  const left = createYShape(), right = createYShape();
  t.after(() => [left, right].forEach(shape => shape.ydoc.destroy()));
  reconcileLocalToY(left, doc);
  Y.applyUpdate(right.ydoc, Y.encodeStateAsUpdate(left.ydoc));
  const remote = buildDocFromY(right);
  assert.deepEqual(remote.findings, doc.findings);
  assert.deepEqual([...remote.issues].sort((a, b) => a.id.localeCompare(b.id)), [...doc.issues].sort((a, b) => a.id.localeCompare(b.id)));
  for (const change of [
    value => { value.issues[0].severity = "urgent"; },
    value => { value.issues[0].decision = { outcome: "ignore", decidedAt: 1 }; },
    value => { value.issues[0].decision = { outcome: "fix", decidedAt: -1 }; },
    value => { value.findings[0].decision.dismissal = "noise"; },
    value => { value.findings[0].analyzed.scenarioId = ""; },
  ]) {
    const invalid = structuredClone(doc);
    change(invalid);
    assert.throws(() => normalizeDoc(invalid), /[Ff]inding/);
  }
});
