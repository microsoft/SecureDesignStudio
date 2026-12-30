import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { autosaveKey, modelFixture, unavailableIssueFixture, unavailableCatalogFixture, catalogSnapshotFixture, catalogReferenceSnapshot } from "./fixture.mjs";
import { startHarness, until } from "./harness.mjs";
import { registerAuthenticationContracts } from "./authentication-contracts.mjs";
import { registerAssistantLayoutContracts } from "./assistant-layout-contracts.mjs";
import { registerFindingsContracts } from "./findings-contracts.mjs";
import { registerClassificationContracts } from "./classification-contracts.mjs";
import { registerClassificationEditorContracts } from "./classification-editor-contracts.mjs";
import { registerLibraryContracts } from "./libraries-contracts.mjs";
import { registerEndpointContracts } from "./endpoint-contracts.mjs";
import { registerAuthenticationExtractionContracts } from "./authentication-extraction-contracts.mjs";
import { registerNodeMetadataContracts } from "./node-metadata-contracts.mjs";
import { registerInventoryContracts } from "./inventory-contracts.mjs";
import { registerTaxonomyContracts } from "./taxonomy-contracts.mjs";
import { registerPmexpContracts } from "./pmexp-contracts.mjs";
import { registerJsonImportContracts } from "./json-import-contracts.mjs";
import { registerProvenanceContracts } from "./provenance-contracts.mjs";
import { registerDfdContracts } from "./dfd-contracts.mjs";
import { registerTm7Contracts } from "./tm7-contracts.mjs";
import { registerTextAnnotationContracts } from "./text-annotation-contracts.mjs";
import { registerThreatNoteContracts } from "./threat-note-contracts.mjs";
import { registerSampleContracts } from "./sample-contracts.mjs";
import { registerDesignerContracts } from "./designer-contracts.mjs";
import { registerAiGuidanceContracts } from "./ai-guidance-contracts.mjs";
import { registerFirstRunContracts } from "./first-run-contracts.mjs";
import { unzipSync, strFromU8 } from "fflate";
import { DOMParser } from "@xmldom/xmldom";
import { resolve } from "node:path";

let harness;
before(async () => { harness = await startHarness(); });
after(async () => { if (harness) await harness.stop(); });

const node = (page, id) => page.locator(`.react-flow__node-process[data-id="${id}"]`);
const scenario = page => page.getByRole("combobox", { name: "Scenario", exact: true });
const fileMenu = page => page.locator('button[aria-controls="ps-command-menu-file"]');

async function exportModel(page) {
  await fileMenu(page).click();
  await page.getByRole("menuitem", { name: /^Save\s/ }).click();
  const dialog = page.getByRole("dialog", { name: "Save as", exact: true });
  await dialog.getByLabel("File name", { exact: true }).fill("roundtrip.tma");
  const downloadEvent = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  const download = await downloadEvent;
  assert.equal(download.suggestedFilename(), "roundtrip.tma");
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

registerAuthenticationContracts({ getHarness: () => harness, exportModel });
registerAssistantLayoutContracts({ getHarness: () => harness });
registerFindingsContracts({ getHarness: () => harness });
registerClassificationContracts({ getHarness: () => harness, exportModel });
registerClassificationEditorContracts({ getHarness: () => harness, exportModel });
registerLibraryContracts({ getHarness: () => harness });
registerEndpointContracts({ getHarness: () => harness, exportModel });
registerAuthenticationExtractionContracts({ getHarness: () => harness, exportModel });
registerNodeMetadataContracts({ getHarness: () => harness, exportModel });
registerInventoryContracts({ getHarness: () => harness, exportModel });
registerTaxonomyContracts({ getHarness: () => harness, exportModel });
registerPmexpContracts({ getHarness: () => harness, exportModel });
registerJsonImportContracts({ getHarness: () => harness, exportModel });
registerProvenanceContracts({ getHarness: () => harness, exportModel });
registerDfdContracts({ getHarness: () => harness, exportModel });
registerTm7Contracts({ getHarness: () => harness, exportModel });
registerTextAnnotationContracts({ getHarness: () => harness, exportModel });
registerThreatNoteContracts({ getHarness: () => harness, exportModel });
registerSampleContracts({ getHarness: () => harness, exportModel });
registerDesignerContracts({ getHarness: () => harness });
registerAiGuidanceContracts({ getHarness: () => harness, exportModel });
registerFirstRunContracts({ getHarness: () => harness });

async function settleNavigationNodes(page) {
  await scenario(page).selectOption("");
  await until(() => page.locator(".react-flow__node-process").count().then(count => count === 3), "all fixture nodes mounted");
  await until(() => page.evaluate(key => {
    window.dispatchEvent(new Event("pagehide"));
    return JSON.parse(localStorage.getItem(key)).doc.nodes.every(node => {
      const element = document.querySelector(`[data-id="${node.id}"] .ps-node`);
      return element && node.size?.width === element.offsetWidth && node.size?.height === element.offsetHeight;
    });
  }, autosaveKey), "all fixture geometry measured before observing navigation");
}

test("regression: triage decisions keep native files, history and recovery in step", async () => {
  await harness.run("regression: triage decision lifecycle", async ({ page, observations }) => {
    const input = modelFixture();
    input.doc.findingAnalysis = {
      scenarioId: "s_primary", scenarioName: "Primary", createdAt: 1234, answer: "Saved synthetic review.",
    };
    input.doc.findings = [
      { kind: "node", id: "n_client", label: "Client" },
      { kind: "edge", id: "e_request", label: "Request" },
      { kind: "boundary", id: "b_missing", label: "Removed boundary" },
      null,
    ].map((reference, index) => ({
      id: `f_lifecycle_${index}`, title: "Repeated finding title", category: "Synthetic",
      severity: ["critical", "high", "medium", "low"][index], status: "Active",
      rationale: `Complete finding ${index}`, recommendation: "Review this control.",
      references: reference ? [reference] : [],
      ...(reference ? { focusReference: reference } : {}),
      ...(reference && reference.kind !== "boundary" ? { issueReference: reference } : {}),
    }));
    const upload = model => page.locator("#ps-file-open-input").setInputFiles({
      name: "saved-findings.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(model)),
    });
    const saved = () => page.evaluate(key => {
      window.dispatchEvent(new Event("pagehide"));
      return JSON.parse(localStorage.getItem(key));
    }, autosaveKey);
    const card = id => page.locator(`.ps-finding-card[data-finding-id="${id}"]`);
    await upload(input);
    await settleNavigationNodes(page);
    await scenario(page).selectOption("s_primary");
    await page.getByRole("tab", { name: /^Findings\b/ }).click();
    await until(() => page.locator(".ps-finding-card").count().then(count => count === 4), "saved findings loaded");
    const before = (await saved()).doc;
    const view = name => page.getByRole("group", { name: "Findings view" }).getByRole("button", { name: new RegExp(`^${name}`) });
    const undo = page.getByRole("button", { name: /^Undo/ });
    const first = card("f_lifecycle_0");
    const accept = first.getByRole("button", { name: "Accept risk", exact: true });
    const reason = first.getByLabel("Reason", { exact: true });
    const owner = first.getByLabel("Risk owner");
    const save = first.getByRole("button", { name: "Save accepted risk", exact: true });
    await accept.focus();
    await page.keyboard.press("Enter");
    await until(() => reason.evaluate(control => control === document.activeElement), "the form takes keyboard focus");
    assert.equal(await owner.inputValue(), "", "The first decision starts with no owner");
    assert.equal(await save.isEnabled(), true, "Risk acceptance allows both fields blank");
    await save.click();
    await first.waitFor({ state: "detached" });
    const blankDecision = (await saved()).doc.findings.find(item => item.id === "f_lifecycle_0");
    assert.deepEqual([blankDecision.status, blankDecision.decision.outcome, blankDecision.decision.reason, blankDecision.decision.owner],
      ["Resolved", "accept-risk", "", ""]);
    await undo.click();
    assert.deepEqual((await saved()).doc, before, "Undo restores a finding accepted without details");
    await accept.click();
    await reason.fill("Lab only");
    assert.equal(await save.isEnabled(), true, "A risk owner is optional");
    await first.locator(".ps-finding-decision textarea").fill("");
    await owner.fill("Test owner");
    assert.equal(await save.isEnabled(), true, "A reason is optional");
    await page.keyboard.press("Escape");
    await until(() => accept.evaluate(control => control === document.activeElement), "Cancel returns to its own action");
    assert.deepEqual((await saved()).doc, before);
    for (const finding of input.doc.findings) {
      const current = card(finding.id);
      assert.equal(await current.getByRole("button", { name: "Delete", exact: true }).count(), 0,
        "A dismissed AI finding stays on record, so a rerun cannot bring it back as new");
      assert.equal(await current.getByRole("button", { name: "Not an issue", exact: true }).count(), 0);
      await current.getByRole("button", { name: "Accept risk", exact: true }).click();
      await current.getByLabel("Reason", { exact: true }).fill("Synthetic only");
      await current.getByLabel("Risk owner").fill("Test owner");
      await current.getByRole("button", { name: "Save accepted risk" }).click();
      await current.waitFor({ state: "detached" });
      const item = (await saved()).doc.findings.find(item => item.id === finding.id);
      assert.deepEqual([item.status, item.decision.outcome, item.decision.owner], ["Resolved", "accept-risk", "Test owner"]);
      await undo.click();
      assert.deepEqual((await saved()).doc, before, "One Undo restores the exact record, including one without a diagram target");
    }
    await accept.focus();
    await page.keyboard.press("Enter");
    assert.equal(await owner.inputValue(), "Test owner", "The last explicitly saved owner is offered again");
    assert.equal(await reason.inputValue(), "", "The new decision starts with a blank optional reason");
    assert.equal(await save.isEnabled(), true);
    await reason.fill("Lab only");
    assert.equal(await save.isEnabled(), true);
    await owner.fill("Dana");
    await save.click();
    await first.waitFor({ state: "detached" });
    await until(() => card("f_lifecycle_1").getByRole("button", { name: /^Focus finding:/ })
      .evaluate(control => control === document.activeElement), "a decision moves focus to the next finding");
    assert.equal(await page.locator("#ps-inspector-tab-findings .ps-inspector-tab-count").textContent(), "3");
    const decided = (await saved()).doc;
    await undo.click();
    assert.deepEqual((await saved()).doc, before);
    await page.getByRole("button", { name: /^Redo/ }).click();
    assert.deepEqual((await saved()).doc, decided);
    await view("Triaged").click();
    assert.match(await first.innerText(), /Accept risk[\s\S]*Owner: Dana[\s\S]*Reason: Lab only/);
    await first.getByRole("button", { name: "Reopen", exact: true }).click();
    await first.waitFor({ state: "detached" });
    await view("Needs triage").click();
    await first.getByText(/The earlier decision was Accept risk/).waitFor();
    await first.getByRole("button", { name: "Keep decision", exact: true }).click();
    await first.waitFor({ state: "detached" });
    const kept = (await saved()).doc;
    const comparable = doc => doc.findings.map(({ decision, ...item }) => ({ ...item, decision: decision && { ...decision, decidedAt: 0 } }));
    assert.deepEqual(comparable(kept), comparable(decided), "Keeping a decision restores it in full");
    const exported = await exportModel(page);
    assert.deepEqual(exported.doc, kept);
    await upload(exported);
    await page.getByRole("tab", { name: /^Findings\b/ }).click();
    await until(() => page.locator(".ps-finding-card").count().then(count => count === 3), "findings reopen");
    assert.deepEqual((await saved()).doc, kept);
    await page.reload();
    await page.getByRole("tab", { name: /^Findings\b/ }).click();
    await until(() => page.locator(".ps-finding-card").count().then(count => count === 3), "findings recover from autosave");
    assert.deepEqual((await saved()).doc, kept);
    observations.lifecycle = "Every reference kind, including missing/no references, supports each decision, Reopen and Keep.";
    observations.persistence = "Exact model Undo/Redo, native Save/Open and autosave reload; no AI request.";
  });
});

test("usability: finding lifecycle actions remain keyboard reachable in narrow and popup inspectors", async () => {
  await harness.run("usability: finding lifecycle focus and popup ownership", async ({ page, context, observations }) => {
    const input = modelFixture();
    input.doc.findings = Array.from({ length: 3 }, (_, index) => ({
      id: `f_keyboard_${index}`, title: `Unavailable finding ${index + 1}`, category: "Synthetic",
      severity: "high", status: "Active", rationale: "Missing references do not prevent review.",
      recommendation: "Confirm the control.", references: [],
    }));
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "finding-actions.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(input)),
    });
    await page.setViewportSize({ width: 320, height: 480 });
    await page.getByRole("tab", { name: /^Findings\b/ }).click();
    const last = page.locator('.ps-finding-card[data-finding-id="f_keyboard_2"]');
    await last.getByRole("button", { name: "Accept risk", exact: true }).click();
    for (const name of ["Details", "Fix", "Accept risk", "Save accepted risk", "Cancel"]) {
      const control = last.getByRole("button", { name, exact: true });
      await control.scrollIntoViewIfNeeded();
      const bounds = await control.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 321, `${name} fits the narrow inspector`);
    }
    await last.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    await page.setViewportSize({ width: 1366, height: 900 });
    const popupEvent = context.waitForEvent("page");
    await page.getByRole("combobox", { name: "Inspector display", exact: true }).selectOption("window");
    const popup = await popupEvent;
    await popup.setViewportSize({ width: 320, height: 480 });
    const faults = [];
    popup.on("pageerror", error => faults.push(error.message));
    for (let index = 0; index < 3; index++) {
      const row = popup.locator(`.ps-finding-card[data-finding-id="f_keyboard_${index}"]`);
      await row.getByRole("button", { name: "Accept risk", exact: true }).focus();
      await popup.keyboard.press("Enter");
      await row.getByLabel("Reason", { exact: true }).fill("Synthetic only");
      await row.getByLabel("Risk owner").fill("Test owner");
      await row.getByRole("button", { name: "Save accepted risk", exact: true }).focus();
      await popup.keyboard.press("Enter");
      await row.waitFor({ state: "detached" });
      const focus = index < 2
        ? popup.locator(`.ps-finding-card[data-finding-id="f_keyboard_${index + 1}"]`).getByRole("button", { name: "Details", exact: true })
        : popup.locator("[data-findings-results]");
      await until(() => focus.evaluate(control => control === control.ownerDocument.activeElement), "stable focus after each decision");
    }
    await popup.getByRole("heading", { name: "Nothing left to triage", exact: true }).waitFor();
    assert.equal(await popup.locator(".ps-finding-card").count(), 0);
    assert.deepEqual(faults, []);
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)).doc, autosaveKey);
    assert.ok(saved.findings.every(finding => finding.decision.owner === "Test owner"));
    assert.equal(saved.nodes.length, input.doc.nodes.length, "Finding actions never delete diagram targets");
    await popup.close();
    await page.getByRole("button", { name: /^Undo/ }).click();
    await until(() => page.locator(".ps-finding-card").count().then(count => count === 1), "Undo restores the last finding after docking");
    observations.accessibility = "320px controls, keyboard-only decisions in a popup and deterministic empty-list focus.";
  });
});

test("regression: exact review target and Back retain the originating context", async () => {
  await harness.run("regression: exact review target and Back", async ({ page, observations }) => {
    const input = modelFixture();
    input.doc.nodes[0].title = input.doc.nodes[1].title = "Repeated service";
    input.doc.issues = Array.from({ length: 14 }, (_, index) => ({
      id: `i_review_${index}`, title: "Review repeated service",
      description: index === 0 ? "Exact navigation origin" : `Review context ${index}`,
      targetKind: "node", targetId: index === 0 ? "n_client" : "n_api",
      scenarioIds: ["s_primary"], status: "Active", createdAt: index, replies: [],
    }));
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "exact-target.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(input)),
    });
    await settleNavigationNodes(page);
    await scenario(page).selectOption("s_archive");
    await node(page, "n_archive").click();
    await node(page, "n_api").click({ modifiers: ["ControlOrMeta"] });
    await page.locator('button[aria-controls="ps-command-menu-filter"]').click();
    await page.getByLabel("Search", { exact: true }).fill("Archive");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await page.getByRole("tab", { name: /^Findings\b/ }).click();
    const panel = page.locator("#ps-inspector-panel-findings");
    await panel.getByLabel("Search findings", { exact: true }).fill("Review");
    const row = panel.locator('.ps-finding-card[data-finding-id="i_review_0"]');
    await row.getByRole("button", { name: "Details", exact: true }).click();
    await panel.locator('[data-finding-editor="i_review_0"]').getByPlaceholder("Reply…").fill("Unsent source reply");
    await page.getByRole("button", { name: "Back to Findings", exact: true }).click();
    const origin = row.locator(".ps-finding-card-main");
    await origin.scrollIntoViewIfNeeded();
    await origin.focus();
    const scrollBefore = await panel.locator(".ps-findings").evaluate(element => element.scrollTop);
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    const before = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), autosaveKey);
    await origin.click();
    await until(() => node(page, "n_client").getAttribute("class").then(value => /\bselected\b/.test(value)),
      "the exact target ID, not its identically named twin");
    assert.equal(await scenario(page).inputValue(), "s_primary");
    assert.equal(await panel.isVisible(), true);
    assert.equal(await page.locator(".ps-review-return").count(), 0);
    await node(page, "n_client").locator(".ps-node-title").click();
    await page.getByRole("button", { name: "Back to Findings", exact: true }).click();
    await until(() => origin.evaluate(element => element === element.ownerDocument.activeElement),
      "Back restores the originating control");
    assert.equal(await scenario(page).inputValue(), "s_archive");
    assert.match(await node(page, "n_archive").getAttribute("class"), /\bselected\b/);
    assert.match(await node(page, "n_api").getAttribute("class"), /\bselected\b/, "Back restores the additional selection too");
    assert.equal(await panel.getByLabel("Search findings", { exact: true }).inputValue(), "Review");
    assert.equal(await panel.locator('[data-finding-editor="i_review_0"]').getByPlaceholder("Reply…").inputValue(), "Unsent source reply");
    assert.equal(await page.locator(".react-flow__node-process").count(), 2, "The original diagram filter is restored");
    assert.ok(Math.abs(await panel.locator(".ps-findings").evaluate(element => element.scrollTop) - scrollBefore) <= 2,
      "Back restores reading position");
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    const after = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), autosaveKey);
    assert.deepEqual(after.doc, before.doc, "Navigation does not change model data");
    assert.deepEqual(after.past, before.past, "Navigation does not add Undo entries");
    assert.deepEqual(after.future, before.future, "Navigation does not discard Redo entries");
    assert.deepEqual(after.view, before.view, "Scenario and diagram filters return unchanged");
    observations.exactTarget = "n_client, not the identically named n_api";
    observations.restored = "Findings, Archive scenario/selection, filter, unsent reply, scroll and originating control";
  });
});

test("usability: exact review double-clicks, popup focus, dismiss and compact return strip", async () => {
  await harness.run("usability: exact review navigation presentations", async ({ page, context, observations }) => {
    await settleNavigationNodes(page);
    await scenario(page).selectOption("s_archive");
    await node(page, "n_archive").click();
    const previous = modelFixture();
    previous.doc.edges[0].title = "Before exact flow";
    await page.locator("#ps-file-compare-input").setInputFiles({
      name: "before-navigation.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(previous)),
    });
    const origin = page.locator(".ps-diff-row").filter({ hasText: "Before exact flow" }).getByRole("button");
    await origin.scrollIntoViewIfNeeded();
    const beforeClick = await origin.boundingBox();
    await origin.click();
    assert.equal(await page.locator(".ps-review-return").count(), 0, "A focus-only visit does not move row chrome");
    assert.equal((await origin.boundingBox()).y, beforeClick.y, "The row stays under the pointer between clicks");
    await scenario(page).selectOption("s_archive");
    await node(page, "n_archive").click();
    await origin.dblclick();
    await page.getByRole("button", { name: "Back to Changes", exact: true }).waitFor();
    assert.equal(await scenario(page).inputValue(), "s_primary");
    assert.match(await page.locator('.react-flow__edge[data-id="e_request"]').getAttribute("class"), /\bselected\b/);
    await page.getByRole("button", { name: "Back to Changes", exact: true }).click();
    await until(() => origin.evaluate(element => element === element.ownerDocument.activeElement), "Changes origin focus");
    assert.equal(await scenario(page).inputValue(), "s_archive", "Double-click captures before its first click changes scenario");
    assert.match(await node(page, "n_archive").getAttribute("class"), /\bselected\b/);

    await origin.dblclick();
    await page.getByRole("combobox", { name: "Inspector display", exact: true }).selectOption("floating");
    await page.getByRole("button", { name: "Back to Changes", exact: true }).waitFor();
    const pending = context.waitForEvent("page");
    await page.getByRole("combobox", { name: "Inspector display", exact: true }).selectOption("window");
    const child = await pending;
    await child.getByRole("button", { name: "Back to Changes", exact: true }).waitFor();
    if (process.env.SDS_TEST_OUTPUT_DIR) {
      observations.popupScreenshot = "exact-target-popup.png";
      await child.screenshot({ path: resolve(process.env.SDS_TEST_OUTPUT_DIR, observations.popupScreenshot) });
    }
    await child.getByRole("button", { name: "Back to Changes", exact: true }).click();
    const childOrigin = child.locator(".ps-diff-row").filter({ hasText: "Before exact flow" }).getByRole("button");
    await until(() => childOrigin.evaluate(element => element === element.ownerDocument.activeElement),
      "Back restores focus in the popup owner document");
    await childOrigin.dblclick();
    await until(() => child.locator("#ps-inspector-tab-properties").evaluate(element => element === element.ownerDocument.activeElement),
      "Exact landing owns popup focus");
    await child.close();
    await page.getByRole("button", { name: "Back to Changes", exact: true }).waitFor();
    await page.setViewportSize({ width: 320, height: 480 });
    const title = page.locator("#ps-inspector-panel-properties").getByLabel(/^Title/);
    assert.equal(await title.evaluate(control => [...control.labels].some(label => label.firstChild.textContent.trim() === "Title")), true);
    await title.scrollIntoViewIfNeeded();
    const layout = await page.evaluate(() => {
      const rect = selector => {
        const { x, y, width, height, bottom, right } = document.querySelector(selector).getBoundingClientRect();
        return { x, y, width, height, bottom, right, clientWidth: document.querySelector(selector).clientWidth };
      };
      const title = document.querySelector("#ps-inspector-panel-properties label textarea").closest("label");
      const bounds = title.getBoundingClientRect();
      return { strip: rect(".ps-review-return"), tabs: rect(".ps-inspector-tabs"), inspector: rect(".ps-inspector"),
        panel: rect("#ps-inspector-panel"), field: { y: bounds.y, bottom: bounds.bottom },
        zoom: rect(".ps-canvas-zoom-controls"), dismiss: rect(".ps-review-return-dismiss") };
    });
    assert.equal(Math.round(layout.strip.width), layout.inspector.clientWidth, "The return strip spans the full inspector content width");
    assert.ok(Math.abs(layout.strip.y - layout.tabs.bottom) <= 1, "The strip is immediately below the inspector tabs");
    assert.ok(layout.field.y >= layout.panel.y - 1 && layout.field.bottom <= layout.panel.bottom + 1,
      `A complete labeled field remains usable: ${JSON.stringify(layout)}`);
    assert.ok(layout.dismiss.right <= 320 && layout.zoom.bottom <= layout.inspector.y,
      "Dismiss and canvas zoom keep their usable space");
    if (process.env.SDS_TEST_OUTPUT_DIR) {
      observations.narrowScreenshot = "exact-target-narrow.png";
      await page.screenshot({ path: resolve(process.env.SDS_TEST_OUTPUT_DIR, observations.narrowScreenshot) });
    }
    await page.getByRole("button", { name: "Dismiss return navigation", exact: true }).click();
    await until(() => page.locator("#ps-inspector-panel-properties").evaluate(element => element === element.ownerDocument.activeElement),
      "Dismiss focuses the active destination view");
    assert.equal(await page.locator(".ps-review-return").count(), 0);
    assert.equal(await title.inputValue(), "Request payload", "Dismiss retains the exact destination");
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.getByRole("tab", { name: /^Changes\b/ }).click();
    await origin.dblclick();
    await page.getByRole("tab", { name: /^Review Comment\b/ }).click();
    assert.equal(await page.locator(".ps-review-return").count(), 0, "A manual view change ends the explicit journey");
    await page.getByRole("tab", { name: /^Changes\b/ }).click();
    await origin.dblclick();
    await scenario(page).selectOption("s_archive");
    assert.equal(await page.locator(".ps-review-return").count(), 0, "A manual scenario change ends the explicit journey");
    observations.sameView = "Real pointer double-click, no inserted return chrome after the first click";
    observations.presentation = "Docked -> floating -> popup -> native close retains the journey and owner-document focus";
  });
});

test("regression: exact review sources retain drafts and fail honestly after removal or replacement", async () => {
  await harness.run("regression: exact review source invalidation", async ({ page }) => {
    const input = modelFixture();
    input.doc.issues = ["i_origin", "i_twin"].map(id => ({
      id, title: "Repeated review", targetKind: "node", targetId: "n_client",
      scenarioIds: ["s_primary"], status: "Active", createdAt: 1, description: id, replies: [],
    }));
    input.doc.comments = [{ id: "c_origin", scenarioId: "s_primary", targetKind: "edge", targetId: "e_request",
      status: "Active", createdAt: 1, text: "Comment navigation origin", replies: [] }];
    input.doc.deviations = ["dev_origin", "dev_draft"].map(id => ({
      id, key: id, kind: "other", title: "Repeated deviation", description: id, explanation: "Saved explanation",
      targetKind: "node", targetId: id === "dev_origin" ? "n_client" : "n_api",
      scenarioIds: ["s_primary"], evidenceIds: [], status: "Active", createdAt: 1, updatedAt: 1,
    }));
    const load = () => page.locator("#ps-file-open-input").setInputFiles({
      name: "navigation-context.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(input)),
    });
    await load();
    await settleNavigationNodes(page);
    await scenario(page).selectOption("s_archive");
    await page.getByRole("tab", { name: /^Review Comment\b/ }).click();
    const comment = page.locator('[data-review-kind="comment"][data-review-id="c_origin"]');
    await comment.getByRole("button", { name: "Details", exact: true }).click();
    await comment.getByPlaceholder("Reply…").fill("Unsent comment reply");
    await comment.locator(".ps-allissues-rowhead").click();
    await page.getByRole("button", { name: "Back to Review Comment", exact: true }).click();
    await until(() => comment.locator(".ps-allissues-rowhead").evaluate(element => element === element.ownerDocument.activeElement),
      "Exact comment control restored");
    assert.equal(await comment.getByPlaceholder("Reply…").inputValue(), "Unsent comment reply");
    assert.equal(await scenario(page).inputValue(), "s_archive");
    await page.getByRole("tab", { name: /^Deviations\b/ }).click();
    const draft = page.locator('[data-review-kind="deviation"][data-review-id="dev_draft"]');
    await draft.getByRole("button", { name: "Explain", exact: true }).click();
    await draft.getByLabel(/^Explanation/).fill("Unsent deviation explanation");
    const deviation = page.locator('[data-review-kind="deviation"][data-review-id="dev_origin"]');
    await deviation.getByRole("button", { name: "View target", exact: true }).click();
    await page.getByRole("button", { name: "Back to Deviations", exact: true }).click();
    await until(() => deviation.getByRole("button", { name: "View target", exact: true })
      .evaluate(element => element === element.ownerDocument.activeElement), "Exact deviation control restored");
    assert.equal(await draft.getByLabel(/^Explanation/).inputValue(), "Unsent deviation explanation");
    await page.getByRole("tab", { name: /^Findings\b/ }).click();
    const findings = page.locator("#ps-inspector-panel-findings");
    const findingRow = id => findings.locator(`.ps-finding-card[data-finding-id="${id}"]`);
    const detail = findings.locator("[data-finding-detail]");
    await findingRow("i_origin").getByRole("button", { name: "Details", exact: true }).click();
    const editor = findings.locator('[data-finding-editor="i_origin"]');
    await editor.getByPlaceholder("Reply…").fill("Keep this draft while the target is open");
    await detail.getByRole("button", { name: /^View affected element:/ }).click();
    await node(page, "n_client").locator(".ps-node-title").click();
    await page.locator('#ps-inspector-panel-properties [data-finding-id="i_origin"]')
      .getByRole("button", { name: "Review finding", exact: true }).waitFor();
    await page.getByRole("button", { name: "Back to finding", exact: true }).click();
    assert.equal(await editor.getByPlaceholder("Reply…").inputValue(), "Keep this draft while the target is open");
    await page.evaluate(() => {
      const original = window.confirm;
      window.confirm = message => message === "Delete this finding and its replies?" ? true : original(message);
    });
    await detail.getByRole("button", { name: "Delete", exact: true }).click();
    await until(() => detail.getAttribute("data-finding-id").then(id => id === "i_twin"), "Delete moves on to the next finding");
    assert.equal(await findingRow("i_origin").count(), 0);
    await detail.getByRole("button", { name: /^View affected element:/ }).click();
    await node(page, "n_client").locator(".ps-node-title").click();
    await node(page, "n_client").focus();
    await page.keyboard.press("Delete");
    await until(() => node(page, "n_client").count().then(count => count === 0), "the finding's own target was removed");
    await page.getByRole("button", { name: "Back to finding", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "The original review record is no longer available" }).waitFor();
    await load();
    await findingRow("i_origin").waitFor({ state: "attached" });
    assert.equal(await page.locator(".ps-review-return").count(), 0, "Open clears old document-bound navigation even when IDs are reused");
  });
});

const declutterMeaning = doc => ({
  ...doc,
  scenarios: doc.scenarios.map(({ layout, ...rest }) => rest),
  nodes: doc.nodes.map(({ position, ...rest }) => rest),
  edges: doc.edges.map(({ sourceHandle, targetHandle, waypoints, compactLabel, ...rest }) => rest),
  boundaries: doc.boundaries.map(({ position, size, ...rest }) => rest),
  ...(doc.textAnnotations ? { textAnnotations: doc.textAnnotations.map(({ position, ...rest }) => rest) } : {}),
});

function scenarioGeometry(doc, id) {
  const layout = doc.scenarios.find(item => item.id === id)?.layout;
  if (!layout) return doc;
  return {
    ...doc,
    nodes: doc.nodes.map(item => ({ ...item, ...layout.nodes[item.id] })),
    edges: doc.edges.map(item => ({ ...item, ...layout.edges[item.id] })),
    boundaries: doc.boundaries.map(item => ({ ...item, ...layout.boundaries[item.id] })),
    textAnnotations: (doc.textAnnotations ?? []).map(item => ({ ...item, ...layout.annotations[item.id] })),
  };
}

async function savedDiagram(page) {
  return page.evaluate(key => {
    window.dispatchEvent(new Event("pagehide"));
    return JSON.parse(localStorage.getItem(key));
  }, autosaveKey);
}

async function waitForMeasuredDiagram(page) {
  await until(() => page.evaluate(key => {
    window.dispatchEvent(new Event("pagehide"));
    const saved = JSON.parse(localStorage.getItem(key));
    return saved && [...document.querySelectorAll(".react-flow__node-process")].every(element => {
      const node = saved.doc.nodes.find(node => node.id === element.dataset.id);
      return node?.size?.width === element.offsetWidth && node?.size?.height === element.offsetHeight;
    });
  }, autosaveKey), "rendered node sizes saved");
}

test("regression: Optimize fits a trust boundary to its member instead of parallel-flow routing space", async () => {
  await harness.run("regression: fitted trust boundary", async ({ page }) => {
    const fixture = modelFixture();
    fixture.doc.edges.push(...Array.from({ length: 20 }, (_, i) => ({
      ...structuredClone(fixture.doc.edges[0]), id: `sizing-flow-${i}`,
    })));
    fixture.doc.boundaries = [{
      id: "sizing-boundary", type: "security", title: "Trust boundary", nodeIds: ["n_client"],
      position: { x: -1000, y: -1000 }, size: { width: 5000, height: 5000 },
    }];
    fixture.doc.scenarios[0].edgeIds = fixture.doc.edges.filter(edge => edge.id !== "e_archive").map(edge => edge.id);
    fixture.doc.scenarios[0].boundaryIds = ["sizing-boundary"];
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "boundary-sizing.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(fixture)),
    });
    await until(() => page.getByLabel("Document status").getByText("boundary-sizing.tma", { exact: true }).count(), "boundary fixture");
    await waitForMeasuredDiagram(page);
    const before = await savedDiagram(page);
    const button = page.getByRole("button", { name: "Optimize diagram", exact: true });
    await button.click();
    await until(async () => (await savedDiagram(page)).past.length === before.past.length + 1, "boundary fit snapshot");
    const after = await savedDiagram(page);
    const drawing = scenarioGeometry(after.doc, "s_primary");
    const member = drawing.nodes.find(node => node.id === "n_client");
    const boundary = drawing.boundaries[0];
    assert.deepEqual(boundary.position, { x: member.position.x - 48, y: member.position.y - 64 });
    assert.deepEqual(boundary.size, { width: member.size.width + 96, height: member.size.height + 112 });
    const rendered = await page.locator('.react-flow__node-boundary[data-id="sizing-boundary"]').evaluate(element => ({
      width: element.offsetWidth, height: element.offsetHeight,
    }));
    assert.deepEqual(rendered, boundary.size, "Canvas uses the saved fitted size");
    assert.deepEqual(declutterMeaning(after.doc), declutterMeaning(before.doc));
    await button.click();
    assert.deepEqual((await savedDiagram(page)).doc, after.doc);
    assert.equal((await savedDiagram(page)).past.length, after.past.length);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    assert.deepEqual((await savedDiagram(page)).doc, before.doc);
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    assert.deepEqual((await savedDiagram(page)).doc, after.doc);
    const native = await exportModel(page);
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "boundary-sizing-reopened.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(native)),
    });
    await until(() => page.getByLabel("Document status").getByText("boundary-sizing-reopened.tma", { exact: true }).count(), "fitted boundary reopen");
    assert.deepEqual((await savedDiagram(page)).doc, after.doc);
  });
});

test("regression: Declutter saves visible geometry with full labels, immediate dragging and one ordinary Undo", async () => {
  await harness.run("regression: saved editable Declutter", async ({ page, observations }) => {
    await scenario(page).selectOption("");
    await waitForMeasuredDiagram(page);
    await scenario(page).selectOption("s_primary");
    await waitForMeasuredDiagram(page);
    const before = await savedDiagram(page);
    const button = page.getByRole("button", { name: "Optimize diagram", exact: true });
    await button.click();
    await until(async () => (await savedDiagram(page)).past.length === before.past.length + 1, "one Declutter snapshot");
    const after = await savedDiagram(page);
    assert.deepEqual(after.past.at(-1), before.doc);
    assert.deepEqual(declutterMeaning(after.doc), declutterMeaning(before.doc));
    assert.deepEqual(after.doc.nodes, before.doc.nodes, "shared baseline is unchanged");
    assert.deepEqual(after.doc.edges, before.doc.edges, "shared flow geometry is unchanged");
    assert.equal(after.doc.scenarios[0].layout.edges.e_request.compactLabel, true);
    const optimizedPath = await page.locator('path.react-flow__edge-path[id="e_request"]').getAttribute("d");
    assert.match(optimizedPath, / L /);
    assert.doesNotMatch(optimizedPath, / C /);
    assert.notDeepEqual(scenarioGeometry(after.doc, "s_primary").nodes.slice(0, 2).map(node => node.position),
      before.doc.nodes.slice(0, 2).map(node => node.position));
    assert.deepEqual(after.doc.nodes[2], before.doc.nodes[2], "hidden node unchanged");
    assert.deepEqual(after.doc.edges[2], before.doc.edges[2], "hidden flow unchanged");
    assert.equal(await page.getByRole("button", { name: /Restore.*layout/i }).count(), 0);
    assert.equal(await page.getByRole("alert").count(), 0, "no persistent success banner");
    const geometry = await page.evaluate(() => {
      const items = [...document.querySelectorAll(".react-flow__node-process, .ps-edge-label")].map(element => {
        const r = element.getBoundingClientRect();
        return { x: r.x, y: r.y, right: r.right, bottom: r.bottom };
      });
      return items.every((a, i) => items.slice(i + 1).every(b =>
        a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y));
    });
    assert.ok(geometry, "actual full labels and nodes do not overlap");
    assert.equal(await page.locator('.ps-edge-label[data-edge-id="e_request"] .ps-edge-title').textContent(), "Request payload");
    await button.click();
    assert.deepEqual((await savedDiagram(page)).doc, after.doc, "repeated layout is stable");
    assert.equal((await savedDiagram(page)).past.length, after.past.length, "no-op does not add history");

    await page.getByRole("button", { name: /^Reset canvas zoom to 100%/ }).click();
    await until(() => page.locator(".react-flow__viewport").evaluate(element =>
      Math.abs(new DOMMatrix(getComputedStyle(element).transform).a - 1) < 0.0001), "100% zoom for dragging");
    const client = node(page, "n_client");
    const box = await client.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 35, box.y + box.height / 2 + 25, { steps: 5 });
    await page.mouse.up();
    await until(async () => JSON.stringify(scenarioGeometry((await savedDiagram(page)).doc, "s_primary").nodes[0].position) !==
      JSON.stringify(scenarioGeometry(after.doc, "s_primary").nodes[0].position), "node immediately draggable");
    const moved = await savedDiagram(page);
    assert.equal(moved.past.length, after.past.length + 1, "drag has its own history entry");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    assert.deepEqual((await savedDiagram(page)).doc, after.doc, "Undo drag only");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    assert.deepEqual((await savedDiagram(page)).doc, before.doc, "Undo Declutter restores exact model");
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    assert.deepEqual((await savedDiagram(page)).doc, after.doc);

    const exported = await exportModel(page);
    assert.deepEqual(exported.doc, after.doc, "native Save retains geometry");
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "declutter-reopened.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(exported)),
    });
    await until(() => page.getByLabel("Document status").getByText("declutter-reopened.tma", { exact: true }).count(), "native reopen");
    assert.deepEqual((await savedDiagram(page)).doc, after.doc);
    await page.reload();
    await waitForMeasuredDiagram(page);
    assert.deepEqual((await savedDiagram(page)).doc, after.doc, "autosave reload retains layout");
    const stable = (await savedDiagram(page)).doc;
    await scenario(page).selectOption("s_archive");
    await scenario(page).selectOption("");
    await scenario(page).selectOption("s_primary");
    assert.deepEqual((await savedDiagram(page)).doc, stable, "view switches do not relayout");
    observations.outcome = "Saved full-label geometry, semantic equality, independent dragging/Undo, native and autosave round trips.";
  });
});

for (const dark of [false, true]) {
  test(`regression: public Optimize retains visible request and response privacy badges (${dark ? "dark" : "light"})`, async () => {
    await harness.run(`regression: public Optimize privacy ${dark ? "dark" : "light"}`, async ({ page }) => {
      if (dark) {
        await page.getByRole("button", { name: "Settings", exact: true }).click();
        await page.getByRole("menuitemcheckbox", { name: /Dark Theme/ }).click();
        await page.keyboard.press("Escape");
      }
      const fixture = modelFixture();
      fixture.doc.data = [
        { id: "d_contact", name: "Contact profile", classification: "EUII", sample: "SYNTHETIC" },
        { id: "d_subject", name: "Pseudonymous subject reference", classification: "EUPI", sample: "SYNTHETIC" },
      ];
      const primary = fixture.doc.scenarios[0];
      primary.edgeRequestData = { e_request: ["d_contact", "d_subject"] };
      primary.edgeResponseData = { e_request: ["d_contact"], e_parallel: ["d_subject"] };
      const emptyEdge = { ...structuredClone(fixture.doc.edges[1]), id: "e_no_privacy", title: "No privacy data" };
      fixture.doc.edges.push(emptyEdge);
      primary.edgeIds.push(emptyEdge.id);
      primary.edgeNumbers[emptyEdge.id] = 10;
      for (const edge of fixture.doc.edges) edge.protocolId = "https";
      await page.locator("#ps-file-open-input").setInputFiles({
        name: "privacy-badges.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(fixture)),
      });
      await page.getByLabel("Document status").getByText("privacy-badges.tma", { exact: true }).waitFor();
      await waitForMeasuredDiagram(page);
      const before = await savedDiagram(page);
      await page.getByRole("button", { name: "Optimize diagram", exact: true }).click();
      await until(async () => (await savedDiagram(page)).past.length === before.past.length + 1, "Optimize privacy snapshot");
      const arranged = await savedDiagram(page);
      assert.deepEqual(declutterMeaning(arranged.doc), declutterMeaning(before.doc));
      const assertBadges = async () => {
        for (const [id, text] of [["e_request", "EUII +1"], ["e_parallel", "EUPI"]]) {
          const label = page.locator(`.ps-edge-label[data-edge-id="${id}"]`);
          const badge = label.locator(".ps-edge-classification-badge");
          await badge.waitFor({ state: "visible" });
          assert.ok(await badge.isVisible());
          assert.equal(await badge.innerText(), text);
          assert.equal(await label.locator(".ps-edge-title").textContent(), fixture.doc.edges.find(edge => edge.id === id).title);
          const geometry = await label.evaluate(element => {
            const outer = element.getBoundingClientRect();
            const boxes = [...element.querySelectorAll(
              ".ps-edge-num, .ps-edge-title, .ps-edge-protocol-badge, .ps-edge-auth-badge, .ps-edge-classification-badge",
            )].map(child => child.getBoundingClientRect());
            const overlaps = (a, b) => a.left < b.right - 0.1 && a.right > b.left + 0.1 &&
              a.top < b.bottom - 0.1 && a.bottom > b.top + 0.1;
            return {
              contained: boxes.every(box => box.width > 0 && box.height > 0 && box.left >= outer.left &&
                box.right <= outer.right && box.top >= outer.top && box.bottom <= outer.bottom),
              collisions: boxes.flatMap((box, index) => boxes.slice(index + 1).filter(other => overlaps(box, other))).length,
            };
          });
          assert.deepEqual(geometry, { contained: true, collisions: 0 });
          assert.equal(await label.locator(".ps-edge-protocol-badge").isVisible(), true);
          assert.equal(await label.locator(".ps-edge-auth-badge").isVisible(), true);
        }
        const empty = page.locator('.ps-edge-label[data-edge-id="e_no_privacy"]');
        assert.equal(await empty.locator(".ps-edge-classification-badge").count(), 0);
        assert.ok(await empty.locator(".ps-edge-protocol-badge").isVisible());
        assert.ok(await empty.locator(".ps-edge-auth-badge").isVisible());
        assert.equal(await page.locator(".ps-edge-label-compact").count(), 0);
      };
      await assertBadges();
      const native = await exportModel(page);
      assert.deepEqual(native.doc, arranged.doc);
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      assert.deepEqual((await savedDiagram(page)).doc, before.doc);
      await page.getByRole("button", { name: "Redo", exact: true }).click();
      await assertBadges();
      await page.reload();
      await waitForMeasuredDiagram(page);
      await assertBadges();
      assert.deepEqual((await savedDiagram(page)).doc, arranged.doc);
      await page.locator("#ps-file-open-input").setInputFiles({
        name: "privacy-reopened.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(native)),
      });
      await waitForMeasuredDiagram(page);
      await assertBadges();
      assert.deepEqual((await savedDiagram(page)).doc, arranged.doc);
    });
  });
}

test("regression: TM7 declutter retains boundary bindings and visible communication edits", async () => {
  await harness.run("regression: TM7 declutter communication and boundaries", async ({ page }) => {
    const id = i => `${String(i).padStart(8, "0")}-2222-4222-8222-222222222222`;
    const rect = (i, boundary, x, width) => `<KeyValueOfguidanyType><Key>${id(i)}</Key>
      <Value i:type="${boundary ? "BorderBoundary" : "StencilEllipse"}">
        <GenericTypeId>${boundary ? "GE.TB.B" : "GE.P"}</GenericTypeId><Guid>${id(i)}</Guid>
        <Properties><anyType><DisplayName>Name</DisplayName><Value>Synthetic ${i}</Value></anyType></Properties>
        <Left>${x}</Left><Top>${boundary ? 50 : 100}</Top><Width>${width}</Width><Height>${boundary ? 250 : 100}</Height>
      </Value></KeyValueOfguidanyType>`;
    const title = "Imported HTTP operation";
    const xml = `<ThreatModel xmlns:i="http://www.w3.org/2001/XMLSchema-instance"><DrawingSurfaceList>
      <DrawingSurfaceModel><Guid>${id(10)}</Guid><Borders>
        ${rect(1, false, 100, 100)}${rect(2, false, 400, 100)}${rect(3, false, 900, 100)}
        ${rect(20, true, 50, 550)}${rect(21, true, 350, 200)}
      </Borders><Lines><KeyValueOfguidanyType><Key>${id(30)}</Key><Value i:type="Connector">
        <GenericTypeId>GE.DF</GenericTypeId><Guid>${id(30)}</Guid>
        <SourceGuid>${id(1)}</SourceGuid><TargetGuid>${id(2)}</TargetGuid>
        <Properties><anyType><DisplayName>Name</DisplayName><Value>${title}</Value></anyType></Properties>
      </Value></KeyValueOfguidanyType></Lines></DrawingSurfaceModel></DrawingSurfaceList></ThreatModel>`;
    await page.evaluate(() => {
      window.confirm = message => {
        if (!message.startsWith("Import 1 scenario from TM7")) throw new Error(`Unexpected confirmation: ${message}`);
        return true;
      };
    });
    await fileMenu(page).click();
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("menuitem", { name: "Threat Modeling Tool (.tm7)…", exact: true }).click();
    await (await chooser).setFiles({ name: "bindings.tm7", mimeType: "application/xml", buffer: Buffer.from(xml) });
    await until(() => scenario(page).inputValue().then(value => value === id(10)), "TM7 scenario imported");
    await waitForMeasuredDiagram(page);
    const before = await savedDiagram(page);
    const expectedMemberships = [[id(1), id(2)], [id(2)]];
    assert.deepEqual(before.doc.boundaries.map(b => b.nodeIds), expectedMemberships);
    await page.getByRole("button", { name: "Optimize diagram", exact: true }).click();
    const arranged = await savedDiagram(page);
    assert.deepEqual(declutterMeaning(arranged.doc), declutterMeaning(before.doc));
    const drawing = scenarioGeometry(arranged.doc, id(10));
    for (const boundary of drawing.boundaries) for (const node of drawing.nodes) {
      const inside = node.position.x >= boundary.position.x && node.position.y >= boundary.position.y &&
        node.position.x + node.size.width <= boundary.position.x + boundary.size.width &&
        node.position.y + node.size.height <= boundary.position.y + boundary.size.height;
      assert.equal(inside, boundary.nodeIds.includes(node.id), "Boundary geometry matches imported memberships");
    }
    const label = page.locator(`.ps-edge-label[data-edge-id="${id(30)}"]`);
    assert.equal(await label.locator(".ps-edge-title").textContent(), title);
    assert.ok(await label.locator(".ps-edge-auth-badge").isVisible());
    assert.equal(await label.locator(".ps-edge-protocol-badge").count(), 0, "No profile is invented on import");
    await page.getByRole("tab", { name: /^Edges/ }).click();
    await page.getByRole("row", { name: new RegExp(`^${title}, sequence`) }).click();
    await page.getByRole("tab", { name: /^Properties/ }).click();
    await page.getByRole("combobox", { name: /^Protocol profile/ }).selectOption("https");
    await page.getByRole("combobox", { name: /^Authentication method/ }).selectOption("ApiKey");
    await until(() => label.locator(".ps-edge-protocol-badge").innerText().then(text => text === "HTTPS"),
      "Protocol updates immediately");
    const authText = await label.locator(".ps-edge-auth-badge").innerText();
    assert.doesNotMatch(authText, /Auth —/);
    assert.equal(await label.locator(".ps-edge-title").textContent(), title, "Edits never rewrite imported titles");
    const edited = await savedDiagram(page);
    assert.equal(edited.doc.edges[0].protocolId, "https");
    assert.deepEqual(edited.doc.edges[0].authenticationTypes, ["ApiKey"]);
    assert.deepEqual(edited.doc.boundaries, arranged.doc.boundaries);
    const badgeGeometry = await label.evaluate(element => {
      const outer = element.getBoundingClientRect();
      return [...element.querySelectorAll(".ps-edge-protocol-badge, .ps-edge-auth-badge")].every(badge => {
        const box = badge.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && box.left >= outer.left && box.right <= outer.right &&
          box.top >= outer.top && box.bottom <= outer.bottom;
      });
    });
    assert.ok(badgeGeometry, "Both badges fit within the measured label rectangle");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    assert.deepEqual((await savedDiagram(page)).doc.edges[0].authenticationTypes, arranged.doc.edges[0].authenticationTypes);
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    assert.equal(await label.locator(".ps-edge-auth-badge").innerText(), authText);
    const native = await exportModel(page);
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "boundaries-reopened.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(native)),
    });
    await page.getByLabel("Document status").getByText("boundaries-reopened.tma", { exact: true }).waitFor();
    await waitForMeasuredDiagram(page);
    assert.deepEqual((await savedDiagram(page)).doc, native.doc, "Native save/reopen retains boundaries, edited fields and layout");
    await label.locator(".ps-edge-auth-badge").waitFor({ state: "visible" });
    assert.equal(await label.locator(".ps-edge-auth-badge").innerText(), authText);
    assert.equal(await label.locator(".ps-edge-protocol-badge").innerText(), "HTTPS");
  });
});

test("regression: Optimize isolates shared scenario layouts across switching, native Save, autosave and edits", async () => {
  await harness.run("regression: independent shared scenario geometry", async ({ page, observations }) => {
    const fixture = modelFixture();
    fixture.doc.scenarios[1].nodeIds.push("n_client");
    fixture.doc.scenarios[1].edgeIds.push("e_request");
    fixture.doc.scenarios[1].edgeNumbers.e_request = 2;
    fixture.doc.nodes[2].position = { x: 9000, y: 7000 };
    fixture.doc.boundaries = [{
      id: "b_shared", title: "Shared boundary", type: "security",
      nodeIds: ["n_api", "n_archive"], position: { x: -40, y: -40 },
      size: { width: 10000, height: 8000.5 },
    }];
    for (const item of fixture.doc.scenarios) item.boundaryIds = ["b_shared"];
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "shared-layouts.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(fixture)),
    });
    await page.getByLabel("Document status").getByText("shared-layouts.tma", { exact: true }).waitFor();
    await scenario(page).selectOption("");
    await waitForMeasuredDiagram(page);
    const baseline = (await savedDiagram(page)).doc;
    assert.equal(baseline.boundaries[0].size.height, 8000.5, "automatic measurement does not round authored boundary geometry");
    const optimize = page.getByRole("button", { name: "Optimize diagram", exact: true });
    await scenario(page).selectOption("s_primary");
    await optimize.click();
    const savedA = await exportModel(page);
    assert.ok(savedA.doc.scenarios[0].layout, "native export stores A's layout, not just rendered coordinates");
    assert.equal(savedA.doc.scenarios[1].layout, undefined);
    assert.deepEqual(savedA.doc.nodes, baseline.nodes);
    assert.deepEqual(savedA.doc.edges, baseline.edges);
    await scenario(page).selectOption("s_archive");
    await optimize.click();
    const savedBoth = await exportModel(page);
    const layoutA = savedBoth.doc.scenarios[0].layout;
    const layoutB = savedBoth.doc.scenarios[1].layout;
    assert.deepEqual(layoutA, savedA.doc.scenarios[0].layout);
    assert.ok(layoutB);
    assert.notDeepEqual(layoutA.nodes.n_api, layoutB.nodes.n_api, "a shared node has two arrangements");
    assert.notDeepEqual(layoutA.edges.e_request, layoutB.edges.e_request, "a shared flow has two routes");
    assert.deepEqual(savedBoth.doc.nodes, baseline.nodes);
    assert.deepEqual(savedBoth.doc.edges, baseline.edges);
    assert.deepEqual(savedBoth.doc.boundaries, baseline.boundaries, "global membership and geometry remain unchanged");
    assert.ok(layoutA.boundaries.b_shared.size.width < 2000 && layoutA.boundaries.b_shared.size.height < 2000,
      "the primary border excludes the remote other-scenario member after ReactFlow measurement");
    const assertDrawing = async (id, layout) => {
      await scenario(page).selectOption(id);
      await until(() => node(page, "n_api").evaluate((element, position) => {
        const matrix = new DOMMatrix(getComputedStyle(element).transform);
        return Math.abs(matrix.e - position.x) < 0.1 && Math.abs(matrix.f - position.y) < 0.1;
      }, layout.nodes.n_api.position), "rendered shared node uses selected scenario geometry");
      const sharedLabel = page.locator('.ps-edge-label[data-edge-id="e_request"]');
      await sharedLabel.waitFor({ state: "attached" });
      assert.equal(await sharedLabel.count(), 1);
      await until(() => page.locator('.react-flow__node-boundary[data-id="b_shared"]').evaluate((element, geometry) => {
        const matrix = new DOMMatrix(getComputedStyle(element).transform);
        return Math.abs(matrix.e - geometry.position.x) < 0.1 && Math.abs(matrix.f - geometry.position.y) < 0.1
          && Math.abs(element.offsetWidth - geometry.size.width) <= 1
          && Math.abs(element.offsetHeight - geometry.size.height) <= 1;
      }, layout.boundaries.b_shared), "rendered border retains scoped geometry after dimension measurement");
      assert.deepEqual((await savedDiagram(page)).doc.scenarios.find(item => item.id === id).layout, layout);
    };
    await assertDrawing("s_primary", layoutA);
    await assertDrawing("s_archive", layoutB);
    await assertDrawing("s_primary", layoutA);
    const beforeRepeat = await savedDiagram(page);
    await optimize.click();
    await waitForMeasuredDiagram(page);
    const afterRepeat = await savedDiagram(page);
    assert.deepEqual(afterRepeat.doc, beforeRepeat.doc, "repeat Optimize preserves scoped boundary geometry");
    assert.deepEqual(afterRepeat.past, beforeRepeat.past, "repeat Optimize adds no history after boundary measurement");
    assert.deepEqual((await exportModel(page)).doc, savedBoth.doc, "returning to A does not overwrite either native layout");
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "shared-layouts-reopened.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(savedBoth)),
    });
    await page.getByLabel("Document status").getByText("shared-layouts-reopened.tma", { exact: true }).waitFor();
    await waitForMeasuredDiagram(page);
    assert.deepEqual((await savedDiagram(page)).doc, savedBoth.doc, "native reopen preserves the unprojected document");
    await assertDrawing("s_primary", layoutA);
    await assertDrawing("s_archive", layoutB);
    await page.reload();
    await waitForMeasuredDiagram(page);
    assert.deepEqual((await exportModel(page)).doc, savedBoth.doc, "autosave retains both native snapshots");
    await assertDrawing("s_primary", layoutA);
    await page.getByRole("button", { name: /^Reset canvas zoom to 100%/ }).click();
    await until(() => page.locator(".react-flow__viewport").evaluate(element =>
      Math.abs(new DOMMatrix(getComputedStyle(element).transform).a - 1) < 0.0001), "zoom for scoped edit");
    const box = await node(page, "n_api").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 30, { steps: 5 });
    await page.mouse.up();
    await until(async () => JSON.stringify((await savedDiagram(page)).doc.scenarios[0].layout.nodes.n_api.position) !==
      JSON.stringify(layoutA.nodes.n_api.position), "A's edit persists in its snapshot");
    const edited = await exportModel(page);
    assert.deepEqual(edited.doc.nodes, baseline.nodes);
    assert.deepEqual(edited.doc.scenarios[1].layout, layoutB);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    assert.deepEqual((await exportModel(page)).doc, savedBoth.doc, "Undo restores both complete native arrangements");
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    assert.deepEqual((await exportModel(page)).doc, edited.doc, "Redo restores the local edit only");
    await assertDrawing("s_archive", layoutB);
    await assertDrawing("s_primary", edited.doc.scenarios[0].layout);
    observations.outcome = "Unprojected native exports retain independent shared-node/flow layouts through A-B-A, Save/reopen, autosave and drag Undo/Redo.";
  });
});

test("usability: Declutter stays beside zoom controls at 320px and reports unsupported boundaries without mutation", async () => {
  await harness.run("usability: Declutter control and fail-closed boundaries", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    const button = page.getByRole("button", { name: "Optimize diagram", exact: true });
    const group = page.getByRole("group", { name: "Canvas zoom controls", exact: true });
    assert.equal(await group.getByRole("button").last().getAttribute("aria-label"), "Optimize diagram");
    assert.equal(await button.innerText(), "Optimize");
    const bounds = await button.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 320, "control stays inside viewport");
    await waitForMeasuredDiagram(page);
    const before = await savedDiagram(page);
    await button.focus();
    await page.keyboard.press("Enter");
    await until(async () => (await savedDiagram(page)).past.length === before.past.length + 1, "keyboard Declutter");
    assert.ok(await button.evaluate(element => element === document.activeElement), "focus stays on Declutter");

    const model = modelFixture();
    model.doc.boundaries = [["n_client", "n_api"], ["n_api", "n_archive"]].map((nodeIds, i) => ({
      id: `b_crossing_${i}`, nodeIds, title: "Crossing membership", type: "security",
      position: { x: 0, y: 0 }, size: { width: 1100, height: 400 },
    }));
    model.doc.scenarios[0].nodeIds.push("n_archive");
    model.doc.scenarios[0].boundaryIds = model.doc.boundaries.map(boundary => boundary.id);
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "crossing.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(model)),
    });
    await until(async () => {
      const imported = await savedDiagram(page);
      return imported.doc.boundaries.some(boundary => boundary.id === "b_crossing_0") &&
        imported.doc.scenarios[0].nodeIds.includes("n_archive");
    }, "crossing fixture import");
    await waitForMeasuredDiagram(page);
    const unchanged = await savedDiagram(page);
    await button.click();
    await page.getByRole("alert").getByText(/Overlapping memberships were left unchanged/).waitFor();
    assert.deepEqual((await savedDiagram(page)).doc, unchanged.doc);
    assert.deepEqual((await savedDiagram(page)).past, unchanged.past);
  });
});

for (const theme of ["light", "dark"]) {
  test(`regression: PNG export preserves rendered nodes, curved flows and labels (${theme})`, async () => {
    await harness.run(`regression: PNG canvas fidelity (${theme})`, async ({ page, observations }) => {
      await page.setViewportSize({ width: 1920, height: 1080 });
      const input = modelFixture();
      input.doc.nodes[0].title = "Client with a\nmultiline title";
      input.doc.nodes[0].color = "#f4c18b";
      input.doc.edges[0].waypoints = [{ id: "w_export", x: 340, y: 340 }];
      input.doc.edges[0].sourceHandle = "bottom";
      input.doc.edges[0].targetHandle = "bottom";
      input.doc.edges[0].problem = true;
      input.doc.edges[1].waypoints = [{ id: "w_export_parallel", x: 340, y: 40 }];
      await page.locator("#ps-file-open-input").setInputFiles({
        name: "png-fidelity.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(input)),
      });
      if (theme === "dark") {
        await page.getByRole("button", { name: "Settings", exact: true }).click();
        await page.getByRole("menuitemcheckbox", { name: /Dark Theme/ }).click();
        await page.keyboard.press("Escape");
      }
      await page.getByRole("button", { name: /^Reset canvas zoom to 100%/ }).click();
      await until(() => page.locator(".react-flow__viewport").evaluate(element =>
        Math.abs(new DOMMatrix(getComputedStyle(element).transform).a - 1) < 0.0001), "100% zoom");
      const before = await exportModel(page);
      const client = node(page, "n_client").locator(".ps-node");
      await client.locator("img").evaluate(image => image.decode());
      await page.mouse.move(700, 800);
      await page.mouse.down();
      await page.mouse.move(1100, 800, { steps: 10 });
      await page.mouse.up();
      const box = await client.boundingBox();
      assert.ok(box && box.x >= 0 && box.y >= 0, "Reference node is entirely onscreen");
      const reference = await page.screenshot({ clip: box });
      const geometry = await page.evaluate(() => {
        const node = document.querySelector('[data-id="n_client"] .ps-node').getBoundingClientRect();
        const path = document.querySelector('[data-id="e_request"] .react-flow__edge-path');
        const matrix = path.getScreenCTM();
        const end = path.getPointAtLength(path.getTotalLength()).matrixTransform(matrix);
        const previous = path.getPointAtLength(path.getTotalLength() - 3).matrixTransform(matrix);
        const angle = Math.atan2(end.y - previous.y, end.x - previous.x);
        return {
          node: { x: node.x, y: node.y },
          arrow: {
            x: end.x - 6 * Math.cos(angle) - 3 * Math.sin(angle),
            y: end.y - 6 * Math.sin(angle) + 3 * Math.cos(angle),
          },
          curve: [0.2, 0.35, 0.65, 0.8].map(fraction => {
            const point = path.getPointAtLength(path.getTotalLength() * fraction).matrixTransform(matrix);
            return { x: point.x, y: point.y };
          }),
        };
      });
      await page.getByRole("button", { name: "Export", exact: true }).click();
      const downloadEvent = page.waitForEvent("download");
      await page.getByRole("menuitem", { name: /Diagram image \(\.png\)/ }).click();
      const download = await downloadEvent;
      assert.match(download.suggestedFilename(), /-diagram\.png$/);
      const chunks = [];
      for await (const chunk of await download.createReadStream()) chunks.push(chunk);
      const png = Buffer.concat(chunks);
      const fidelity = await page.evaluate(async ({ exported, reference, geometry }) => {
        const raster = async (url, scale) => {
          const image = new Image();
          image.src = url;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = image.width * scale;
          canvas.height = image.height * scale;
          const context = canvas.getContext("2d");
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          return { width: canvas.width, height: canvas.height,
            pixels: context.getImageData(0, 0, canvas.width, canvas.height).data };
        };
        const output = await raster(exported, 0.5);
        const expected = await raster(reference, 1);
        const colorOrigin = image => {
          let x = Infinity, y = Infinity;
          for (let row = 0; row < image.height; row++) {
            for (let col = 0; col < image.width; col++) {
              const i = (row * image.width + col) * 4;
              if (Math.abs(image.pixels[i] - 244) < 4 && Math.abs(image.pixels[i + 1] - 193) < 4 &&
                Math.abs(image.pixels[i + 2] - 139) < 4) {
                x = Math.min(x, col); y = Math.min(y, row);
              }
            }
          }
          return { x, y };
        };
        const actualOrigin = colorOrigin(output), expectedOrigin = colorOrigin(expected);
        if (![actualOrigin.x, actualOrigin.y, expectedOrigin.x, expectedOrigin.y].every(Number.isFinite)) {
          throw new Error(`Missing node background: ${JSON.stringify({ actualOrigin, expectedOrigin, output: [output.width, output.height], expected: [expected.width, expected.height] })}`);
        }
        const dx = Math.round(actualOrigin.x - expectedOrigin.x);
        const dy = Math.round(actualOrigin.y - expectedOrigin.y);
        let different = 0;
        for (let y = 0; y < expected.height; y++) {
          for (let x = 0; x < expected.width; x++) {
            const a = ((y + dy) * output.width + x + dx) * 4;
            const b = (y * expected.width + x) * 4;
            let matches = false;
            // Screen capture and 2x rasterization round fractional CSS pixels differently.
            for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
              const px = x + dx + ox, py = y + dy + oy;
              if (px < 0 || px >= output.width || py < 0 || py >= output.height) continue;
              const pixel = a + (oy * output.width + ox) * 4;
              if ([0, 1, 2].every(channel => Math.abs(output.pixels[pixel + channel] - expected.pixels[b + channel]) <= 25)) matches = true;
            }
            if (!matches) different++;
          }
        }
        const hasRed = (point, radius) => {
          const x = Math.round(point.x - geometry.node.x + dx);
          const y = Math.round(point.y - geometry.node.y + dy);
          for (let oy = -radius; oy <= radius; oy++) for (let ox = -radius; ox <= radius; ox++) {
            const i = ((y + oy) * output.width + x + ox) * 4;
            if (output.pixels[i] > 170 && output.pixels[i + 1] < 100 && output.pixels[i + 2] < 100) return true;
          }
          return false;
        };
        const background = output.pixels.slice(0, 4);
        const gridDots = [];
        for (const [left, top] of [[0, 0], [output.width - 40, output.height - 40]]) {
          let dots = 0;
          for (let y = top; y < top + 32; y++) for (let x = left; x < left + 32; x++) {
            const i = (y * output.width + x) * 4;
            if ([0, 1, 2].some(channel => Math.abs(output.pixels[i + channel] - background[channel]) > 15)) dots++;
          }
          gridDots.push(dots);
        }
        return { difference: different / (expected.width * expected.height),
          curveHits: geometry.curve.map(point => hasRed(point, 2)), arrow: hasRed(geometry.arrow, 2),
          background: Array.from(background), gridDots,
          width: output.width, height: output.height };
      }, { exported: `data:image/png;base64,${png.toString("base64")}`,
        reference: `data:image/png;base64,${reference.toString("base64")}`, geometry });
      assert.ok(fidelity.difference < 0.12, `Exported node matches the actual icon, multiline text and dimensions: ${JSON.stringify(fidelity)}`);
      assert.deepEqual(fidelity.curveHits, [true, true, true, true], "Problem flow follows the rendered spline, not center-to-center straight segments");
      assert.equal(fidelity.arrow, true, "The SVG marker retains its arrowhead fill away from the flow centerline");
      assert.equal(fidelity.background[3], 255, "Canvas background is opaque");
      assert.ok(fidelity.gridDots.every(count => count > 0), "Grid covers the full exported bounds, not only the onscreen viewport");
      assert.ok(fidelity.width < 700, "Other-scenario nodes are excluded");
      assert.deepEqual((await exportModel(page)).doc, before.doc, "Image export does not mutate document geometry or content");
      observations.fidelity = fidelity;
    });
  });
}

test("regression: PNG export includes offscreen boundaries and annotations and matches report images across zoom levels", async () => {
  await harness.run("regression: PNG full-scene bounds and report image", async ({ page }) => {
    const input = modelFixture();
    input.doc.nodes[1].position = { x: 2200, y: 120 };
    input.doc.textAnnotations = [{
      id: "a_export", text: "Offscreen annotation\nwith a second line",
      position: { x: -420, y: -280 }, size: { width: 240, height: 100 },
    }];
    input.doc.scenarios[0].textAnnotationIds = ["a_export"];
    input.doc.boundaries = [{
      id: "b_export", type: "security", title: "Exported security boundary",
      position: { x: -480, y: -340 }, size: { width: 2920, height: 600 }, nodeIds: ["n_client", "n_api"],
    }];
    input.doc.scenarios[0].boundaryIds = ["b_export"];
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "png-bounds.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(input)),
    });
    await node(page, "n_api").waitFor();
    const downloadExport = async name => {
      await page.getByRole("button", { name: "Export", exact: true }).click();
      const event = page.waitForEvent("download");
      await page.getByRole("menuitem", { name }).click();
      const chunks = [];
      for await (const chunk of await (await event).createReadStream()) chunks.push(chunk);
      return Buffer.concat(chunks);
    };
    const report = (await downloadExport(/Review report \(\.html\)/)).toString("utf8");
    const reportImage = report.match(/src="(data:image\/png;base64,[^"]+)"/)?.[1];
    assert.ok(reportImage, "Review report embeds the rendered diagram, not a missing-image fallback");
    await page.getByRole("button", { name: /^Reset canvas zoom to 100%/ }).click();
    await until(() => page.locator(".react-flow__viewport").evaluate(element =>
      Math.abs(new DOMMatrix(getComputedStyle(element).transform).a - 1) < 0.0001), "100% zoom");
    await page.context().setOffline(true);
    const png = await downloadExport(/Diagram image \(\.png\)/);
    await page.context().setOffline(false);
    const result = await page.evaluate(async ({ reportImage, png }) => {
      const image = async src => {
        const img = new Image(); img.src = src; await img.decode(); return img;
      };
      const first = await image(reportImage), second = await image(png);
      const canvas = document.createElement("canvas");
      canvas.width = second.width / 2; canvas.height = second.height / 2;
      const context = canvas.getContext("2d");
      context.drawImage(second, 0, 0, canvas.width, canvas.height);
      const viewport = document.querySelector(".react-flow__viewport").getBoundingClientRect();
      const elements = [...document.querySelectorAll(".react-flow__node, .react-flow__node *, .react-flow__edge-path, .ps-edge-label, .ps-edge-label *")]
        .map(element => element.getBoundingClientRect()).filter(rect => rect.width || rect.height);
      const left = Math.floor(Math.min(...elements.map(rect => rect.left - viewport.left)) - 48);
      const top = Math.floor(Math.min(...elements.map(rect => rect.top - viewport.top)) - 48);
      const ink = selector => {
        const rect = document.querySelector(selector).getBoundingClientRect();
        const pixels = context.getImageData(Math.round(rect.left - viewport.left - left),
          Math.round(rect.top - viewport.top - top), Math.floor(rect.width), Math.floor(rect.height)).data;
        let count = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i] < 100 && pixels[i + 1] < 100 && pixels[i + 2] < 100) count++;
        }
        return count;
      };
      return { first: [first.width, first.height], second: [second.width, second.height],
        annotationInk: ink(".ps-text-annotation-content"), boundaryInk: ink(".ps-boundary-title") };
    }, { reportImage, png: `data:image/png;base64,${png.toString("base64")}` });
    assert.ok(result.second[0] > 5800 && result.second[1] > 1200, "Full scene includes negative bounds and far-offscreen nodes");
    assert.ok(result.first.every((dimension, i) => Math.abs(dimension - result.second[i]) <= 4),
      `Image dimensions are independent of canvas zoom: ${JSON.stringify(result)}`);
    assert.ok(result.annotationInk > 100 && result.boundaryInk > 100, "Annotation and boundary text are actually rasterized");
    const filtered = modelFixture();
    filtered.view.filter.text = "Client";
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "png-filtered.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(filtered)),
    });
    await until(async () => await page.locator(".react-flow__node-process").count() === 1, "Filtered scene");
    const filteredPng = await downloadExport(/Diagram image \(\.png\)/);
    assert.ok(filteredPng.readUInt32BE(16) < 600, "PNG excludes nodes hidden by the current filter");
  });
});

test("regression: Work queue saves decisions and ADO configuration without local network submission", async () => {
  await harness.run("regression: Work queue and ADO configuration", async ({ page }) => {
    const input = modelFixture();
    input.doc.workItems = [{ id: "wi_ado_queue", description: "Legacy description retained", link: "" }];
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "work-queue.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(input)),
    });
    await page.getByRole("tab", { name: /^Work\b/ }).click();
    const panel = page.locator("#ps-inspector-panel-work");
    const work = panel.getByRole("region", { name: "Work item 1", exact: true });
    assert.equal(await work.getByLabel("Description", { exact: true }).inputValue(), "Legacy description retained");
    assert.equal(await work.getByLabel("Submission decision").inputValue(), "pending");
    assert.equal(await work.getByLabel("Severity", { exact: true }).inputValue(), "");
    await work.getByLabel("Name", { exact: true }).fill("=Review synthetic ownership");
    assert.equal(await work.getByLabel("Work item type", { exact: true }).inputValue(), "");
    assert.equal(await work.getByLabel("Weakness Type", { exact: true }).inputValue(), "");
    await work.getByLabel("Work item type", { exact: true }).selectOption("Bug");
    await work.getByLabel("Weakness Type", { exact: true }).fill("Work-specific weakness");
    await work.getByLabel("Severity", { exact: true }).selectOption("2 - High");
    await panel.getByRole("button", { name: "+ Add work item", exact: true }).click();
    await panel.getByRole("region", { name: "Work item 2", exact: true }).getByLabel("Severity", { exact: true })
      .selectOption("1 - Critical");
    await work.getByLabel("Submission decision").selectOption("accepted");
    assert.equal(await panel.getByRole("button", { name: "Submit accepted (1)", exact: true }).isDisabled(), true);
    await panel.getByText("ADO configuration", { exact: true }).click();
    assert.doesNotMatch(await panel.innerText(), /service\s*tree/i);
    const configEditor = panel.getByLabel("ADO configuration (JSON)", { exact: true });
    assert.equal(JSON.parse(await configEditor.inputValue()).inventoryId, "");
    for (const label of ["Organization URL", "Project", "Work item type", "Inventory ID", "Reviewer", "SDS field template (JSON defaults)"]) {
      assert.equal(await panel.locator(".ps-work-config").getByLabel(label, { exact: true }).count(), 0, "No competing split configuration controls");
    }
    const configuration = {
      organizationUrl: "https://dev.azure.com/synthetic", project: "Synthetic Project",
      inventoryId: "not-a-guid", reviewer: "reviewer@example.invalid",
      descriptionField: "System.Description", defaults: { "System.Tags": "synthetic" },
    };
    await configEditor.fill(JSON.stringify(configuration));
    assert.equal(await panel.getByLabel("Entra tenant ID", { exact: true }).count(), 0);
    assert.equal(await panel.getByLabel("Entra SPA client ID", { exact: true }).count(), 0);
    await panel.getByRole("button", { name: "Save ADO configuration", exact: true }).click();
    assert.match(await panel.getByRole("alert").innerText(), /Inventory ID/);
    assert.equal(await page.evaluate(() => localStorage.getItem("secure-design-studio:ado-configuration:v1")), null);
    configuration.inventoryId = "33333333-3333-4333-8333-333333333333";
    await configEditor.fill(JSON.stringify(configuration));
    await panel.getByRole("button", { name: "Save ADO configuration", exact: true }).click();
    assert.equal(await panel.getByRole("button", { name: "Connect to Azure DevOps", exact: true }).isDisabled(), true);
    const savedConfig = await page.evaluate(() => JSON.parse(localStorage.getItem("secure-design-studio:ado-configuration:v1")));
    assert.equal(savedConfig.project, "Synthetic Project");
    assert.equal(savedConfig.inventoryId, "33333333-3333-4333-8333-333333333333");
    assert.equal(savedConfig.reviewer, "reviewer@example.invalid");
    assert.equal(Object.hasOwn(savedConfig, "tenantId"), false);
    assert.equal(Object.hasOwn(savedConfig, "clientId"), false);
    assert.equal(Object.hasOwn(savedConfig, "workItemType"), false);
    await work.getByLabel("Submission decision").selectOption("rejected");
    assert.equal(await panel.getByRole("button", { name: "Submit accepted (0)", exact: true }).isDisabled(), true);
    const output = await exportModel(page);
    assert.equal(output.doc.workItems[0].title, "=Review synthetic ownership");
    assert.equal(output.doc.workItems[0].decision, "rejected");
    assert.deepEqual(output.doc.workItems.map(item => item.severity), ["2 - High", "1 - Critical"]);
    assert.equal(output.doc.workItems[0].workItemType, "Bug");
    assert.equal(output.doc.workItems[0].weaknessType, "Work-specific weakness");
    assert.equal(output.doc.workItems[1].workItemType, undefined);
    assert.equal(JSON.stringify(output).includes("22222222-2222-4222-8222-222222222222"), false,
      "ADO profile settings never enter native model exports");
    for (const value of [savedConfig.inventoryId, savedConfig.reviewer]) {
      assert.equal(JSON.stringify(output).includes(value), false, "Destination context is profile-local");
    }
    await page.evaluate(() => {
      const key = "secure-design-studio:ado-configuration:v1";
      const legacy = JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify({
        ...legacy, tenantId: "11111111-1111-4111-8111-111111111111",
        clientId: "22222222-2222-4222-8222-222222222222",
        workItemType: "Task",
        defaults: { ...legacy.defaults, "Custom.WeaknessType": "Old global weakness", "Custom.RiskRating": 2,
          "Microsoft.VSTS.Common.Priority": 2, "Microsoft.VSTS.CMMI.Blocked": "No", "Microsoft.VSTS.CMMI.RootCause": "Unknown" },
      }));
    });
    await page.reload();
    await page.getByRole("tab", { name: /^Work\b/ }).click();
    await panel.getByText("ADO configuration", { exact: true }).click();
    assert.deepEqual(JSON.parse(await configEditor.inputValue()), savedConfig);
    assert.equal(await panel.getByLabel("Entra SPA client ID", { exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("secure-design-studio:ado-configuration:v1")).tenantId),
      "11111111-1111-4111-8111-111111111111", "Reading an old profile does not silently rewrite storage");
    assert.equal(await work.getByLabel("Work item type", { exact: true }).inputValue(), "Bug");
    assert.equal(await work.getByLabel("Weakness Type", { exact: true }).inputValue(), "Work-specific weakness");
    assert.equal(await panel.getByRole("region", { name: "Work item 2", exact: true }).getByLabel("Work item type", { exact: true }).inputValue(), "",
      "The old global type is not copied onto unclassified work");
    await panel.getByRole("button", { name: "Save ADO configuration", exact: true }).click();
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("secure-design-studio:ado-configuration:v1"))),
      savedConfig, "Explicit save migrates old profile IDs away without changing the destination");
    assert.equal(await page.locator("#ps-inspector-panel-work").getByRole("region", { name: "Work item 1" })
      .getByLabel("Submission decision").inputValue(), "rejected");
    assert.equal(await page.locator("#ps-inspector-panel-work").getByRole("region", { name: "Work item 1" })
      .getByLabel("Severity", { exact: true }).inputValue(), "2 - High");
    await page.evaluate(() => localStorage.setItem("secure-design-studio:ado-submission-journal:v1", JSON.stringify({
      wi_ado_queue: { operationId: "synthetic_recovery", destinationKey: "synthetic/task",
        attemptedAt: 1, status: "submitted", adoId: 99,
        url: "https://dev.azure.com/synthetic/project/_workitems/edit/99" },
    })));
    await page.reload();
    await page.getByRole("tab", { name: /^Work\b/ }).click();
    await page.locator("#ps-inspector-panel-work").getByRole("button", { name: "Keep recorded result in model", exact: true }).click();
    const recovered = await exportModel(page);
    assert.equal(recovered.doc.workItems[0].submission.adoId, 99);
    assert.equal(recovered.doc.workItems[0].link, "https://dev.azure.com/synthetic/project/_workitems/edit/99");
  });
});

test("regression: Work exports offline ADO creation CSV and the approved Excel template without submitting", async () => {
  await harness.run("regression: ADO CSV and Excel import exports", async ({ page }) => {
    const input = modelFixture();
    input.doc.workItems = [
      { id: "wi_ado_export", title: 'Complete "finding", title', description: "Full rationale & recommendation\nOriginal references",
        severity: "2 - High", workItemType: "Bug", weaknessType: "Bug-specific weakness", decision: "accepted", link: "" },
      { id: "wi_pending", title: "Pending must not export", description: "", link: "" },
      { id: "wi_rejected", title: "Rejected must not export", description: "", decision: "rejected", link: "" },
      { id: "wi_linked", title: "Linked must not export", description: "", decision: "accepted", link: "https://example.invalid/already-created" },
    ];
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "ado-export.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(input)),
    });
    await page.getByRole("tab", { name: /^Work\b/ }).click();
    const panel = page.locator("#ps-inspector-panel-work");
    let downloadCount = 0;
    page.on("download", () => downloadCount++);
    await panel.getByRole("button", { name: "Export ADO CSV", exact: true }).click();
    assert.match(await panel.getByRole("alert").innerText(), /Save.*ADO configuration/);
    await panel.getByText("ADO configuration", { exact: true }).click();
    const defaults = {
      "System.AreaPath": "Synthetic Project\\Security", "System.AssignedTo": "owner@example.invalid",
      "System.Tags": "Synthetic review", "Custom.ReviewTeam": "Synthetic review team",
    };
    const configuration = {
      organizationUrl: "https://dev.azure.com/synthetic", project: "Synthetic Project",
      inventoryId: "33333333-3333-4333-8333-333333333333", reviewer: "reviewer@example.invalid",
      defaults,
    };
    const editor = panel.getByLabel("ADO configuration (JSON)", { exact: true });
    await editor.fill(JSON.stringify(configuration));
    await panel.getByRole("button", { name: "Save ADO configuration", exact: true }).click();
    await panel.getByRole("button", { name: "Export ADO CSV", exact: true }).click();
    assert.match(await panel.getByRole("alert").innerText(), /Custom.TeamID/);
    assert.equal(downloadCount, 0, "Missing sources cannot produce a partial import file");
    await editor.fill(JSON.stringify({ ...configuration, defaults: { ...defaults, "Custom.TeamID": "44444444-4444-4444-8444-444444444444" } }));
    await panel.getByRole("button", { name: "Save ADO configuration", exact: true }).click();
    const before = await exportModel(page);
    const readDownload = async (label, filename) => {
      const event = page.waitForEvent("download");
      await panel.getByRole("button", { name: label, exact: true }).click();
      const download = await event;
      assert.equal(download.suggestedFilename(), filename);
      const chunks = [];
      for await (const chunk of await download.createReadStream()) chunks.push(chunk);
      return Buffer.concat(chunks);
    };
    const csv = (await readDownload("Export ADO CSV", "secure-design-studio-ado-import.csv")).toString("utf8");
    const headers = ["Title", "Tags", "ServiceTree ID", "Review Team", "Work Item Type",
      "Review Type", "Area Path", "Weakness Type", "Team ID", "Security Reviewer", "Description", "Severity"];
    assert.equal(csv.split("\r\n")[0], "\uFEFF" + headers.map(value => `"${value}"`).join(","));
    assert.ok(csv.includes('"Complete ""finding"", title"'));
    assert.ok(csv.includes("Full rationale &amp; recommendation<br>Original references"));
    assert.doesNotMatch(csv, /must not export|owner@example.invalid|Created Date|Assigned To|Submission status/);
    const bytes = await readDownload("Export ADO Excel template", "secure-design-studio-ado-import.xlsx");
    const files = unzipSync(bytes);
    const sheet = new DOMParser().parseFromString(strFromU8(files["xl/worksheets/sheet1.xml"]), "application/xml");
    assert.equal(sheet.getElementsByTagName("f").length, 0);
    const rows = [...sheet.getElementsByTagName("row")].map(row => [...row.getElementsByTagName("c")].map(cell => {
      assert.equal(cell.getAttribute("t"), "inlineStr");
      return cell.getElementsByTagName("t")[0]?.textContent ?? "";
    }));
    assert.deepEqual(rows[0], ["ID", "Title", "Assigned To", "State", "Tags", "ServiceTree ID", "Review Team",
      "Created Date", "Work Item Type", "Review Type", "Area Path",
      "Weakness Type", "Team ID", "Security Reviewer", "Description", "Severity"]);
    assert.equal(rows.length, 2);
    assert.equal(rows[1][0], "");
    assert.equal(rows[1][3], "");
    assert.equal(rows[1][7], "");
    assert.equal(rows[1][2], "owner@example.invalid");
    assert.equal(rows[1][8], "Bug");
    assert.equal(rows[1][11], "Bug-specific weakness");
    assert.equal(rows[1][13], "reviewer@example.invalid");
    assert.equal(rows[1][15], "2 - High");
    assert.deepEqual((await exportModel(page)).doc, before.doc, "Exports do not mutate authored Work or create a receipt");
    assert.equal(await page.evaluate(() => localStorage.getItem("secure-design-studio:ado-submission-journal:v1")), null);
    await panel.getByRole("button", { name: "+ Add work item", exact: true }).click();
    const task = panel.getByRole("region", { name: "Work item 5", exact: true });
    await task.getByLabel("Name", { exact: true }).fill("Task follow-up");
    await task.getByLabel("Description", { exact: true }).fill("Task-specific details");
    await task.getByLabel("Work item type", { exact: true }).selectOption("Task");
    await task.getByLabel("Weakness Type", { exact: true }).fill("Task-specific weakness");
    await task.getByLabel("Severity", { exact: true }).selectOption("4 - Low");
    await task.getByLabel("Submission decision").selectOption("accepted");
    const mixedCsv = (await readDownload("Export ADO CSV", "secure-design-studio-ado-import.csv")).toString("utf8").trimEnd().split("\r\n");
    assert.equal(mixedCsv.length, 3);
    assert.ok(mixedCsv[1].includes(',"Bug",') && mixedCsv[1].includes(',"Bug-specific weakness",'));
    assert.ok(mixedCsv[2].includes(',"Task",') && mixedCsv[2].includes(',"Task-specific weakness",'));
    const mixedFiles = unzipSync(await readDownload("Export ADO Excel template", "secure-design-studio-ado-import.xlsx"));
    const mixedSheet = new DOMParser().parseFromString(strFromU8(mixedFiles["xl/worksheets/sheet1.xml"]), "application/xml");
    const mixedRows = [...mixedSheet.getElementsByTagName("row")].slice(1).map(row =>
      [...row.getElementsByTagName("t")].map(cell => cell.textContent));
    assert.deepEqual(mixedRows.map(row => [row[8], row[11], row[15]]),
      [["Bug", "Bug-specific weakness", "2 - High"], ["Task", "Task-specific weakness", "4 - Low"]]);
    await panel.getByRole("region", { name: "Work item 1", exact: true }).getByLabel("Link", { exact: true })
      .fill("https://dev.azure.com/synthetic/_workitems/edit/123");
    await task.getByLabel("Link", { exact: true }).fill("https://dev.azure.com/synthetic/_workitems/edit/124");
    await panel.getByRole("button", { name: "Export ADO CSV", exact: true }).click();
    assert.match(await panel.getByRole("alert").innerText(), /Accept at least one unlinked/);
    assert.equal(downloadCount, 6, "Only the single/mixed CSV and XLSX exports and two native model snapshots were downloaded");
  });
});

test("regression: ADO export failures stay visible beside the buttons and explain excluded work", async () => {
  await harness.run("regression: visible ADO export feedback", async ({ page }) => {
    const input = modelFixture();
    input.doc.workItems = Array.from({ length: 18 }, (_, index) => ({
      id: `wi_feedback_${index}`, title: `Synthetic finding ${index + 1}`,
      description: "Complete synthetic finding", severity: "2 - High", workItemType: "Bug",
      weaknessType: "Individual weakness", decision: "pending", link: "",
    }));
    input.doc.workItems[0] = { ...input.doc.workItems[0], decision: "accepted", link: "https://example.invalid/already-tracked" };
    input.doc.workItems[1].decision = "rejected";
    input.doc.workItems[2] = { ...input.doc.workItems[2], decision: "accepted", submission: {
      operationId: "synthetic_unknown", destinationKey: "synthetic", status: "unknown", attemptedAt: 1,
    } };
    delete input.doc.workItems[17].severity;
    delete input.doc.workItems[17].workItemType;
    delete input.doc.workItems[17].weaknessType;
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "export-feedback.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(input)),
    });
    await page.getByRole("tab", { name: /^Work\b/ }).click();
    const panel = page.locator("#ps-inspector-panel-work");
    await panel.getByText("ADO configuration", { exact: true }).click();
    const configuration = {
      organizationUrl: "https://dev.azure.com/synthetic", project: "Synthetic Project",
      inventoryId: "33333333-3333-4333-8333-333333333333", reviewer: "reviewer@example.invalid",
      defaults: {
        "System.AreaPath": "Synthetic Project", "Custom.ReviewTeam": "Synthetic review team",
        "Custom.TeamID": "44444444-4444-4444-8444-444444444444",
      },
    };
    await panel.getByLabel("Load ADO configuration JSON", { exact: true }).setInputFiles({
      name: "configuration.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(configuration)),
    });
    await panel.getByText("JSON loaded into the editor. Save ADO configuration to apply it.", { exact: true }).waitFor();
    await panel.getByRole("button", { name: "Save ADO configuration", exact: true }).click();
    let downloadCount = 0;
    page.on("download", () => downloadCount++);
    const assertFailureVisible = async (pattern, ownerPanel = panel) => {
      const alert = ownerPanel.getByRole("alert").filter({ hasText: pattern });
      await alert.waitFor();
      await alert.evaluate(element => new Promise(resolve => {
        const view = element.ownerDocument.defaultView;
        view.requestAnimationFrame(() => view.requestAnimationFrame(resolve));
      }));
      const box = await alert.evaluate(element => {
        const rect = element.getBoundingClientRect();
        return { y: rect.y, height: rect.height, viewportHeight: element.ownerDocument.defaultView.innerHeight };
      });
      assert.ok(box.y >= 0 && box.y + box.height <= box.viewportHeight,
        `Export feedback must be in the viewport after clicking a bottom action: ${JSON.stringify(box)}`);
      assert.equal(await alert.evaluate(element => element === element.ownerDocument.activeElement), true,
        "Keyboard focus must announce the actionable export failure");
    };
    for (const label of ["Export ADO CSV", "Export ADO Excel template"]) {
      if (label === "Export ADO Excel template") await page.setViewportSize({ width: 320, height: 720 });
      await panel.getByRole("button", { name: label, exact: true }).click();
      await assertFailureVisible(/Accept at least one unlinked/);
      assert.equal(downloadCount, 0);
    }
    await page.setViewportSize({ width: 1366, height: 900 });
    const readiness = panel.getByRole("status", { name: "ADO work selection", exact: true });
    assert.match(await readiness.innerText(), /0 selected.*15 pending review.*1 rejected.*1 linked.*1 recorded/);
    const last = panel.getByRole("region", { name: "Work item 18", exact: true });
    await last.getByLabel("Submission decision").selectOption("accepted");
    await panel.getByRole("button", { name: "Export ADO CSV", exact: true }).click();
    await assertFailureVisible(/Work item 18.*Work item type/);
    await last.getByLabel("Work item type", { exact: true }).selectOption("Task");
    await panel.getByRole("button", { name: "Export ADO CSV", exact: true }).click();
    await assertFailureVisible(/Work item 18.*Severity/);
    assert.equal(downloadCount, 0, "Incomplete accepted work does not produce a misleading import file");
    await last.getByLabel("Severity", { exact: true }).selectOption("2 - High");
    assert.equal(await last.getByLabel("Weakness Type", { exact: true }).inputValue(), "", "Blank optional weakness is allowed");
    const checkDownload = async (owner, ownerPanel, label, extension) => {
      const event = owner.waitForEvent("download");
      await ownerPanel.getByRole("button", { name: label, exact: true }).click();
      const download = await event;
      assert.equal(download.suggestedFilename(), `secure-design-studio-ado-import.${extension}`);
      const chunks = [];
      for await (const chunk of await download.createReadStream()) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      if (extension === "csv") {
        const lines = bytes.toString("utf8").trimEnd().split("\r\n");
        assert.equal(lines.length, 2, "Only the one accepted, unlinked, complete item is exported");
        assert.ok(lines[1].startsWith('"Synthetic finding 18",'));
        assert.equal(lines[1].split(",")[7], '""', "The synthetic CSV row has an empty Weakness Type cell");
      } else {
        const files = unzipSync(bytes);
        const sheet = new DOMParser().parseFromString(strFromU8(files["xl/worksheets/sheet1.xml"]), "application/xml");
        const rows = [...sheet.getElementsByTagName("row")];
        assert.equal(rows.length, 2);
        assert.equal(rows[1].getElementsByTagName("t")[1].textContent, "Synthetic finding 18");
        assert.equal(rows[1].getElementsByTagName("t")[11].textContent, "");
      }
      await ownerPanel.getByRole("status", { name: "ADO export result", exact: true }).filter({ hasText: /1 work item/ }).waitFor();
    };
    for (const [label, extension] of [["Export ADO CSV", "csv"], ["Export ADO Excel template", "xlsx"]]) {
      await checkDownload(page, panel, label, extension);
    }
    assert.equal(downloadCount, 2);
    assert.match(await readiness.innerText(), /1 selected/);
    const linked = panel.getByRole("region", { name: "Work item 1", exact: true });
    assert.equal(await linked.getByLabel("Link", { exact: true }).inputValue(), input.doc.workItems[0].link,
      "Repair must not clear existing tracker links to bypass duplicate guards");
    assert.match(await linked.innerText(), /existing.*tracker|existing.*work item/i);
    assert.match(await linked.innerText(), /not.*destination/i);
    const popupEvent = page.context().waitForEvent("page");
    await page.getByRole("combobox", { name: "Inspector display", exact: true }).selectOption("window");
    const child = await popupEvent;
    child.on("download", () => downloadCount++);
    const childPanel = child.locator("#ps-inspector-panel-work");
    const childLast = childPanel.getByRole("region", { name: "Work item 18", exact: true });
    await childLast.getByLabel("Submission decision").selectOption("pending");
    await childPanel.getByRole("button", { name: "Export ADO CSV", exact: true }).click();
    await assertFailureVisible(/Accept at least one unlinked/, childPanel);
    await childLast.getByLabel("Submission decision").selectOption("accepted");
    for (const [label, extension] of [["Export ADO CSV", "csv"], ["Export ADO Excel template", "xlsx"]]) {
      await checkDownload(child, childPanel, label, extension);
    }
    assert.equal(downloadCount, 4, "Both file formats work from the owning popup document too");
    await child.close();
  });
});

test("regression: Work configuration JSON loads, saves and downloads atomically without using stale settings", async () => {
  await harness.run("regression: single ADO configuration JSON", async ({ page }) => {
    await page.getByRole("tab", { name: /^Work\b/ }).click();
    const panel = page.locator("#ps-inspector-panel-work");
    await panel.getByText("ADO configuration", { exact: true }).click();
    const editor = panel.getByLabel("ADO configuration (JSON)", { exact: true });
    const save = panel.getByRole("button", { name: "Save ADO configuration", exact: true });
    const input = panel.getByLabel("Load ADO configuration JSON", { exact: true });
    const configuration = {
      organizationUrl: "https://dev.azure.com/synthetic", project: "Synthetic Project",
      inventoryId: "33333333-3333-4333-8333-333333333333", reviewer: "reviewer@example.invalid",
      descriptionField: "System.Description",
      defaults: { "System.AreaPath": "Synthetic Project\\Area", "System.IterationPath": "Synthetic Project" },
    };
    const key = "secure-design-studio:ado-configuration:v1";
    const stored = () => page.evaluate(key => localStorage.getItem(key), key);
    await editor.fill(JSON.stringify(configuration));
    assert.equal(await panel.getByRole("button", { name: "Export ADO CSV", exact: true }).isDisabled(), true);
    await save.click();
    const original = await stored();
    assert.deepEqual(JSON.parse(original), configuration, "Pasting the complete configuration saves every section together");
    await editor.fill('{"private":"never-echo-in-error",');
    await save.click();
    assert.match(await panel.getByRole("alert").innerText(), /JSON is invalid/);
    assert.doesNotMatch(await panel.getByRole("alert").innerText(), /never-echo/);
    assert.equal(await stored(), original);
    await editor.fill(JSON.stringify({ ...configuration, project: "Other Project" }));
    await save.click();
    assert.match(await panel.getByRole("alert").innerText(), /System.AreaPath.*Other Project/);
    assert.equal(await stored(), original, "A foreign Area Path cannot replace the saved destination");
    await editor.fill(JSON.stringify({
      ...configuration, defaults: { ...configuration.defaults, "System.IterationPath": "Other Project" },
    }));
    await save.click();
    assert.match(await panel.getByRole("alert").innerText(), /System.IterationPath/);
    assert.equal(await stored(), original);
    await editor.fill(JSON.stringify(configuration));
    await save.click();
    const beforeLoad = await editor.inputValue();
    await input.setInputFiles({
      name: "defaults-only.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(configuration.defaults)),
    });
    await panel.getByRole("alert").filter({ hasText: /complete ADO configuration/ }).waitFor();
    assert.equal(await editor.inputValue(), beforeLoad, "An invalid file does not discard the editor draft");
    const changed = {
      ...configuration, project: "Other Project",
      defaults: { "System.AreaPath": "Other Project", "System.IterationPath": "Other Project" },
    };
    await input.setInputFiles({
      name: "complete-configuration.json", mimeType: "application/json",
      buffer: Buffer.from("\uFEFF" + JSON.stringify(changed)),
    });
    await panel.getByText("JSON loaded into the editor. Save ADO configuration to apply it.", { exact: true }).waitFor();
    assert.deepEqual(JSON.parse(await editor.inputValue()), changed);
    assert.equal(await stored(), original, "Load is draft-only, not an implicit destination switch");
    for (const label of ["Export ADO CSV", "Export ADO Excel template", "Connect to Azure DevOps", "Submit accepted (0)"]) {
      assert.equal(await panel.getByRole("button", { name: label, exact: true }).isDisabled(), true);
    }
    await panel.getByText(/Unsaved configuration JSON/).waitFor();
    await page.getByRole("tab", { name: /^Data\b/ }).click();
    await page.getByRole("tab", { name: /^Work\b/ }).click();
    assert.deepEqual(JSON.parse(await editor.inputValue()), changed, "The JSON draft survives tab switches");
    const downloadEvent = page.waitForEvent("download");
    await panel.getByRole("button", { name: "Download JSON", exact: true }).click();
    const download = await downloadEvent;
    assert.equal(download.suggestedFilename(), "secure-design-studio-ado-config.json");
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString("utf8")), changed);
    assert.equal(await stored(), original, "Downloading the edited JSON does not apply it");
    await save.click();
    assert.deepEqual(JSON.parse(await stored()), changed);
    assert.equal(await panel.getByRole("button", { name: "Export ADO CSV", exact: true }).isEnabled(), true);
    await page.reload();
    await page.getByRole("tab", { name: /^Work\b/ }).click();
    await panel.getByText("ADO configuration", { exact: true }).click();
    assert.deepEqual(JSON.parse(await editor.inputValue()), changed);
    const broken = '{"project":"recover-me",';
    await page.evaluate(({ key, broken }) => localStorage.setItem(key, broken), { key, broken });
    await page.reload();
    await page.getByRole("tab", { name: /^Work\b/ }).click();
    await panel.getByText("ADO configuration", { exact: true }).click();
    assert.equal(await editor.inputValue(), broken, "Malformed saved JSON remains available for repair");
    assert.equal(await stored(), broken, "Recovery does not overwrite the stored source");
    await editor.fill(JSON.stringify(changed));
    await save.click();
    assert.equal(await panel.getByRole("alert").count(), 0);
    assert.deepEqual(JSON.parse(await stored()), changed);
  });
});

test("usability: Work JSON configuration and individual severity remain reachable at 320px", async () => {
  await harness.run("usability: narrow Work JSON configuration and severity", async ({ page }) => {
    const input = modelFixture();
    input.doc.workItems = [{ id: "wi_narrow", title: "Synthetic finding", description: "Synthetic description", link: "" }];
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "work-narrow.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(input)),
    });
    await page.setViewportSize({ width: 320, height: 720 });
    await page.getByRole("tab", { name: /^Work\b/ }).click();
    const panel = page.locator("#ps-inspector-panel-work");
    await panel.getByText("ADO configuration", { exact: true }).click();
    const editor = panel.getByLabel("ADO configuration (JSON)", { exact: true });
    await editor.fill(JSON.stringify({
      organizationUrl: "https://dev.azure.com/synthetic", project: "Synthetic Project",
      inventoryId: "33333333-3333-4333-8333-333333333333", reviewer: "reviewer@example.invalid", defaults: {},
    }, null, 2));
    await editor.press("Tab");
    assert.equal(await panel.getByRole("button", { name: "Load JSON file", exact: true }).evaluate(element => element === element.ownerDocument.activeElement), true);
    await panel.getByRole("button", { name: "Save ADO configuration", exact: true }).click();
    const severity = panel.getByLabel("Severity", { exact: true });
    const type = panel.getByLabel("Work item type", { exact: true });
    const weakness = panel.getByLabel("Weakness Type", { exact: true });
    await type.selectOption("Task");
    await weakness.fill("Task classification");
    await severity.selectOption("4 - Low");
    await severity.selectOption("");
    assert.equal(await severity.inputValue(), "", "The author can explicitly clear a pending finding's severity");
    for (const control of [editor, panel.getByRole("button", { name: "Load JSON file", exact: true }),
      panel.getByRole("button", { name: "Save ADO configuration", exact: true }),
      panel.getByRole("button", { name: "Download JSON", exact: true }), type, weakness, severity,
      panel.getByRole("button", { name: "Export ADO CSV", exact: true }),
      panel.getByRole("button", { name: "Export ADO Excel template", exact: true })]) {
      await control.scrollIntoViewIfNeeded();
      const bounds = await control.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 321, "Work fields fit the narrow viewport");
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  });
});

test("usability: all inspector tabs share one persistent docked, floating and popup surface and workbook", async () => {
  await harness.run("usability: unified inspector presentations", async ({ page }) => {
    const input = modelFixture();
    input.doc.workItems = [{ id: "wi_export", description: "=Work to retain", link: "" }];
    input.doc.comments = [{ id: "c_export", scenarioId: "s_primary", targetKind: "edge", targetId: "e_request",
      status: "Active", createdAt: 0, text: "Comment to retain", replies: [] }];
    input.doc.deviations = [{ id: "dev_export", key: "synthetic", kind: "other", title: "Deviation to retain",
      description: "Synthetic evidence", explanation: "Missing evidence", status: "Active", scenarioIds: [],
      evidenceIds: [], createdAt: 0, updatedAt: 0 }];
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "inspector.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(input)),
    });
    const comparison = structuredClone(input);
    comparison.doc.edges[0].title = "Previous flow";
    await page.locator("#ps-file-compare-input").setInputFiles({
      name: "before.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(comparison)),
    });
    await until(() => page.evaluate(key => Boolean(localStorage.getItem(key)), autosaveKey), "inspector fixture autosaved");
    const before = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), autosaveKey);
    await page.getByRole("tab", { name: /^Review Comment\b/ }).click();
    await page.getByRole("button", { name: "Details", exact: true }).click();
    await page.getByPlaceholder("Reply…", { exact: true }).fill("Unsent reply survives");

    for (const [tab, id] of [
      ["Properties", "properties"], ["Edges", "edges"], ["Review Comment", "comments"],
      ["Deviations", "deviations"], ["Changes", "changes"], ["Data", "data"], ["Work", "work"], ["Findings", "findings"], ["AI Assistant", "assistant"],
    ]) {
      await page.getByRole("tab", { name: new RegExp(`^${tab}\\b`) }).click();
      const panelId = `#ps-inspector-panel-${id}`;
      await page.locator(panelId).evaluate(element => { element.dataset.surfaceIdentity = "same-mounted-panel"; });
      await page.getByRole("combobox", { name: "Inspector display", exact: true }).selectOption("floating");
      const floating = page.getByRole("dialog", { name: "Inspector", exact: true });
      await floating.waitFor();
      assert.equal(await page.locator(".ps-inspector-dock").isVisible(), false);
      assert.equal(await floating.locator(panelId).getAttribute("data-surface-identity"), "same-mounted-panel");
      const pending = page.context().waitForEvent("page");
      await floating.getByRole("combobox", { name: "Inspector display", exact: true }).selectOption("window");
      const child = await pending;
      await child.locator(panelId).waitFor();
      assert.equal(await child.locator(panelId).getAttribute("data-surface-identity"), "same-mounted-panel");
      assert.equal(await child.getByRole("tablist", { name: "Inspector views" }).count(), 1);
      assert.equal(await child.evaluate(() => window.opener), null);
      assert.equal(await child.locator("script").count(), 0, "Popup only receives styles and the existing portal");
      if (id === "comments") {
        assert.equal(await child.getByPlaceholder("Reply…", { exact: true }).inputValue(), "Unsent reply survives");
        await child.getByPlaceholder("Reply…", { exact: true }).fill("Edited in popup");
      }
      if (id === "work" || id === "data" || id === "comments") {
        const dialogPending = child.waitForEvent("dialog", { timeout: 6000 });
        const deleting = id === "comments"
          ? child.getByRole("button", { name: "Delete", exact: true })
          : child.locator(panelId).locator(".ps-data-actions button").first();
        const clickPending = deleting.click();
        const dialog = await dialogPending;
        assert.equal(dialog.type(), "confirm", "Confirmation belongs to the inspector window");
        await dialog.dismiss();
        await clickPending;
      }
      if (id === "data") {
        await child.getByRole("tab", { name: /^Work\b/ }).click();
        await child.getByRole("tab", { name: /^Data\b/ }).click();
        const downloadPending = child.waitForEvent("download");
        await child.getByRole("button", { name: "Export all inspector data (.xlsx)", exact: true }).click();
        const download = await downloadPending;
        assert.equal(download.suggestedFilename(), "secure-design-studio-inspector.xlsx");
        const chunks = [];
        for await (const chunk of await download.createReadStream()) chunks.push(chunk);
        const files = unzipSync(Buffer.concat(chunks));
        const workbook = new DOMParser().parseFromString(strFromU8(files["xl/workbook.xml"]), "application/xml");
        const names = [...workbook.getElementsByTagName("sheet")].map(sheet => sheet.getAttribute("name"));
        for (const name of ["Data", "Work", "Comments", "Edges", "Scenarios", "Deviations", "Changes", "AI findings", "Issues"]) {
          assert.ok(names.includes(name), name);
        }
        assert.match(strFromU8(files[`xl/worksheets/sheet${names.indexOf("Work") + 1}.xml`]), /=Work to retain/);
        assert.match(strFromU8(files[`xl/worksheets/sheet${names.indexOf("Edges") + 1}.xml`]), /Archive payload/,
          "Other scenarios export too");
        assert.match(strFromU8(files[`xl/worksheets/sheet${names.indexOf("Changes") + 1}.xml`]), /Previous flow/);
      }
      await child.close();
      await page.locator(panelId).waitFor();
      assert.equal(await page.getByRole("combobox", { name: "Inspector display", exact: true }).inputValue(), "docked");
      assert.equal(await page.locator(panelId).getAttribute("data-surface-identity"), "same-mounted-panel");
    }
    await page.getByRole("tab", { name: /^Review Comment\b/ }).click();
    assert.equal(await page.getByPlaceholder("Reply…", { exact: true }).inputValue(), "Edited in popup");
    await page.getByRole("button", { name: "Close inspector", exact: true }).click();
    await page.getByRole("button", { name: "Open inspector", exact: true }).click();
    assert.equal(await page.getByPlaceholder("Reply…", { exact: true }).inputValue(), "Edited in popup",
      "Closing/reopening also preserves unfinished tab drafts");
    const after = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), autosaveKey);
    assert.deepEqual(after.doc, before.doc);
    assert.deepEqual(after.past, before.past);
    await page.getByRole("tab", { name: /^Changes\b/ }).click();
    const pending = page.context().waitForEvent("page");
    await page.getByRole("combobox", { name: "Inspector display", exact: true }).selectOption("window");
    const child = await pending;
    const confirmation = child.waitForEvent("dialog", { timeout: 6000 });
    const removal = child.getByRole("button", { name: "Remove comparison", exact: true }).click();
    await (await confirmation).accept();
    await removal;
    await until(() => child.locator("#ps-inspector-tab-properties").evaluate(element => element === element.ownerDocument.activeElement),
      "Removing a comparison restores Properties focus inside the popup");
    await child.close();
  });
});

test("regression: catalog selector groups Microsoft, scopes Generic and discovers future sources", async () => {
  await harness.run("regression: catalog source routes", async ({ page }) => {
    const input = modelFixture();
    // Old documents must acquire newly shipped types without losing custom types.
    input.doc.nodeTypes = input.doc.nodeTypes.filter(type => !type.id.startsWith("generic."));
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "old-catalog.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(input)),
    });
    const model = page.getByRole("button", { name: "Model", exact: true });
    await model.click();
    assert.equal(await page.getByRole("menuitem", { name: /^(Azure|Generic) Type Catalog/ }).count(), 0);
    await page.getByRole("menuitem", { name: /^Node Type Catalog/ }).click();
    const catalog = page.getByRole("dialog", { name: "Node type catalog", exact: true });
    const selector = catalog.getByRole("combobox", { name: "Catalog", exact: true });
    assert.equal(await selector.inputValue(), "all");
    await selector.selectOption({ label: "Document" });
    await catalog.getByRole("button", { name: /Browser test process/ }).waitFor();
    await selector.selectOption({ label: "Generic" });
    assert.equal(await catalog.locator(".ps-catalog-row").count(), 29);
    await catalog.getByRole("searchbox").fill("firewall");
    assert.equal(await catalog.locator(".ps-catalog-row").count(), 2);
    await catalog.getByRole("searchbox").fill("Dataverse");
    assert.equal(await catalog.locator(".ps-catalog-row").count(), 0);
    await catalog.getByText("No node types match this catalog and search.", { exact: true }).waitFor();
    await catalog.getByRole("searchbox").fill("Host (server / VM)");
    await catalog.locator(".ps-catalog-row").click();
    assert.equal(await catalog.getByRole("textbox", { name: "Stable ID", exact: true }).inputValue(), "generic.compute.host");
    assert.match(await catalog.getByRole("textbox", { name: "Guidance content", exact: true }).inputValue(), /Controls to verify\n/);
    assert.equal(await catalog.getByRole("combobox", { name: "Catalog", exact: true }).isDisabled(), true);
    await catalog.getByRole("textbox", { name: "Label", exact: true }).fill("Saved generic host");
    await catalog.getByRole("button", { name: "Save type", exact: true }).click();
    await catalog.getByRole("button", { name: "Close", exact: true }).click();
    await model.click();
    await page.getByRole("menuitem", { name: /^Node Type Catalog/ }).click();
    assert.equal(await selector.inputValue(), "all");
    await selector.selectOption({ label: "Generic" });
    assert.equal(await catalog.locator(".ps-catalog-row").count(), 29);
    await catalog.getByRole("button", { name: /Saved generic host/ }).waitFor();
    await selector.selectOption({ label: "Microsoft" });
    assert.equal(await catalog.locator(".ps-catalog-row").count(), 169);
    for (const id of ["Dataverse", "m365_copilot"]) {
      await catalog.getByRole("searchbox").fill(id);
      assert.ok(await catalog.locator(".ps-catalog-row").count() > 0, id);
    }
    await catalog.getByRole("searchbox").fill("");
    await selector.selectOption("all");
    await catalog.getByRole("searchbox").fill("Browser test process");
    assert.equal(await catalog.locator(".ps-catalog-row").count(), 1);
    await catalog.getByRole("button", { name: "Close", exact: true }).click();
  });
});

test("usability: scoped catalogs support keyboard entry, focus return and narrow layout", async () => {
  await harness.run("usability: scoped catalog navigation", async ({ page }) => {
    const model = page.getByRole("button", { name: "Model", exact: true });
    for (const label of ["Generic", "Microsoft"]) {
      await model.focus();
      await page.keyboard.press("ArrowDown");
      await until(() => page.evaluate(() => document.activeElement?.getAttribute("role") === "menuitem"), "Model menu keyboard focus");
      await page.keyboard.press("N");
      await page.keyboard.press("Enter");
      const catalog = page.getByRole("dialog", { name: "Node type catalog", exact: true });
      await catalog.waitFor();
      assert.equal(await catalog.getByRole("searchbox").evaluate(el => el === document.activeElement), true);
      await catalog.getByRole("combobox", { name: "Catalog", exact: true }).selectOption({ label });
      assert.equal(await catalog.locator(".ps-catalog-row").count(), label === "Generic" ? 29 : 169);
      await page.keyboard.press("Escape");
      await until(() => model.evaluate(el => el === document.activeElement), "catalog focus returns to Model");
    }
    await page.setViewportSize({ width: 320, height: 640 });
    await model.click();
    await page.getByRole("menuitem", { name: /^Node Type Catalog/ }).click();
    const catalog = page.getByRole("dialog", { name: "Node type catalog", exact: true });
    await catalog.getByRole("combobox", { name: "Catalog", exact: true }).selectOption({ label: "Generic" });
    assert.equal(await catalog.locator(".ps-catalog-row").count(), 29);
    await catalog.getByRole("combobox", { name: "Catalog", exact: true }).selectOption({ label: "Microsoft" });
    assert.equal(await catalog.locator(".ps-catalog-row").count(), 169);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await catalog.getByRole("button", { name: "Close", exact: true }).click();
  });
});

for (const { boundaryType, theme } of ["security", "privacy"].flatMap(boundaryType =>
  ["light", "dark"].map(theme => ({ boundaryType, theme })))) {
  test(`regression: ${boundaryType} boundary moves only from its perimeter, not its empty interior (${theme})`, async () => {
    await harness.run(`regression: ${boundaryType} boundary perimeter interaction (${theme})`, async ({ page }) => {
      await page.setViewportSize({ width: 1920, height: 1080 });
      if (theme === "dark") {
        await page.getByRole("button", { name: "Settings", exact: true }).click();
        await page.getByRole("menuitemcheckbox", { name: /Dark Theme/ }).click();
        await page.keyboard.press("Escape");
      }
      const input = modelFixture();
      input.doc.nodes = input.doc.nodes.slice(0, 2);
      input.doc.nodes[0].position = { x: 180, y: 190 };
      input.doc.nodes[1].position = { x: 520, y: 190 };
      input.doc.edges = input.doc.edges.slice(0, 1);
      input.doc.scenarios = input.doc.scenarios.slice(0, 1);
      input.doc.scenarios[0].edgeIds = ["e_request"];
      input.doc.scenarios[0].edgeNumbers = { e_request: 7 };
      input.doc.boundaries = [{
        id: "b_drag", type: boundaryType, title: "Drag perimeter", nodeIds: ["n_client", "n_api"],
        position: { x: 80, y: 80 }, size: { width: 760, height: 460 },
      }];
      input.doc.scenarios[0].boundaryIds = ["b_drag"];
      await page.locator("#ps-file-open-input").setInputFiles({
        name: "boundary-drag.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(input)),
      });
      const boundary = page.locator('.react-flow__node-boundary[data-id="b_drag"]');
      await boundary.waitFor();
      await page.getByRole("button", { name: "Fit model to view", exact: true }).click();
      await page.getByRole("button", { name: /^Reset canvas zoom to 100%/ }).click();
      await until(() => page.locator(".react-flow__viewport").evaluate(el =>
        new DOMMatrix(getComputedStyle(el).transform).a === 1), "exact authored scale after fitting");
      const initialBox = await boundary.boundingBox();
      const canvasBox = await page.locator(".ps-canvas").boundingBox();
      const panX = canvasBox.x + canvasBox.width - 30;
      const panY = canvasBox.y + canvasBox.height - 120;
      await page.mouse.move(panX, panY);
      await page.mouse.down();
      await page.mouse.move(
        panX + canvasBox.x + (canvasBox.width - initialBox.width) / 2 - initialBox.x,
        panY + canvasBox.y + (canvasBox.height - initialBox.height) / 2 - initialBox.y,
        { steps: 10 },
      );
      await page.mouse.up();
      await until(async () => {
        const box = await boundary.boundingBox();
        const canvas = await page.locator(".ps-canvas").boundingBox();
        return box && box.x > canvas.x && box.y > canvas.y &&
          box.x + box.width < canvas.x + canvas.width && box.y + box.height < canvas.y + canvas.height;
      }, "boundary fitted inside canvas");
      const read = () => page.evaluate(async key => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        window.dispatchEvent(new Event("pagehide"));
        return JSON.parse(localStorage.getItem(key));
      }, autosaveKey);
      const drag = async (x, y, dx, dy) => {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx, y + dy, { steps: 10 });
        await page.mouse.up();
      };
      const before = await read();
      let box = await boundary.boundingBox();
      await drag(box.x + box.width * .65, box.y + box.height * .72, 25, 20);
      let state = await read();
      assert.deepEqual(state.doc, before.doc, "Empty interior drag must not move the boundary or its nodes");
      assert.deepEqual(state.past, before.past, "Canvas panning must not create a model history entry");

      // All four border strips must move the boundary and both members together.
      for (const side of ["left", "right", "top", "bottom"]) {
        const prior = await read();
        box = await boundary.boundingBox();
        const x = side === "left" ? box.x + 1 : side === "right" ? box.x + box.width - 1 : box.x + box.width * .72;
        const y = side === "top" ? box.y + 1 : side === "bottom" ? box.y + box.height - 1 : box.y + box.height * .72;
        await drag(x, y, 18, 12);
        state = await read();
        const moved = state.doc.boundaries[0];
        const original = prior.doc.boundaries[0];
        assert.ok(moved.position.x > original.position.x && moved.position.y > original.position.y, `${side} border drag moves`);
        assert.deepEqual(moved.size, original.size, "Border dragging is not resizing");
        for (const n of state.doc.nodes) {
          const old = prior.doc.nodes.find(item => item.id === n.id);
          assert.ok(Math.abs(n.position.x - old.position.x - moved.position.x + original.position.x) < .01);
          assert.ok(Math.abs(n.position.y - old.position.y - moved.position.y + original.position.y) < .01);
        }
        assert.equal(state.past.length, prior.past.length + 1, "One snapshot per perimeter gesture");
        await page.getByRole("button", { name: "Undo", exact: true }).click();
        assert.deepEqual((await read()).doc, prior.doc);
        await page.getByRole("button", { name: "Redo", exact: true }).click();
        assert.deepEqual((await read()).doc, state.doc);
        await page.getByRole("button", { name: "Undo", exact: true }).click();
      }

      await boundary.locator(".ps-boundary-title").click();
      const selected = await read();
      box = await boundary.boundingBox();
      await drag(box.x + box.width * .7, box.y + box.height * .75, -20, -15);
      assert.deepEqual((await read()).doc, selected.doc, "Selected boundary interior also passes through");
      assert.deepEqual((await read()).past, selected.past);
      const edge = page.locator('.react-flow__edge[data-id="e_request"]');
      const edgePoint = await edge.locator(".react-flow__edge-path").evaluate(path => {
        const point = path.getPointAtLength(path.getTotalLength() * .65);
        const screen = new DOMPoint(point.x, point.y).matrixTransform(path.getScreenCTM());
        return { x: screen.x, y: screen.y };
      });
      await page.mouse.click(edgePoint.x, edgePoint.y);
      await until(() => edge.getAttribute("class").then(value => /\bselected\b/.test(value)), "flow under boundary interior selectable");
      const routed = await read();
      assert.deepEqual(routed.doc.boundaries, selected.doc.boundaries, "Editing the underlying flow must not move the boundary");
      assert.deepEqual(routed.doc.nodes, selected.doc.nodes);
      assert.equal(routed.doc.edges[0].waypoints.length, 1, "The existing flow-line gesture still creates its routing waypoint");
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      assert.deepEqual((await read()).doc, selected.doc);
      await node(page, "n_client").click();
      const nodeBefore = await read();
      const nodeBox = await node(page, "n_client").boundingBox();
      await drag(nodeBox.x + nodeBox.width * .5, nodeBox.y + nodeBox.height * .75, 20, 12);
      const nodeAfter = await read();
      assert.deepEqual(nodeAfter.doc.boundaries, nodeBefore.doc.boundaries, "Dragging a member inside must not move the boundary");
      assert.notDeepEqual(nodeAfter.doc.nodes[0].position, nodeBefore.doc.nodes[0].position);
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      assert.deepEqual((await read()).doc, nodeBefore.doc);

      await boundary.locator(".ps-boundary-title").dblclick();
      await boundary.locator(".ps-boundary-title-input").fill("Renamed boundary");
      await boundary.locator(".ps-boundary-title-input").press("Enter");
      await until(async () => (await read()).doc.boundaries[0].title === "Renamed boundary", "boundary title remains editable");
      const resizeBefore = await read();
      const handle = boundary.locator(".ps-boundary-resize-handle.bottom.right");
      const handleBox = await handle.boundingBox();
      assert.ok(handleBox, "Selected boundary keeps its resize handle");
      await drag(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2, 25, 18);
      const resized = await read();
      assert.ok(resized.doc.boundaries[0].size.width > resizeBefore.doc.boundaries[0].size.width);
      assert.deepEqual(resized.doc.nodes, resizeBefore.doc.nodes);
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      assert.deepEqual((await read()).doc, resizeBefore.doc);
    });
  });
}

test("regression: an outer boundary does not intercept an inner boundary perimeter", async () => {
  await harness.run("regression: nested boundary perimeter", async ({ page }) => {
    const input = modelFixture();
    input.doc.nodes = input.doc.nodes.slice(0, 2);
    input.doc.edges = input.doc.edges.slice(0, 2);
    input.doc.scenarios = input.doc.scenarios.slice(0, 1);
    input.doc.boundaries = [
      { id: "inner", title: "Inner boundary", type: "privacy", nodeIds: ["n_client", "n_api"],
        position: { x: 60, y: 60 }, size: { width: 640, height: 360 } },
      { id: "outer", title: "Outer boundary", type: "security", nodeIds: ["n_client", "n_api"],
        position: { x: 0, y: 0 }, size: { width: 820, height: 520 } },
    ];
    input.doc.scenarios[0].boundaryIds = ["inner", "outer"];
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "nested-boundaries.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(input)),
    });
    const inner = page.locator('.react-flow__node-boundary[data-id="inner"]');
    const outer = page.locator('.react-flow__node-boundary[data-id="outer"]');
    await inner.waitFor();
    await page.getByRole("button", { name: "Fit model to view", exact: true }).click();
    await outer.locator(".ps-boundary-title").click();
    const read = () => page.evaluate(async key => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      window.dispatchEvent(new Event("pagehide"));
      return JSON.parse(localStorage.getItem(key));
    }, autosaveKey);
    const before = await read();
    const box = await inner.boundingBox();
    await page.mouse.move(box.x + box.width - 1, box.y + box.height * .7);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width + 19, box.y + box.height * .7 + 10, { steps: 10 });
    await page.mouse.up();
    const after = await read();
    assert.notDeepEqual(after.doc.boundaries.find(b => b.id === "inner").position, before.doc.boundaries.find(b => b.id === "inner").position);
    assert.deepEqual(after.doc.boundaries.find(b => b.id === "outer"), before.doc.boundaries.find(b => b.id === "outer"));
    assert.equal(after.past.length, before.past.length + 1);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    assert.deepEqual((await read()).doc, before.doc);
  });
});

test("usability: service disclosure reflects credential-free local configuration without destinations or requests", async () => {
  await harness.run("usability: local service disclosure", async ({ page }) => {
    await page.getByRole("button", { name: "About", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "About SecureDesignStudio", exact: true });
    await dialog.getByText("Collaboration has been retired. Room links are disabled.", { exact: true }).waitFor();
    assert.match(await dialog.innerText(), /Design Assistant is disabled in credential-free local mode/);
    assert.equal(await dialog.locator("code").count(), 0);
    await page.setViewportSize({ width: 320, height: 640 });
    assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("tab", { name: "AI Assistant", exact: true }).click();
    await page.locator(".ps-service-notice").filter({ hasText: /credential-free local mode/ }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Analyze model", exact: true }).isDisabled(), true);
  });
});

test("regression: Analyze retains unavailable evidence through UI, native files, history, recovery and reports", async () => {
  await harness.run("regression: unavailable analyzer evidence", async ({ page }) => {
    const input = unavailableIssueFixture();
    const reviewed = input.doc.issues.find(issue => issue.id === "i_clear");
    reviewed.decision = { outcome: "fix", workItemId: "wi_trace", decidedAt: 3456 };
    input.doc.workItems.push({ id: "wi_trace", title: "Verify data flow", description: "Confirm the documented payload.",
      link: "", decision: "pending" });
    input.doc.issues.push({ ...reviewed, id: "i_unreviewed", kind: "Edge_multiple_auth_methods",
      targetId: "e_parallel", decision: undefined, replies: [] });
    const upload = async (model, name) => {
      await page.locator("#ps-file-open-input").setInputFiles({
        name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(model)),
      });
      await page.getByLabel("Document status").getByText(name, { exact: true }).waitFor();
    };
    const openTriaged = async () => {
      await page.getByRole("tab", { name: /^Findings\b/ }).click();
      await page.locator("#ps-inspector-panel-findings").getByRole("button", { name: /^Triaged/ }).click();
    };
    const runAnalyze = async () => {
      await page.locator('button[aria-controls="ps-command-menu-review"]').click();
      await page.getByRole("menuitem", { name: "Analyze", exact: true }).click();
    };
    const panel = page.locator("#ps-inspector-panel-findings");
    const retained = panel.locator('.ps-finding-card[data-finding-id="i_unavailable"]');
    await upload(input, "unavailable-findings.tma");
    await runAnalyze();
    await panel.getByRole("status").filter({ hasText: "2 not re-evaluated" }).waitFor();
    await openTriaged();
    assert.match(await retained.innerText(), /Resolved[\s\S]*Not re-evaluated: rule unavailable/i);
    await retained.getByRole("button", { name: "Details", exact: true }).press("Enter");
    await panel.getByText("Evidence and source", { exact: true }).click();
    assert.equal(await panel.locator("[data-finding-detail]").getByRole("link", { name: /Resolution guidance/ }).getAttribute("href"),
      "https://example.invalid/remediation");
    await panel.getByText("Saved review decision.", { exact: true }).waitFor();
    assert.match(await panel.locator('[data-finding-editor="i_unavailable"]').innerText(), /Coverage is incomplete/);
    await page.getByRole("button", { name: "Back to Findings", exact: true }).click();
    let matches = 0;
    await panel.getByRole("searchbox").fill("not re-evaluated");
    for (const view of ["Needs triage", "Triaged"]) {
      await panel.getByRole("button", { name: new RegExp(`^${view}`) }).click();
      matches += await panel.locator(".ps-finding-card").count();
    }
    assert.equal(matches, 2);
    await panel.getByRole("searchbox").fill("");
    const saved = await exportModel(page);
    for (const [id, reason] of [["i_unavailable", "rule-unavailable"], ["i_policy", "policy-unavailable"]]) {
      assert.deepEqual(saved.doc.issues.find(issue => issue.id === id),
        { ...input.doc.issues.find(issue => issue.id === id), notEvaluatedReason: reason });
    }
    assert.deepEqual(saved.doc.issues.find(issue => issue.id === reviewed.id), { ...reviewed, ruleCleared: true });
    assert.deepEqual(saved.doc.workItems, input.doc.workItems);
    assert.equal(saved.doc.issues.some(issue => issue.id === "i_unreviewed"), false);
    const cleared = panel.locator('[data-finding-section="not-reported"] [data-finding-id="i_clear"]');
    await cleared.getByRole("button", { name: "Open work item", exact: true }).waitFor();
    await panel.getByRole("button", { name: /^Needs triage/ }).click();
    assert.equal(await panel.locator('.ps-finding-card[data-finding-id="i_clear"]').count(), 0);
    assert.deepEqual(saved.doc.issues.find(issue => issue.id === "i_manual"),
      JSON.parse(JSON.stringify(input.doc.issues.find(issue => issue.id === "i_manual"))));
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await openTriaged();
    assert.equal(await panel.locator(".ps-issue-evaluation").count(), 0);
    const undone = await exportModel(page);
    assert.deepEqual(undone.doc.issues.find(issue => issue.id === reviewed.id), reviewed);
    assert.ok(undone.doc.issues.some(issue => issue.id === "i_unreviewed"));
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    await openTriaged();
    assert.deepEqual((await exportModel(page)).doc.issues, saved.doc.issues);
    await upload(saved, "reopened-findings.tma");
    await page.waitForFunction(key => JSON.parse(localStorage.getItem(key) ?? "null")?.doc.issues
      ?.find(issue => issue.id === "i_unavailable")?.notEvaluatedReason === "rule-unavailable", autosaveKey);
    await page.reload();
    await openTriaged();
    await retained.locator(".ps-issue-evaluation").waitFor();
    assert.deepEqual((await exportModel(page)).doc.issues, saved.doc.issues);
    await page.locator('button[aria-controls="ps-command-menu-export"]').click();
    const reportEvent = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: /Review report \(\.html\)/i }).click();
    const chunks = [];
    for await (const chunk of await (await reportEvent).createReadStream()) chunks.push(chunk);
    assert.match(Buffer.concat(chunks).toString("utf8"), /Not re-evaluated: required policy definition unavailable/);
    await page.setViewportSize({ width: 320, height: 640 });
    assert.equal(await retained.locator(".ps-issue-evaluation").evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.locator('.ps-edge-label[data-edge-id="e_request"] .ps-edge-num').click();
    await page.getByRole("tab", { name: /^Properties/ }).click();
    await page.locator(".ps-target-findings .ps-allissues-row").filter({ hasText: "Saved i_unavailable" })
      .getByText("Not re-evaluated: rule unavailable", { exact: true }).waitFor();
  });
});

test("regression: failed Analyze leaves document and history unchanged with an explicit diagnostic", async () => {
  await harness.run("regression: atomic analyzer failure", async ({ page }) => {
    const before = await exportModel(page);
    await page.evaluate(async () => {
      const { IssueManager } = await import("/src/IssueManager.ts");
      const original = IssueManager.prototype.analyze;
      IssueManager.prototype.analyze = function () {
        IssueManager.prototype.analyze = original;
        throw new Error("Synthetic evaluator failure");
      };
      const alert = window.alert;
      window.alert = message => {
        window.alert = alert;
        window.analyzerDiagnostic = message;
      };
    });
    const historyBefore = await page.evaluate(key => {
      window.dispatchEvent(new Event("pagehide"));
      const { past, future } = JSON.parse(localStorage.getItem(key));
      return { past, future };
    }, autosaveKey);
    await page.locator('button[aria-controls="ps-command-menu-review"]').click();
    await page.getByRole("menuitem", { name: "Analyze", exact: true }).click();
    assert.equal(await page.evaluate(() => window.analyzerDiagnostic),
      "Analyze failed. The model, findings and history were not changed: Synthetic evaluator failure");
    await page.keyboard.press("Escape");
    assert.deepEqual((await exportModel(page)).doc, before.doc);
    const historyAfter = await page.evaluate(key => {
      window.dispatchEvent(new Event("pagehide"));
      const { past, future } = JSON.parse(localStorage.getItem(key));
      return { past, future };
    }, autosaveKey);
    assert.deepEqual(historyAfter, historyBefore);
  });
});

test("regression: saved catalog snapshots override labels and survive native, history and recovery", async () => {
  await harness.run("regression: saved catalog snapshots", async ({ page }) => {
    const upload = async (model, name) => {
      await page.locator("#ps-file-open-input").setInputFiles({
        name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(model)),
      });
      await page.getByLabel("Document status").getByText(name, { exact: true }).waitFor();
    };
    const profileKey = "secure-design-studio:authentication-library:v1";
    const profileBefore = await page.evaluate(key => localStorage.getItem(key), profileKey);
    const input = catalogSnapshotFixture();
    input.doc.catalogDefinitions[0].description = `Portable reference: ${"a".repeat(160)}`;
    await upload(input, "saved-definitions.tma");
    assert.equal(await page.locator("summary").filter({ hasText: /Saved catalog definitions|Catalog labels in this diagram/ }).count(), 0);
    const aboutButton = page.getByRole("button", { name: "About", exact: true });
    const about = page.getByRole("dialog", { name: "About SecureDesignStudio", exact: true });
    const notice = about.locator(".ps-catalog-snapshots");
    const summary = notice.locator("summary");
    await aboutButton.click();
    await about.waitFor();
    const headings = await about.locator("dt, summary").allTextContents();
    assert.equal(headings[headings.indexOf("Custom Libraries") + 1], "Catalog labels in this diagram");
    assert.equal(await notice.getAttribute("open"), null);
    await page.keyboard.press("Tab");
    assert.equal(await summary.evaluate(el => el === document.activeElement), true);
    await page.keyboard.press("Enter");
    assert.match(await notice.innerText(), /Differs from installed definition; saved definition retained/);
    assert.match(await notice.innerText(), /example-library @ 1.0.0 \(unverified\)/);
    assert.match(await notice.innerText(), /Document-only definition/);
    await summary.press("Escape");
    await until(() => aboutButton.evaluate(el => el === document.activeElement), "About returns focus to its trigger");
    await page.getByRole("tab", { name: /^Data/ }).click();
    const classification = page.getByRole("combobox", { name: "Classification for Synthetic request", exact: true });
    assert.equal(await classification.locator("option:checked").textContent(), "Partner restricted data (saved)");
    assert.equal(await classification.locator('option[value="EUII"]').textContent(), "Saved EUII label (saved)");
    assert.match(await page.locator('[data-edge-id="e_request"] .ps-edge-classification-badge').getAttribute("aria-label"),
      /Partner restricted data/);
    const saved = await exportModel(page);
    for (const definition of input.doc.catalogDefinitions) {
      assert.deepEqual(saved.doc.catalogDefinitions.find(item => item.kind === definition.kind && item.id === definition.id), definition);
    }
    await upload(modelFixture(), "without-snapshots.tma");
    await page.getByRole("tab", { name: /^Data/ }).click();
    assert.equal(await classification.locator('option[value="EUII"]').textContent(), "EUII (saved)");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await page.getByRole("tab", { name: /^Data/ }).click();
    assert.equal(await classification.locator("option:checked").textContent(), "Partner restricted data (saved)");
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    await upload(saved, "reopened-snapshots.tma");
    assert.deepEqual((await exportModel(page)).doc, saved.doc);
    await page.waitForFunction(key => JSON.parse(localStorage.getItem(key) ?? "null")?.doc.catalogDefinitions
      ?.some(def => def.id === "ExampleRestricted"), autosaveKey);
    await page.reload();
    await page.getByRole("tab", { name: /^Data/ }).click();
    assert.equal(await classification.locator("option:checked").textContent(), "Partner restricted data (saved)");
    assert.deepEqual((await exportModel(page)).doc.catalogDefinitions, saved.doc.catalogDefinitions);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), profileKey), profileBefore);
    await page.setViewportSize({ width: 320, height: 640 });
    await aboutButton.click();
    assert.equal(await notice.getAttribute("open"), null);
    await summary.press("Enter");
    assert.equal(await notice.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    assert.equal(await about.locator(".ps-modal-body").evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
    await summary.press("Escape");
    const withoutAvailableDefinitions = unavailableCatalogFixture();
    withoutAvailableDefinitions.doc.data[1].classification = "AnotherMissingDefinition";
    await upload(withoutAvailableDefinitions, "unknown-only.tma");
    assert.deepEqual((await exportModel(page)).doc.catalogDefinitions, [],
      "An explicit Open without definitions clears the previous document's snapshots");
    await aboutButton.click();
    await about.waitFor();
    assert.equal(await notice.count(), 0, "About omits the disclosure when no catalog labels are saved");
  });
});

test("regression: invalid catalog snapshots reject atomically and recovery never overwrites corrupt data", async () => {
  await harness.run("regression: invalid catalog snapshot recovery", async ({ page }) => {
    const before = await exportModel(page);
    const invalid = catalogSnapshotFixture();
    invalid.doc.catalogDefinitions[0].script = "not an allowed field";
    await page.evaluate(() => {
      const original = window.alert;
      window.alert = message => {
        window.alert = original;
        if (message !== 'Failed to import JSON: Catalog definitions[0]: unsupported field "script".') {
          throw new Error("Unexpected import diagnostic");
        }
        window.catalogImportRejected = true;
      };
    });
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "invalid.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(invalid)),
    });
    await page.waitForFunction(() => window.catalogImportRejected === true);
    assert.deepEqual((await exportModel(page)).doc, before.doc);
    const corrupt = JSON.stringify({ version: 1, doc: invalid.doc, past: [], future: [], view: invalid.view });
    await page.addInitScript(({ key, value }) => {
      sessionStorage.removeItem(key);
      localStorage.setItem(key, value);
    }, { key: autosaveKey, value: corrupt });
    await page.reload();
    await page.getByRole("alert").filter({ hasText: "Saved diagram recovery is paused" }).waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    assert.equal(await page.evaluate(key => localStorage.getItem(key), autosaveKey), corrupt);
    const valid = catalogSnapshotFixture();
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "recovery.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(valid)),
    });
    await page.getByLabel("Document status").getByText("recovery.tma", { exact: true }).waitFor();
    assert.equal(await page.getByRole("alert").filter({ hasText: "Saved diagram recovery is paused" }).count(), 0);
    await page.waitForFunction(key => JSON.parse(localStorage.getItem(key) ?? "null")?.doc.catalogDefinitions
      ?.every(def => !("script" in def)), autosaveKey);
  });
});

test("regression: unavailable catalog references survive controls, native save, history and recovery", async () => {
  await harness.run("regression: unavailable catalog references", async ({ page }) => {
    const input = unavailableCatalogFixture();
    input.view.filter.dataClassification = "ExampleRestricted";
    const expected = catalogReferenceSnapshot(input.doc);
    const upload = async (model, name) => {
      await page.locator("#ps-file-open-input").setInputFiles({
        name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(model)),
      });
      await page.getByLabel("Document status").getByText(name, { exact: true }).waitFor();
    };
    await upload(input, "unavailable.tma");
    const filter = page.locator('button[aria-controls="ps-command-menu-filter"]');
    await filter.click();
    const classificationFilter = page.getByRole("combobox", { name: "Data classification", exact: true });
    assert.equal(await classificationFilter.inputValue(), "ExampleRestricted");
    assert.equal(await classificationFilter.locator("option:checked").textContent(), "ExampleRestricted (unresolved)");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.match(await page.locator('[data-edge-id="e_request"] .ps-edge-classification-badge').getAttribute("aria-label"),
      /ExampleRestricted \(unresolved\)/);
    for (const [id, name, value] of [["b_security", "Security subtype", "ExampleSecurity"],
      ["b_privacy", "Privacy subtype", "ExamplePrivacy"]]) {
      await page.locator(`.react-flow__node-boundary[data-id="${id}"] .ps-boundary-title-text`).click();
      const subtype = page.getByRole("combobox", { name, exact: true });
      assert.equal(await subtype.inputValue(), value);
      assert.match(await subtype.locator("option:checked").textContent(), /unresolved/);
    }

    await page.getByRole("tab", { name: /^Data/ }).click();
    const classification = page.getByRole("combobox", { name: "Classification for Synthetic request", exact: true });
    assert.equal(await classification.inputValue(), "ExampleRestricted");
    assert.match(await classification.locator("option:checked").textContent(), /unresolved/);
    await classification.selectOption("System Metadata");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await page.getByRole("tab", { name: /^Data/ }).click();
    await until(async () => await classification.inputValue() === "ExampleRestricted", "undo restores unavailable classification");
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    await page.getByRole("tab", { name: /^Data/ }).click();
    await until(async () => await classification.inputValue() === "System Metadata", "redo restores explicit selection");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await page.getByRole("tab", { name: /^Data/ }).click();

    await page.getByRole("tab", { name: /^Edges/ }).click();
    await page.getByRole("row", { name: /^Request payload, sequence/ }).click();
    await page.getByRole("tab", { name: /^Properties/ }).click();
    assert.equal(await page.getByRole("combobox", { name: "Tenant", exact: true }).count(), 0,
      "Historical tenant evidence is not exposed as an editable selector");
    assert.equal(await page.getByRole("textbox", { name: "Application ID (GUID)", exact: true }).inputValue(), "",
      "Historical identity evidence is not promoted to the active caller ID");
    const identityEvidence = page.locator("details").filter({ hasText: "Retained identity evidence" });
    await identityEvidence.locator("summary").click();
    await identityEvidence.getByText(/ExampleTenant/).waitFor();
    await identityEvidence.locator("summary").click();
    await page.getByRole("tab", { name: /^Deviations/ }).click();
    assert.equal(await page.locator(".ps-deviation-kind").textContent(), "example-evidence (unresolved)");

    await page.getByRole("button", { name: "Model", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Node Type Catalog/ }).click();
    const catalog = page.getByRole("dialog", { name: "Node type catalog", exact: true });
    await catalog.getByRole("button", { name: /Browser test process/ }).click();
    assert.equal(await catalog.getByRole("combobox", { name: "Classification for data rule 1" }).inputValue(), "ExampleRestricted");
    assert.equal(await catalog.getByRole("combobox", { name: "Privacy boundary", exact: true }).inputValue(), "ExamplePrivacy");
    await catalog.getByRole("textbox", { name: "Label", exact: true }).fill("Renamed synthetic type");
    await catalog.getByRole("button", { name: "Save type", exact: true }).click();
    await catalog.getByRole("button", { name: "Close", exact: true }).click();

    const saved = await exportModel(page);
    assert.deepEqual(catalogReferenceSnapshot(saved.doc), expected);
    assert.equal(saved.view.filter.dataClassification, "ExampleRestricted");
    await upload(modelFixture(), "different.tma");
    await upload(saved, "reopened.tma");
    const reopened = await exportModel(page);
    assert.deepEqual(reopened.doc, saved.doc);
    assert.deepEqual(reopened.view, saved.view);
    await page.waitForFunction(key => {
      const autosave = JSON.parse(localStorage.getItem(key) ?? "null");
      return autosave?.doc.data.some(item => item.classification === "ExampleRestricted");
    }, autosaveKey);
    await page.reload();
    await page.getByRole("tab", { name: /^Data/ }).click();
    assert.equal(await classification.inputValue(), "ExampleRestricted");
    const recovered = await exportModel(page);
    assert.deepEqual(catalogReferenceSnapshot(recovered.doc), expected);
    assert.equal(recovered.view.filter.dataClassification, "ExampleRestricted");
  });
});

test("regression: scenario visibility, parallel flows, sequence view, and native round-trip", async () => {
  await harness.run("regression: model round-trip", async ({ page }) => {
    assert.equal(await page.locator(".react-flow__edge").count(), 2);
    assert.equal(await node(page, "n_archive").count(), 0);
    await scenario(page).selectOption("s_archive");
    await node(page, "n_archive").waitFor({ state: "visible" });
    assert.equal(await node(page, "n_client").count(), 0);
    await page.getByRole("button", { name: "Sequence", exact: true }).click();
    const sequenceFlow = page.locator('.ps-seq-svg [data-seq-edge="e_archive"]');
    await sequenceFlow.waitFor({ state: "visible" });
    assert.match(await sequenceFlow.textContent(), /Archive payload/);
    await page.getByRole("button", { name: "Diagram", exact: true }).click();
    await scenario(page).selectOption("s_primary");
    const exported = await exportModel(page);
    assert.equal(exported.format, "secure-design-studio-diagram");
    assert.equal(exported.version, 2);
    const expected = modelFixture().doc;
    assert.deepEqual(exported.doc.edges.map(({ id, source, target }) => ({ id, source, target })),
      expected.edges.map(({ id, source, target }) => ({ id, source, target })));
    for (const original of expected.scenarios) {
      const actual = exported.doc.scenarios.find(item => item.id === original.id);
      for (const key of ["nodeIds", "edgeIds", "edgeNumbers", "edgeRequestData", "edgeResponseData"]) {
        assert.deepEqual(actual[key], original[key], `${original.name}.${key}`);
      }
    }
    const empty = modelFixture();
    for (const field of ["nodes", "edges", "scenarios", "boundaries", "data", "comments", "issues", "workItems"]) {
      empty.doc[field] = [];
    }
    empty.view.activeScenarioId = null;
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "empty.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(empty)),
    });
    await until(async () => (await page.locator(".react-flow__node-process").count()) === 0 &&
      (await page.locator(".react-flow__edge").count()) === 0, "model cleared before reopening");
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "roundtrip.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(exported)),
    });
    await until(() => page.locator(".react-flow__edge").count().then(count => count === 2), "reopened parallel flows");
    assert.equal(await scenario(page).inputValue(), exported.view.activeScenarioId);
    const reopened = await exportModel(page);
    assert.deepEqual(reopened.doc, exported.doc, "Reopening restores the complete canonical model");
    assert.deepEqual(reopened.view, exported.view, "Reopening restores the saved view");
  });
});

test("regression: editing, undo, redo, autosave, and reload retain the current model", async () => {
  await harness.run("regression: history and recovery", async ({ page }) => {
    await node(page, "n_client").click();
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("Edited client");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await until(() => node(page, "n_client").innerText().then(text => text.includes("Client")), "undo title");
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    await until(() => node(page, "n_client").innerText().then(text => text.includes("Edited client")), "redo title");
    await page.waitForFunction(key => {
      const saved = JSON.parse(localStorage.getItem(key) || "null");
      return saved?.doc.nodes.some(item => item.id === "n_client" && item.title === "Edited client");
    }, autosaveKey);
    await page.reload();
    await node(page, "n_client").waitFor({ state: "visible" });
    assert.match(await node(page, "n_client").innerText(), /Edited client/);
    assert.equal(await scenario(page).inputValue(), "s_primary");
  });
});

test("regression: autosave reports failed storage writes and clears the warning after a successful retry", async () => {
  await harness.run("regression: autosave storage failure", async ({ page }) => {
    await page.waitForFunction(key => JSON.parse(localStorage.getItem(key) || "null")?.doc.nodes
      .some(item => item.id === "n_client"), autosaveKey);
    await page.evaluate(key => {
      const original = Storage.prototype.setItem;
      window.restoreAutosaveStorage = () => { Storage.prototype.setItem = original; };
      Storage.prototype.setItem = function(k, value) {
        if (k === key) throw new DOMException("Synthetic full storage", "QuotaExceededError");
        return original.call(this, k, value);
      };
    }, autosaveKey);
    await node(page, "n_client").click();
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("Not saved yet");
    await page.getByRole("alert").filter({ hasText: "Autosave could not be updated" }).waitFor();
    assert.notEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).doc.nodes[0].title, autosaveKey),
      "Not saved yet");
    await page.evaluate(() => window.restoreAutosaveStorage());
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("Saved after retry");
    await page.waitForFunction(key => JSON.parse(localStorage.getItem(key) || "null")?.doc.nodes
      .some(item => item.title === "Saved after retry"), autosaveKey);
    assert.equal(await page.getByRole("alert").filter({ hasText: /autosave/i }).count(), 0);
    await page.reload();
    await node(page, "n_client").waitFor();
    assert.match(await node(page, "n_client").innerText(), /Saved after retry/);
  });
});

test("regression: stale-tab lifecycle flushes preserve both tabs without overwriting shared recovery", async () => {
  await harness.run("regression: isolated tab recovery", async ({ page, context }) => {
    const waitTitle = (target, title, store = "localStorage") => target.waitForFunction(({ key, title, store }) =>
      JSON.parse(window[store].getItem(key) || "null")?.doc.nodes.some(item => item.title === title),
    { key: autosaveKey, title, store });
    await waitTitle(page, "Client");
    const second = await context.newPage();
    await second.goto(page.url());
    await node(second, "n_client").click();
    await second.getByRole("textbox", { name: "Title", exact: true }).fill("Second tab edit");
    await waitTitle(second, "Second tab edit");
    await node(page, "n_client").click();
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("First tab edit");
    await waitTitle(page, "First tab edit", "sessionStorage");
    await page.getByRole("alert").filter({ hasText: "Another tab changed shared autosave" }).waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).doc.nodes[0].title, autosaveKey),
      "Second tab edit");
    await page.reload();
    await second.reload();
    await node(page, "n_client").waitFor();
    await node(second, "n_client").waitFor();
    assert.match(await node(page, "n_client").innerText(), /First tab edit/);
    assert.match(await node(second, "n_client").innerText(), /Second tab edit/);
    await second.close();
  });
});

test("regression: continuous editing checkpoints within the selected autosave interval", async () => {
  await harness.run("regression: bounded autosave scheduling", async ({ page }) => {
    await page.evaluate(() => localStorage.setItem("ps-ui-preferences-v2", JSON.stringify({ autosaveIntervalMs: 2000 })));
    await page.reload();
    await node(page, "n_client").click();
    const field = page.getByRole("textbox", { name: "Title", exact: true });
    const start = Date.now();
    let count = 0;
    while (Date.now() - start < 3000) {
      await field.fill(`Continuous autosave ${++count}`);
      await page.waitForTimeout(100);
    }
    assert.match(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).doc.nodes[0].title, autosaveKey),
      /^Continuous autosave /);
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    const expected = `Continuous autosave ${count}`;
    assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).doc.nodes[0].title, autosaveKey), expected);
    await page.reload();
    await node(page, "n_client").waitFor();
    assert.match(await node(page, "n_client").innerText(), new RegExp(expected));
  });
});

test("regression: creating an edge is one undoable history action", async () => {
  await harness.run("regression: edge creation history", async ({ page }) => {
    const source = node(page, "n_client").locator(".react-flow__handle-right");
    const target = node(page, "n_api").locator(".react-flow__handle-left");
    const sourceBounds = await source.boundingBox();
    const targetBounds = await target.boundingBox();
    assert.ok(sourceBounds && targetBounds, "Connection handles are visible");

    await page.mouse.move(
      sourceBounds.x + sourceBounds.width / 2,
      sourceBounds.y + sourceBounds.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      targetBounds.x + targetBounds.width / 2,
      targetBounds.y + targetBounds.height / 2,
      { steps: 8 },
    );
    await page.mouse.up();

    await until(() => page.locator(".react-flow__edge").count().then(count => count === 3),
      "parallel edge created");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await until(() => page.locator(".react-flow__edge").count().then(count => count === 2),
      "edge creation undone in one step");
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    await until(() => page.locator(".react-flow__edge").count().then(count => count === 3),
      "edge creation redone in one step");
  });
});

test("regression: inert room fragments and editing without network connectivity", async () => {
  await harness.run("regression: offline local-only behavior", async ({ page, context }) => {
    assert.equal(new URL(page.url()).hash, "#room=synthetic-test-room&key=synthetic-test-key");
    await context.setOffline(true);
    await node(page, "n_client").click();
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("Offline client");
    await page.waitForFunction(key => JSON.parse(localStorage.getItem(key) || "null")?.doc.nodes
      .some(item => item.id === "n_client" && item.title === "Offline client"), autosaveKey);
    const caches = await page.evaluate(async () => ({
      storage: Object.keys(localStorage),
      databases: (await indexedDB.databases()).map(database => database.name || ""),
    }));
    assert.ok(![...caches.storage, ...caches.databases].some(name => /(?:privsec|secure-design-studio):collab:/.test(name)));
    assert.equal(await page.getByRole("menuitem", { name: /Start collaboration|Copy collaboration link/ }).count(), 0);
  }, { hash: "#room=synthetic-test-room&key=synthetic-test-key" });
});

test("regression: light theme defaults, saved choices, and preference reset", async () => {
  await harness.run("regression: light theme preferences", async ({ page }) => {
    const settings = page.getByRole("button", { name: "Settings", exact: true });
    const preferenceKey = "ps-ui-preferences-v2";
    const isDark = () => page.locator(".ps-shell")
      .evaluate(element => element.classList.contains("ps-theme-dark"));
    assert.equal(await isDark(), false, "Fresh profiles default to light mode");

    for (const dark of [true, false]) {
      await settings.click();
      const option = page.getByRole("menuitemcheckbox", { name: /Dark Theme/ });
      await option.click();
      await until(async () => await isDark() === dark, "chosen theme rendered");
      assert.equal(await option.getAttribute("aria-checked"), String(dark));
      await page.waitForFunction(({ key, dark }) =>
        JSON.parse(localStorage.getItem(key) || "null")?.darkTheme === dark,
      { key: preferenceKey, dark });
      await page.reload();
      await page.locator(".ps-shell").waitFor();
      assert.equal(await isDark(), dark, "Explicit theme choices survive reload");
    }

    await settings.click();
    await page.getByRole("menuitemcheckbox", { name: /Dark Theme/ }).click();
    assert.equal(await isDark(), true);
    await page.getByRole("menuitem", { name: "Reset all preferences", exact: true }).click();
    await until(async () => !await isDark(), "Reset restores light mode");
    await page.waitForFunction(key =>
      JSON.parse(localStorage.getItem(key) || "null")?.darkTheme === false, preferenceKey);
    await page.reload();
    await page.locator(".ps-shell").waitFor();
    assert.equal(await isDark(), false, "Reset light theme survives reload");
  });
});

test("regression: light theme fallback for missing or invalid saved theme", async () => {
  await harness.run("regression: light theme fallback", async ({ page }) => {
    for (const raw of ['{"inspectorWidth":560}', '{"darkTheme":"true"}', "{invalid", "null"]) {
      await page.evaluate(value => localStorage.setItem("ps-ui-preferences-v2", value), raw);
      await page.reload();
      await page.locator(".ps-shell").waitFor();
      assert.equal(await page.locator(".ps-shell.ps-theme-dark").count(), 0,
        "Missing, invalid or malformed preferences use the light default");
    }
  });
});

test("usability: File menu keyboard navigation and focus return", async () => {
  await harness.run("usability: keyboard command navigation", async ({ page }) => {
    const trigger = fileMenu(page);
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    await page.getByRole("menu").waitFor({ state: "visible" });
    await until(() => page.locator(":focus").innerText().then(text => /New/.test(text)), "first menu item focus");
    await page.keyboard.press("ArrowDown");
    await until(() => page.locator(":focus").innerText().then(text => /Open/.test(text)), "next menu item focus");
    await page.keyboard.press("ArrowDown");
    await until(() => page.locator(":focus").innerText().then(text => /Design with AI/.test(text)), "AI builder follows Open");
    await page.keyboard.press("Enter");
    const designer = page.locator(".ps-assistant .ps-assistant-design");
    await designer.waitFor();
    assert.equal(await page.locator(".ps-assistant").getByRole("button", { name: "Design with AI", exact: true }).getAttribute("aria-pressed"), "true",
      "Keyboard activation opens the Design with AI tab");
    assert.equal(await trigger.getAttribute("aria-expanded"), "false");
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    await until(() => page.locator(":focus").innerText().then(text => /New/.test(text)), "reopened menu receives initial focus");
    await page.keyboard.press("End");
    await until(() => page.locator(":focus").innerText().then(text => /Compare/.test(text)), "last menu item focus");
    await page.keyboard.press("Escape");
    assert.equal(await trigger.getAttribute("aria-expanded"), "false");
    await until(() => trigger.evaluate(element => element === document.activeElement), "File focus return");
  });
});

test("usability: File > New keeps focus inside the first-run dialog and returns it to File when cancelled", async () => {
  await harness.run("usability: New focus", async ({ page }) => {
    const answerConfirm = answer => page.evaluate(answer => {
      const original = window.confirm;
      window.confirm = message => {
        window.confirm = original;
        if (message !== "Create a brand-new document? The current diagram will be cleared. You can use Undo (Ctrl+Z) to recover it.") {
          throw new Error("Unexpected confirmation in synthetic New");
        }
        return answer;
      };
    }, answer);
    const trigger = fileMenu(page);
    const chooseNew = async () => {
      await trigger.focus();
      await page.keyboard.press("ArrowDown");
      await until(() => page.locator(":focus").innerText().then(text => /New/.test(text)), "New menu item focus");
      await page.keyboard.press("Enter");
    };

    await answerConfirm(false);
    await chooseNew();
    await until(() => trigger.evaluate(element => element === document.activeElement), "cancelled New returns focus to File");
    assert.equal(await page.locator(".react-flow__node-process").count(), 2, "Cancelled New keeps the model");

    await answerConfirm(true);
    await chooseNew();
    const dialog = page.getByRole("dialog", { name: "Create your first scenario", exact: true });
    await dialog.waitFor();
    const title = dialog.getByRole("textbox", { name: "Title", exact: true });
    await until(() => title.evaluate(element => element === document.activeElement), "first-run dialog Title focus");
    // Focus restoration is scheduled; confirm nothing moves focus out afterwards.
    await page.waitForTimeout(250);
    assert.equal(await title.evaluate(element => element === document.activeElement), true,
      "Focus stays inside the first-run dialog");
    await page.keyboard.type("Keyboard scenario");
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "hidden" });
  });
});

test("usability: filters stage changes, cancel, apply with Enter, and clear immediately", async () => {
  await harness.run("usability: staged filters", async ({ page }) => {
    const trigger = page.getByRole("button", { name: /^Filter,/ });
    await trigger.click();
    let dialog = page.getByRole("dialog", { name: "Filter model" });
    await dialog.getByRole("searchbox").fill("Client");
    assert.equal(await page.locator(".react-flow__node-process").count(), 2);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await trigger.click();
    dialog = page.getByRole("dialog", { name: "Filter model" });
    assert.equal(await dialog.getByRole("searchbox").inputValue(), "");
    await dialog.getByRole("searchbox").fill("Client");
    await dialog.getByRole("searchbox").press("Enter");
    await until(() => page.locator(".react-flow__node-process").count().then(count => count === 1), "applied filter");
    assert.equal(await trigger.getAttribute("aria-label"), "Filter, 1 active");
    await trigger.click();
    await page.getByRole("button", { name: "Clear all", exact: true }).click();
    await until(() => page.locator(".react-flow__node-process").count().then(count => count === 2), "cleared filter");
    assert.equal(await dialog.isVisible(), true);
    await page.keyboard.press("Escape");
    assert.equal(await trigger.evaluate(element => element === document.activeElement), true);
  });
});

const layouts = ["light", "dark"].flatMap(theme =>
  [320, 375, 480, 768, 1024, 1366].map(width => ({ theme, width })));
for (const { theme, width } of layouts) {
  test(`usability: responsive reflow and reachable controls at ${width}px (${theme})`, async () => {
    await harness.run(`usability: responsive controls at ${width}px (${theme})`, async ({ page, observations }) => {
      await node(page, "n_client").click();
      const settings = page.getByRole("button", { name: "Settings", exact: true });
      await settings.click();
      const themeOption = page.getByRole("menuitemcheckbox", { name: /Dark Theme/ });
      if ((await themeOption.getAttribute("aria-checked") === "true") !== (theme === "dark")) {
        await themeOption.click();
      }
      await until(() => page.locator(".ps-shell").evaluate(element => element.classList.contains("ps-theme-dark"))
        .then(dark => dark === (theme === "dark")), "requested color theme");
      observations.theme = theme;
      if (await settings.getAttribute("aria-expanded") === "true") await settings.click();
      const reopenBeforeResize = page.getByRole("button", { name: "Open inspector", exact: true });
      if (await reopenBeforeResize.isVisible()) await reopenBeforeResize.click();
      await page.setViewportSize({ width, height: 900 });
      const close = page.getByRole("button", { name: "Close inspector", exact: true });
      await close.waitFor({ state: "visible" });
      await until(async () => {
        observations.reflow = await page.evaluate(() => ({
          viewport: window.innerWidth, scrollWidth: document.documentElement.scrollWidth,
        }));
        return observations.reflow.viewport === width && observations.reflow.scrollWidth <= width + 1;
      }, `No page-level horizontal overflow at ${width}px`);
      for (const locator of [close, fileMenu(page), scenario(page),
        ...["Model", "Review", "View", "Settings"].map(name => page.getByRole("button", { name, exact: true })),
        page.getByRole("button", { name: /^Filter,/ }),
        page.getByRole("button", { name: "Zoom in", exact: true }),
        page.getByRole("button", { name: "Zoom out", exact: true })]) {
        const bounds = await locator.boundingBox();
        assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 &&
          bounds.x + bounds.width <= width + 1 && bounds.y + bounds.height <= 901,
        `${locator} must be within the viewport at ${width}px`);
        await locator.click({ trial: true });
      }
      const controls = await page.getByRole("group", { name: "Canvas zoom controls" }).boundingBox();
      const canvas = await page.locator(".ps-canvas").boundingBox();
      assert.ok(controls.x >= canvas.x && controls.x - canvas.x <= 24, "Zoom controls remain left anchored");
      if (width <= 640) {
        const inspector = await page.locator(".ps-inspector").boundingBox();
        assert.ok(controls.y + controls.height <= inspector.y, "Zoom controls stay above the bottom sheet");
      }
      await close.click();
      const reopen = page.getByRole("button", { name: "Open inspector", exact: true });
      await until(() => reopen.evaluate(element => element === document.activeElement), "inspector focus return");
      await reopen.click();
      await close.waitFor({ state: "visible" });
    });
  });
}

test("usability: inspector keyboard tabs, pinning, and keyboard resizing", async () => {
  await harness.run("usability: inspector interactions", async ({ page }) => {
    await node(page, "n_client").click();
    const properties = page.getByRole("tab", { name: "Properties", exact: true });
    await properties.focus();
    await page.keyboard.press("ArrowRight");
    const findings = page.getByRole("tab", { name: /^Findings\b/ });
    assert.equal(await findings.getAttribute("aria-selected"), "true");
    await until(() => findings.evaluate(element => element === document.activeElement), "Findings tab keyboard focus");
    await page.keyboard.press("ArrowRight");
    const edges = page.getByRole("tab", { name: /^Edges/ });
    assert.equal(await edges.getAttribute("aria-selected"), "true");
    await node(page, "n_api").click();
    assert.equal(await edges.getAttribute("aria-selected"), "true", "Edges intentionally keeps its context on selection");
    const comments = page.getByRole("tab", { name: /^Review Comment\b/ });
    await comments.click();
    await page.getByRole("button", { name: "Pin inspector tab", exact: true }).click();
    await node(page, "n_client").click();
    assert.equal(await comments.getAttribute("aria-selected"), "true");
    await page.getByRole("button", { name: "Unpin inspector tab", exact: true }).click();
    await node(page, "n_api").click();
    await until(() => properties.getAttribute("aria-selected").then(value => value === "true"), "unpinned selection follows Properties");
    const resize = page.getByRole("separator", { name: "Resize inspector" });
    await resize.focus();
    const before = Number(await resize.getAttribute("aria-valuenow"));
    const minimum = Number(await resize.getAttribute("aria-valuemin"));
    const maximum = Number(await resize.getAttribute("aria-valuemax"));
    assert.ok(maximum > minimum, "Desktop inspector exposes a resizable range");
    const grow = before < maximum;
    const expected = grow ? Math.min(maximum, before + 16) : Math.max(minimum, before - 16);
    await page.keyboard.press(grow ? "ArrowLeft" : "ArrowRight");
    await until(() => resize.getAttribute("aria-valuenow").then(value => Number(value) === expected), "bounded keyboard resize");
    const after = Number(await resize.getAttribute("aria-valuenow"));
    assert.notEqual(after, before, "Keyboard resizing changes the width within its declared limits");
    const rendered = await page.locator(".ps-inspector").boundingBox();
    assert.ok(Math.abs(rendered.width - after) <= 2, "ARIA width agrees with the rendered width");
  });
});

test("regression: deviations require and only allow explanation edits", async () => {
  await harness.run("regression: deviations", async ({ page }) => {
    assert.equal(await page.getByRole("tab", { name: /^Deviations/ }).count(), 0);
    assert.equal(
      await page.getByLabel("Quick actions").getByRole("button", { name: /^Deviations/ }).count(),
      0,
    );
    await page.locator('button[aria-controls="ps-command-menu-review"]').click();
    assert.equal(
      await page.locator("#ps-command-menu-review")
        .getByRole("menuitem", { name: /^Deviations/ }).count(),
      0,
    );
    await page.locator('button[aria-controls="ps-command-menu-review"]').click();
    await page.locator('button[aria-controls="ps-command-menu-view"]').click();
    assert.equal(
      await page.locator("#ps-command-menu-view")
        .getByRole("menuitem", { name: "Deviations", exact: true }).count(),
      0,
    );
    await page.locator('button[aria-controls="ps-command-menu-view"]').click();
    const withDeviation = modelFixture();
    withDeviation.doc.deviations = [{
      id: "dev_imported",
      key: "coverage:network-endpoint:imported.example.test",
      kind: "network-endpoint",
      title: "Imported endpoint deviation",
      description: "Imported evidence details.",
      explanation: "Imported reviewer explanation.",
      status: "Active",
      evidenceIds: ["network-record-imported"],
      sampleCalls: [
        { source: "api-service", destination: "https://one.example.test/v1/call", count: 12 },
        { source: "worker-service", destination: "https://two.example.test/v2/call", count: 8 },
        { source: "job-service", destination: "three.example.test", count: 3 },
      ],
      scenarioIds: [],
      createdAt: 1,
      updatedAt: 1,
    }];
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "with-deviation.tma",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(withDeviation)),
    });
    const deviationsTab = page.getByRole("tab", { name: /^Deviations/ });
    await deviationsTab.waitFor();
    await page.getByLabel("Quick actions")
      .getByRole("button", { name: /^Deviations/ }).waitFor();
    await deviationsTab.click();
    const panel = page.locator("#ps-inspector-panel-deviations");
    const importedRow = panel.locator(".ps-deviation-row").filter({
      hasText: "Imported endpoint deviation",
    });
    await importedRow.getByRole("button", {
      name: "View sample calls",
      exact: true,
    }).click();
    const sampleDialog = page.getByRole("dialog", { name: "Sample calls", exact: true });
    await sampleDialog.getByText("https://one.example.test/v1/call", {
      exact: true,
    }).waitFor();
    assert.equal(await sampleDialog.getByRole("row").count(), 4);
    await sampleDialog.getByRole("button", { name: "Close", exact: true }).click();
    await importedRow.getByRole("button", {
      name: "View sample calls",
      exact: true,
    }).waitFor();
    await page.getByRole("button", { name: "Add deviation", exact: true }).click();
    await page.getByLabel("Stable key", { exact: true }).fill(
      "coverage:network-endpoint:api.example.test",
    );
    await page.locator(".ps-deviation-create select").selectOption("network-endpoint");
    await page.getByLabel("Title", { exact: true }).fill("Missing external endpoint");
    await page.getByLabel("Evidence details", { exact: true }).fill(
      "Network evidence observed api.example.test.",
    );
    await page.getByLabel("Evidence IDs", { exact: true }).fill("network-record-123");
    await page.getByRole("button", { name: "Create deviation", exact: true }).click();
    await page.getByRole("alert").getByText("Deviation explanation is required.").waitFor();
    await page.getByLabel(/^Explanation/).fill(
      "Track until the endpoint and flow are represented.",
    );
    await page.getByRole("button", { name: "Create deviation", exact: true }).click();
    assert.equal(await page.locator("#ps-inspector-panel-findings").isVisible(), false,
      "The retained Findings card must not create a competing visible view");
    await panel.getByText("Missing external endpoint", { exact: true }).waitFor();
    const row = panel.locator(".ps-deviation-row").filter({
      hasText: "Missing external endpoint",
    });
    assert.equal(await row.getByText(/^Key:/).count(), 0);
    assert.equal(await row.getByText(/^Evidence:/).count(), 0);
    await row.getByText("Network evidence observed api.example.test.", {
      exact: true,
    }).waitFor();
    assert.equal(await row.getByRole("button", { name: "Edit", exact: true }).count(), 0);
    assert.equal(await row.getByRole("button", { name: "Resolve", exact: true }).count(), 0);
    assert.equal(await row.getByRole("button", { name: "Reopen", exact: true }).count(), 0);
    assert.equal(await row.getByRole("button", { name: "Delete", exact: true }).count(), 0);
    await row.getByText("Active", { exact: true }).waitFor();
    await row.getByRole("button", { name: "Explain", exact: true }).click();
    const editor = panel.locator(".ps-deviation-row");
    const explanation = editor.getByLabel(/^Explanation/);
    await explanation.fill("Retain until the endpoint and flow are represented.");
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    await row.getByText(
      "Explanation: Retain until the endpoint and flow are represented.",
      { exact: true },
    ).waitFor();
    const empty = modelFixture();
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "without-deviations.tma",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(empty)),
    });
    await until(
      () => page.getByRole("tab", { name: /^Deviations/ }).count().then(count => count === 0),
      "deviations tab hidden for empty model",
    );
    await until(
      () => page.getByRole("tab", { name: "Properties", exact: true })
        .getAttribute("aria-selected").then(value => value === "true"),
      "inspector falls back after deviations disappear",
    );
  });
});
