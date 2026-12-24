import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { requireFreePort, until, hasLocalReadyMessage } from "./harness.mjs";
import { modelFixture, autosaveKey } from "./fixture.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const origin = "http://localhost:5173";
const endpoint = "http://localhost:5173/api/design-assistant";
const capabilities = {
  defaultProvider: "claude",
  providers: [
    { id: "azure", label: "Azure OpenAI / Foundry", available: false, message: "Configure an Azure deployment." },
    { id: "claude", label: "Claude Code", available: true, message: "Synthetic Claude subscription ready." },
    { id: "codex", label: "Codex", available: true, message: "Synthetic ChatGPT subscription ready." },
    { id: "openai-compatible", label: "OpenAI-compatible / self-hosted", available: true,
      message: "Synthetic explicitly configured Responses API endpoint." },
    { id: "githubcopilot", label: "GitHub Copilot", available: false, message: "Synthetic Copilot sign-in unavailable." },
  ],
};

test("AI providers: shared selection, readiness, request routing, persistence and late-response guards", { timeout: 120_000 }, async () => {
  await requireFreePort();
  await requireFreePort(5173, "127.0.0.1");
  await requireFreePort(5173, "::1");
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/^(VITE_|SDS_LIBRARY_PATHS|SDS_SERVICE_CONFIG)/.test(name)) delete env[name];
  const server = spawn(process.execPath, [resolve(root, "node_modules", "vite", "bin", "vite.js"), "--mode", "ai"],
    { cwd: root, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  server.stdout.on("data", chunk => { output += chunk; });
  server.stderr.on("data", chunk => { output += chunk; });
  let browser, context;
  const faults = [], posts = [];
  let readinessError = false;
  let designResponse = { answer: "Synthetic clarification.", assumptions: [], design: null };
  let designFailure = null;
  let reviewFindings = [];
  let hold;
  try {
    await until(async () => {
      if (server.exitCode !== null) throw new Error(`Owned Vite exited: ${output}`);
      if (!hasLocalReadyMessage(output)) return false;
      try { return (await fetch(origin)).ok; } catch { return false; }
    }, "owned AI-mode Vite ready", 30_000);
    browser = await chromium.launch({ channel: process.env.SDS_TEST_BROWSER_CHANNEL ?? "msedge", headless: true });
    context = await browser.newContext({ viewport: { width: 1366, height: 900 }, serviceWorkers: "block" });
    context.setDefaultTimeout(10_000);
    await context.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.href === endpoint) {
        if (request.method() === "GET") return route.fulfill({
          status: readinessError ? 503 : 200, contentType: "application/json",
          body: JSON.stringify(readinessError ? { error: "Synthetic readiness outage" } : capabilities),
        });
        const payload = request.postDataJSON();
        posts.push(payload);
        if (hold) await hold;
        if (designFailure && payload.mode === "design") return route.fulfill({
          status: 502, contentType: "application/json", body: JSON.stringify({ error: designFailure }),
        });
        return route.fulfill({ status: 200, contentType: "application/json",
          body: JSON.stringify(payload.mode === "design-plan"
            ? { nodeTypeIds: payload.context.nodeTypeIndex.slice(0, 1).map(type => type.id), protocolIds: [],
              ...(payload.context.authenticationIndex ? { authenticationIds: [] } : {}), rationale: "Synthetic plan." }
            : payload.mode === "design"
            ? designResponse
            : { answer: "Synthetic review.", references: [], findings: reviewFindings }) });
      }
      if (url.origin === origin && !url.pathname.startsWith("/api/")) return route.continue();
      if (["data:", "blob:"].includes(url.protocol)) return route.continue();
      faults.push(`Unexpected network: ${url.origin}${url.pathname}`);
      return route.abort("blockedbyclient");
    });
    await context.routeWebSocket(/.*/, socket => {
      if (!socket.url().startsWith("ws://localhost:5173/")) { faults.push("Unexpected WebSocket"); socket.close(); }
      else socket.connectToServer();
    });
    const page = await context.newPage();
    page.on("pageerror", error => faults.push(error.message));
    await page.goto(origin);
    await page.locator("#ps-file-open-input").setInputFiles({
      name: "synthetic-provider.tma", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(modelFixture())),
    });
    await page.getByRole("button", { name: "Review", exact: true }).click();
    await page.getByRole("menuitem", { name: "AI Assistant", exact: true }).click();
    const analysis = page.locator(".ps-assistant");
    const returnToLauncher = async () => {
      await page.getByRole("tabpanel", { name: /^Review Comment\b/ }).waitFor();
      await page.getByRole("tab", { name: "AI Assistant", exact: true }).click();
    };
    const selection = analysis.getByLabel("AI provider", { exact: true });
    await until(async () => await selection.inputValue() === "claude", "launcher default applied");
    assert.equal(await selection.locator('option[value="azure"]').isDisabled(), true);
    assert.equal(await analysis.getByText("Other provider setup").count(), 0);
    assert.equal(await analysis.locator(".ps-service-notice").count(), 0);
    assert.doesNotMatch(await analysis.innerText(), /Configure an Azure deployment|Prompts and included model context/);
    assert.match(await analysis.locator(".ps-ai-provider [role=status]").innerText(), /Claude Code: Synthetic Claude/);
    await selection.selectOption("codex");
    assert.match(await analysis.locator(".ps-ai-provider [role=status]").innerText(), /Codex: Synthetic ChatGPT/);
    assert.doesNotMatch(await analysis.locator(".ps-ai-provider [role=status]").innerText(), /Azure|Foundry/);
    await selection.selectOption("openai-compatible");
    await page.getByRole("button", { name: "About", exact: true }).click();
    const about = page.getByRole("dialog", { name: "About SecureDesignStudio", exact: true });
    assert.match(await about.innerText(), /Selected AI provider: OpenAI-compatible \/ self-hosted.*Responses API/);
    assert.match(await about.innerText(), /Prompts and included model context go to the selected provider/);
    assert.ok((await about.innerText()).includes(endpoint));
    await about.getByRole("button", { name: "Close", exact: true }).click();
    await analysis.getByRole("button", { name: "Analyze model", exact: true }).click();
    await until(() => posts.length === 1, "review sent");
    assert.equal(posts[0].provider, "openai-compatible");
    assert.equal(posts[0].mode, "analyze");
    await returnToLauncher();
    await analysis.getByRole("button", { name: "Chat", exact: true }).click();
    await analysis.getByLabel("Ask about this model", { exact: true }).fill("Synthetic chat request");
    await analysis.getByRole("button", { name: "Send question", exact: true }).click();
    await analysis.locator("#ps-inspector-panel-chat").getByText("Synthetic review.", { exact: true }).waitFor();
    assert.equal(posts[1].provider, "openai-compatible");
    assert.equal(posts[1].mode, "chat");
    const designer = analysis.locator(".ps-assistant-design");
    const designSummary = text => designer.locator(".ps-wizard-summary").filter({ hasText: text });
    const openDesign = async () => {
      await page.getByRole("button", { name: "File", exact: true }).click();
      await page.getByRole("menuitem", { name: /^Design with AI/ }).click();
      await designer.waitFor();
    };
    const describe = async text => {
      await designer.getByRole("button", { name: /^Describe your system/ }).click();
      const choice = designer.getByRole("group", { name: "Build into", exact: true });
      if (await choice.isVisible()) await choice.getByRole("radio", { name: /^Add to/ }).check();
      await designer.getByLabel("What would you like to design or change?").fill(text);
    };
    await openDesign();
    assert.equal(await analysis.getByRole("button", { name: "Design with AI", exact: true }).getAttribute("aria-pressed"), "true");
    assert.equal(await analysis.getByText("Other provider setup").count(), 0);
    assert.equal(await selection.inputValue(), "openai-compatible");
    await selection.selectOption("claude");
    await describe("Synthetic clarification only");
    let release;
    hold = new Promise(resolve => { release = resolve; });
    await designer.getByRole("button", { name: "Build design", exact: true }).click();
    await until(() => posts.length === 3, "design plan sent");
    assert.equal(posts[2].provider, "claude");
    assert.equal(posts[2].mode, "design-plan");
    assert.equal(posts[2].context.aiDesignGuidance, undefined);
    assert.equal(await selection.isDisabled(), true);
    release();
    hold = null;
    await until(async () => {
      assert.deepEqual(await designer.getByRole("alert").allTextContents(), [], "Synthetic design must not report an error");
      return designSummary("Synthetic clarification.").isVisible();
    }, "synthetic design clarification", 10_000);
    assert.equal(posts.length, 4);
    assert.equal(posts[3].provider, "claude");
    assert.equal(posts[3].mode, "design");
    assert.ok(posts[3].context.catalogScope);
    await selection.selectOption("codex");
    assert.equal(await designSummary("Synthetic clarification.").count(), 0);
    await describe("Synthetic stopped request");
    hold = new Promise(resolve => { release = resolve; });
    await designer.getByRole("button", { name: "Build design", exact: true }).click();
    await until(() => posts.length === 5, "cancelled design plan sent");
    assert.equal(posts[4].provider, "codex");
    assert.equal(posts[4].mode, "design-plan");
    await designer.getByRole("button", { name: "Stop", exact: true }).click();
    await until(async () => await selection.isEnabled(), "stop releases provider lock");
    await selection.selectOption("claude");
    release();
    hold = null;
    await page.waitForTimeout(100);
    assert.equal(posts.length, 5, "A cancelled plan must not start a design request");
    assert.equal(await designSummary("Synthetic clarification.").count(), 0);
    await selection.selectOption("codex");
    await page.reload();
    await page.getByRole("button", { name: "Review", exact: true }).click();
    await page.getByRole("menuitem", { name: "AI Assistant", exact: true }).click();
    await until(async () => await selection.inputValue() === "codex", "local preference restored");
    await analysis.getByRole("button", { name: "AI Analysis", exact: true }).click();
    const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), autosaveKey);
    assert.equal(JSON.stringify(saved.doc).includes('"provider"'), false, "Provider choice stays outside the model");
    readinessError = true;
    await analysis.getByRole("button", { name: "Refresh providers", exact: true }).click();
    await analysis.getByRole("alert").filter({ hasText: "readiness check failed" }).waitFor();
    assert.equal(await analysis.getByRole("button", { name: "Analyze model", exact: true }).isDisabled(), true);
    readinessError = false;
    const copilot = capabilities.providers.find(item => item.id === "githubcopilot");
    Object.assign(copilot, { available: true, message: "Synthetic GitHub Copilot ready.",
      models: [{ id: "example-1", name: "Example One" }, { id: "example-2", name: "Example Two" }] });
    await analysis.getByRole("button", { name: "Refresh providers", exact: true }).click();
    await until(async () => await selection.isEnabled(), "readiness refresh recovered");
    const model = analysis.getByLabel("Model", { exact: true });
    const analyze = analysis.getByRole("button", { name: "Analyze model", exact: true });
    assert.equal(await model.count(), 0);
    await selection.selectOption("githubcopilot");
    assert.equal(await model.inputValue(), "");
    assert.deepEqual(await model.locator("option").allTextContents(), ["GitHub Copilot default", "Example One", "Example Two"]);
    await model.selectOption("example-2");
    await page.setViewportSize({ width: 1024, height: 768 });
    await analysis.getByRole("button", { name: "Design with AI", exact: true }).click();
    assert.equal(await model.inputValue(), "example-2");
    const setupLayout = () => analysis.locator(".ps-assistant-setup").evaluate(setup => {
      const provider = setup.querySelector(".ps-ai-provider").getBoundingClientRect();
      const model = setup.querySelector(".ps-assistant-model").getBoundingClientRect();
      return { sideBySide: provider.right <= model.left, height: setup.getBoundingClientRect().height,
        fits: setup.scrollWidth <= setup.clientWidth };
    });
    const wideSetup = await setupLayout();
    assert.ok(wideSetup.sideBySide && wideSetup.fits && wideSetup.height < 110,
      `Keep the shared controls compact at the walkthrough viewport: ${JSON.stringify(wideSetup)}`);
    await page.setViewportSize({ width: 320, height: 640 });
    const narrowSetup = await setupLayout();
    assert.ok(!narrowSetup.sideBySide && narrowSetup.fits,
      `Stack the shared controls without horizontal overflow on narrow screens: ${JSON.stringify(narrowSetup)}`);
    await page.setViewportSize({ width: 1366, height: 900 });
    await analysis.getByRole("button", { name: "AI Analysis", exact: true }).click();
    assert.equal(posts.length, 5, "Changing the model must not start a review");
    hold = new Promise(resolve => { release = resolve; });
    await analyze.click();
    await until(() => posts.length === 6, "Copilot analysis sent");
    assert.equal(posts.at(-1).modelId, "example-2");
    assert.equal(await model.isDisabled(), true);
    release();
    hold = null;
    await until(() => model.isEnabled(), "analysis releases model selection");
    await returnToLauncher();
    await analysis.getByRole("button", { name: "Chat", exact: true }).click();
    assert.equal(await model.inputValue(), "example-2", "The model choice is shared by every tab");
    await analysis.getByLabel("Ask about this model", { exact: true }).fill("Synthetic Copilot chat");
    await analysis.getByRole("button", { name: "Send question", exact: true }).click();
    await analysis.locator("#ps-inspector-panel-chat").getByText("Synthetic review.", { exact: true }).waitFor();
    assert.equal(posts.at(-1).mode, "chat");
    assert.equal(posts.at(-1).modelId, "example-2");
    await analysis.getByRole("button", { name: "AI Analysis", exact: true }).click();
    copilot.models.pop();
    await analysis.getByRole("button", { name: "Refresh providers", exact: true }).click();
    await analysis.getByText("Refresh providers or choose another model to continue.", { exact: true }).waitFor();
    assert.equal(await analyze.isDisabled(), true);
    assert.equal(await model.inputValue(), "example-2");
    await model.selectOption("");
    await analyze.click();
    await until(() => posts.length === 8, "Copilot default analysis sent");
    assert.equal(posts.at(-1).modelId, undefined);
    await returnToLauncher();
    await selection.selectOption("codex");
    assert.equal(await model.count(), 0);
    await page.evaluate(() => localStorage.setItem("secure-design-studio:ai-provider:v1", '{"provider":"invalid"}'));
    await page.reload();
    await page.getByRole("button", { name: "Review", exact: true }).click();
    await page.getByRole("menuitem", { name: "AI Assistant", exact: true }).click();
    await until(async () => await selection.inputValue() === "claude", "corrupt preference diagnosed");
    await analysis.getByText(/saved AI preference could not be read/).waitFor();
    designResponse = {
      answer: "This full design was applied (synthetic claim that must not be shown).", assumptions: [],
      design: {
        scenario: {}, humanReviewNotes: ["The owner must confirm the gateway target and authentication."],
        nodes: [{ id: "pending-gateway", type: "", title: "Pending gateway", description: "Proposed ingress.", dfdRole: "Process" }],
        edges: [], boundaries: [], data: [],
      },
    };
    const beforePartial = await page.evaluate(key => JSON.parse(localStorage.getItem(key)).doc, autosaveKey);
    await openDesign();
    await describe("Add a gateway but leave its unknown decisions for me");
    await designer.getByRole("button", { name: "Build design", exact: true }).click();
    await designSummary("Partial design added for human review.").waitFor();
    assert.equal(await designer.getByText(designResponse.answer).count(), 0);
    await page.locator(".ps-text-annotation-content").filter({ hasText: "Human interaction required" }).waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    const partial = await page.evaluate(key => JSON.parse(localStorage.getItem(key)).doc, autosaveKey);
    assert.equal(partial.nodes.at(-1).title, "Pending gateway");
    assert.deepEqual(partial.nodes.slice(0, -1), beforePartial.nodes);
    assert.deepEqual(partial.edges, beforePartial.edges);
    assert.equal(partial.textAnnotations.length, 1);
    await designer.getByRole("button", { name: "Undo model change", exact: true }).click();
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).doc, autosaveKey), beforePartial);
    await designer.getByRole("button", { name: "Redo", exact: true }).click();
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).doc, autosaveKey), partial);
    await page.reload();
    await page.locator(".ps-text-annotation-content").filter({ hasText: "Human interaction required" }).waitFor();
    designResponse.design.nodes = [];
    await openDesign();
    await describe("Record the remaining decision without adding components");
    await designer.getByRole("button", { name: "Build design", exact: true }).click();
    await designSummary("Partial design added for human review.").waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    const pending = await page.evaluate(key => JSON.parse(localStorage.getItem(key)).doc, autosaveKey);
    await designer.getByLabel("Refine the design").fill("Record the same remaining decision");
    await designer.getByRole("button", { name: "Apply refinement", exact: true }).click();
    await designSummary("The design still requires human interaction.").waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).doc, autosaveKey), pending);
    await page.setViewportSize({ width: 320, height: 640 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.getByRole("button", { name: "Review", exact: true }).click();
    await page.getByRole("menuitem", { name: "AI Assistant", exact: true }).click();
    capabilities.providers[0] = { id: "azure", label: "Azure OpenAI / Foundry", available: true,
      message: "Synthetic Azure deployment is configured; no credentials or real inference are used in this test." };
    await analysis.getByRole("button", { name: "Refresh providers", exact: true }).click();
    await until(async () => await selection.locator('option[value="azure"]').isEnabled(), "synthetic Azure available");
    await selection.selectOption("azure");
    reviewFindings = Array.from({ length: 5 }, (_, index) => ({
      id: `review_${index}`, title: `Small-screen finding ${index + 1}`, category: "Synthetic", severity: "high",
      rationale: "This synthetic finding explains the authentication boundary and the information the owner must verify. ".repeat(3),
      recommendation: "Confirm the receiver validation and record the missing evidence.",
      references: [{ kind: "node", id: "n_api", label: "API" }],
    }));
    await analysis.getByRole("button", { name: "AI Analysis", exact: true }).click();
    await analysis.getByRole("button", { name: "Analyze model", exact: true }).click();
    const review = page.locator(".ps-findings");
    await until(() => review.locator(".ps-finding-card").count().then(count => count === 5), "small-screen findings populated");
    await page.getByRole("tabpanel", { name: /^Review Comment\b/ }).waitFor();
    await page.getByRole("tab", { name: /^Findings\b/ }).click();
    const reviewScroller = async () => await review.evaluate(root => getComputedStyle(root).overflowY === "visible")
      ? page.locator(".ps-inspector") : review;
    const requestCount = posts.length;
    for (const viewport of [{ width: 900, height: 600 }, { width: 320, height: 480 }]) {
      await page.setViewportSize(viewport);
      await review.getByRole("button", { name: "Findings (5)", exact: true }).click();
      const docked = await review.evaluate(root => {
        const scroller = getComputedStyle(root).overflowY === "visible" ? root.closest(".ps-inspector") : root;
        const bounds = scroller.getBoundingClientRect();
        const finding = root.querySelector(".ps-finding-card").getBoundingClientRect();
        const inspector = root.closest(".ps-inspector");
        return { height: bounds.height, firstVisible: finding.top < bounds.bottom && finding.bottom > bounds.top,
          scrollable: scroller.scrollHeight > scroller.clientHeight,
          expanded: inspector.classList.contains("ps-inspector-expanded"),
          sizes: Object.fromEntries([".ps-main", ".ps-inspector", ".ps-inspector-header", ".ps-inspector-tabs",
            ".ps-inspector-panel", ".ps-assistant-surface-bar"].map(selector =>
            [selector, document.querySelector(selector)?.getBoundingClientRect().height])) };
      });
      if (docked.height < 60) {
        const screenshot = resolve(tmpdir(), `sds-findings-docked-${viewport.width}x${viewport.height}-${Date.now()}.png`);
        await page.screenshot({ path: screenshot });
        console.log(`Cramped review evidence: ${screenshot}`);
      }
      assert.ok(docked.height >= 60 && docked.firstVisible && docked.scrollable,
        `Provider controls must not leave a zero-height results strip: ${JSON.stringify(docked)}`);
      await page.getByRole("combobox", { name: "Inspector display", exact: true }).selectOption("floating");
      await page.getByRole("dialog", { name: "Inspector", exact: true }).waitFor();
      await review.getByRole("button", { name: "Findings (5)", exact: true }).click();
      const floatingScroller = await reviewScroller();
      assert.ok(await floatingScroller.evaluate(root => root.clientHeight >= 180), "Floating view reserves usable review space");
      await review.locator(".ps-finding-card").last().scrollIntoViewIfNeeded();
      await until(async () => review.locator(".ps-finding-card").last().evaluate(row => {
        const findings = row.closest(".ps-findings");
        const scroller = getComputedStyle(findings).overflowY === "visible" ? row.closest(".ps-inspector") : findings;
        const root = scroller.getBoundingClientRect(), bounds = row.getBoundingClientRect();
        return bounds.top < root.bottom && bounds.bottom <= root.bottom + 2;
      }), "last finding reachable");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
      const screenshot = resolve(tmpdir(), `sds-findings-${viewport.width}x${viewport.height}-${Date.now()}.png`);
      await page.screenshot({ path: screenshot });
      console.log(`Findings review layout evidence: ${screenshot}`);
      await page.getByRole("combobox", { name: "Inspector display", exact: true }).selectOption("docked");
    }
    assert.equal(posts.length, requestCount, "Moving and resizing findings does not run more AI requests");
    await page.setViewportSize({ width: 1366, height: 900 });
    await review.locator('[data-finding-id="review_0"] .ps-finding-card-main').click();
    assert.equal(await review.isVisible(), true, "Previewing an AI finding keeps the review visible");
    await page.locator('.react-flow__node-process[data-id="n_api"] .ps-node-title').click();
    await page.getByRole("button", { name: "Back to Findings", exact: true }).waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    const navigationDoc = await page.evaluate(key => JSON.parse(localStorage.getItem(key)).doc, autosaveKey);
    await openDesign();
    await until(() => page.locator(".ps-review-return").count().then(count => count === 0),
      "Opening Design with AI leaves the Findings return journey");
    await selection.selectOption("codex");
    await analysis.getByRole("button", { name: "AI Analysis", exact: true }).click();
    assert.equal(await review.locator(".ps-finding-card[data-finding-source='ai']").count(), 5,
      "Provider selection clears transient navigation/conversation, not saved findings");
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).doc, autosaveKey), navigationDoc,
      "Provider invalidation and navigation leave the model unchanged");
    designFailure = "The model route could not return the required structured output. Choose a different GitHub Copilot model from Model above the AI Assistant tabs, then retry.";
    copilot.models.push({ id: "gpt-6.2-sol", name: "GPT-6.2 Sol" });
    await analysis.getByRole("button", { name: "Refresh providers", exact: true }).click();
    await until(async () => await selection.isEnabled(), "verified design model available");
    await selection.selectOption("githubcopilot");
    await model.selectOption("example-1");
    await openDesign();
    await describe("Add a gateway after a model failure");
    await designer.getByRole("button", { name: "Build design", exact: true }).click();
    const retry = designer.getByRole("button", { name: "Retry with GPT-6.2 Sol", exact: true });
    await retry.waitFor();
    assert.match(await designer.getByRole("alert").innerText(), /could not return the required structured output/);
    assert.equal(posts.at(-1).modelId, "example-1");
    designFailure = null;
    await retry.click();
    await designSummary(/Partial design added for human review|still requires human interaction/).waitFor();
    assert.equal(await model.inputValue(), "gpt-6.2-sol", "Retrying switches the shared model picker");
    assert.equal(posts.at(-1).mode, "design");
    assert.equal(posts.at(-1).modelId, "gpt-6.2-sol");
    assert.equal(await designer.getByRole("button", { name: /^Retry with/ }).count(), 0);
    assert.deepEqual(faults, []);
  } finally {
    if (context) await context.close();
    if (browser) await browser.close();
    if (server.exitCode === null) {
      if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(server.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      else server.kill("SIGTERM");
      if (server.exitCode === null) await Promise.race([once(server, "exit"), new Promise((_, reject) => setTimeout(() => reject(new Error("Owned Vite failed to stop")), 5000))]);
    }
  }
});
