# GitHub Copilot provider design

**Status:** Implemented. Use the synthetic provider, launcher and browser
contracts below for validation; they do not establish live model compatibility,
account entitlement, inference quality or participant usability.

## Decision

Add **GitHub Copilot** (`githubcopilot`) as an explicitly enabled, local-only Design Assistant provider, using the official [GitHub Copilot SDK](https://docs.github.com/en/copilot/how-tos/copilot-sdk). Use the full product name in both the user-facing label and the internal ID to distinguish it from other Copilot products. Use it as a model backend, not a coding agent: send the prompt, selected diagram context, and response schema; accept only a validated structured answer.

Prefer the official SDK and its supported authentication over a community wrapper or custom integration. GitHub Models uses separate authentication and quota; it is not a substitute for Copilot subscription access. Do not call private Copilot endpoints or implement a token exchange.

## Integration

- Add `githubcopilot` to the [shared provider IDs](../shared/aiProviders.ts) and return its capabilities from the [Design Assistant handler](../api/design-assistant/index.ts). Overlapping capability requests share a single in-flight check instead of competing for the local AI lock. A later refresh starts a new check.
- Use the existing [local provider dispatch](../api/design-assistant/localProviders.ts), request limits, concurrency guard, sanitized errors, and result validation. Keep SDK-specific logic at this boundary. Do not add a provider framework, new endpoints, or a new conversation store.
- Pin `@github/copilot-sdk` to `1.0.34` in the root dev dependencies. The local provider adapter loads it only on the Copilot path. The hosted API package and browser bundles do not depend on the SDK or its native runtime.
- Add GitHub Copilot as option 5 in both the [PowerShell launcher](../Start-SecureDesignStudio-WithAI.ps1) (`-Provider GitHubCopilot`) and the [Bash launcher](../start-securedesignstudio-with-ai.sh) (`--provider githubcopilot`), preserving existing menu numbers. Both set `SDS_AI_PROVIDER=githubcopilot` and use the shared [preflight](../scripts/ai-provider-preflight.mjs). Normal startup needs root dependencies before preflight; diagnostics report a missing dependency without installing it. See the [bring-your-own-AI guide](bring-your-own-ai.md).

## Provider controls and model selection

- The [provider selector](../src/components/AiProviderSelector.tsx) sits above the AI Assistant tabs (AI Analysis, Design with AI, Chat) and is shared by all of them. It shows the selected provider's status, **Refresh providers** and actionable errors. Unavailable alternatives are disabled, without an **Other provider setup** disclosure.
- Keep setup instructions in the [guide](bring-your-own-ai.md). **[About](../src/components/AboutDialog.tsx) > Design Assistant service** shows the configured endpoint, provider, data sharing and subscription information. The AI Assistant pane reports invalid or disabled services, not successful configuration.
- The local capabilities GET calls `listModels()` on the authenticated SDK client. Return only distinct IDs and display names, omitting disabled models and the `auto` routing option. Launcher preflight remains authentication-only. Discovery failure leaves the default usable and offers a refresh.
- Show **Model** next to the provider selector, above the tabs of the [AI Assistant](../src/components/DesignAssistantPanel.tsx), only for GitHub Copilot ([`CopilotModelPicker`](../src/components/CopilotModelPicker.tsx)). Start on **GitHub Copilot default**. Keep the selection in the pane, outside the diagram and saved provider preference. Send it with AI Analysis, Design with AI (plan, design and diagram-draft requests), the developer hand-off and Chat.
- Lock selection during a request. Changing the model or refreshing the list does not run analysis or replace findings. Preserve a valid choice across refreshes. If it disappears, block requests until the user chooses another model or explicitly returns to the default.
- Only local `githubcopilot` requests accept `modelId`, in any mode. Recheck the ID against the fresh client's list before creating the session. Pin `model` and `allowedModels` to that choice; omit both for **GitHub Copilot default**. Never silently replace a missing or rejected model. Listing a model does not guarantee quota or structured-output support.

## Analysis snapshot across providers

The [snapshot](../src/components/AnalysisSnapshot.tsx) replaces the narrative
paragraph with a brief derived from saved AI findings, not a second AI call.
The same review UI works with all providers. Chat and design responses are unchanged.

- Keep the analyzed scenario, original node and flow counts, total AI findings, open severity counts and **Review first** headline visible when collapsed. Use the highest open severity and preserve review order for ties. Show **No open AI findings** when none remain, not a claim that the design is secure.
- Show every open Critical and High recommendation by default. Medium and Low have expandable groups with counts. **Show all actions** reveals every retained open action. Resolving, reopening or deleting a finding updates the brief without inference.
- **View finding** uses the [existing review navigation](../src/reviewNavigation.ts) to open the exact finding in its snapshot. Returning restores the reading position, focus and expanded groups. Evidence, work items and review decisions stay in Findings.
- Ask for uncertainty that affects an action in its recommendation. The same analysis response supplies two [validated plain-text lists](../shared/designContract.ts): `openQuestions` for **Missing from the diagram** and `coverageNotes` for **Good to know**. Missing documentation is not evidence that a control is absent. Omit empty sections. There is no original-response dropdown.
- [Save](../src/findings.ts) the notes, analyzed scope counts and any truncation warning with the review. Keep the answer for existing finding evidence and exports. Later diagram edits do not rewrite the snapshot; re-analysis replaces it as one undoable change.
- The UI has no action cap. The API retains up to 25 findings and sets `findingsTruncated` when it receives more, displaying **Partial review** even when collapsed. Copilot gets the limit in a schema description instead of `maxItems`, which some model routes reject. Application validation still enforces the limit.

## Authentication and isolation

- Use the SDK's [documented authentication](https://docs.github.com/en/copilot/how-tos/copilot-sdk/auth/authenticate). The launcher uses `SDS_GITHUB_TOKEN` if present, otherwise captures `gh auth token` without displaying it. It rejects classic personal access tokens and withholds the configured token during dependency installation. Pass the token through the SDK option with `useLoggedInUser: false`. Never substitute another account or expose the token to the browser, logs, arguments or files.
- Gate Copilot behind explicit local startup and require direct same-origin loopback access before using the local user's credentials. Hosted requests remain Azure-only. Preflight checks runtime availability and SDK authentication without sending an inference prompt; it does not guarantee model entitlement, quota, or schema compatibility.
- Use the pinned SDK's bundled runtime over stdio, not a PATH shim, runtime override, or remote listener. Run it in SDK `empty` mode with a restricted environment, a fresh working directory, and a temporary Copilot data directory. Disable ambient config and instruction discovery, tools, MCP, skills, extensions, and cross-session state. Deny permission requests and pre-tool actions. Verify these settings against the pinned runtime without disabling organization policy. The bundled runtime is a lockfile-pinned dependency, not an arbitrary executable discovered inside the workspace.
- Create a fresh session per request. Supply the existing trusted system instructions and JSON schema using the SDK's structured-output API, which is currently documented as preview. Keep the existing application validation as the final check. Reject unexpected tool events, incomplete or oversized responses, and unsupported schemas. Bound startup, inference, and teardown; stop the runtime and remove temporary state on success, failure, or timeout. Never retry an invalid response as unstructured text or fall back to another provider.

## PR verification

- [Provider tests](../tests/authentication/ai-providers.test.mjs) and [launcher tests](../tests/authentication/ai-launcher.test.mjs) cover local-only routing, token handling, shared readiness, model discovery and enforcement, isolated sessions, sanitized failures, timeouts and cleanup.
- [Snapshot tests](../tests/browser/assistant-production.test.mjs) exercise six simultaneous High actions, severity order, exact finding navigation, keyboard return, resolution, reopening, deletion, narrow layout and empty reviews. [Saved review tests](../tests/authentication/findings.test.mjs) cover persistence and collaboration.
- [Local browser checks](../tests/browser/ai-provider-local.test.mjs) cover model selection, stale choices and Chat isolation. [Service checks](../tests/browser/service-configuration-production.test.mjs) verify that healthy configuration appears in About and that unavailable services still explain why AI is disabled.
- Required gates include the canonical frontend/single-file build, standalone API build, pure runtime contracts, full browser union, configured synthetic Assistant production checks and local-provider browser checks. Record actual results with the integration; do not treat this design document as evidence that these gates passed or that any live account/model supports structured output.
