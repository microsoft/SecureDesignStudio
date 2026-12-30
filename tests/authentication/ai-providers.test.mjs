import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { spawnSync } from "node:child_process";
import vm from "node:vm";
import ts from "typescript";

const root = fileURLToPath(new URL("../../", import.meta.url));
const native = resolve(root, "..", "synthetic-native");
const source = file => readFileSync(resolve(root, file), "utf8");
const result = { answer: "Synthetic answer", references: [], findings: [] };
const design = { answer: "Clarify the design", assumptions: [], design: null };
const catalog = {
  nodeTypes: [{ id: "synthetic-node", label: "Synthetic node" }],
  authentication: [{ id: "synthetic-auth", label: "Synthetic auth" }],
  classifications: [{ id: "synthetic-data", label: "Synthetic data" }],
};

function harness(env = {}, options = {}) {
  const calls = [], files = new Map(), removed = [], logs = [], modelCalls = [], timeouts = [];
  const copilotClients = [], copilotSessions = [];
  let directory = 0, killed = 0, tokens = 0;
  const fakeProcess = {
    platform: "win32", arch: options.arch ?? "x64", cwd: () => root,
    env: { PATH: native, USERPROFILE: resolve(root, "..", "synthetic-user"), ...env },
    kill() { killed++; },
  };
  const fakeFs = {
    async realpath(path) { return options.realpaths?.get(path) ?? path; },
    async stat(path) {
      if (options.filesystem) {
        if (path === join(root, ".git")) return { isFile: () => false };
        if (!files.has(path)) throw Object.assign(new Error(), { code: "ENOENT" });
        return { isFile: () => true, size: Buffer.byteLength(files.get(path)) };
      }
      if (path.endsWith(".exe")) {
        if (options.missing) throw Object.assign(new Error(), { code: "ENOENT" });
        return { isFile: () => true };
      }
      if (options.managed && path.includes("managed-settings")) return { isFile: () => true };
      throw Object.assign(new Error(), { code: "ENOENT" });
    },
    async mkdtemp(prefix) { return `${prefix}${++directory}`; },
    async chmod() {}, async mkdir() {},
    async writeFile(file, content) { files.set(file, content); },
    async readFile(file) {
      if (!files.has(file)) throw Object.assign(new Error(), { code: "ENOENT" });
      return files.get(file);
    },
    async rm(path) {
      removed.push(path);
      for (const key of files.keys()) if (key.startsWith(path)) files.delete(key);
    },
  };
  const fakeSpawn = (command, args, config) => {
    const child = new EventEmitter();
    child.pid = 12345;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => {
      killed++;
      if (options.processCloseWait) void options.processCloseWait.then(() => child.emit("close", null));
      else queueMicrotask(() => child.emit("close", null));
      return true;
    };
    const call = { command, args, config, input: "" };
    calls.push(call);
    child.stdin.on("data", data => { call.input += data.toString(); });
    child.stdin.on("finish", () => queueMicrotask(() => {
      if (options.hangArgs?.some(arg => args.includes(arg))) return;
      if (options.hang && (args.includes("-p") || args.includes("--output-last-message"))) return;
      let stdout, stderr = "";
      if (command.endsWith("powershell.exe")) {
        if (options.registryStartError) {
          child.emit("error", new Error("PRIVATE_REGISTRY_ERROR"));
          return;
        }
        if (options.registryHang) return;
        stdout = options.registryOutput ?? (options.registryManaged ? "present" : "absent");
        stderr = options.registryStderr ?? "";
      } else if (args.includes("--help")) {
        stdout = options.oldCli ? "--help --print" :
          "--restricted --safe-mode --json-schema --no-session-persistence --system-prompt --tools --setting-sources " +
          "--ignore-user-config --ignore-rules --strict-config --disable --enable --ephemeral --output-schema --sandbox --json --output-last-message";
        if (options.missingSystemPrompt) stdout = stdout.replace("--system-prompt ", "--system-prompt-file ");
      } else if (args.includes("--version")) {
        stdout = "codex-cli 0.162.1\r\n";
      } else if (args.includes("list")) {
        stdout = ["shell_tool", "unified_exec", "hooks", "plugins", "remote_plugin", "shell_snapshot",
          "apps", "code_mode", "multi_agent", "browser_use", "computer_use", "in_app_browser",
          "view_image", "image_generation", "skill_search"]
          .map(feature => `${feature} stable false`).join("\n") + "\nskip_host_skill_discovery under_development true\n";
        if (options.featureOverride) stdout = stdout.replace("shell_tool stable false", "shell_tool stable true");
        if (options.unifiedExecForced) {
          stdout = stdout.replace("unified_exec stable false", "unified_exec                 stable             true")
            .replace(/\n/g, "\r\n");
        }
        if (options.missingFeature) stdout = stdout.replace("hooks stable false\n", "");
      } else if (args.includes("status")) {
        if (command.endsWith("claude.exe")) stdout = JSON.stringify(options.claudeAuth ?? {
          loggedIn: true, authMethod: options.apiAuth ? "api_key" : "claude.ai", subscriptionType: "pro",
        });
        else { stdout = ""; stderr = options.apiAuth ? "Logged in using an API key\n" : "Logged in using ChatGPT\n"; }
      } else {
        const value = options.output ?? (call.input.startsWith("MODE: design") ? design : result);
        if (command.endsWith("claude.exe")) {
          stdout = JSON.stringify({ subtype: options.incomplete ? "error_max_turns" : "success",
            is_error: Boolean(options.incomplete), structured_output: value });
        } else {
          files.set(args[args.indexOf("--output-last-message") + 1], JSON.stringify(value));
          stdout = [
            { type: "thread.started" }, { type: "turn.started" },
            ...(options.codexItem ? [{ type: "item.started", item: { type: options.codexItem } }] : []),
            { type: "item.completed", item: { type: "agent_message", text: "synthetic" } },
            options.incomplete ? { type: "turn.failed" } : { type: "turn.completed" },
          ].map(event => JSON.stringify(event)).join("\n");
        }
        if (options.outputOverflow) stdout = "x".repeat(1_000_001);
      }
      child.stdout.write(stdout);
      child.stderr.write(stderr);
      child.stdout.end(); child.stderr.end();
      child.emit("close", command.endsWith("powershell.exe") ? (Object.hasOwn(options, "registryExit") ? options.registryExit : 0) :
        options.unsupportedIsolation && args.includes("status") ? 1 :
        options.failure && args.includes("-p") ? 1 : 0);
    }));
    return child;
  };
  class FakeCopilotClient {
    constructor(config) { this.config = config; copilotClients.push(this); }
    async start() {
      this.started = true;
      if (options.copilotStartHang) return new Promise(() => {});
      if (options.copilotStartError) throw options.copilotStartError;
    }
    async stop() {
      this.stopped = true;
      if (options.copilotStopWait) await options.copilotStopWait;
      return options.copilotStopErrors ?? [];
    }
    async forceStop() { this.forceStopped = true; }
    async getAuthStatus() {
      if (options.copilotAuthError) throw options.copilotAuthError;
      return options.copilotAuth ?? { isAuthenticated: true, authType: "token" };
    }
    async listModels() {
      this.listedModels = true;
      if (options.copilotModelsHang) return new Promise(() => {});
      if (options.copilotModelsError) throw options.copilotModelsError;
      return options.copilotModels ?? [];
    }
    async createSession(config) {
      this.creatingSession = true;
      if (options.copilotSessionHang) return new Promise(() => {});
      if (options.copilotSessionError) throw options.copilotSessionError;
      const handlers = new Map();
      const session = {
        config, on: (event, handler) => handlers.set(event, handler),
        async sendAndWait(request, timeout) {
          session.request = request; session.timeout = timeout;
          if (options.copilotToolEvent) handlers.get("tool.execution_start")?.({ type: "tool.execution_start" });
          if (options.copilotSendError) throw options.copilotSendError;
          if (options.copilotSendHang) return new Promise(() => {});
          const value = options.output ?? (request.prompt.startsWith("MODE: design-plan") ? plan :
            request.prompt.startsWith("MODE: design") ? design : result);
          return options.copilotResponse ?? { data: { content: options.copilotContent ?? JSON.stringify(value) } };
        },
      };
      copilotSessions.push(session);
      return session;
    }
  }
  const modules = new Map();
  const load = file => {
    file = resolve(file);
    if (modules.has(file)) return modules.get(file).exports;
    const module = { exports: {} };
    modules.set(file, module);
    const compiled = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    const require = name => {
      if (name.startsWith(".")) return load(resolve(dirname(file), `${name}.ts`));
      if (name === "@azure/identity") return { DefaultAzureCredential: class {
        async getToken() {
          tokens++;
          if (options.credentialError) throw options.credentialError;
          return { token: "synthetic-token" };
        }
      } };
      if (name === "@github/copilot-sdk") return { CopilotClient: FakeCopilotClient };
      if (name === "node:module") return { createRequire: () => require };
      if (name === "node:child_process") return { spawn: fakeSpawn };
      if (name === "node:fs") return { promises: fakeFs };
      if (name === "node:os") return { tmpdir: () => "C:\\synthetic-temp" };
      if (name === "node:path") return { delimiter: ";", dirname, isAbsolute, join, relative, resolve };
      throw new Error(`Unexpected test dependency ${name}`);
    };
    const fetch = async (url, request) => {
      modelCalls.push({ url, ...request });
      if (options.compatibleHang) await Promise.race([options.compatibleHang, new Promise((_resolve, reject) => {
        request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
      })]);
      if (options.compatibleError) throw new Error("PRIVATE_ENDPOINT_OR_KEY");
      if (options.compatibleResponse) return options.compatibleResponse;
      if (env.SDS_AI_PROVIDER === "openai-compatible") return new Response(JSON.stringify({
        status: "completed", output: [{ type: "message", role: "assistant", status: "completed",
          content: [{ type: "output_text", text: JSON.stringify(options.output ?? result) }] }],
      }));
      if (options.azureFetchError) throw options.azureFetchError;
      return options.azureResponse ?? { ok: true, json: async () => ({ choices: [{ finish_reason: "stop",
        message: { content: JSON.stringify(result) } }], usage: {
        prompt_tokens: 16, completion_tokens: 1, total_tokens: 17,
      } }) };
    };
    vm.runInNewContext(`(function(require,module,exports,process,Buffer,fetch,AbortSignal,setTimeout,clearTimeout){${compiled}\n})`, { URL, TextEncoder })(
      require, module, module.exports, fakeProcess, Buffer, fetch, AbortSignal,
      (fn, ms) => { timeouts.push(ms); return setTimeout(fn, options.fastTimeout ? 5 : ms); }, clearTimeout,
    );
    return module.exports;
  };
  return {
    load: file => load(resolve(root, file)), calls, files, removed, logs, modelCalls, fakeProcess, timeouts,
    copilotClients, copilotSessions,
    get killed() { return killed; }, get tokens() { return tokens; },
    async invoke(body, { method = "POST", origin = "http://localhost:5173", signal } = {}) {
      const context = { log: { error: (...values) => logs.push(values) } };
      const handler = load(resolve(root, "api", "design-assistant", "index.ts")).default;
      await handler(context, { method, headers: origin === null ? {} : { origin }, body, signal });
      return context.res;
    },
  };
}

test("providers: strict shared capabilities validate complete unique provider identities", () => {
  const contract = harness().load(join("shared", "aiProviders.ts"));
  assert.deepEqual([...contract.AI_PROVIDER_IDS], ["azure", "claude", "codex", "openai-compatible", "githubcopilot"]);
  for (const invalid of [null, "", "Azure", "custom", {}, 0]) assert.equal(contract.isAiProviderId(invalid), false);
  const capabilities = {
    defaultProvider: "codex",
    providers: ["azure", "claude", "codex", "openai-compatible", "githubcopilot"].map(id => ({ id, label: id, available: false, message: "Unavailable" })),
  };
  assert.equal(contract.parseAiProviderCapabilities(capabilities).defaultProvider, "codex");
  assert.equal(contract.parseAiProviderCapabilities(capabilities).providers.length, 5);
  for (const invalid of [
    null, { ...capabilities, extra: true }, { ...capabilities, defaultProvider: "custom" },
    { ...capabilities, providers: capabilities.providers.slice(1) },
    { ...capabilities, providers: [capabilities.providers[0], capabilities.providers[0], capabilities.providers[2]] },
    { ...capabilities, providers: capabilities.providers.map(p => ({ ...p, available: "true" })) },
    { ...capabilities, providers: capabilities.providers.map(p => ({ ...p, credential: "hidden" })) },
    { ...capabilities, providers: capabilities.providers.map(p => ({ ...p, message: "" })) },
  ]) assert.throws(() => contract.parseAiProviderCapabilities(invalid), /Invalid AI provider/);
});

test("providers: hosted remains Azure-only with no CLI execution and no fallback", async () => {
  const h = harness({ AZURE_OPENAI_ENDPOINT: "https://synthetic.invalid", MODEL_DEPLOYMENT_NAME: "synthetic" });
  const body = { mode: "chat", question: "Synthetic", context: {} };
  assert.equal((await h.invoke(undefined, { method: "GET", origin: null })).status, 405);
  assert.equal((await h.invoke(body, { origin: null })).status, 200);
  assert.equal(h.tokens, 1);
  assert.equal(h.modelCalls.length, 1);
  for (const provider of ["claude", "codex", "openai-compatible", "githubcopilot", "custom", null]) {
    assert.equal((await h.invoke({ ...body, provider })).status, ["claude", "codex", "openai-compatible", "githubcopilot"].includes(provider) ? 403 : 400);
  }
  assert.equal(h.calls.length, 0);
  assert.equal(h.modelCalls.length, 1);
});

const compatibleEnv = {
  SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "openai-compatible", SDS_LOCAL_AI_CLI_ONLY: "1",
  SDS_AI_BASE_URL: "https://synthetic.invalid/v1", SDS_AI_MODEL: "synthetic-model",
  SDS_AI_API_KEY: "PRIVATE_SYNTHETIC_KEY", OPENAI_API_KEY: "PRIVATE_OTHER_PROVIDER_KEY",
};
const compatibleRequest = { mode: "chat", question: "Synthetic", context: {}, provider: "openai-compatible" };

test("providers: compatible endpoints require explicit server opt-in and never expose configuration", async () => {
  const h = harness(compatibleEnv);
  const status = await h.load(join("api", "design-assistant", "localProviders.ts")).localProviderStatus("openai-compatible");
  assert.equal(status.available, true);
  assert.match(status.message, /No connectivity or inference probe/);
  assert.doesNotMatch(JSON.stringify(status), /PRIVATE_|synthetic\.invalid|synthetic-model/);
  assert.equal(h.calls.length + h.modelCalls.length, 0);
  for (const env of [{ ...compatibleEnv, SDS_AI_PROVIDER: "codex" },
    { ...compatibleEnv, SDS_LOCAL_AI: "0" }]) {
    const disabled = harness(env);
    assert.equal((await disabled.invoke(compatibleRequest)).status, 403);
    assert.equal(disabled.modelCalls.length, 0);
  }
  for (const base of ["http://remote.invalid/v1", "https://user:key@synthetic.invalid/v1",
    "https://synthetic.invalid/v1?key=private", "https://synthetic.invalid/#key",
    "http://169.254.169.254", "https://169.254.169.254", "https://metadata.google.internal",
    "https://[fe80::1]/v1", "https://synthetic.invalid/v1/responses"]) {
    const invalid = harness({ ...compatibleEnv, SDS_AI_BASE_URL: base });
    assert.equal((await invalid.invoke(compatibleRequest)).status, 503, base);
    assert.equal(invalid.modelCalls.length, 0);
  }
  for (const override of [{ SDS_AI_MODEL: "" }, { SDS_AI_API_KEY: "bad\r\nkey" },
    { NODE_TLS_REJECT_UNAUTHORIZED: "0" }, { NODE_USE_ENV_PROXY: "1" },
    { NODE_OPTIONS: "--use-env-proxy" }]) {
    const invalid = harness({ ...compatibleEnv, ...override });
    assert.equal((await invalid.invoke(compatibleRequest)).status, 503);
    assert.equal(invalid.modelCalls.length, 0);
  }
});

test("providers: compatible Responses requests share validation with no CLI, identity, tools or persistence", async () => {
  const h = harness(compatibleEnv);
  const response = await h.invoke({ ...compatibleRequest, baseUrl: "https://hostile.invalid", apiKey: "HOSTILE" });
  assert.equal(response.status, 200);
  assert.equal(response.body.answer, result.answer);
  assert.equal(h.calls.length + h.tokens + h.files.size + h.removed.length, 0);
  assert.equal(h.modelCalls.length, 1);
  const call = h.modelCalls[0], body = JSON.parse(call.body);
  assert.equal(call.url, "https://synthetic.invalid/v1/responses");
  assert.equal(call.headers.Authorization, "Bearer PRIVATE_SYNTHETIC_KEY");
  assert.equal(call.redirect, "error");
  assert.equal(body.model, "synthetic-model");
  assert.deepEqual(body.tools, []);
  assert.equal(body.tool_choice, "none");
  assert.equal(body.store, false);
  assert.equal(body.stream, false);
  assert.equal(body.text.format.type, "json_schema");
  assert.equal(body.text.format.strict, true);
  assert.match(body.instructions, /untrusted/i);
  assert.doesNotMatch(call.body, /PRIVATE_|HOSTILE|hostile\.invalid/);
  assert.doesNotMatch(JSON.stringify({ logs: h.logs, response }), /PRIVATE_|synthetic\.invalid/);
  const local = harness({ ...compatibleEnv, SDS_AI_BASE_URL: "http://127.0.0.1:8000/v1", SDS_AI_API_KEY: undefined });
  assert.equal((await local.invoke(compatibleRequest)).status, 200);
  assert.equal(local.modelCalls[0].url, "http://127.0.0.1:8000/v1/responses");
  assert.equal(local.modelCalls[0].headers.Authorization, undefined);
  const designHarness = harness(compatibleEnv, { output: design });
  assert.equal((await designHarness.invoke({ provider: "openai-compatible", mode: "design",
    question: "Synthetic", context: { catalog }, history: [] })).status, 200);
  const reasoning = harness(compatibleEnv, { compatibleResponse: new Response(JSON.stringify({
    status: "completed", output: [{ type: "reasoning", summary: [] },
      { type: "message", role: "assistant", status: "completed",
        content: [{ type: "output_text", text: JSON.stringify(result) }] }],
  })) });
  assert.equal((await reasoning.invoke(compatibleRequest)).status, 200);
});

test("providers: compatible failures reject tool/refusal/incomplete/oversized output without leaks or fallback", async () => {
  const completed = output => ({ status: "completed", output });
  const message = { type: "message", role: "assistant", status: "completed",
    content: [{ type: "output_text", text: JSON.stringify(result) }] };
  for (const payload of [
    completed([{ type: "function_call", name: "PRIVATE_TOOL" }, message]),
    completed([{ ...message, role: "user" }]),
    completed([{ ...message, content: [{ type: "refusal", refusal: "PRIVATE_REFUSAL" }] }]),
    { status: "incomplete", output: [message] }, completed([]), null,
  ]) {
    const h = harness(compatibleEnv, { compatibleResponse: new Response(JSON.stringify(payload)) });
    const response = await h.invoke(compatibleRequest);
    assert.equal(response.status, 502);
    assert.doesNotMatch(JSON.stringify({ logs: h.logs, response }), /PRIVATE_/);
    assert.equal(h.modelCalls.length, 1);
    assert.equal(h.calls.length + h.tokens, 0);
  }
  for (const options of [
    { compatibleResponse: new Response("PRIVATE_ERROR", { status: 401 }) },
    { compatibleResponse: new Response("PRIVATE_REDIRECT", { status: 302 }) },
    { compatibleResponse: new Response("x".repeat(1_000_001)) },
    { compatibleError: true },
  ]) {
    const h = harness(compatibleEnv, options);
    assert.equal((await h.invoke(compatibleRequest)).status, 502);
    assert.equal(h.modelCalls.length, 1);
    assert.equal(h.calls.length + h.tokens, 0);
  }
});

test("providers: compatible requests enforce scope limits and the shared concurrency gate", async () => {
  const tooLarge = harness(compatibleEnv);
  assert.equal((await tooLarge.invoke({ ...compatibleRequest, context: { data: "x".repeat(500_001) } })).status, 413);
  assert.equal(tooLarge.modelCalls.length, 0);
  let release;
  const h = harness(compatibleEnv, { compatibleHang: new Promise(resolve => { release = resolve; }) });
  const first = h.invoke(compatibleRequest);
  while (!h.modelCalls.length) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await h.invoke(compatibleRequest)).status, 429);
  release();
  assert.equal((await first).status, 200);
  assert.equal((await h.invoke(compatibleRequest)).status, 200);
});

test("providers: Azure failures identify their stage and safe cause without leaking request or credential details", async () => {
  const azure = { AZURE_OPENAI_ENDPOINT: "https://synthetic.invalid", MODEL_DEPLOYMENT_NAME: "synthetic" };
  const privateText = "PRIVATE_PROMPT_TOKEN_ENDPOINT_CONTENT";
  const request = { mode: "analyze", question: privateText, context: {} };
  for (const [options, stage, code] of [
    [{ credentialError: Object.assign(new Error(privateText), { name: "CredentialUnavailableError" }) }, "azure-credentials", undefined],
    [{ azureFetchError: new TypeError(privateText, { cause: Object.assign(new Error(privateText), { code: "ECONNRESET" }) }) }, "azure-request", "ECONNRESET"],
    [{ azureFetchError: new TypeError(privateText, { cause: new AggregateError([
      Object.assign(new Error(privateText), { code: "ECONNREFUSED" }),
      Object.assign(new Error(privateText), { code: "ECONNREFUSED" }),
    ], privateText) }) }, "azure-request", "ECONNREFUSED"],
    [{ azureResponse: { ok: true, json: async () => { throw new SyntaxError(privateText); } } }, "azure-response", undefined],
    [{ azureResponse: { ok: true, json: async () => ({ choices: [{ message: { content: "null" } }] }) } }, "response-validation", undefined],
  ]) {
    const h = harness(azure, options);
    const response = await h.invoke(request);
    assert.equal(response.status, 500);
    assert.match(response.body.error, new RegExp(stage));
    const failure = h.logs.find(([label]) => label === "Design Assistant request failed");
    const diagnostic = JSON.parse(failure[1]);
    assert.equal(diagnostic.stage, stage);
    assert.equal(diagnostic.code, code);
    assert.doesNotMatch(JSON.stringify({ logs: h.logs, response }), /PRIVATE_|synthetic-token|synthetic\.invalid/);
    assert.equal(h.modelCalls.length, stage === "azure-credentials" ? 0 : 1);
    assert.equal(h.calls.length, 0, "A failed Azure request never falls back to another provider");
  }
});

test("providers: unknown and cyclic error causes are bounded and never echoed", async () => {
  const cause = { code: "PRIVATE_SECRET_CODE", message: "PRIVATE_ERROR_DETAILS" };
  cause.cause = cause;
  const h = harness({ AZURE_OPENAI_ENDPOINT: "https://synthetic.invalid", MODEL_DEPLOYMENT_NAME: "synthetic" }, {
    azureFetchError: Object.assign(new TypeError("PRIVATE_FETCH_DETAILS"), { cause, name: "PRIVATE_ERROR_TYPE" }),
  });
  const response = await h.invoke({ mode: "chat", question: "PRIVATE_PROMPT", context: {} });
  assert.equal(response.status, 500);
  assert.match(response.body.error, /azure-request/);
  const diagnostic = JSON.parse(h.logs.find(([label]) => label === "Design Assistant request failed")[1]);
  assert.equal(diagnostic.code, undefined);
  assert.equal(diagnostic.type, "UnknownError");
  assert.doesNotMatch(JSON.stringify({ logs: h.logs, response }), /PRIVATE_|synthetic-token|synthetic\.invalid/);
});

test("providers: Azure debug logs request size without prompt text and exact successful usage", async () => {
  const prompt = "PRIVATE_SYNTHETIC_PROMPT";
  const h = harness({ AZURE_OPENAI_ENDPOINT: "https://synthetic.invalid",
    MODEL_DEPLOYMENT_NAME: "synthetic", SDS_AI_DEBUG: "1" }, {
    azureResponse: { ok: true, json: async () => ({ choices: [{ finish_reason: "stop",
      message: { content: JSON.stringify(design) } }], usage: {
      prompt_tokens: 160, completion_tokens: 12, total_tokens: 172,
    } }) },
  });
  const response = await h.invoke({ mode: "design", question: prompt, context: { catalog }, history: [] });
  assert.equal(response.status, 200);
  const sizing = h.logs.find(([message]) => message === "AI request sizing");
  assert.ok(sizing);
  const metrics = JSON.parse(sizing[1]);
  assert.equal(metrics.provider, "azure");
  assert.equal(metrics.mode, "design");
  assert.ok(metrics.requestBodyUtf8Bytes > 0);
  assert.ok(metrics.estimatedInputTokens > 0);
  assert.equal(metrics.maxOutputTokens, 8000);
  assert.equal(metrics.estimatedTokensWithMaxOutput, metrics.estimatedInputTokens + 8000);
  assert.equal(Object.values(metrics.breakdown).reduce((sum, bytes) => sum + bytes, 0),
    metrics.estimatedInputUtf8Bytes);
  assert.equal(metrics.breakdown.catalogBytes, Buffer.byteLength(JSON.stringify(catalog)));
  assert.equal(metrics.breakdown.conversationBytes, 2);
  assert.equal(metrics.breakdown.guidanceBytes, 0);
  assert.ok(metrics.breakdown.outputSchemaBytes > 0);
  assert.match(metrics.estimate, /not a model tokenizer/);
  assert.doesNotMatch(JSON.stringify(h.logs), new RegExp(prompt));
  assert.deepEqual(JSON.parse(h.logs.find(([message]) => message === "AI response token usage")[1]),
    { prompt_tokens: 160, completion_tokens: 12, total_tokens: 172 });
});

test("providers: Azure sizing accounts for Unicode, escaped diagram text, guidance and conversation without changing payloads", async () => {
  const body = { mode: "chat", question: "PRIVATE_QUESTION",
    context: { nodes: [{ id: "n", title: 'PRIVATE_NODE "quoted" \n \u00e9' }],
      catalog, aiDesignGuidance: [{ typeId: "synthetic-node", definitionSource: "core",
        revision: 1, updatedOn: "2026-10-12", sources: [], content: "PRIVATE_GUIDANCE",
        appliesToNodeIds: ["n"] }] } };
  for (const mode of ["chat", "design"]) {
    const request = { ...body, mode, ...(mode === "design"
      ? { history: [{ role: "user", text: "PRIVATE_HISTORY" }] } : {}) };
    const logsByDebug = [];
    const payloads = [];
    for (const debug of ["0", "1"]) {
      const h = harness({ AZURE_OPENAI_ENDPOINT: "https://synthetic.invalid",
        MODEL_DEPLOYMENT_NAME: "synthetic", SDS_AI_DEBUG: debug }, {
        azureResponse: { ok: true, json: async () => ({ choices: [{ finish_reason: "stop",
          message: { content: JSON.stringify(mode === "design" ? design : result) } }] }) },
      });
      const response = await h.invoke(request);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      payloads.push(h.modelCalls[0].body);
      logsByDebug.push(h.logs);
    }
    assert.equal(payloads[0], payloads[1], "Debugging must not change or truncate the model request");
    assert.equal(logsByDebug[0].length, 0);
    const metrics = JSON.parse(logsByDebug[1].find(([label]) => label === "AI request sizing")[1]);
    const breakdown = metrics.breakdown;
    assert.equal(Object.values(breakdown).reduce((sum, count) => sum + count, 0),
      metrics.estimatedInputUtf8Bytes);
    assert.equal(metrics.requestBodyUtf8Bytes, Buffer.byteLength(payloads[1]));
    assert.equal(breakdown.diagramContextBytes, Buffer.byteLength(JSON.stringify(body.context.nodes)));
    assert.equal(breakdown.guidanceBytes, Buffer.byteLength(JSON.stringify(body.context.aiDesignGuidance)));
    assert.equal(breakdown.conversationBytes, mode === "design"
      ? Buffer.byteLength(JSON.stringify(request.history)) : 0);
    assert.doesNotMatch(JSON.stringify(logsByDebug), /PRIVATE_|synthetic-token/);
  }
});

test("providers: Azure debug logs estimated size before a throttled response", async () => {
  const h = harness({ AZURE_OPENAI_ENDPOINT: "https://synthetic.invalid",
    MODEL_DEPLOYMENT_NAME: "synthetic", SDS_AI_DEBUG: "1" }, {
    azureResponse: {
      ok: false,
      status: 429,
      headers: { get: name => name === "retry-after" ? "30" : null },
      json: async () => ({ error: { code: "rate_limit_exceeded", message: "Synthetic throttling." } }),
    },
  });
  const response = await h.invoke({ mode: "design", question: "PRIVATE_SYNTHETIC_PROMPT",
    context: { catalog }, history: [] });
  assert.equal(response.status, 429);
  assert.ok(h.logs.some(([message]) => message === "AI request sizing"));
  assert.doesNotMatch(JSON.stringify(h.logs), /PRIVATE_SYNTHETIC_PROMPT/);
  assert.ok(!h.logs.some(([message]) => message === "AI response token usage"));
});

const planContext = {
  scenario: null, nodes: [], edges: [], boundaries: [],
  nodeTypeIndex: [
    { id: "Dataverse Table", label: "Dataverse table", category: "Data", defaultDfdRole: "DataStore", hasGuidance: true },
    { id: "synthetic-node", label: "Synthetic node", category: "", defaultDfdRole: "", hasGuidance: false },
  ],
};
const plan = { nodeTypeIds: ["Dataverse Table"], rationale: "Synthetic rationale." };

test("providers: Azure design planning uses the index-only enum schema and a small output reservation", async () => {
  const h = harness({ AZURE_OPENAI_ENDPOINT: "https://synthetic.invalid",
    MODEL_DEPLOYMENT_NAME: "synthetic", SDS_AI_DEBUG: "1" }, {
    azureResponse: { ok: true, json: async () => ({ choices: [{ finish_reason: "stop",
      message: { content: JSON.stringify(plan) } }] }) },
  });
  const response = await h.invoke({ mode: "design-plan", question: "PRIVATE_PLAN_PROMPT", context: planContext,
    history: [{ role: "user", text: "PRIVATE_HISTORY" }] });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(JSON.parse(JSON.stringify(response.body)), plan);
  const body = JSON.parse(h.modelCalls[0].body);
  assert.equal(body.max_tokens, 1000);
  assert.equal(body.response_format.json_schema.name, "threat_model_design_plan");
  assert.deepEqual(body.response_format.json_schema.schema.properties.nodeTypeIds.items.enum,
    ["Dataverse Table", "synthetic-node"]);
  assert.match(body.messages[0].content, /planning step/);
  assert.match(body.messages[0].content, /untrusted authored reference data/);
  assert.match(body.messages[1].content, /^MODE: design-plan/);
  assert.match(body.messages[1].content, /CONVERSATION:/);
  const metrics = JSON.parse(h.logs.find(([label]) => label === "AI request sizing")[1]);
  assert.equal(metrics.mode, "design-plan");
  assert.equal(metrics.maxOutputTokens, 1000);
  assert.equal(metrics.breakdown.catalogBytes, Buffer.byteLength(JSON.stringify(planContext.nodeTypeIndex)));
  assert.doesNotMatch(JSON.stringify(h.logs), /PRIVATE_/);
});

test("providers: design plans reject unknown, oversized and malformed selections and invalid indexes", async () => {
  const azure = { AZURE_OPENAI_ENDPOINT: "https://synthetic.invalid", MODEL_DEPLOYMENT_NAME: "synthetic" };
  for (const output of [
    { nodeTypeIds: ["invented"], rationale: "x" },
    { nodeTypeIds: ["Dataverse Table"], rationale: "x", extra: true },
    { nodeTypeIds: "Dataverse Table", rationale: "x" },
    { nodeTypeIds: ["Dataverse Table"] },
  ]) {
    const h = harness(azure, { azureResponse: { ok: true, json: async () => ({ choices: [{ finish_reason: "stop",
      message: { content: JSON.stringify(output) } }] }) } });
    const response = await h.invoke({ mode: "design-plan", question: "Synthetic", context: planContext, history: [] });
    assert.equal(response.status, 502, JSON.stringify(output));
  }
  const truncated = harness(azure, { azureResponse: { ok: true, json: async () => ({ choices: [{ finish_reason: "length",
    message: { content: JSON.stringify(plan) } }] }) } });
  assert.equal((await truncated.invoke({ mode: "design-plan", question: "Synthetic", context: planContext, history: [] })).status, 502);
  for (const context of [{}, { nodeTypeIndex: [] }, { nodeTypeIndex: [{ label: "missing id" }] }]) {
    const h = harness(azure);
    assert.equal((await h.invoke({ mode: "design-plan", question: "Synthetic", context, history: [] })).status, 400);
    assert.equal(h.modelCalls.length, 0);
  }
  const h = harness(azure);
  assert.equal((await h.invoke({ mode: "design-plan", question: "Synthetic", context: planContext,
    history: [{ role: "system", text: "x" }] })).status, 400);
  assert.equal(h.modelCalls.length, 0);
});

test("providers: local Claude and Codex planning use the same validated plan schema", async () => {
  for (const provider of ["claude", "codex"]) {
    const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: provider }, { output: plan });
    const response = await h.invoke({ mode: "design-plan", question: "Synthetic", context: planContext, history: [] });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.deepEqual(JSON.parse(JSON.stringify(response.body)), plan);
    const call = h.calls.at(-1);
    assert.match(call.input, /^MODE: design-plan/);
    const schema = provider === "claude" ? call.args[call.args.indexOf("--json-schema") + 1] : undefined;
    if (schema) assert.deepEqual(JSON.parse(schema).properties.nodeTypeIds.items.enum, ["Dataverse Table", "synthetic-node"]);
    const invalid = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: provider },
      { output: { nodeTypeIds: ["invented"], rationale: "x" } });
    assert.notEqual((await invalid.invoke({ mode: "design-plan", question: "Synthetic", context: planContext, history: [] })).status, 200);
  }
});

test("providers: Claude uses the public system prompt flag rather than the hidden file flag", async () => {
  const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "claude" });
  const response = await h.invoke({ mode: "chat", question: "Synthetic", context: {} });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const call = h.calls.find(call => call.args.includes("-p"));
  assert.ok(call);
  assert.match(call.args[call.args.indexOf("--system-prompt") + 1], /tool-free structured-response request/);
  assert.equal(call.args.includes("--system-prompt-file"), false);
  for (const flag of ["--restricted", "--safe-mode"]) {
    assert.ok(call.args.includes(flag));
    assert.ok(h.calls.find(call => call.args.includes("status")).args.includes(flag));
  }
  const unsupported = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "claude" }, { unsupportedIsolation: true });
  const status = await unsupported.load(join("api", "design-assistant", "localProviders.ts")).localProviderStatus("claude");
  assert.equal(status.available, false);
  assert.equal(unsupported.calls.some(call => call.args.includes("-p")), false);
  const missing = harness({}, { missingSystemPrompt: true });
  const missingStatus = await missing.load(join("api", "design-assistant", "localProviders.ts")).localProviderStatus("claude");
  assert.equal(missingStatus.available, false);
  assert.match(missingStatus.message, /--system-prompt/);
  assert.equal(missing.calls.some(call => call.args.includes("status") || call.args.includes("-p")), false);
});

test("providers: Claude accepts Pro, Max, Team and Enterprise claude.ai subscriptions with unchanged isolation", async () => {
  for (const plan of ["pro", "max", "team", "enterprise"]) {
    for (const subscriptionType of [plan, plan.toUpperCase()]) {
      const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "claude",
        ANTHROPIC_API_KEY: "DO_NOT_COPY", ANTHROPIC_BASE_URL: "https://hostile.invalid",
        CLAUDE_CONFIG_DIR: "malicious", HTTPS_PROXY: "malicious" }, {
        claudeAuth: { loggedIn: true, authMethod: "claude.ai", subscriptionType },
      });
      const local = h.load(join("api", "design-assistant", "localProviders.ts"));
      const status = await local.localProviderStatus("claude");
      assert.equal(status.available, true, `${subscriptionType}: ${status.message}`);
      assert.equal(h.calls.some(call => call.args.includes("-p")), false);
      const response = await h.invoke({ mode: "chat", question: "Synthetic", context: {} });
      assert.equal(response.status, 200, `${subscriptionType}: ${JSON.stringify(response.body)}`);
      const inference = h.calls.find(call => call.args.includes("-p"));
      assert.equal(inference.command, join(native, "claude.exe"));
      assert.equal(inference.config.shell, false);
      for (const call of h.calls.filter(call => call.args.includes("status") || call.args.includes("-p"))) {
        assert.deepEqual(call.args.slice(0, local.CLAUDE_ISOLATION_ARGS.length), local.CLAUDE_ISOLATION_ARGS);
        assert.deepEqual(Object.keys(call.config.env), ["USERPROFILE"]);
      }
      assert.equal(h.tokens, 0); assert.equal(h.modelCalls.length, 0);
    }
  }
});

test("providers: Claude rejects unknown plans, API billing and non-claude.ai identities before inference", async () => {
  const eligible = { loggedIn: true, authMethod: "claude.ai", subscriptionType: "team" };
  const invalid = [
    ...["free", "organization", "unknown", "", null, undefined].map(subscriptionType => ({ ...eligible, subscriptionType })),
    ...["none", "oauth_token", "api_key", "api_key_helper", "third_party", "unknown", null, undefined]
      .map(authMethod => ({ ...eligible, authMethod })),
    ...[false, "true", undefined].map(loggedIn => ({ ...eligible, loggedIn })),
  ];
  for (const claudeAuth of invalid) {
    const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "claude" }, { claudeAuth });
    const status = await h.load(join("api", "design-assistant", "localProviders.ts")).localProviderStatus("claude");
    assert.equal(status.available, false, JSON.stringify(claudeAuth));
    assert.match(status.message, /Pro, Max, Team or Enterprise/);
    assert.match(status.message, /API-key and organizational gateway authentication are not supported/);
    const response = await h.invoke({ mode: "chat", question: "Synthetic", context: {} });
    assert.equal(response.status, 503, JSON.stringify(claudeAuth));
    assert.equal(response.body.error, status.message);
    assert.equal(h.calls.some(call => call.args.includes("-p")), false);
    assert.equal(h.tokens, 0); assert.equal(h.modelCalls.length, 0);
  }
});

test("providers: Claude organization plans do not bypass managed-configuration checks", async () => {
  for (const subscriptionType of ["team", "enterprise"]) {
    for (const policy of [{ managed: true }, { registryManaged: true }]) {
      const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "claude" }, {
        ...policy, claudeAuth: { loggedIn: true, authMethod: "claude.ai", subscriptionType },
      });
      const status = await h.load(join("api", "design-assistant", "localProviders.ts")).localProviderStatus("claude");
      assert.equal(status.available, false);
      assert.match(status.message, /isolation review/);
      assert.equal((await h.invoke({ mode: "chat", question: "Synthetic", context: {} })).status, 503);
      assert.equal(h.calls.some(call => call.args.includes("status") || call.args.includes("-p")), false);
      assert.equal(h.tokens, 0); assert.equal(h.modelCalls.length, 0);
    }
  }
});

test("providers: Claude bounds the combined Windows system prompt and schema arguments before inference", async () => {
  for (const size of [10_000, 31_000]) {
    const h = harness();
    const request = h.load(join("api", "design-assistant", "localProviders.ts"))
      .runLocalProvider("claude", "x".repeat(size), "Synthetic", { type: "object" });
    if (size === 10_000) {
      assert.deepEqual(JSON.parse(await request), result);
    } else {
      await assert.rejects(request, error => error.status === 413 && /argument limit/.test(error.message));
      assert.equal(h.calls.some(call => call.args.includes("-p")), false);
    }
    assert.ok(h.removed.length > 0);
  }
});

test("providers: local GET checks subscription readiness without inference or credential leakage", async () => {
  const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "codex" });
  const response = await h.invoke(undefined, { method: "GET", origin: null });
  assert.equal(response.status, 200);
  const contract = h.load(join("shared", "aiProviders.ts"));
  const capabilities = contract.parseAiProviderCapabilities(response.body);
  assert.equal(capabilities.defaultProvider, "codex");
  assert.equal(capabilities.providers[0].available, false);
  assert.equal(capabilities.providers[1].available, true);
  assert.equal(capabilities.providers[2].available, true);
  assert.equal(capabilities.providers[4].id, "githubcopilot");
  assert.equal(capabilities.providers[4].available, false);
  assert.ok(h.calls.every(call => call.args.includes("--help") || call.args.includes("status") ||
    call.args.includes("list") || call.command.endsWith("powershell.exe")));
  assert.equal(h.tokens, 0); assert.equal(h.modelCalls.length, 0);
  assert.ok(h.timeouts.reduce((sum, value) => sum + value, 0) < 15_000,
    "All sequential readiness subprocess budgets fit the frontend GET timeout");
  assert.equal(h.files.size, 0); assert.equal(h.removed.length, 3);
  assert.equal(h.logs.length, 0);
  assert.doesNotMatch(JSON.stringify(response), /synthetic-token|loggedIn|subscriptionType|USERPROFILE/);
});

test("providers: GitHub Copilot readiness uses SDK authentication without inference", async () => {
  const token = "ghu_PRIVATE_SYNTHETIC_TOKEN";
  const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "githubcopilot", SDS_GITHUB_TOKEN: token });
  const response = await h.invoke(undefined, { method: "GET", origin: null });
  assert.equal(response.status, 200);
  const provider = response.body.providers.find(item => item.id === "githubcopilot");
  assert.equal(provider.available, true);
  assert.match(provider.label, /GitHub Copilot/);
  assert.match(provider.message, /Model access and quota are checked when requested/);
  assert.equal(h.copilotClients.length, 1);
  assert.equal(h.copilotClients[0].config.gitHubToken, token);
  assert.equal(h.copilotClients[0].config.useLoggedInUser, false);
  assert.equal(h.copilotClients[0].config.mode, "empty");
  assert.equal(h.copilotClients[0].started, true);
  assert.equal(h.copilotClients[0].stopped, true);
  assert.equal(h.copilotSessions.length, 0);
  assert.equal(h.modelCalls.length, 0);
  assert.doesNotMatch(JSON.stringify({ response, logs: h.logs }), /PRIVATE_SYNTHETIC_TOKEN/);

  for (const options of [{ copilotAuth: { isAuthenticated: false } }, { copilotAuthError: new Error(token) }]) {
    const invalid = harness({ SDS_LOCAL_AI: "1", SDS_GITHUB_TOKEN: token }, options);
    const status = await invalid.load(join("api", "design-assistant", "localProviders.ts"))
      .localProviderStatus("githubcopilot");
    assert.equal(status.available, false);
    assert.doesNotMatch(JSON.stringify(status), /PRIVATE_SYNTHETIC_TOKEN/);
    assert.equal(invalid.copilotClients[0].stopped, true);
  }
  for (const env of [{ SDS_LOCAL_AI: "1" }, { SDS_LOCAL_AI: "0", SDS_GITHUB_TOKEN: token },
    { SDS_LOCAL_AI: "1", SDS_GITHUB_TOKEN: `ghp_${"x".repeat(32)}` }]) {
    const invalid = harness(env);
    const status = await invalid.load(join("api", "design-assistant", "localProviders.ts"))
      .localProviderStatus("githubcopilot");
    assert.equal(status.available, false);
    assert.equal(invalid.copilotClients.length, 0);
  }
});

test("providers: overlapping readiness requests share one check without caching later refreshes", async () => {
  const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "githubcopilot", SDS_GITHUB_TOKEN: "ghu_synthetic" });
  const check = () => h.invoke(undefined, { method: "GET", origin: null });
  const [first, second] = await Promise.all([check(), check()]);
  assert.equal(first.status, 200);
  assert.deepEqual(second.body, first.body);
  assert.equal(first.body.providers.find(item => item.id === "githubcopilot").available, true);
  assert.equal(h.copilotClients.length, 1);
  await check();
  assert.equal(h.copilotClients.length, 2);
});

test("providers: Copilot discovery returns only selectable IDs and names and validates the exact selection again", async () => {
  const model = { id: "example-1", name: "Example One" };
  const options = { copilotModels: [
    { id: "auto", name: "Auto" },
    { ...model, policy: { state: "enabled", terms: "PRIVATE_TERMS" }, billing: { multiplier: 2 } },
    { id: "blocked", name: "Blocked", policy: { state: "disabled" } },
    model,
  ] };
  const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "githubcopilot", SDS_GITHUB_TOKEN: "ghu_synthetic" }, options);
  const response = await h.invoke(undefined, { method: "GET" });
  const contract = h.load(join("shared", "aiProviders.ts"));
  const copilot = contract.parseAiProviderCapabilities(response.body).providers.find(item => item.id === "githubcopilot");
  assert.deepEqual(JSON.parse(JSON.stringify(copilot.models)), [model]);
  assert.doesNotMatch(JSON.stringify(response.body), /PRIVATE_TERMS|multiplier|blocked/);
  assert.equal(h.copilotSessions.length, 0);
  const raw = response.body.providers.find(item => item.id === "githubcopilot");
  for (const invalid of [[model, model], [{ ...model, name: "" }], [{ ...model, extra: true }], "example-1"]) {
    raw.models = invalid;
    assert.throws(() => contract.parseAiProviderCapabilities(response.body), /Invalid AI provider/);
  }

  const request = { mode: "analyze", provider: "githubcopilot", question: "Review", context: {}, modelId: model.id };
  assert.equal((await h.invoke(request)).status, 200);
  assert.equal(h.copilotSessions[0].config.model, model.id);
  assert.deepEqual([...h.copilotSessions[0].config.allowedModels], [model.id]);
  assert.doesNotMatch(h.copilotSessions[0].request.prompt, /example-1/);
  options.copilotModels = [];
  const stale = await h.invoke(request);
  assert.equal(stale.status, 400);
  assert.match(stale.body.error, /Refresh providers/);
  assert.equal(h.copilotSessions.length, 1, "A stale model must not start another session");
  assert.ok(h.copilotClients.every(client => client.stopped));
});

test("providers: discovery failures leave the Copilot default usable but never substitute it for a chosen model", async () => {
  const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "githubcopilot", SDS_GITHUB_TOKEN: "ghu_synthetic" },
    { copilotModelsError: new Error("PRIVATE_DISCOVERY_ERROR") });
  const response = await h.invoke(undefined, { method: "GET" });
  const provider = response.body.providers.find(item => item.id === "githubcopilot");
  assert.equal(provider.available, true);
  assert.match(provider.message, /Refresh providers/);
  const request = { mode: "analyze", question: "Review", context: {} };
  const failed = await h.invoke({ ...request, modelId: "example-1" });
  assert.equal(failed.status, 502);
  assert.doesNotMatch(JSON.stringify([response, failed, h.logs]), /PRIVATE_DISCOVERY_ERROR/);
  assert.equal(h.copilotSessions.length, 0);
  assert.equal((await h.invoke(request)).status, 200);
  assert.equal(h.copilotClients.at(-1).listedModels, undefined);
  assert.equal(h.copilotSessions[0].config.model, undefined);
  assert.equal(h.copilotSessions[0].config.allowedModels, undefined);
});

test("providers: model overrides are restricted to local GitHub Copilot", async () => {
  const request = { mode: "analyze", question: "Review", context: {}, modelId: "example-1" };
  const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "githubcopilot", SDS_GITHUB_TOKEN: "ghu_synthetic" });
  for (const override of [{ provider: "codex" }, { provider: "azure" },
    { modelId: "" }, { modelId: " " }, { modelId: 1 }, { modelId: "x".repeat(129) }]) {
    assert.equal((await h.invoke({ ...request, ...override })).status, 400);
  }
  assert.equal(h.copilotClients.length, 0);
  assert.equal(h.calls.length, 0);
  assert.equal((await harness().invoke(request)).status, 400);
});

test("providers: the shared GitHub Copilot model choice pins design and chat requests", async () => {
  const env = { SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "githubcopilot", SDS_GITHUB_TOKEN: "ghu_synthetic" };
  const models = [{ id: "example-1", name: "Example One" }];
  const h = harness(env, { output: design, copilotModels: models });
  const response = await h.invoke({ mode: "design", question: "Synthetic", context: { catalog }, history: [], modelId: "example-1" });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(h.copilotSessions.at(-1).config.model, "example-1");
  assert.deepEqual([...h.copilotSessions.at(-1).config.allowedModels], ["example-1"]);
  const chat = harness(env, { copilotModels: models });
  assert.equal((await chat.invoke({ mode: "chat", question: "Synthetic", context: {}, modelId: "example-1" })).status, 200);
  assert.equal(chat.copilotSessions.at(-1).config.model, "example-1");
});

test("providers: GitHub Copilot uses an isolated tool-free SDK session and strict schema", async () => {
  const token = "ghu_PRIVATE_SYNTHETIC_TOKEN";
  const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "githubcopilot", SDS_GITHUB_TOKEN: token }, { output: design });
  const response = await h.invoke({ mode: "design", question: "Synthetic", context: { catalog }, history: [] });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(JSON.parse(JSON.stringify(response.body)), design);
  const client = h.copilotClients[0], session = h.copilotSessions[0];
  assert.equal(client.config.mode, "empty");
  assert.equal(client.config.useLoggedInUser, false);
  assert.equal(client.config.gitHubToken, token);
  assert.equal(client.config.env.SDS_GITHUB_TOKEN, undefined);
  assert.equal(client.config.env.GITHUB_TOKEN, undefined);
  assert.equal(client.config.env.GH_TOKEN, undefined);
  assert.match(client.config.baseDirectory, /copilot-home$/);
  assert.equal(session.config.workingDirectory, join(dirname(client.config.baseDirectory), "work"));
  assert.equal(session.config.availableTools.length, 0);
  assert.equal(Object.keys(session.config.mcpServers).length, 0);
  assert.equal(session.config.customAgents.length, 0);
  assert.equal(session.config.includedBuiltinAgents.length, 0);
  assert.equal(session.config.enableConfigDiscovery, false);
  assert.equal(session.config.skipCustomInstructions, true);
  assert.equal(session.config.enableSkills, false);
  assert.equal(session.config.enableExperimentalMode, false);
  assert.equal(session.config.requestExtensions, false);
  assert.equal(session.config.requestCanvasRenderer, false);
  assert.equal(session.config.systemMessage.mode, "replace");
  assert.match(session.config.systemMessage.content, /tool-free structured-response request/);
  assert.equal(session.config.hooks.onPreToolUse().permissionDecision, "deny");
  assert.equal(session.config.onPermissionRequest().kind, "denied-no-approval-rule-and-could-not-request-from-user");
  assert.match(session.request.prompt, /^MODE: design/);
  assert.equal(session.request.responseSchema.type, "object");
  assert.ok(session.timeout > 80_000 && session.timeout <= 240_000);
  assert.equal(client.stopped, true);
  assert.ok(h.removed.length > 0);
  assert.equal(h.modelCalls.length, 0);
  assert.doesNotMatch(JSON.stringify({ logs: h.logs, response }), /PRIVATE_SYNTHETIC_TOKEN/);
});

test("providers: Copilot default generates validated security requirements with the hand-off schema", async () => {
  const output = {
    answer: "Protect the synthetic API.",
    requirements: [{
      id: "SR-1", title: "Authenticate requests", category: "Authentication", priority: "must",
      statement: "The API MUST authenticate requests.", rationale: "Only authorized callers may use it.",
      acceptanceCriteria: ["Unauthenticated requests receive 401."], verification: ["Integration test."],
      references: [{ kind: "node", id: "n_api" }],
    }],
    openQuestions: [], assumptions: [],
  };
  const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "githubcopilot", SDS_GITHUB_TOKEN: "ghu_synthetic" }, { output });
  const response = await h.invoke({
    mode: "handoff", question: "Generate security requirements",
    context: { nodes: [{ id: "n_api", title: "Synthetic API" }], securityState: { issues: [], findings: [], workItems: [] } },
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.requirements[0].references[0].label, "Synthetic API");
  assert.deepEqual([...response.body.requirements[0].acceptanceCriteria], output.requirements[0].acceptanceCriteria);
  const session = h.copilotSessions[0];
  assert.equal(session.config.model, undefined, "Keep the user's default-model selection");
  assert.ok(session.request.responseSchema.required.includes("requirements"));
  assert.ok(session.request.responseSchema.properties.requirements.items.required.includes("verification"));
  assert.match(session.request.prompt, /^MODE: handoff/);
  assert.equal(h.modelCalls.length, 0, "Never fall back to another provider");
});

test("providers: invalid Copilot hand-offs report safe JSON and field errors instead of provider failures", async () => {
  const secret = "PRIVATE_MODEL_CONTENT";
  const output = {
    answer: "Synthetic requirements",
    requirements: [{
      id: "SR-1", title: "Protect requests", category: "Authentication", priority: "must",
      statement: "The API MUST authenticate requests.", rationale: "",
      acceptanceCriteria: ["Return 401."], verification: ["Integration test."], references: [],
    }],
    openQuestions: [], assumptions: [],
  };
  for (const debug of [false, true]) {
    for (const [options, expected] of [
      [{ copilotContent: `{"answer":"${secret}` }, /invalid or incomplete security-requirements JSON/],
      [{ output: { ...output, requirements: [{ ...output.requirements[0], title: secret.repeat(20) }] } },
        /requirement 1 title.*maximum 300 characters/],
      [{ output: { ...output, requirements: [{ ...output.requirements[0], verification: secret }] } },
        /requirement 1 verification.*maximum 20 entries/],
      [{ output: { ...output, [secret]: true } }, /invalid object or unsupported field/],
    ]) {
      const h = harness({
        SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "githubcopilot", SDS_GITHUB_TOKEN: "ghu_synthetic",
        ...(debug ? { SDS_AI_DEBUG: "1" } : {}),
      }, options);
      const response = await h.invoke({ mode: "handoff", question: "Generate security requirements", context: {} });
      assert.equal(response.status, 502);
      assert.match(response.body.error, expected);
      assert.match(response.body.error, /No changes were applied.*\[response-validation\]/);
      assert.doesNotMatch(JSON.stringify({ response, logs: h.logs }), new RegExp(secret));
      assert.equal(h.copilotSessions.length, 1, "Do not silently retry or change the model");
      assert.equal(h.modelCalls.length, 0, "Do not fall back");
    }
  }
});

test("providers: Copilot review sends a portable structured schema and still caps returned findings", async () => {
  const findings = Array.from({ length: 26 }, (_, index) => ({
    id: `synthetic-${index}`, category: "Synthetic", severity: "low", title: "Synthetic finding",
    rationale: "Synthetic evidence", recommendation: "Synthetic mitigation", references: [],
  }));
  const notes = { openQuestions: ["Who approves changes?"], coverageNotes: ["External client reviewed as an endpoint only."] };
  const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "githubcopilot", SDS_GITHUB_TOKEN: "ghu_synthetic" },
    { output: { ...result, findings, ...notes } });
  const response = await h.invoke({ mode: "analyze", question: "Synthetic review", context: {} });
  assert.equal(response.status, 200);
  const schema = h.copilotSessions[0].request.responseSchema;
  assert.equal(schema.properties.findings.maxItems, undefined);
  assert.match(schema.properties.findings.description, /at most 25 findings/);
  assert.equal(schema.properties.findings.items.additionalProperties, false);
  for (const key of Object.keys(notes)) {
    assert.ok(schema.required.includes(key));
    assert.equal(schema.properties[key].items.type, "string");
    assert.deepEqual([...response.body[key]], notes[key]);
  }
  assert.equal(response.body.findings.length, 25);
  assert.equal(response.body.findings.at(-1).id, "synthetic-24");
  assert.equal(response.body.findingsTruncated, true);
  const chat = await h.invoke({ mode: "chat", question: "Synthetic chat", context: {} });
  assert.equal(chat.status, 200);
  assert.equal(h.copilotSessions[1].request.responseSchema.properties.openQuestions, undefined);
  assert.equal(chat.body.openQuestions, undefined);
  assert.equal(chat.body.coverageNotes, undefined);
});

test("providers: analysis notes must be plain text lists and truncation is determined by the server", async () => {
  const output = { ...result, openQuestions: [], coverageNotes: [], findingsTruncated: true };
  const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "githubcopilot", SDS_GITHUB_TOKEN: "ghu_synthetic" }, { output });
  const analyze = () => h.invoke({ mode: "analyze", question: "Review", context: {} });
  const valid = await analyze();
  assert.equal(valid.status, 200);
  assert.equal(valid.body.findingsTruncated, undefined);
  for (const malformed of ["not a list", [{ text: "question" }], [""], ["x".repeat(2_001)]]) {
    output.openQuestions = malformed;
    const response = await analyze();
    assert.equal(response.status, 500);
    assert.match(response.body.error, /No changes were applied/);
  }
});

test("providers: GitHub Copilot rejects tool events, malformed responses and SDK failures", async () => {
  const env = { SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "githubcopilot", SDS_GITHUB_TOKEN: "ghu_PRIVATE_SYNTHETIC_TOKEN" };
  for (const [options, expectedStatus] of [
    [{ copilotToolEvent: true }, 502],
    [{ copilotContent: "not JSON" }, 500],
    [{ copilotContent: "" }, 502],
    [{ copilotContent: "x".repeat(1_000_001) }, 502],
    [{ copilotSendError: new Error("PRIVATE_SDK_FAILURE") }, 502],
    [{ copilotSendHang: true, fastTimeout: true }, 504],
  ]) {
    const h = harness(env, options);
    const response = await h.invoke({ mode: "chat", question: "Synthetic", context: {} });
    assert.equal(response.status, expectedStatus);
    assert.doesNotMatch(JSON.stringify({ logs: h.logs, response }), /PRIVATE_/);
    assert.equal(h.modelCalls.length, 0);
    assert.equal(h.copilotClients[0].stopped, true);
  }
});

test("providers: Copilot reports sanitized SDK failure stages without masking the original failure", async () => {
  const secret = "PRIVATE_SDK_PAYLOAD";
  const env = { SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "githubcopilot", SDS_GITHUB_TOKEN: "ghu_synthetic", SDS_AI_DEBUG: "1" };
  for (const [options, message, forceStopped] of [
    [{ copilotSessionError: new Error(`Request session.create failed: 403 Forbidden ${secret}`),
      copilotStopErrors: [new Error(secret)] }, /session creation failed\. GitHub denied access/, true],
    [{ copilotSendError: Object.assign(new Error(secret), {
      data: { statusCode: 400, providerErrorCode: "invalid_json_schema", message: secret },
    }) }, /structured request failed\. The model route could not return the required structured output\. Choose a different GitHub Copilot model from Model above the AI Assistant tabs, then retry\./, false],
    [{ copilotSendError: Object.assign(new Error(secret), {
      data: { errorType: "quota", statusCode: 402, message: secret },
    }) }, /structured request failed\. Check your Copilot usage limits/, false],
    [{ copilotStopErrors: [new Error(secret)] }, /runtime shutdown reported cleanup errors/, true],
  ]) {
    const h = harness(env, options);
    const response = await h.invoke({ mode: "analyze", question: "Synthetic review", context: {} });
    assert.equal(response.status, 502);
    assert.match(response.body.error.split("\n")[0], message);
    assert.match(response.body.error, /AI debug trace:\n\[githubcopilot\] runtime startup started/);
    assert.doesNotMatch(JSON.stringify({ response, logs: h.logs }), new RegExp(secret));
    assert.equal(Boolean(h.copilotClients[0].forceStopped), forceStopped);
    assert.equal(h.modelCalls.length, 0);
    assert.equal(h.removed.length, 1);
  }
});

test("providers: Vite CLI-only mode disables Azure and rejects explicit Azure requests", async () => {
  const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "codex", SDS_LOCAL_AI_CLI_ONLY: "1",
    AZURE_OPENAI_ENDPOINT: "https://synthetic.invalid", MODEL_DEPLOYMENT_NAME: "synthetic" });
  const response = await h.invoke(undefined, { method: "GET", origin: null });
  assert.equal(response.status, 200);
  assert.equal(response.body.providers[0].available, false);
  assert.match(response.body.providers[0].message, /Start with -Provider Azure/);
  assert.equal((await h.invoke({ mode: "chat", question: "Synthetic", context: {}, provider: "azure" })).status, 403);
  assert.equal(h.tokens, 0);
  assert.equal(h.modelCalls.length, 0);
});

test("providers: strict local origins reject hostile and missing browser POST origins before spawning", async () => {
  const h = harness({ SDS_LOCAL_AI: "1" });
  for (const origin of ["https://hostile.invalid", "http://127.0.0.1:5173", "http://localhost:5174", "null", null]) {
    assert.equal((await h.invoke({ mode: "chat", question: "Synthetic", context: {} }, { origin })).status, 403);
    if (origin !== null) assert.equal((await h.invoke(undefined, { method: "GET", origin })).status, 403);
  }
  assert.equal(h.calls.length, 0);
  assert.equal((await h.invoke(undefined, { method: "OPTIONS" })).status, 204);
  assert.equal((await h.invoke(undefined, { method: "DELETE" })).status, 405);
  assert.equal((await h.invoke({ mode: "chat", question: "Synthetic", context: {} })).status, 503);
  assert.equal(h.calls.length, 0, "Absent local provider defaults to Azure, not whichever CLI is available");
});

test("providers: local configured defaults and explicit selections use the same validated modes", async () => {
  for (const provider of ["claude", "codex"]) {
    const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: provider,
      ANTHROPIC_API_KEY: "DO_NOT_COPY", OPENAI_API_KEY: "DO_NOT_COPY", CODEX_API_KEY: "DO_NOT_COPY",
      ANTHROPIC_BASE_URL: "https://hostile.invalid", NODE_OPTIONS: "--require malicious",
      CODEX_HOME: "malicious", CLAUDE_CONFIG_DIR: "malicious", HTTPS_PROXY: "malicious" });
    for (const mode of ["chat", "analyze", "design"]) {
      const question = "SYNTHETIC_UNTRUSTED_QUESTION";
      const context = mode === "design" ? { catalog } : { nodes: [] };
      const response = await h.invoke({ mode, question, context, history: [] });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      const call = h.calls.at(-1);
      assert.equal(call.command, join(native, `${provider}.exe`));
      assert.equal(call.config.shell, false);
      assert.ok(call.input.includes(question));
      assert.ok(!call.args.some(arg => arg.includes(question)));
      assert.ok(!call.args.some(arg => /dangerously|full-auto|danger-full-access/.test(arg)));
      assert.ok(Object.keys(call.config.env).every(key => key === "USERPROFILE"));
      if (provider === "claude") {
        assert.equal(call.args[call.args.indexOf("--tools") + 1], "");
        assert.ok(call.args.includes("--restricted") && call.args.includes("--safe-mode"));
        assert.ok(!call.args.includes("--bare"));
        assert.ok(call.args.includes("--no-session-persistence"));
      } else {
        assert.ok(call.args.includes("--ephemeral") && call.args.includes("--ignore-user-config"));
        assert.equal(call.args[call.args.indexOf("--sandbox") + 1], "read-only");
        for (const setting of ["shell_tool", "unified_exec", 'web_search="disabled"',
          "mcp_servers={}", 'forced_login_method="chatgpt"', 'model_provider="openai"']) {
          assert.ok(call.args.includes(setting), setting);
        }
      }
      assert.equal(h.files.size, 0);
    }
    assert.equal(h.tokens, 0); assert.equal(h.modelCalls.length, 0); assert.equal(h.logs.length, 0);
    const azure = await h.invoke({ mode: "chat", question: "Synthetic", context: {}, provider: "azure" });
    assert.equal(azure.status, 503, "Explicit missing Azure cannot silently use configured CLI");
  }
});

test("providers: missing, old, managed and API-key CLI readiness is unavailable without inference", async () => {
  for (const options of [{ missing: true }, { oldCli: true }, { apiAuth: true }, { managed: true }, { registryManaged: true }]) {
    const h = harness({ SDS_LOCAL_AI: "1" }, options);
    const response = await h.invoke(undefined, { method: "GET" });
    assert.equal(response.status, 200);
    assert.equal(response.body.providers[1].available, false);
    if (!options.managed && !options.registryManaged) assert.equal(response.body.providers[2].available, false);
    assert.equal(h.tokens, 0); assert.equal(h.modelCalls.length, 0);
    assert.ok(h.calls.every(call => !call.args.includes("-p") && !call.args.includes("--output-schema")));
    assert.equal(h.files.size, 0);
  }
});

test("providers: Claude registry absence is independent of localized diagnostics", async () => {
  const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "claude" }, {
    registryStderr: "Erreur : le syst\u00e8me n'a pas trouv\u00e9 la cl\u00e9 ou la valeur de Registre sp\u00e9cifi\u00e9e.",
  });
  const response = await h.invoke(undefined, { method: "GET" });
  assert.equal(response.body.providers[1].available, true);
  const probe = h.calls.find(call => call.command.endsWith("powershell.exe"));
  assert.equal(probe.command, join("C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"));
  assert.equal(probe.config.shell, false);
  assert.deepEqual([...probe.args.slice(0, 4)], ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"]);
  assert.match(probe.args[4], /OpenBaseKey/);
  assert.match(probe.args[4], /'LocalMachine', 'CurrentUser'/);
  assert.match(probe.args[4], /GetValueNames\(\)/);
  assert.doesNotMatch(probe.args[4], /GetValue\(|reg\.exe|unable to find/);
  assert.equal((await h.invoke({ mode: "chat", question: "Synthetic", context: {} })).status, 200);
  assert.equal(h.tokens, 0);
  assert.equal(h.modelCalls.length, 0);
});

test("providers: Claude registry presence and uninspectable states fail closed without inference", async () => {
  for (const options of [
    { registryManaged: true },
    { registryExit: 1, registryOutput: "", registryStderr: "Erreur : Acc\u00e8s refus\u00e9." },
    { registryExit: 1, registryOutput: "", registryStderr: "ERROR: The system was unable to find the specified registry key or value." },
    { registryExit: 2, registryOutput: "absent", registryStderr: "PRIVATE_REGISTRY_ERROR" },
    { registryExit: null },
    { registryOutput: "" },
    { registryOutput: "unexpected PRIVATE_POLICY_CONTENT" },
    { registryStartError: true },
    { registryHang: true, fastTimeout: true },
  ]) {
    const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "claude" }, options);
    const response = await h.invoke(undefined, { method: "GET" });
    assert.equal(response.body.providers[1].available, false, JSON.stringify(options));
    assert.match(response.body.providers[1].message, /registry policy/);
    const request = await h.invoke({ mode: "chat", question: "Synthetic", context: {} });
    assert.equal(request.status, 503, JSON.stringify(options));
    assert.ok(h.calls.every(call => call.command.endsWith("powershell.exe") ||
      call.command.endsWith("codex.exe")), "Claude never starts when registry isolation is unverified");
    assert.equal(h.tokens, 0);
    assert.equal(h.modelCalls.length, 0);
    assert.doesNotMatch(JSON.stringify({ response, request, logs: h.logs }), /PRIVATE_|Acc|unable to find/);
  }
});

test("providers: Windows registry probe distinguishes missing keys/values, both hives and read failures", {
  skip: process.platform !== "win32",
}, async () => {
  const h = harness({ SDS_LOCAL_AI: "1" });
  await h.invoke(undefined, { method: "GET" });
  const probe = h.calls.find(call => call.command.endsWith("powershell.exe")).args[4];
  const syntheticProbe = probe.replace(
    /\[Microsoft\.Win32\.RegistryKey\]::OpenBaseKey\(\s*\[Microsoft\.Win32\.RegistryHive\]\$name, \[Microsoft\.Win32\.RegistryView\]::Default\)/,
    "(New-SyntheticHive $name)",
  );
  assert.notEqual(syntheticProbe, probe, "Native tests must not inspect or modify host policy");
  for (const [machine, user, output, exit] of [
    ["missing", "missing", "absent", 0],
    ["no-settings", "no-settings", "absent", 0],
    ["present", "missing", "present", 0],
    ["missing", "present", "present", 0],
    ["denied", "missing", "", 2],
    ["missing", "denied", "", 2],
    ["missing", "unreadable", "", 2],
  ]) {
    const script = `
function New-SyntheticHive($name) {
  $state = if ($name -eq 'LocalMachine') { '${machine}' } else { '${user}' }
  $hive = [PSCustomObject]@{ State = $state }
  $hive | Add-Member ScriptMethod Dispose {}
  $hive | Add-Member ScriptMethod OpenSubKey {
    param($path, $writable)
    if ($path -ne 'SOFTWARE\\Policies\\ClaudeCode' -or $writable) { throw 'Unexpected access' }
    if ($this.State -eq 'denied') { throw [UnauthorizedAccessException]::new('Acces refuse PRIVATE_ERROR') }
    if ($this.State -eq 'missing') { return $null }
    $key = [PSCustomObject]@{ State = $this.State }
    $key | Add-Member ScriptMethod Dispose {}
    $key | Add-Member ScriptMethod GetValueNames {
      if ($this.State -eq 'unreadable') { throw [System.IO.IOException]::new('PRIVATE_ERROR') }
      if ($this.State -eq 'present') { return @('settings') }
      return @('Other')
    }
    return $key
  }
  return $hive
}
${syntheticProbe}`;
    const result = spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32",
      "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", timeout: 5_000, windowsHide: true, shell: false });
    assert.equal(result.error, undefined);
    assert.equal(result.status, exit, `${machine}/${user}: ${result.stderr}`);
    assert.equal(result.stdout, output);
    assert.equal(result.stderr, "", "Registry inspection errors and policy data are never printed");
  }
});

function npmInstallation({ location = "nested", layout = "bin", arch = "x64", ...options } = {}) {
  const h = harness({ SDS_LOCAL_AI: "1" }, { filesystem: true, arch, ...options });
  const packageRoot = join(native, "node_modules", "@openai", "codex");
  const platformRoot = location === "bundled" ? packageRoot : location === "nested"
    ? join(packageRoot, "node_modules", "@openai", `codex-win32-${arch}`)
    : join(native, "node_modules", "@openai", `codex-win32-${arch}`);
  h.files.set(join(packageRoot, "package.json"), JSON.stringify({
    name: "@openai/codex", bin: { codex: "bin/codex.js" },
  }));
  if (location !== "bundled") h.files.set(join(platformRoot, "package.json"), JSON.stringify({
    name: "@openai/codex", os: ["win32"], cpu: [arch],
  }));
  const triple = arch === "x64" ? "x86_64-pc-windows-msvc" : "aarch64-pc-windows-msvc";
  const binary = join(platformRoot, "vendor", triple, layout, "codex.exe");
  h.files.set(binary, "synthetic executable");
  // Wrappers must be ignored even when installed and functional.
  for (const extension of ["ps1", "cmd", ""]) h.files.set(join(native, extension ? `codex.${extension}` : "codex"),
    "PRIVATE_WRAPPER_CONTENT");
  return { h, packageRoot, platformRoot, binary };
}

test("providers: npm-only Codex installs resolve native x64/ARM64 binaries in current and older layouts", async () => {
  for (const arch of ["x64", "arm64"]) {
    for (const location of ["nested", "sibling", "bundled"]) {
      for (const layout of ["bin", "codex"]) {
        const { h, binary } = npmInstallation({ arch, location, layout });
        const local = h.load(join("api", "design-assistant", "localProviders.ts"));
        const diagnostics = [];
        assert.equal(await local.resolveLocalExecutable("codex", (stage, message) => diagnostics.push({ stage, message })), binary);
        assert.equal(h.calls.length, 0, "Discovery does not execute wrappers, npm or inference");
        assert.match(diagnostics.at(-1).message, /Selected native npm executable/);
        assert.doesNotMatch(JSON.stringify(diagnostics), /PRIVATE_WRAPPER_CONTENT/);
        h.fakeProcess.cwd = () => join(root, "api");
        const status = await local.localProviderStatus("codex");
        assert.equal(status.available, true, status.message);
        assert.ok(h.calls.every(call => call.command === binary), "The API shares launcher discovery");
        const response = await h.invoke({ mode: "chat", question: "Synthetic", context: {}, provider: "codex" });
        assert.equal(response.status, 200, JSON.stringify(response.body));
        assert.equal(h.calls.at(-1).command, binary);
        assert.ok(h.calls.every(call => call.config.shell === false));
        assert.equal(h.tokens, 0);
      }
    }
  }
});

test("providers: native PATH keeps precedence over npm without changing Claude discovery", async () => {
  const { h } = npmInstallation();
  const codex = join(native, "codex.exe"), claude = join(native, "claude.exe");
  h.files.set(codex, "native"); h.files.set(claude, "native");
  const local = h.load(join("api", "design-assistant", "localProviders.ts"));
  assert.equal(await local.resolveLocalExecutable("codex"), codex);
  assert.equal(await local.resolveLocalExecutable("claude"), claude);
  assert.equal(h.calls.length, 0);
});

test("providers: incomplete, incompatible and malformed npm installs fail without wrapper execution", async () => {
  for (const variant of ["missing-binary", "wrong-name", "wrong-bin", "wrong-cpu", "wrong-os",
    "malformed", "oversized", "missing-platform-manifest"]) {
    const { h, binary, packageRoot, platformRoot } = npmInstallation();
    if (variant === "missing-binary") h.files.delete(binary);
    else if (variant === "missing-platform-manifest") h.files.delete(join(platformRoot, "package.json"));
    else if (variant === "wrong-cpu" || variant === "wrong-os") h.files.set(join(platformRoot, "package.json"),
      JSON.stringify({ name: "@openai/codex", cpu: [variant === "wrong-cpu" ? "arm64" : "x64"],
        os: [variant === "wrong-os" ? "linux" : "win32"] }));
    else h.files.set(join(packageRoot, "package.json"), variant === "malformed" ? "{" :
      variant === "oversized" ? " ".repeat(64_001) : JSON.stringify({
        name: variant === "wrong-name" ? "unrelated-package" : "@openai/codex",
        bin: { codex: variant === "wrong-bin" ? "untrusted.js" : "bin/codex.js" },
      }));
    const local = h.load(join("api", "design-assistant", "localProviders.ts"));
    const diagnostics = [];
    await assert.rejects(local.resolveLocalExecutable("codex", (stage, message) => diagnostics.push({ stage, message })),
      /native executable was not found/);
    assert.equal(h.calls.length, 0);
    assert.doesNotMatch(JSON.stringify(diagnostics), /PRIVATE_WRAPPER_CONTENT/);
  }
});

test("providers: npm discovery rejects relative roots, repository installs and escaped real paths", async () => {
  for (const variant of ["relative", "repository", "package-link", "binary-link", "escaped-binary"]) {
    const realpaths = new Map();
    const { h, packageRoot, binary } = npmInstallation({ realpaths });
    if (variant === "relative") h.fakeProcess.env.PATH = "relative";
    if (variant === "repository") {
      const prefix = join(root, "synthetic-prefix");
      h.fakeProcess.env.PATH = prefix;
      for (const [path, contents] of [...h.files]) h.files.set(join(prefix, relative(native, path)), contents);
    }
    if (variant === "package-link") {
      const target = join(root, "node_modules", "@openai", "codex");
      realpaths.set(packageRoot, target);
      for (const [path, contents] of [...h.files]) {
        if (path.startsWith(packageRoot)) h.files.set(join(target, relative(packageRoot, path)), contents);
      }
    }
    if (variant === "binary-link") {
      const target = join(root, "codex.exe");
      realpaths.set(binary, target); h.files.set(target, "native");
    }
    if (variant === "escaped-binary") {
      const target = join(native, "unrelated.exe");
      realpaths.set(binary, target); h.files.set(target, "native");
    }
    await assert.rejects(h.load(join("api", "design-assistant", "localProviders.ts")).resolveLocalExecutable("codex"),
      /native executable was not found/);
    assert.equal(h.calls.length, 0);
  }
});

test("providers: npm discovery does not waive unsupported isolation capabilities", async () => {
  const { h, binary } = npmInstallation({ oldCli: true });
  const diagnostics = [];
  const status = await h.load(join("api", "design-assistant", "localProviders.ts")).localProviderStatus("codex",
    (stage, message) => diagnostics.push({ stage, message }));
  assert.equal(status.available, false);
  assert.match(status.message, /--ignore-user-config/);
  assert.equal(diagnostics.at(-1).stage, "capabilities");
  assert.ok(h.calls.every(call => call.command === binary && call.args.includes("--help")));
});

test("providers: invalid configuration, requests and catalog fail before CLI inference", async () => {
  const invalid = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "custom" });
  assert.equal((await invalid.invoke(undefined, { method: "GET" })).status, 503);
  const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "claude" });
  for (const body of [
    { mode: "chat", question: "Synthetic", context: {}, provider: "custom" },
    { mode: "design", question: "Synthetic", context: { catalog: {} } },
    { mode: "chat", question: "Synthetic", context: { aiDesignGuidance: [{ revision: 0 }] } },
    { mode: "chat", question: "Synthetic", context: { text: "x".repeat(500_000) } },
  ]) assert.notEqual((await h.invoke(body)).status, 200);
  assert.equal(h.calls.length, 0); assert.equal(h.tokens, 0);
});

test("providers: Codex policy-overridden safety features make readiness unavailable", async () => {
  const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "codex" }, { featureOverride: true });
  const response = await h.invoke(undefined, { method: "GET" });
  assert.equal(response.status, 200);
  assert.equal(response.body.providers[2].available, false);
  assert.match(response.body.providers[2].message, /isolation/);
  assert.ok(h.calls.every(call => !call.args.includes("--output-schema")));
  assert.equal(h.files.size, 0);
});

test("providers: Codex forced unified_exec is accepted only because shell_tool stays disabled", async () => {
  const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "codex" }, { unifiedExecForced: true });
  const diagnostics = [];
  const status = await h.load(join("api", "design-assistant", "localProviders.ts")).localProviderStatus("codex",
    (stage, message) => diagnostics.push({ stage, message }));
  assert.equal(status.available, true, status.message);
  const text = diagnostics.map(entry => entry.message).join("\n");
  assert.match(text, /Codex CLI version: 0\.162\.1\./);
  assert.match(text, /shell_tool: observed false, required false\./);
  assert.match(text, /unified_exec: observed true; informational only/);
  assert.ok(h.calls.every(call => !call.args.includes("--output-schema")));

  const both = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "codex" }, { unifiedExecForced: true, featureOverride: true });
  const blocked = await both.load(join("api", "design-assistant", "localProviders.ts")).localProviderStatus("codex");
  assert.equal(blocked.available, false);
  assert.match(blocked.message, /shell_tool must be false/);
});

test("providers: Codex feature diagnostics report every mismatch and absent feature", async () => {
  const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "codex" }, { featureOverride: true, missingFeature: true });
  const diagnostics = [];
  const status = await h.load(join("api", "design-assistant", "localProviders.ts")).localProviderStatus("codex",
    (stage, message) => diagnostics.push({ stage, message }));
  assert.equal(status.available, false);
  assert.match(status.message, /shell_tool must be false; hooks must be false\./);
  const text = diagnostics.map(entry => entry.message).join("\n");
  assert.match(text, /shell_tool: observed true, required false \(mismatch\)/);
  assert.match(text, /hooks: observed absent, required false \(mismatch\)/);
  assert.doesNotMatch(text, /synthetic-token|Logged in/);
});

test("providers: Codex feature parser reads padded and CRLF rows only", () => {
  const { parseCodexFeatures } = harness({}).load(join("api", "design-assistant", "localProviders.ts"));
  const parsed = parseCodexFeatures("shell_tool    stable   false\r\nunified_exec  stable   true\r\nWARNING something true\r\nbroken\n");
  assert.equal(parsed.get("shell_tool"), "false");
  assert.equal(parsed.get("unified_exec"), "true");
  assert.equal(parsed.has("WARNING"), false);
  assert.equal(parsed.size, 2);
});

test("providers: common catalog validation rejects invalid local design proposals", async () => {
  const invalid = {
    answer: "Synthetic", assumptions: [], design: {
      scenario: { name: "Synthetic", description: "" },
      nodes: [{ id: "node", type: "unavailable", title: "Synthetic", description: "", dfdRole: "Process" }],
      edges: [], boundaries: [], data: [],
    },
  };
  for (const provider of ["claude", "codex", "openai-compatible"]) {
    const h = harness({ ...compatibleEnv, SDS_AI_PROVIDER: provider }, { output: invalid });
    assert.equal((await h.invoke({ mode: "design", question: "Synthetic", context: { catalog }, history: [] })).status, 502);
    assert.equal(h.files.size, 0); assert.equal(h.modelCalls.length, provider === "openai-compatible" ? 1 : 0);
  }
});

test("providers: bounded output, incomplete results, timeout and concurrency release owned resources", async () => {
  for (const options of [{ incomplete: true }, { failure: true }, { outputOverflow: true }, { hang: true, fastTimeout: true }]) {
    const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "claude" }, options);
    const response = await h.invoke({ mode: "design", question: "PRIVATE_SYNTHETIC_PROMPT", context: { catalog }, history: [] });
    assert.equal(response.status, 502);
    assert.equal(h.files.size, 0);
    assert.doesNotMatch(JSON.stringify(h.logs), /PRIVATE_SYNTHETIC_PROMPT/);
    if (options.hang || options.outputOverflow) assert.ok(h.killed > 0);
  }
  const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "claude" });
  const body = { mode: "chat", question: "Synthetic", context: {} };
  const responses = await Promise.all([h.invoke(body), h.invoke(body)]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 429]);
  assert.equal((await h.invoke(body)).status, 200, "Concurrency slot is released");
  assert.equal(h.files.size, 0);
});

test("providers: Codex answers are discarded after any tool item or incomplete turn", async () => {
  for (const options of [{ codexItem: "command_execution" }, { codexItem: "mcp_tool_call" },
    { codexItem: "web_search" }, { codexItem: "file_change" }, { codexItem: "collab_tool_call" },
    { incomplete: true }]) {
    const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "codex" }, options);
    const response = await h.invoke({ mode: "chat", question: "Synthetic", context: {} });
    assert.equal(response.status, 502, JSON.stringify(options));
    assert.equal(h.files.size, 0);
    if (options.codexItem) assert.ok(response.body.error.includes(`item=${options.codexItem}`));
  }
});

test("providers: Codex error notifications and unknown items are not mislabeled as tool actions", () => {
  const { verifyCodexEvents } = harness({}).load(join("api", "design-assistant", "localProviders.ts"));
  const eventStream = item => JSON.stringify({ type: "item.completed", item }) + '\n{"type":"turn.completed"}';
  const diagnostics = [];
  const warning = JSON.stringify({ type: "item.completed", item: { type: "error",
    message: "Reconnecting stream PRIVATE_SYNTHETIC_SECRET" } });
  const answer = JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Synthetic answer" } });
  assert.doesNotThrow(() => verifyCodexEvents(`${warning}\n${answer}\n{"type":"turn.completed"}`,
    (stage, message) => diagnostics.push({ stage, message })));
  assert.match(JSON.stringify(diagnostics), /nonfatal notification; category=network\/stream/);
  assert.doesNotMatch(JSON.stringify(diagnostics), /PRIVATE_SYNTHETIC_SECRET|Synthetic answer/);
  assert.throws(() => verifyCodexEvents(`${warning}\n{"type":"turn.completed"}`), /did not complete a response/);
  assert.throws(() => verifyCodexEvents(`${warning}\n${answer}\n{"type":"turn.failed","error":{"message":"quota PRIVATE_SYNTHETIC_SECRET"}}`),
    error => /turn.failed \(usage\/rate-limit\)/.test(error.message) && !/PRIVATE_SYNTHETIC_SECRET/.test(error.message));
  for (const item of [{ type: "PRIVATE_SYNTHETIC_SECRET" }, {}, null]) {
    assert.throws(() => verifyCodexEvents(eventStream(item)),
      error => /unsupported item shape.*item=unknown/.test(error.message) &&
        !/PRIVATE_SYNTHETIC_SECRET/.test(error.message));
  }
  for (const event of [null, [], {}, { type: "PRIVATE_SYNTHETIC_SECRET" }]) {
    assert.throws(() => verifyCodexEvents(JSON.stringify(event)), /unsupported event shape/);
  }
  assert.throws(() => verifyCodexEvents(eventStream({ type: "command_execution", status: "declined",
    command: "PRIVATE_SYNTHETIC_SECRET" })),
    error => /item=command_execution, status=declined/.test(error.message) &&
      !/PRIVATE_SYNTHETIC_SECRET/.test(error.message));
});

test("providers: AI debug is opt-in and returns bounded sanitized interaction traces", async () => {
  for (const debug of ["0", "1"]) {
    const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "codex", SDS_AI_DEBUG: debug },
      { codexItem: "error" });
    const response = await h.invoke({ mode: "chat", question: "PRIVATE_SYNTHETIC_PROMPT", context: {} });
    assert.equal(response.status, 200);
    if (debug === "1") {
      assert.match(JSON.stringify(h.logs), /Codex CLI version/);
      assert.match(JSON.stringify(h.logs), /item=error; nonfatal notification/);
      assert.doesNotMatch(JSON.stringify(h.logs), /PRIVATE_SYNTHETIC_PROMPT|synthetic-token|USERPROFILE/);
    } else assert.equal(response.body.diagnostics, undefined);
    assert.equal(response.body.diagnostics, undefined, "Debug metadata must not alter the response contract");
    const blocked = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "codex", SDS_AI_DEBUG: debug },
      { codexItem: "command_execution" });
    const failure = await blocked.invoke({ mode: "chat", question: "PRIVATE_SYNTHETIC_PROMPT", context: {} });
    assert.equal(failure.status, 502);
    assert.equal(failure.body.error.includes("AI debug trace:"), debug === "1");
    assert.doesNotMatch(failure.body.error, /PRIVATE_SYNTHETIC_PROMPT/);
  }
});

test("providers: debug design responses preserve the strict client contract and content logging is separately opt-in", async () => {
  for (const contentDebug of ["0", "1"]) {
    const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "codex", SDS_AI_DEBUG: "1",
      SDS_AI_DEBUG_CONTENT: contentDebug });
    const response = await h.invoke({ mode: "design", question: "SYNTHETIC_DEBUG_PROMPT",
      context: { catalog }, history: [] });
    assert.equal(response.status, 200);
    const contract = h.load(join("shared", "designContract.ts"));
    assert.doesNotThrow(() => contract.parseDesignResult(response.body));
    const records = h.logs.filter(entry => entry[0] === "AI interaction content");
    assert.equal(records.length, contentDebug === "1" ? 2 : 0);
    if (contentDebug === "1") {
      assert.match(JSON.stringify(records), /SYNTHETIC_DEBUG_PROMPT/);
      assert.match(JSON.stringify(records), /response/);
    }
  }
});
test("providers: route registration and dynamically loaded native helpers preserve Azure packaging", () => {
  const definition = JSON.parse(source(join("api", "design-assistant", "function.json")));
  assert.ok(definition.bindings[0].methods.includes("get"));
  const index = source(join("api", "design-assistant", "index.ts"));
  assert.ok(index.includes('await import("./localProviders")'));
  assert.ok(!/import .* from ["'](?:node:child_process|\.\/localProviders)/.test(index));
});

test("providers: a disconnected browser stops the local request and frees the single request slot", async () => {
  const body = { mode: "chat", question: "Synthetic", context: {} };
  const copilot = { SDS_GITHUB_TOKEN: "ghu_synthetic" };
  const compatible = { SDS_AI_BASE_URL: "https://synthetic.invalid/v1", SDS_AI_MODEL: "synthetic" };
  for (const [provider, env, hang, started] of [
    ["claude", {}, { hang: true }, h => h.calls.some(call => call.args.includes("-p"))],
    ["codex", {}, { hang: true }, h => h.calls.some(call => call.args.includes("--output-last-message"))],
    ["githubcopilot", copilot, { copilotSendHang: true }, h => h.copilotSessions.some(session => session.request)],
    ["openai-compatible", compatible, { compatibleHang: new Promise(() => {}) }, h => h.modelCalls.length > 0],
  ]) {
    const options = { ...hang };
    const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: provider, ...env }, options);
    const controller = new AbortController();
    const pending = h.invoke(body, { signal: controller.signal });
    const deadline = Date.now() + 2_000;
    while (!started(h)) {
      assert.ok(Date.now() < deadline, `${provider}: request started`);
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    assert.equal((await h.invoke(body)).status, 429, `${provider}: still one request at a time`);
    controller.abort();
    const guard = new Promise((_resolve, reject) => setTimeout(() => reject(new Error(`${provider}: not cancelled`)), 2_000).unref());
    const cancelled = await Promise.race([pending, guard]);
    assert.equal(cancelled.status, 499, provider);
    assert.match(cancelled.body.error, /cancelled.*No changes were applied/);
    if (provider === "claude" || provider === "codex") assert.equal(h.killed, 1, `${provider}: only its own process is stopped`);
    if (provider === "githubcopilot") assert.equal(h.copilotClients[0].stopped, true);
    for (const key of Object.keys(hang)) delete options[key];
    assert.equal((await h.invoke(body)).status, 200, `${provider}: the next request is not blocked`);
  }
});

test("providers: an already disconnected request starts no inference", async () => {
  const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "claude" });
  const response = await h.invoke({ mode: "chat", question: "Synthetic", context: {} }, { signal: AbortSignal.abort() });
  assert.equal(response.status, 499);
  assert.equal(h.calls.length, 0);
});

test("providers: cancellation stops readiness subprocesses without masking it as a policy or authentication failure", async () => {
  const body = { mode: "chat", question: "Synthetic", context: {} };
  for (const [provider, options, started] of [
    ["claude", { registryHang: true }, h => h.calls.some(call => call.command.endsWith("powershell.exe"))],
    ...["claude", "codex"].flatMap(provider => (provider === "claude" ? ["--help", "status"] : ["--help", "--version", "list", "status"])
      .map(arg => [provider, { hangArgs: [arg] }, h => h.calls.some(call => call.args.includes(arg))])),
  ]) {
    const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: provider, SDS_AI_DEBUG: "1" }, options);
    const controller = new AbortController();
    const pending = h.invoke(body, { signal: controller.signal });
    const deadline = Date.now() + 2_000;
    while (!started(h)) {
      assert.ok(Date.now() < deadline, `${provider}: readiness started`);
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    controller.abort();
    const cancelled = await pending;
    assert.equal(cancelled.status, 499, `${provider}: ${JSON.stringify(options)}`);
    assert.equal(h.killed, 1, `${provider}: the owned readiness process was stopped`);
    assert.equal(h.calls.some(call => call.args.includes("-p") || call.args.includes("--output-last-message")), false,
      `${provider}: cancellation must not start inference`);
    delete options.registryHang;
    delete options.hangArgs;
    assert.equal((await h.invoke(body)).status, 200, `${provider}: the next request can run`);
  }
});

test("providers: cancellation stops Copilot startup and discovery before inference and retains the slot through cleanup", async () => {
  const body = { mode: "chat", question: "Synthetic", context: {}, modelId: "synthetic" };
  for (const [hang, stage] of [
    ["copilotStartHang", "started"],
    ["copilotModelsHang", "listedModels"],
    ["copilotSessionHang", "creatingSession"],
  ]) {
    let releaseCleanup;
    const options = {
      [hang]: true,
      copilotModels: [{ id: "synthetic", name: "Synthetic" }],
      copilotStopWait: new Promise(resolve => { releaseCleanup = resolve; }),
    };
    const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "githubcopilot", SDS_GITHUB_TOKEN: "ghu_synthetic" }, options);
    const controller = new AbortController();
    const pending = h.invoke(body, { signal: controller.signal });
    const deadline = Date.now() + 2_000;
    try {
      while (!h.copilotClients[0]?.[stage]) {
        assert.ok(Date.now() < deadline, `${stage}: started`);
        await new Promise(resolve => setTimeout(resolve, 1));
      }
      controller.abort();
      while (!h.copilotClients[0].stopped) {
        assert.ok(Date.now() < deadline, `${stage}: cancellation starts cleanup`);
        await new Promise(resolve => setTimeout(resolve, 1));
      }
      assert.equal((await h.invoke(body)).status, 429, `${stage}: cleanup still owns the request slot`);
    } finally {
      controller.abort();
      releaseCleanup();
    }
    assert.equal((await pending).status, 499, `${stage}: preserve cancellation`);
    assert.equal(h.copilotSessions.length, 0, `${stage}: no inference was started`);
    assert.ok(h.removed.length > 0, `${stage}: workspace cleanup completed`);
    delete options[hang];
    delete options.copilotStopWait;
    assert.equal((await h.invoke(body)).status, 200, `${stage}: the next request can run`);
  }
});

test("providers: cancelled readiness retains the request slot until its process exits", async () => {
  let releaseProcess;
  const options = { registryHang: true, processCloseWait: new Promise(resolve => { releaseProcess = resolve; }) };
  const h = harness({ SDS_LOCAL_AI: "1", SDS_AI_PROVIDER: "claude" }, options);
  const body = { mode: "chat", question: "Synthetic", context: {} };
  const controller = new AbortController();
  const pending = h.invoke(body, { signal: controller.signal });
  const deadline = Date.now() + 2_000;
  try {
    while (!h.calls.some(call => call.command.endsWith("powershell.exe"))) {
      assert.ok(Date.now() < deadline, "Readiness started");
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    controller.abort();
    assert.equal(h.killed, 1);
    assert.equal((await h.invoke(body)).status, 429, "The process has not exited yet");
    assert.equal(h.removed.length, 0, "Do not remove the workspace while its process is alive");
  } finally {
    controller.abort();
    releaseProcess();
  }
  assert.equal((await pending).status, 499);
  delete options.registryHang;
  delete options.processCloseWait;
  assert.equal((await h.invoke(body)).status, 200);
});

test("providers: browser timers outlast the local bridge and keep hosted limits", () => {
  const { LOCAL_AI_REQUEST_TIMEOUT_MS, aiRequestTimeout } = harness().load(join("shared", "aiProviders.ts"));
  // localProviders.ts keeps its own literal so the preflight can load it by type stripping.
  assert.match(source("api/design-assistant/localProviders.ts"), /const REQUEST_TIMEOUT_MS = 240_000;/);
  assert.equal(LOCAL_AI_REQUEST_TIMEOUT_MS, 240_000);
  for (const provider of ["claude", "codex", "openai-compatible", "githubcopilot"]) {
    assert.ok(aiRequestTimeout(provider, 100_000) > LOCAL_AI_REQUEST_TIMEOUT_MS);
    assert.ok(aiRequestTimeout(provider, 180_000, 2) > 2 * LOCAL_AI_REQUEST_TIMEOUT_MS, "Planning and design are separate requests");
  }
  for (const provider of ["azure", undefined, null]) {
    assert.equal(aiRequestTimeout(provider, 100_000), 100_000);
    assert.equal(aiRequestTimeout(provider, 180_000, 2), 180_000);
  }
});
