import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { autosaveKey, modelFixture } from "./fixture.mjs";
import { until } from "./harness.mjs";

export function findingsFixture() {
  const model = modelFixture();
  const note = (id, title, description, patch = {}) => ({
    id, title, description, origin: "authored-threat", justification: "The recorded control does not explain the intended protection.",
    targetKind: "node", targetId: "n_api", scenarioIds: ["s_primary"], status: "Active", createdAt: 1, replies: [], ...patch,
  });
  model.doc.issues = [
    { ...note("i_auth", "Tool API rejects the flow authentication", "The target policy does not accept this flow's method."),
      origin: undefined, justification: undefined, kind: "Edge_auth_not_accepted", targetKind: "edge", targetId: "e_request" },
    note("i_trace", "Trace readers can access customer identifiers", "STRIDE: Information disclosure\nTrace access needs owner review."),
    note("i_cross", "Retrieved content crosses the intended customer boundary", "STRIDE: Tampering, Information disclosure\nRecord which customer content is permitted."),
    note("i_unclassified", "The owner has not supplied a retention decision", "No retention decision has been recorded.", { justification: "" }),
    note("i_resolved", "Archive reader scope was too broad", "STRIDE: Information disclosure", { status: "Resolved", scenarioIds: ["s_archive"] }),
    { ...note("i_unknown", "A saved review lacks original source metadata", "Preserve the recorded observation."),
      origin: undefined, justification: undefined },
  ];
  model.doc.deviations = [{
    id: "dv_scope", key: "synthetic:retrieval-scope", kind: "other", title: "Retrieval index is absent from the model",
    description: "The approved synthetic comparison identified a missing index.", explanation: "The saved service inventory and model do not describe the same resources.",
    evidenceIds: ["synthetic-inventory-1"], scenarioIds: [], status: "Active", createdAt: 1, updatedAt: 1,
    targetKind: "node", targetId: "n_api",
  }];
  return model;
}

export const findingsPanel = page => page.locator("#ps-inspector-panel-findings");
export const findingCard = (page, id) => findingsPanel(page).locator(`.ps-finding-card[data-finding-id="${id}"]`);
export const findingDetail = page => findingsPanel(page).locator("[data-finding-detail]");
export async function openDraftDisclosure(page, summary) {
  const viewport = page.locator(".react-flow__viewport");
  const transform = () => viewport.evaluate(el => el.style.transform);
  const before = await transform();
  for (const [key, open] of [["Space", true], ["Space", false], ["Enter", true]]) {
    await summary.press(key);
    assert.deepEqual(await summary.evaluate(el => [el.parentElement.open, el === el.ownerDocument.activeElement]), [open, true]);
    assert.equal(await transform(), before, "Activating a disclosure does not pan the diagram");
  }
}
export async function savedReviewState(page) {
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  return page.evaluate(key => JSON.parse(localStorage.getItem(key)), autosaveKey);
}
async function load(page, model = findingsFixture()) {
  await page.locator("#ps-file-open-input").setInputFiles({
    name: "stride-review.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(model)),
  });
  await page.getByRole("combobox", { name: "Scenario", exact: true }).selectOption("");
  await until(() => page.locator(".react-flow__node-process").count().then(count => count === 3), "all review nodes measured");
  await until(() => page.evaluate(key => {
    window.dispatchEvent(new Event("pagehide"));
    return JSON.parse(localStorage.getItem(key)).doc.nodes.every(node => {
      const element = document.querySelector(`[data-id="${node.id}"] .ps-node`);
      return element && node.size?.width === element.offsetWidth && node.size?.height === element.offsetHeight;
    });
  }, autosaveKey), "stable review geometry");
  await page.getByRole("tab", { name: /^Findings\b/ }).click();
}

export async function offlineWorkDraft({ page }) {
  const model = findingsFixture();
  model.doc.issues.push({ ...model.doc.issues[1], id: "i_missing_auth", title: "Missing caller authentication",
    targetKind: "edge", targetId: "e_request", description: "No recorded caller authentication." });
  await load(page, model);
  await findingCard(page, "i_missing_auth").getByRole("button", { name: "Details", exact: true }).click();
  const card = findingDetail(page);
  const before = (await savedReviewState(page)).doc;
  const thread = findingsPanel(page).locator('[data-finding-editor="i_missing_auth"]');
  await thread.getByLabel("Local reviewer comment").fill("The retry owner still needs to confirm the caller.");
  await thread.getByRole("button", { name: "Post local comment" }).click();
  const commented = (await savedReviewState(page)).doc;
  const added = commented.issues.find(issue => issue.id === "i_missing_auth").replies.at(-1);
  assert.equal(added.text, "The retry owner still needs to confirm the caller.");
  assert.deepEqual(commented, { ...before, issues: before.issues.map(issue => issue.id === "i_missing_auth"
    ? { ...issue, replies: [...issue.replies, added] } : issue) });
  await card.getByRole("button", { name: "Fix", exact: true }).click();
  assert.equal(await card.getByText("Suggest fix", { exact: true }).count(), 0);
  const fix = "Verify the retry caller with the receiver owner.";
  await card.getByRole("textbox", { name: "Proposed fix", exact: true }).fill(fix);
  const create = card.getByRole("button", { name: "Create Task" });
  assert.equal(await create.isDisabled(), true);
  await card.locator(".ps-finding-repair").getByLabel("Severity", { exact: true }).selectOption("medium");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  assert.equal(await create.isDisabled(), true);
  await card.getByRole("button", { name: "Refresh draft" }).click();
  assert.equal(await card.getByRole("textbox", { name: "Proposed fix", exact: true }).inputValue(), fix);
  await create.click();
  const after = (await savedReviewState(page)).doc;
  assert.deepEqual(after.edges, before.edges);
  const issue = after.issues.find(i => i.id === "i_missing_auth");
  assert.equal(issue.status, "Active");
  assert.equal(issue.decision.workItemId, after.workItems.at(-1).id);
  assert.deepEqual(issue.replies, [], "Creating Work never posts a comment");
  assert.equal(issue.reviewerFields.fix, fix);
  assert.equal(after.workItems.at(-1).submission, undefined);
  await page.getByRole("button", { name: /^Undo/ }).click();
  assert.deepEqual((await savedReviewState(page)).doc, before);
}

export function registerFindingsContracts({ getHarness }) {
  test("regression: offline repair keeps unknown authentication blank and creates only explicitly confirmed Work", () =>
    getHarness().run("regression: offline unknown caller contract", offlineWorkDraft));

  test("regression: saved analysis context is available offline without putting results on the AI launcher", async () => {
    await getHarness().run("regression: offline review output routing", async ({ page }) => {
      const model = findingsFixture();
      model.doc.findingAnalysis = { id: "fa_offline", scenarioId: "s_primary", scenarioName: "Primary",
        createdAt: 1234, answer: "Retained assessment.", openQuestions: ["Who owns retention?"] };
      await load(page, model);
      const before = await savedReviewState(page);
      await page.getByRole("tab", { name: "AI Assistant", exact: true }).click();
      const host = page.locator(".ps-assistant-host");
      assert.equal(await host.getByRole("button", { name: "Analyze model", exact: true }).isDisabled(), true);
      assert.doesNotMatch(await host.innerText(), /Retained assessment|Who owns retention|Analysis snapshot|Recommended actions/);
      await host.getByRole("button", { name: "Open Review Comment", exact: true }).click();
      assert.equal(await findingsPanel(page).locator("[data-output]").count(), 0);
      const output = page.getByRole("tabpanel", { name: /^Review Comment\b/ }).locator('[data-output="analysis"]');
      await output.locator("summary").click();
      await output.getByText("Retained assessment.", { exact: true }).waitFor();
      await output.getByText("Who owns retention?", { exact: true }).waitFor();
      const after = await savedReviewState(page);
      for (const field of ["doc", "past", "future"]) assert.deepEqual(after[field], before[field]);
    });
  });
  test("regression: Findings cards offer the same decisions and focus exact targets without action bubbling", async () => {
    await getHarness().run("regression: Findings card action parity", async ({ page, observations }) => {
      const model = findingsFixture();
      model.doc.nodes[0].title = model.doc.nodes[1].title = "Repeated service";
      model.doc.issues.find(issue => issue.id === "i_unknown").title = model.doc.issues.find(issue => issue.id === "i_trace").title;
      model.doc.issues.find(issue => issue.id === "i_trace").replies = [{ id: "reply_card", text: "Keep until explicitly deleted.", createdAt: 1 }];
      const target = { kind: "node", id: "n_client", label: "Repeated service" };
      model.doc.findings = [{
        id: "ai_card", title: "Caller identity has not been verified", category: "Spoofing", severity: "high", status: "Active",
        rationale: "The synthetic caller's identity is not established by the recorded control.",
        recommendation: "Confirm the receiver validates the intended caller.",
        references: [target], focusReference: target, issueReference: target,
      }];
      model.doc.findingAnalysis = { id: "fa_cards", scenarioId: "s_primary", scenarioName: "Primary",
        createdAt: 1234, answer: "Synthetic card interaction review." };
      await load(page, model);
      const panel = findingsPanel(page);
      for (const id of ["ai_card", "i_auth", "i_trace"]) {
        assert.deepEqual(await findingCard(page, id).locator(".ps-finding-card-actions button").allTextContents(),
          ["Details", "Fix", "Accept risk"], "Only new decisions appear; comments and AI are not required");
      }
      assert.deepEqual(await findingCard(page, "dv_scope").locator(".ps-finding-card-actions button").allTextContents(),
        ["Details", "Explain"], "Deviation source capabilities stay explanation-only");
      await page.getByRole("button", { name: "Pin inspector tab", exact: true }).click();
      const beforeFocus = await savedReviewState(page);
      const ai = findingCard(page, "ai_card");
      await ai.getByText(/^Why:/).click();
      await until(() => page.locator('.react-flow__node-process[data-id="n_client"]').getAttribute("class").then(value => /\bselected\b/.test(value)),
        "Clicking the card body focuses the exact target, not its identically named twin");
      assert.equal(await page.getByRole("tab", { name: /^Findings\b/ }).getAttribute("aria-selected"), "true");
      assert.equal(await ai.getByRole("button", { name: /^Focus finding:/ }).getAttribute("aria-pressed"), "true");
      assert.equal(await page.locator(".ps-review-return").count(), 0, "Pinned card focus has no competing detail route");
      const details = ai.getByRole("button", { name: "Details", exact: true });
      await details.click();
      await findingDetail(page).getByRole("heading", { name: "What was found", exact: true }).waitFor();
      await page.getByRole("button", { name: "Back to Findings", exact: true }).click();
      await until(() => details.evaluate(control => control === control.ownerDocument.activeElement), "Details returns to its own card action");
      const afterFocus = await savedReviewState(page);
      for (const field of ["doc", "past", "future"]) assert.deepEqual(afterFocus[field], beforeFocus[field], field);
      await panel.getByRole("button", { name: "Collapse", exact: true }).click();
      await ai.scrollIntoViewIfNeeded();
      if (process.env.SDS_TEST_OUTPUT_DIR) {
        observations.cardScreenshot = "findings-card-actions.png";
        await page.screenshot({ path: resolve(process.env.SDS_TEST_OUTPUT_DIR, observations.cardScreenshot) });
      }

      await page.getByRole("button", { name: "Unpin inspector tab", exact: true }).click();
      const issue = findingCard(page, "i_trace");
      const issueFocus = issue.getByRole("button", { name: /^Focus finding:/ });
      await issueFocus.focus();
      await page.keyboard.press("Enter");
      await until(() => page.locator('.react-flow__node-process[data-id="n_api"]').getAttribute("class").then(value => /\bselected\b/.test(value)),
        "Unpinned finding activation selects its exact diagram target");
      assert.equal(await panel.isVisible(), true);
      assert.equal(await issueFocus.evaluate(button => button === button.ownerDocument.activeElement), true);
      assert.equal(await page.locator(".ps-review-return").count(), 0);
      await page.locator('.react-flow__node-process[data-id="n_api"] .ps-node-title').click();
      await page.getByRole("tabpanel", { name: "Properties", exact: true }).waitFor();
      await page.getByRole("button", { name: "Back to Findings", exact: true }).click();
      const beforeDecision = await savedReviewState(page);
      await issue.getByRole("button", { name: "Accept risk", exact: true }).click();
      await issue.getByLabel("Reason", { exact: true }).fill("");
      await issue.getByLabel("Risk owner").fill("");
      await issue.getByRole("button", { name: "Save accepted risk" }).click();
      await issue.waitFor({ state: "detached" });
      const decided = await savedReviewState(page);
      const { decision } = decided.doc.issues.find(item => item.id === "i_trace");
      assert.deepEqual([decision.outcome, decision.reason, decision.owner], ["accept-risk", "", ""]);
      assert.deepEqual(decided.doc, { ...beforeDecision.doc, issues: beforeDecision.doc.issues.map(item =>
        item.id === "i_trace" ? { ...item, status: "Resolved", decision } : item) }, "A same-title finding is never changed too");
      assert.deepEqual(decided.view, beforeDecision.view, "A decision never acts like a card-focus click");
      assert.equal(decided.past.length, beforeDecision.past.length + 1);
      await until(() => findingCard(page, "i_cross").getByRole("button", { name: /^Focus finding:/ })
        .evaluate(control => control === control.ownerDocument.activeElement), "A decided card leaves focus on the next record");
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      assert.deepEqual((await savedReviewState(page)).doc, beforeDecision.doc);
      await page.getByRole("tab", { name: /^Findings\b/ }).click();

      let confirm = false;
      const dialogs = [], unexpected = [];
      page.removeAllListeners("dialog");
      page.on("dialog", async dialog => {
        if (dialog.type() !== "confirm" || dialog.message() !== "Delete this finding and its replies?") {
          unexpected.push(dialog.message()); await dialog.dismiss(); return;
        }
        dialogs.push(dialog.message());
        await (confirm ? dialog.accept() : dialog.dismiss());
      });
      for (const id of ["ai_card", "i_auth"]) {
        await findingCard(page, id).getByRole("button", { name: "Details", exact: true }).click();
        assert.equal(await findingDetail(page).getByRole("button", { name: "Delete", exact: true }).count(), 0,
          "Generated findings are dismissed with a reason, because deleting them only brings them back");
        await page.getByRole("button", { name: "Back to Findings", exact: true }).click();
      }
      await issue.getByRole("button", { name: "Details", exact: true }).click();
      const remove = findingDetail(page).getByRole("button", { name: "Delete", exact: true });
      const beforeCancel = await savedReviewState(page);
      await remove.click();
      const afterCancel = await savedReviewState(page);
      for (const field of ["doc", "past", "future", "view"]) assert.deepEqual(afterCancel[field], beforeCancel[field]);
      confirm = true;
      await remove.click();
      await until(() => findingDetail(page).getAttribute("data-finding-id").then(id => id === "i_cross"), "Delete moves to the next finding");
      const deleted = await savedReviewState(page);
      assert.deepEqual(deleted.doc, { ...beforeCancel.doc, issues: beforeCancel.doc.issues.filter(item => item.id !== "i_trace") });
      assert.ok(deleted.doc.issues.some(item => item.id === "i_unknown"), "A same-title finding is never substituted or deleted");
      assert.equal(dialogs.length, 2);
      assert.deepEqual(unexpected, []);
      observations.actions = "Card-body exact focus; independent decisions; authored-only Delete; cancel/Undo; source capability parity.";
    });
  });

  test("regression: STRIDE Findings cells filter the one shared list without model or history changes", async () => {
    await getHarness().run("regression: STRIDE Findings counts and filters", async ({ page }) => {
      await load(page);
      const before = await savedReviewState(page);
      const panel = findingsPanel(page);
      assert.equal(await panel.getByLabel("Findings scope").inputValue(), "all");
      const view = name => panel.getByRole("group", { name: "Findings view" }).getByRole("button", { name: new RegExp(`^${name}`) });
      assert.equal(await view("Needs triage").getAttribute("aria-pressed"), "true");
      assert.equal(await view("Needs triage").textContent(), "Needs triage (5)", "Explain-only deviations are listed but not counted");
      assert.equal(await panel.locator("tbody tr").count(), 7);
      assert.equal(await panel.locator(".ps-finding-card").count(), 6);
      assert.equal(await panel.getByRole("columnheader", { name: "Service-model deviations", exact: true }).count(), 1);
      assert.equal(await panel.getByRole("columnheader", { name: /OWASP|CRA/ }).count(), 0);
      assert.match(await panel.innerText(), /A zero is not a security pass/);
      assert.match(await panel.innerText(), /No AI analysis is retained/);
      const cell = panel.getByRole("button", { name: "STRIDE Information disclosure, Saved notes / issues: 2 findings", exact: true });
      await cell.click();
      assert.deepEqual((await panel.locator(".ps-finding-card").evaluateAll(rows => rows.map(row => row.dataset.findingId))).sort(), ["i_cross", "i_trace"]);
      assert.equal(await cell.getAttribute("aria-pressed"), "true");
      await panel.getByLabel("Search findings", { exact: true }).fill("Trace");
      await panel.getByRole("button", { name: "STRIDE Information disclosure, Saved notes / issues: 1 finding", exact: true }).click();
      await panel.getByRole("button", { name: "Clear selected evidence count", exact: true }).click();
      assert.equal(await panel.locator("[data-findings-results]").evaluate(async heading => {
        await new Promise(resolve => requestAnimationFrame(resolve));
        return heading === heading.ownerDocument.activeElement;
      }), true, "Clearing the evidence count returns focus to the results");
      assert.equal(await panel.getByLabel("Search findings", { exact: true }).inputValue(), "Trace");
      assert.equal(await view("Needs triage").getAttribute("aria-pressed"), "true");
      assert.equal(await panel.locator(".ps-finding-card").count(), 1);
      await panel.getByLabel("Search findings", { exact: true }).fill("");
      await until(() => panel.locator(".ps-finding-card").count().then(count => count === 6), "clearing search restores all findings");
      await panel.getByRole("button", { name: "Hide zero rows", exact: true }).click();
      assert.equal(await panel.locator("tbody tr").count(), 4);
      await panel.getByRole("button", { name: "Show all category rows", exact: true }).click();
      assert.equal(await panel.locator("tbody tr").count(), 7);
      await panel.getByRole("button", { name: "Collapse", exact: true }).click();
      assert.equal(await panel.getByRole("table").isVisible(), false);
      assert.equal(await panel.locator(".ps-finding-card").count(), 6);
      await panel.getByRole("button", { name: "Show STRIDE evidence", exact: true }).click();
      await panel.getByLabel("Findings scope").selectOption("current");
      assert.equal(await panel.locator(".ps-finding-card").count(), 0);
      await panel.getByRole("status").filter({ hasText: "No current scenario is selected" }).waitFor();
      await panel.getByLabel("Findings scope").selectOption("scenario:s_archive");
      assert.equal(await panel.locator(".ps-finding-card").count(), 1, "Model-wide deviation");
      await view("Triaged").click();
      assert.equal(await panel.locator(".ps-finding-card").getAttribute("data-finding-id"), "i_resolved");
      await view("Needs triage").click();
      await panel.getByLabel("Findings source").selectOption("service");
      assert.equal(await panel.locator(".ps-finding-card").count(), 1);
      await panel.getByRole("button", { name: "STRIDE Unclassified, Service-model deviations: 1 finding", exact: true }).click();
      await findingCard(page, "dv_scope").getByRole("button", { name: "Details", exact: true }).click();
      await findingDetail(page).getByRole("heading", { name: "What was found", exact: true }).waitFor();
      assert.match(await findingDetail(page).innerText(), /Unclassified/);
      for (const action of ["Fix", "Accept risk", "Not an issue", "Reopen", "Delete"]) {
        assert.equal(await findingDetail(page).getByRole("button", { name: action, exact: true }).count(), 0,
          "The common detail must preserve the deviation explanation-only workflow");
      }
      await findingDetail(page).getByRole("button", { name: "Explain and view source details", exact: true }).waitFor();
      const after = await savedReviewState(page);
      assert.deepEqual(after.doc, before.doc);
      assert.deepEqual(after.past, before.past);
      assert.deepEqual(after.future, before.future);
      assert.deepEqual(after.view, before.view);
    });
  });

  test("regression: STRIDE Findings detail and nested Back restore exact scope, filters, focus and scroll", async () => {
    await getHarness().run("regression: STRIDE Findings nested Back", async ({ page }) => {
      const model = findingsFixture();
      model.doc.nodes[0].title = model.doc.nodes[1].title = "Repeated service";
      await load(page, model);
      const scenario = page.getByRole("combobox", { name: "Scenario", exact: true });
      await scenario.selectOption("s_archive");
      await page.locator('.react-flow__node-process[data-id="n_archive"]').click();
      await page.locator('button[aria-controls="ps-command-menu-filter"]').click();
      await page.getByLabel("Search", { exact: true }).fill("Archive");
      await page.getByRole("button", { name: "Apply", exact: true }).click();
      await page.getByRole("tab", { name: /^Findings\b/ }).click();
      const panel = findingsPanel(page);
      await panel.getByLabel("Search findings", { exact: true }).fill("Trace");
      await panel.getByRole("button", { name: "STRIDE Information disclosure, Saved notes / issues: 1 finding", exact: true }).click();
      const title = findingCard(page, "i_trace").getByRole("button", { name: "Details", exact: true });
      await title.focus();
      const scroll = await panel.locator(".ps-findings").evaluate(element => element.scrollTop);
      const before = await savedReviewState(page);
      await title.click();
      const detail = findingDetail(page);
      for (const section of ["What was found", "Why it matters", "What to do next", "STRIDE classification"]) {
        await detail.getByRole("heading", { name: section, exact: true }).waitFor();
      }
      const target = detail.getByRole("button", { name: /^View affected element:/ });
      await target.click();
      await until(() => page.locator('.react-flow__node-process[data-id="n_api"]').getAttribute("class").then(value => /\bselected\b/.test(value)), "exact target not its title twin");
      await detail.getByRole("heading", { name: "Trace readers can access customer identifiers" }).waitFor();
      assert.deepEqual((await savedReviewState(page)).view.filter, before.view.filter, "A preview reveals a filtered target without clearing filters");
      assert.equal(await target.evaluate(control => control === control.ownerDocument.activeElement), true);
      await page.locator('.react-flow__node-process[data-id="n_api"] .ps-node-title').click();
      await page.getByRole("tabpanel", { name: "Properties", exact: true }).waitFor();
      await page.getByRole("button", { name: "Back to finding", exact: true }).click();
      await until(() => target.evaluate(element => element === element.ownerDocument.activeElement), "common-detail target focus restored");
      assert.equal(await scenario.inputValue(), "s_archive");
      await page.getByRole("button", { name: "Back to Findings", exact: true }).click();
      await until(() => title.evaluate(element => element === element.ownerDocument.activeElement), "original list control focus restored");
      assert.equal(await panel.getByLabel("Search findings", { exact: true }).inputValue(), "Trace");
      assert.equal(await panel.getByRole("button", { name: "STRIDE Information disclosure, Saved notes / issues: 1 finding", exact: true }).getAttribute("aria-pressed"), "true");
      assert.ok(Math.abs(await panel.locator(".ps-findings").evaluate(element => element.scrollTop) - scroll) <= 2);
      const after = await savedReviewState(page);
      for (const field of ["doc", "past", "future", "view"]) assert.deepEqual(after[field], before[field], field);
      await title.click();
      const editor = panel.locator('[data-finding-editor="i_trace"]');
      await editor.getByPlaceholder("Reply…").fill("Unsent exact reply");
      await page.getByRole("button", { name: "Back to Findings", exact: true }).click();
      await title.click();
      assert.equal(await editor.getByPlaceholder("Reply…").inputValue(), "Unsent exact reply", "Leaving a finding keeps its draft");
      await editor.getByRole("button", { name: "Edit", exact: true }).click();
      await editor.getByLabel("Title", { exact: true }).fill("Revised trace finding");
      await editor.getByRole("button", { name: "Save", exact: true }).click();
      await detail.getByRole("heading", { name: "Revised trace finding", exact: true }).waitFor();
      await detail.getByRole("button", { name: "Findings list", exact: true }).click();
      // The list takes focus on the next frame. Clearing the search before then can lose the keystroke.
      await until(() => panel.locator("[data-findings-results]").evaluate(heading => heading === heading.ownerDocument.activeElement), "returning to the list focuses the results");
      await panel.getByLabel("Search findings", { exact: true }).fill("");
      await findingCard(page, "dv_scope").getByRole("button", { name: "Details", exact: true }).click();
      await detail.getByRole("button", { name: "Explain and view source details", exact: true }).click();
      const deviation = page.locator('#ps-inspector-panel-deviations [data-review-id="dv_scope"]');
      await deviation.getByRole("button", { name: "Explain", exact: true }).click();
      await deviation.getByLabel(/^Explanation/).fill("Retain this unsent explanation.");
      await page.getByRole("button", { name: "Back to finding", exact: true }).click();
      await detail.getByRole("button", { name: "Explain and view source details", exact: true }).click();
      assert.equal(await deviation.getByLabel(/^Explanation/).inputValue(), "Retain this unsent explanation.");
    });
  });

  test("regression: creating or linking grouped Work keeps member ratings unless explicitly changed, including Undo and Redo", async () => {
    await getHarness().run("regression: grouped Work rating intent", async ({ page }) => {
      const model = findingsFixture(), primary = model.doc.scenarios[0];
      primary.edgeRequestData = {}; primary.edgeResponseData = {};
      model.doc.workItems.push({ id: "wi_pending", title: "Review payloads", description: "Existing engineer-owned instructions",
        decision: "pending", link: "", severity: "4 - Low", workItemType: "Task" });
      // Same rule in three flows: High, Low and a newly generated unrated member.
      for (const [targetId, severity] of [["e_parallel", "high"], ["e_archive", "low"]]) {
        model.doc.issues.push({ id: `i_${targetId}`, targetKind: "edge", targetId, severity, status: "Active",
          title: "Earlier rule wording", description: "", kind: "Edge_must_have_data", scenarioIds: [], replies: [], createdAt: 1 });
      }
      await load(page, model);
      await page.locator('button[aria-controls="ps-command-menu-review"]').click();
      await page.getByRole("menuitem", { name: "Analyze", exact: true }).click();
      const group = findingsPanel(page).locator('[data-finding-section="gap"] .ps-finding-group').filter({ hasText: "Edge has no data attached" });
      await group.waitFor();
      const before = await savedReviewState(page);
      const members = before.doc.issues.filter(i => i.kind === "Edge_must_have_data");
      assert.deepEqual(new Set(members.map(i => i.severity)), new Set(["high", "low", undefined]));
      const ids = new Set(members.map(i => i.id));
      for (const [action, override] of [["link"], ["link", "high"], ["create"], ["create", "medium"]]) {
        await group.getByRole("button", { name: `Fix all ${ids.size}`, exact: true }).click();
        await openDraftDisclosure(page, group.getByText(`${ids.size} linked findings`, { exact: true }));
        const header = group.getByLabel(/Edge has no data attached.*Mixed ratings, highest High\. Edit finding details/);
        await header.press("Space");
        const rating = group.getByRole("combobox", { name: "Severity", exact: true });
        assert.equal(await rating.inputValue(), "", "The displayed group maximum is not an explicit member rating");
        if (override) await rating.selectOption(override);
        if (action === "link") {
          await openDraftDisclosure(page, group.getByText("Link existing Work instead", { exact: true }));
          await group.getByLabel("Existing work item").selectOption("wi_pending");
          await group.getByRole("button", { name: "Link selected item", exact: true }).click();
        } else {
          await group.getByRole("button", { name: "Create Task", exact: true }).click();
        }
        await group.waitFor({ state: "detached" });
        const after = await savedReviewState(page);
        assert.equal(after.past.length, before.past.length + 1);
        const work = after.doc.workItems.at(-1);
        assert.equal(after.doc.workItems.length, before.doc.workItems.length + (action === "create" ? 1 : 0));
        assert.deepEqual(after.doc.workItems.slice(0, before.doc.workItems.length), before.doc.workItems, "Existing Work is unchanged");
        if (action === "create") assert.deepEqual([work.workItemType, work.severity], ["Task", override ? "3 - Medium" : "2 - High"]);
        for (const i of before.doc.issues) {
          const saved = after.doc.issues.find(result => result.id === i.id);
          if (!ids.has(i.id)) { assert.deepEqual(saved, i); continue; }
          assert.equal(saved.decision.workItemId, action === "create" ? work.id : "wi_pending");
          assert.equal(saved.severity, override ?? i.severity);
        }
        await page.getByRole("button", { name: "Undo", exact: true }).click();
        assert.deepEqual((await savedReviewState(page)).doc, before.doc);
        await page.getByRole("button", { name: "Redo", exact: true }).click();
        assert.deepEqual((await savedReviewState(page)).doc, after.doc);
        await page.getByRole("button", { name: "Undo", exact: true }).click();
      }
    });
  });

  test("regression: grouped analyzer findings take one decision, Work links back and Next walks the queue", async () => {
    await getHarness().run("regression: grouped triage and Next", async ({ page, observations }) => {
      const model = findingsFixture();
      model.doc.issues = model.doc.issues.filter(issue => ["i_trace", "i_cross"].includes(issue.id));
      model.doc.deviations = [];
      await load(page, model);
      await page.locator('button[aria-controls="ps-command-menu-review"]').click();
      assert.equal(await page.getByRole("menuitem", { name: /^Issues/ }).count(), 0, "Findings is the only review list");
      await page.getByRole("menuitem", { name: "Analyze", exact: true }).click();
      const panel = findingsPanel(page);
      const group = panel.locator('[data-finding-section="gap"] .ps-finding-group').filter({ hasText: "Edge has no data attached" });
      await group.waitFor();
      const before = await savedReviewState(page);
      const affected = before.doc.issues.filter(issue => issue.kind === "Edge_must_have_data");
      assert.ok(affected.length > 1);
      await group.getByRole("button", { name: `Fix all ${affected.length}`, exact: true }).click();
      assert.equal(await group.getByRole("button", { name: "Create Task", exact: true }).isDisabled(), true, "Work needs a severity");
      await group.getByLabel("Severity", { exact: true }).selectOption("medium");
      await group.getByRole("button", { name: "Create Task", exact: true }).click();
      await group.waitFor({ state: "detached" });
      const fixed = await savedReviewState(page);
      assert.equal(fixed.doc.workItems.length, before.doc.workItems.length + 1, "One decision creates one work item");
      assert.equal(fixed.past.length, before.past.length + 1);
      const work = fixed.doc.workItems.at(-1);
      assert.deepEqual([work.decision, work.workItemType, work.severity], ["accepted", "Task", "3 - Medium"]);
      assert.ok(fixed.doc.issues.filter(issue => issue.kind === "Edge_must_have_data")
        .every(issue => issue.decision.workItemId === work.id && issue.status === "Active" && issue.severity === "medium"));
      await page.locator('button[aria-controls="ps-command-menu-review"]').click();
      await page.getByRole("menuitem", { name: "Analyze", exact: true }).click();
      assert.equal(await group.count(), 0, "Running Analyze again does not bring back decided findings");
      assert.deepEqual((await savedReviewState(page)).doc.issues, fixed.doc.issues);

      const queue = await panel.locator("[data-finding-entry]").evaluateAll(rows => rows.map(row => row.dataset.findingId));
      await panel.locator("[data-finding-details]").first().click();
      const detail = findingDetail(page), review = detail.getByRole("group", { name: "Review decision" });
      for (const [index, id] of queue.entries()) {
        await until(() => detail.getAttribute("data-finding-id").then(value => value === id), `Next opens ${id}`);
        await review.getByText(`${index + 1} of ${queue.length}`, { exact: true }).waitFor();
        if (index < queue.length - 1) await review.getByRole("button", { name: "Next", exact: true }).click();
      }
      assert.equal(await review.getByRole("button", { name: "Next", exact: true }).isDisabled(), true);
      await page.getByRole("button", { name: "Back to Findings", exact: true }).click();
      await until(() => page.evaluate(id => document.activeElement?.closest("[data-finding-entry]")?.dataset.findingId === id, queue.at(-1)),
        "Back returns to the finding being read, not where the visit began");

      await panel.getByRole("button", { name: /^Triaged/ }).click();
      await panel.locator('[data-finding-section="fix"]').getByRole("button", { name: "Open work item", exact: true }).click();
      const card = page.locator(`#ps-inspector-panel-work [data-review-id="${work.id}"]`);
      const lastMember = affected.at(-1);
      await card.getByRole("button", { name: new RegExp(lastMember.id) }).click();
      await detail.getByRole("heading", { name: "Edge has no data attached", exact: true }).waitFor();
      assert.equal(await detail.getAttribute("data-finding-id"), lastMember.id);
      await page.getByRole("button", { name: "Back to Work", exact: true }).click();
      page.removeAllListeners("dialog");
      page.on("dialog", dialog => dialog.accept());
      await card.getByRole("button", { name: /^Delete work item/ }).click();
      await page.getByRole("tab", { name: /^Findings\b/ }).click();
      await page.locator(".ps-findings").getByRole("button", { name: "Findings list", exact: true }).click();
      await panel.getByRole("button", { name: /^Needs triage/ }).click();
      await group.getByText(/linked work item was deleted/).waitFor();
      observations.queue = queue;
    });
  });

  test("usability: STRIDE Findings retain one mounted list in narrow, floating and popup inspectors", async () => {
    await getHarness().run("usability: STRIDE Findings presentations", async ({ page, context, observations }) => {
      await load(page);
      const panel = findingsPanel(page);
      await panel.getByLabel("Search findings", { exact: true }).fill("Trace");
      await panel.evaluate(element => { element.dataset.identity = "same-findings"; });
      await page.getByRole("combobox", { name: "Inspector display", exact: true }).selectOption("floating");
      assert.equal(await panel.getAttribute("data-identity"), "same-findings");
      const pending = context.waitForEvent("page");
      await page.getByRole("combobox", { name: "Inspector display", exact: true }).selectOption("window");
      const child = await pending;
      assert.equal(await findingsPanel(child).getByLabel("Search findings", { exact: true }).inputValue(), "Trace");
      const title = findingCard(child, "i_trace").getByRole("button", { name: "Details", exact: true });
      await title.focus();
      await child.keyboard.press("Enter");
      await findingDetail(child).getByRole("button", { name: /^View affected element:/ }).click();
      assert.equal(await findingDetail(child).isVisible(), true, "Preview in the main canvas leaves the popup on the same detail");
      await child.getByRole("button", { name: "Back to Findings", exact: true }).click();
      await until(() => title.evaluate(element => element === element.ownerDocument.activeElement), "popup Back focus");
      await child.close();
      assert.equal(await panel.getAttribute("data-identity"), "same-findings");
      for (const viewport of [{ width: 1366, height: 900 }, { width: 768, height: 600 }, { width: 320, height: 480 }]) {
        await page.setViewportSize(viewport);
        await panel.getByLabel("Search findings", { exact: true }).fill("");
        const headers = await panel.getByRole("columnheader").allTextContents();
        assert.ok(headers.includes("Service-model deviations"));
        await panel.getByRole("button", { name: "Hide zero rows", exact: true }).focus();
        await page.keyboard.press("Enter");
        await panel.getByRole("button", { name: "Show all category rows", exact: true }).click();
        await panel.getByRole("button", { name: /^Findings \(\d+\)$/ }).click();
        await findingCard(page, "i_trace").getByRole("button", { name: "Details", exact: true }).focus();
        await page.keyboard.press("Enter");
        const detail = findingDetail(page);
        await detail.getByRole("heading", { name: "What to do next", exact: true }).scrollIntoViewIfNeeded();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
        await page.getByRole("button", { name: "Back to Findings", exact: true }).click();
        if (process.env.SDS_TEST_OUTPUT_DIR) {
          const name = `stride-findings-${viewport.width}x${viewport.height}.png`;
          await page.screenshot({ path: resolve(process.env.SDS_TEST_OUTPUT_DIR, name) });
          observations[`${viewport.width}x${viewport.height}`] = name;
        }
      }
    });
  });
}
