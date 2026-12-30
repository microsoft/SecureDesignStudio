# Bring your own AI

[Home](../README.md) → [User guide](user-guide.md) → Optional AI setup

**Not needed for the first walkthrough.** Complete the manual support-case
exercise before this optional setup. This page owns provider installation,
sign-in, and startup instructions; other guides link here rather than repeat
them. Return to [Design with AI](user-guide.md#build-a-proposed-threat-model-with-ai)
or [AI review](user-guide.md#optional-review-the-same-sample-with-ai) when ready.

*Updated: 2026-10-11 - Added subscription CLI startup and Codex feature diagnostics.*

The AI Design Assistant is **bring-your-own-AI**. No model service ships with
SecureDesignStudio, none is shared with you, and the app has no default AI
service account. The optional AI launcher offers Azure
OpenAI/Foundry, Claude Code, Codex, GitHub Copilot, and an explicit
OpenAI-compatible endpoint.
Azure requires your authorized deployment;
Claude and Codex use their official CLI with your eligible subscription.
GitHub Copilot uses the official Copilot SDK with GitHub authentication.

Use **Node.js 24 LTS** for local development. The Azure API's Identity SDK
requires Node 22 or later. Node 18/20 cannot run this API dependency set.

## Choose a provider at startup or in SDS

### Cross-platform startup

From the repository folder on Windows, macOS, or Linux:

```sh
npm run start:ai -- --provider azure
npm run start:ai -- --provider claude
npm run start:ai -- --provider codex
npm run start:ai -- --provider githubcopilot
```

Choose **one** command after completing that provider's setup. In Windows
PowerShell, use `npm.cmd` if the `npm.ps1` wrapper is blocked. On macOS/Linux,
`./start-securedesignstudio-with-ai.sh` accepts the same options after the
script name. Omit `--provider` for an interactive menu; supply it in
non-interactive sessions.

Use `npm run start:ai -- --help` for all options. For Claude/Codex/GitHub Copilot readiness
without starting servers or making an inference request:

```sh
npm run start:ai -- --provider codex --diagnose-provider
```

Claude/Codex readiness requires Node's TypeScript type stripping. Some Linux
distribution builds omit it even on Node 24; use an official Node build,
for example through nvm or fnm, if the launcher reports this limitation.
For Azure, `--verify-endpoint` sends a probe inference request and may incur
usage. Debug flags are `--debug-ai` and `--debug-ai-content`; the latter records
model content locally, so read the diagnostic data-handling guidance below.

### Windows PowerShell alternatives

```powershell
.\Start-SecureDesignStudio-WithAI.ps1                 # interactive menu
.\Start-SecureDesignStudio-WithAI.ps1 -Provider Azure
.\Start-SecureDesignStudio-WithAI.ps1 -Provider Claude
.\Start-SecureDesignStudio-WithAI.ps1 -Provider Codex
.\Start-SecureDesignStudio-WithAI.ps1 -Provider GitHubCopilot
.\Start-SecureDesignStudio-WithAI.ps1 -Provider OpenAICompatible
```

Non-interactive PowerShell launchers must supply `-Provider`. Every option needs Node.js.
Claude, Codex, GitHub Copilot and OpenAI-compatible endpoints use a local Vite bridge and do not require Azure Functions Core
Tools, the API package, or Azure credentials. Only Azure needs Functions Core
Tools, Azure CLI, endpoint/deployment configuration, and Entra access. The Azure
setup guide below is not a prerequisite for the subscription providers.
In local AI mode, the in-app provider selector switches between available
subscription providers; restart with `-Provider Azure` to use an Azure deployment.
OpenAI-compatible endpoints remain unavailable unless explicitly chosen at startup.
The status below the selector names only the selected provider. Unavailable
alternatives are disabled; use the setup instructions on this page to make
them available. These notices do not change request routing.

### GitHub Copilot

Use an account with GitHub Copilot access. Sign in with `gh auth login`, then
choose **5. GitHub Copilot** in either launcher's menu, or pass
`--provider githubcopilot` / `-Provider GitHubCopilot`. An explicit supported
token can instead be supplied securely through the server process's
`SDS_GITHUB_TOKEN` environment variable. Classic `ghp_` personal access tokens
are rejected. Never put tokens in command arguments, browser/Vite variables,
settings files, diagrams or source control.

The normal Copilot launcher restores root dependencies before checking the
official `@github/copilot-sdk`; no separate Copilot CLI installation or Azure
Functions host is needed. Diagnostic-only mode skips installation. Readiness
checks authentication without an inference request. The in-app provider refresh
also discovers account models; access, structured-output support and quota
are checked when requested.

In the **AI Assistant**, choose **GitHub Copilot** as the **AI provider** above
the tabs. The adjacent **Model** picker applies to **AI Analysis**, **Design
with AI** and **Chat**. **Refresh providers** reloads available models without
sending your diagram. Model selection is not saved in the diagram. If a
selection becomes unavailable or cannot return structured output, choose a
different model or explicitly return to **GitHub Copilot default**; SDS does
not silently change models. A failed design build keeps its draft without
applying model changes.

The SDK runs in an isolated temporary workspace/home with repository
instructions, tools, MCP servers, skills and custom agents disabled. Only
the submitted context is sent. Startup diagnostics do not prove inference
availability. Use `--debug-ai` or `-DebugAI` for sanitized failure-stage
diagnostics; content logging is a separate, sensitive opt-in.

### Direct npm startup (macOS, Linux or Windows)

For an installed, signed-in Claude Code or Codex CLI, select the initial
provider in your terminal and start the Vite bridge:

```sh
export SDS_AI_PROVIDER=claude
npm run dev:ai:local
```

Use `codex` instead of `claude` for Codex. Windows PowerShell equivalent:

```powershell
$env:SDS_AI_PROVIDER = 'claude'
npm run dev:ai:local
```

For direct Copilot startup, supply `SDS_GITHUB_TOKEN` securely in the server
environment and set `SDS_AI_PROVIDER=githubcopilot`. The launchers can retrieve
GitHub CLI credentials for you; direct npm startup deliberately does not.

For Azure on macOS/Linux, install Azure CLI and Functions Core Tools, restore
API dependencies with `npm --prefix api ci` for a fresh checkout, then:

```sh
export SDS_AI_PROVIDER=azure
export AZURE_OPENAI_ENDPOINT='https://<your-resource>.openai.azure.com'
export MODEL_DEPLOYMENT_NAME='<your-model-deployment-name>'
az login
npm run dev:ai
```

Use the official [Azure CLI installation guide](https://learn.microsoft.com/en-us/cli/azure/install-azure-cli)
and [Azure Functions Core Tools setup](https://learn.microsoft.com/en-us/azure/azure-functions/functions-run-local)
for your operating system. These tools are Azure-only prerequisites; do not
install them for the manual walkthrough or Claude/Codex startup.

Use PowerShell `$env:NAME = 'value'` assignments on Windows. The direct commands
skip launcher prerequisite checks, not provider safety/availability validation.
They bind the same strict localhost port 5173 and leave collaboration disabled.
The ordinary `npm run dev` workflow does not use this AI opt-in.

### OpenAI-compatible / self-hosted Responses API

Choose this provider deliberately; SDS never repurposes Codex subscription
credentials, reads Codex gateway configuration, or silently selects an endpoint.
The endpoint must support **Responses API** requests with strict JSON-schema
output. Chat Completions, Messages API, tool calls and incomplete/refused output
are not accepted. Compatibility with a particular llama.cpp, vLLM or other
server version needs separate acceptance testing; a configured status does not
claim connectivity, authorization or inference success.

Set these in the environment of the **local server process**, not browser/Vite
configuration, a service file, or `api/local.settings.json`:

```powershell
$env:SDS_AI_BASE_URL = 'http://127.0.0.1:8000/v1'
$env:SDS_AI_MODEL = '<your-model-id>'
# If your server requires authentication, supply SDS_AI_API_KEY securely
# in this process's environment. Do not paste real keys into scripts or history.
.\Start-SecureDesignStudio-WithAI.ps1 -Provider OpenAICompatible
```

For direct npm startup, set `SDS_AI_PROVIDER=openai-compatible` together with
`SDS_AI_BASE_URL`, `SDS_AI_MODEL` and optional `SDS_AI_API_KEY`, then run
`npm run dev:ai:local`. On macOS/Linux use `export NAME=value`. The
cross-platform `start:ai` launcher also accepts `--provider openai-compatible`.
No CLI login,
Azure identity or Functions host is needed. `npm run dev:ai` / `setup:ai`
reject this provider before writing settings. The key is never returned in
capabilities, embedded in a frontend build, or passed to other providers.
An absent key sends no Authorization header; only use that with an endpoint
whose authorization policy intentionally allows it.

The configured base must be HTTPS, or HTTP with literal `127.0.0.1` / `[::1]`
for a same-machine server. Use a root or `/v1` path, without URL credentials,
queries or fragments; SDS appends `/responses`. Known metadata/link-local addresses
are rejected. Redirects are not followed, TLS validation is not weakened, and
provider errors are sanitized. Insecure Node TLS and Node environment-proxy
overrides are rejected; no ambient proxy substitutes for the chosen endpoint.
The **server operator** must authorize the exact
destination and its DNS/network routing, certificate, key scope and data policy;
this is not a browser-controlled arbitrary-URL proxy or automatic egress approval.
Use a dedicated endpoint-scoped key and trusted DNS/network controls.

The bridge requires direct same-origin loopback traffic on `localhost:5173`.
Requests retain the shared context/guidance validation, 500,000-byte request
limit, one active request, a 240-second timeout and a 1,000,000-byte response
limit. Responses requests specify no tools, no streaming and `store:false`;
SDS never executes model actions or persists prompts server-side unless you
separately enable explicit content-debug logging. The endpoint
operator, not `store:false`, controls actual provider retention. Both AI
surfaces and **About** identify the selected provider and Responses API use.
No local mode enables collaboration; ordinary `npm run dev` stays
credential-free and does not install this bridge.

### Install and sign in to a subscription CLI

For Claude, install [Claude Code](https://code.claude.com/docs/en/setup), then run
`claude auth login` and sign in with a **Pro, Max, Team or Enterprise** subscription.
SDS requires `claude auth status` to report `loggedIn: true`,
`authMethod: "claude.ai"` and one of those four `subscriptionType` values
(case-insensitive). Unknown plans, API-key billing and non-`claude.ai` identities
remain unsupported. Team and Enterprise eligibility does not bypass SDS's
managed-configuration isolation checks.
For Codex, install
[Codex CLI](https://developers.openai.com/codex/cli), then run `codex login` and
sign in with ChatGPT. CLI versions must support structured output and the safety
options used by SDS. Unsupported versions fail rather than relaxing permissions.
SDS invokes a native CLI executable, not an npm `.cmd` shim. On Windows, make the
official native `claude.exe` or `codex.exe` available on PATH, or install Codex
with npm in a global prefix on PATH. SDS discovers the native Codex binary in
that prefix's `node_modules\@openai\codex` package, including nested/sibling
Windows platform dependencies and older bundled `vendor` layouts. Windows x64
and ARM64 packages are selected using Node's architecture. Claude requires
restricted mode (Claude Code 2.1.248 or later) and safe mode; an older installation
can sign in successfully but still be unavailable for SDS requests.
These subscription allowances are distinct from provider API billing.
SDS will not silently use an API key, a custom gateway, or a different provider.
Manage any paid extra-usage settings in your provider account.

### Troubleshoot subscription CLI startup

```powershell
.\Start-SecureDesignStudio-WithAI.ps1 -Provider Codex -DiagnoseProvider
# For Claude, substitute -Provider Claude.
```

This checks readiness and prints file-backed PowerShell commands, native PATH
candidates, shared npm discovery, the selected native executable, the last
readiness stage, and the preflight exit code. It exits without starting servers,
installing project dependencies, or making an inference request. Failed ordinary
subscription startup also prints these diagnostics. It does not print credentials,
CLI authentication files, raw CLI output, or the full environment.

**A missing native executable is an installation-discovery problem, not
a failed login.** An official npm installation can expose `codex.cmd` or
`codex.ps1` while its bundled native executable is elsewhere. `codex login` can
succeed through that wrapper, but SDS deliberately does not execute shell
wrappers. Zero direct native PATH candidates is normal for an npm installation:
the shared resolver locates its bundled executable without modifying PATH.
If the diagnostic `[npm]` stage still fails, use `Get-Command codex -All` to inspect command resolution and
`npm root -g` to locate your global packages. Locate the official package's
platform-specific `codex.exe`; layouts vary by package version. Add its containing
directory to this PowerShell session if the installation uses an unsupported
package layout, keeping the existing PATH:

```powershell
$env:PATH = 'C:\actual\directory\containing\codex.exe' + [IO.Path]::PathSeparator + $env:PATH
.\Start-SecureDesignStudio-WithAI.ps1 -Provider Codex -DiagnoseProvider
```

Use the actual installed binary directory, not the placeholder above. Do not
rename `.cmd`/`.ps1` files to `.exe`, copy tokens, or place the executable inside
the SDS repository. If the platform dependency is absent or damaged, repair the
official Codex installation rather than replacing its executable with a wrapper.
SDS does not automatically install or update provider software. Once discovery succeeds, SDS still checks host policy,
required isolation capabilities, and ChatGPT subscription login; each can fail
independently. Diagnostics identify the stage reached; missing isolation flags
and mismatched feature settings are named without exposing raw CLI output.
Claude's help output omits some supported flags. SDS uses the advertised
`--system-prompt` option instead of requiring a hidden `--system-prompt-file`
help entry. The required restricted/safe-mode checks remain unchanged; an
installation without those isolation capabilities still needs updating.
For Codex, the `[features]` stage also reports the CLI version and each required
feature's observed and required value (`true`, `false`, or `absent`). Command
execution is blocked by requiring `shell_tool=false`. Current Codex releases
keep `unified_exec` enabled unless enterprise requirements pin it, so it is
shown as informational; it only selects the backend of the disabled shell tool.
A feature reported as enabled by host or managed policy still blocks readiness.
Run normal startup without `-DiagnoseProvider` only when readiness
succeeds. Native discovery does not bypass any safety check.

On Windows, Claude policy inspection uses the Windows PowerShell executable
under the Windows system directory, without profiles, and the .NET registry
API to check the `Settings` value in both HKLM and HKCU
`SOFTWARE\Policies\ClaudeCode`. It does not parse localized `reg.exe` errors or
read policy contents. Confirmed missing keys/values allow the check to proceed;
present policy, access denial, unavailable/blocked PowerShell, timeouts and
unexpected probe output block readiness. This does not bypass managed policy
or weaken execution policy.

If a Codex response is discarded, the error now identifies the event and
recognized item type, and a bounded status when available. For example,
`item=command_execution` is a blocked command attempt; `item=error` is a CLI
error notification, not proof that a tool ran. Unknown event/item shapes remain
blocked. These diagnostics never include commands, arguments, paths, model
content, or raw CLI error text. Include that sanitized error and the
`-DiagnoseProvider` version/readiness output when reporting a failure.
Readiness checks do not run inference and cannot prove that a model will avoid
tool attempts; tool/action responses are still discarded.

### Debug an AI interaction

On Azure startup, Vite can become ready before the Functions API on port 7071.
A proxy connection error at that point is not a Foundry authentication error.
SDS returns an explicit 503 diagnostic; wait for the API to start and use
**Refresh providers**. Persistent proxy errors require checking the API process.
The Functions message `Unable to create client for AzureWebJobsStorage` is a
separate host-storage health issue: the generated local settings use an empty
storage value for the HTTP-only AI workflow. Successful AI invocations do not
prove that host storage is healthy. Do not add cloud storage credentials or
disable health checks merely to hide this message.
For a healthy storage-dependent local host, separately configure approved
development storage or a running local Azurite emulator. Setting
`UseDevelopmentStorage=true` without starting Azurite is not sufficient.
Storage configuration does not resolve an ambiguous function entry point.

Designer preserves strict validation for unknown or incomplete flow orders.
One recoverable case is an empty `edgeOrder` array accompanying otherwise valid
entity edits: SDS preserves surviving flow order and numbers, appends new flows,
and displays a warning to review the sequence. Empty reorder-only requests and
nonempty invalid orders still fail atomically. This does not bypass authentication,
boundary, reference, or stale-result validation.

```powershell
.\Start-SecureDesignStudio-WithAI.ps1 -Provider Codex -DebugAI
# Omit -DebugAI on the next launch to turn diagnostics off.
```

For Azure request-size diagnostics, launch with
`.\Start-SecureDesignStudio-WithAI.ps1 -Provider Azure -DebugAI`.

Debug mode is off by default. For Azure, it logs sanitized request sizing to the
Functions terminal: serialized request bytes, an approximate input-token count,
the configured output-token ceiling, and their estimated total. The estimate
uses UTF-8 bytes divided by four, not the model tokenizer; successful Azure
responses also log the exact token usage reported by the service. The `breakdown`
reports byte counts for system instructions, diagram context (all context values
other than catalog/guidance), catalog, guidance, conversation, question, and
output schema. Context structure, message wrappers and JSON escaping/envelope
overhead are recorded separately; all breakdown entries sum to
`estimatedInputUtf8Bytes`. Catalog and guidance also occur inside the context,
so do not add the full context again. These are sizes only, not text or IDs.
Nothing is removed, summarized or truncated by debugging. Failed
Claude/Codex requests include an **AI debug trace** in the displayed error.
Those traces also appear in the launcher terminal and
a local `%TEMP%\sds-ai-debug-<unique-id>.jsonl` file. The terminal prints its
exact path when the first record is written. Response objects retain their
strict application contract; debug metadata is never added to design results.
It reports readiness, Codex version, byte counts, process
exit, event/item types, and classified error categories (schema, authentication,
usage limits, network/stream, or model availability). It does not print raw
provider messages, prompts, model content, commands, paths, or credentials.
`-DiagnoseProvider` remains a separate readiness-only check.

To additionally capture the complete sent prompt (including system instructions,
model context and conversation) and the provider's final response:

```powershell
.\Start-SecureDesignStudio-WithAI.ps1 -Provider Codex -DebugAIContent
```

This explicitly enables sensitive content logging to the same local JSONL file.
It is separate from sanitized `-DebugAI`; content is not echoed to the terminal
or included in browser errors. Protect the file, review before sharing, and
delete it after analysis. No automatic upload or retention cleanup occurs.
Restart without either debug switch to turn logging off. File permissions follow
the user's temporary directory on Windows; the file is not an encrypted vault.

Codex `item=error` notifications are nonfatal in its event contract. SDS allows
a completed, validated answer after such a notification, but still requires a
completed answer item and turn, rejects fatal events, and discards every tool
attempt. Diagnostics do not relax these restrictions.

**AI Analysis**, **Design with AI** and **Chat** share one **AI provider** selector.
The Assistant launches these tasks; review outputs open in **Review Comment**, findings are triaged in **Findings**, and
Chat and Design with AI have their own views. Unavailable providers are marked and disabled; **Refresh providers**
rechecks installation/sign-in without making an inference request. The selector
is locked while any tab has a pending request. Switching resets the
conversation; it does not alter the diagram, findings already accepted as
issues/work items, or model history. Provider preferences are local to the
browser, never saved into `.tma`, exported HTML, or collaboration.

The launcher supplies the initial default. A saved UI selection is reused on
reload when that launcher default is unchanged; a different launcher default
resets the selection. For the npm workflow, set `$env:SDS_AI_PROVIDER = "claude"`
or `"codex"` before `npm run dev:ai`; without it, the default remains Azure.

The browser sends the same structured SDS request to the fixed localhost API.
The API invokes a bounded, non-interactive CLI request and validates the result
through the existing review/design contracts. The CLI does not edit your model
or repository; model changes are applied through SDS's existing undoable actions.
Credentials remain with the official CLI. Do not copy login tokens into scripts,
the browser, diagrams, or local settings.

**Local-only:** a hosted SDS deployment cannot invoke the user's local CLI.
Hosted Azure processing stays unchanged. `Start-SecureDesignStudio.ps1` remains
credential-free and starts neither the API nor an AI provider.

**Data handling:** your prompts, included scenario context, catalog guidance
(including authentication guidance for methods in use) and
recent design conversation go to the selected provider. Use only information
you are authorized to send; data handling depends on your provider and plan,
including any organization controls for Claude Team or Enterprise. Read the
provider's applicable terms and account controls and
SDS's [request disclosure](advanced-configuration.md#what-is-sent-and-what-is-saved).
No inference is made merely by launching or refreshing readiness.
`-VerifyEndpoint` is an explicit Azure-only inference probe and can incur usage.
Stopping or closing a browser request prevents its result from being applied.
It also makes the local bridge stop its own CLI process, Copilot session or
endpoint request, including during readiness checks and runtime startup.
The next request can run once the stopped request's cleanup completes. Work the
provider has already done can still count against your allowance. A request that
keeps running ends at the bridge's 240-second timeout. Only one local inference
runs at a time.

Nothing on this page is needed for ordinary modeling. Analysis, diagrams,
scenarios, and saving all work with `Start-SecureDesignStudio.ps1`, which needs
no cloud account at all. Choose AI only when you want the optional Chat and AI
Analysis features.

**Contents**

1. [Before you start](#1-before-you-start)
2. [Create the resource](#2-create-the-resource)
3. [Deploy a model](#3-deploy-a-model)
4. [Secure it](#4-secure-it)
5. [Grant yourself access](#5-grant-yourself-access)
6. [Point SecureDesignStudio at it](#6-point-securedesignstudio-at-it)
7. [Verify and troubleshoot](#7-verify-and-troubleshoot)
8. [Running cost and cleanup](#8-running-cost-and-cleanup)

## 1. Before you start

You need an Azure subscription in which you are permitted to create Azure
OpenAI resources, and approval to use the service in your tenant. In many
organizations Azure OpenAI access is gated; obtain that approval first rather
than assuming a subscription is enough.

You also need the Azure CLI. Install it from
[aka.ms/installazurecli](https://aka.ms/installazurecli), then:

```powershell
az login
az account set --subscription "<your-subscription-name-or-id>"
```

For the local Azure API host, install
[Azure Functions Core Tools v4](https://learn.microsoft.com/azure/azure-functions/functions-run-local).
Claude and Codex do not need Core Tools.

Follow your organization's policies for region, naming, tagging, and data
handling. The commands below are a working baseline, not an approved
architecture for your environment.

> **What leaves your machine.** With AI enabled, Chat and AI Analysis send the
> active scenario's nodes, flows, boundaries, authentication definitions,
> attached data (including sample field names), and retention to your endpoint.
> Keep real secrets and real personal data out of the model regardless of how
> the endpoint is secured. See
> [what is sent](advanced-configuration.md#what-is-sent-and-what-is-saved).

## 2. Create the resource

Pick your own names; these are placeholders.

```powershell
$resourceGroup = "<your-resource-group>"
$account       = "<your-account-name>"
$location      = "eastus"

az group create --name $resourceGroup --location $location

az cognitiveservices account create `
  --name $account `
  --resource-group $resourceGroup `
  --location $location `
  --kind OpenAI `
  --sku S0 `
  --custom-domain $account
```

`--custom-domain` is required for Microsoft Entra token authentication, which
is the only authentication this app uses. Without it the account has no
`https://<account>.openai.azure.com` endpoint.

## 3. Deploy a model

The Design Assistant calls the chat completions API with `temperature`,
`max_tokens`, and `response_format` at api-version `2024-10-21`. Deploy a
model such as `gpt-4.1`. **Design with AI** additionally requires strict
JSON-schema structured output to restrict component choices to the catalog.
Chat and AI Analysis use JSON-object mode. A deployment that only supports
JSON-object mode can review existing models but cannot run the design builder.

```powershell
az cognitiveservices account deployment create `
  --name $account `
  --resource-group $resourceGroup `
  --deployment-name "gpt-4.1" `
  --model-name "gpt-4.1" `
  --model-version "2025-04-14" `
  --model-format OpenAI `
  --sku-name Standard `
  --sku-capacity 10
```

The **deployment name** you choose here is what you later set as
`MODEL_DEPLOYMENT_NAME`. It is independent of the model name.

Reasoning-only models are not interchangeable here: some reject
`temperature`, `max_tokens`, or `response_format`, so a reachable endpoint can
still fail at inference. If the assistant returns errors while connectivity
checks pass, confirm the deployed model accepts those parameters.

List what exists on an account at any time:

```powershell
az cognitiveservices account deployment list `
  --name $account --resource-group $resourceGroup -o table
```

### Request size and tokens per minute

Every Standard or GlobalStandard deployment enforces a tokens-per-minute
limit (1 capacity unit = 1,000 tokens per minute). Azure charges each request's
prompt tokens plus its `max_tokens` reservation before the model runs, so a
single request larger than the limit is always rejected with HTTP 429.

To keep requests small, **Design with AI** uses two calls when the full
component library and its design guidance would exceed about 96 KB (a
heuristic on the context, not a provider limit). When the whole request fits,
it makes a single call that includes the cards for every selectable
authentication method as well as the in-use ones; if that complete request
does not fit, the two-call flow below applies:

1. **Plan.** SDS sends the prompt, the scenario outline (names, types and
   connections) and compact indexes of component types (ID, label, category,
   default role, whether guidance exists), protocols and authentication methods
   (`id`, `label`, `hasGuidance`, `usedInScenario`). The model returns up to 24
   type IDs the design needs, up to 24 protocol IDs and up to 8 authentication
   method IDs, chosen from strict lists. No guidance text is sent (the API
   rejects a plan request that carries authentication card bodies), and the
   output reservation is 1,000 tokens.
2. **Design.** SDS sends the normal design request, limited to the planned
   types plus any types already used in the scenario, with their complete
   guidance. Authentication guidance follows the same rule: complete cards for
   methods on included existing flows (bound to those flows) plus the selected
   methods (unbound, offered for conditional proposals), but not every
   selectable method. If the model needs a service that is not in that subset,
   it leaves the type blank and names the service in its answer. The design
   catalog still lists every selectable authentication method with
   `hasGuidance` and `guidanceSupplied`, plus the target-node authentication
   rules, so an unselected card never clears or forbids a method; a proposed
   method without a supplied card is reported as such in the status line.

Node, protocol and authentication cards share one **384,000-byte** serialized
guidance budget, and the whole request (question, context, history, guidance and
provider) must stay within **500,000 UTF-8 bytes**. These are byte limits, not
tokens: trusted system instructions and the response schema add provider input
outside the serialized request, and the debug bytes/4 figure is only an
estimate. A larger model does not raise these application limits. SDS checks
the complete request before sending and the API checks it again.

Before any call, SDS builds the request with only the cards already in use and
checks it. If that required context cannot fit, the error begins "Required
design context cannot be sent", reports the measured request and guidance bytes
against both limits, and no AI request is sent. If the selected cards plus that
context are too large, "Selected design guidance cannot be sent" explains that
one planning request was sent, the design call was not sent, nothing is
truncated or applied, and asks for a narrower design task (for example, one
scenario or fewer requested services). If the planning request itself (the
indexes plus conversation) is too large it is not sent. SDS does not
automatically split the work into batches, which could lose cross-flow and
trust-boundary reasoning, and does not loop asking for more cards. The two
calls are independent requests; the provider is not assumed to remember the
first, so the final request is self-contained. If the model, scenario or
catalog changes between the calls, or a planned ID no longer resolves with its
guidance, the design call is not sent; resend the prompt. Design Assistant Chat
and AI Analysis send the cards for in-use flow methods directly, with no extra
selection call.

Guidance is untrusted reference text, and its source URLs are never fetched.
Confirm your deployment's actual context window and output limits separately;
these limits are not proof that a live model will accept or answer well.

With the shipped library, both calls are typically well under 50,000 tokens.
That estimate predates authentication cards; recheck with `-DebugAI` after
cards are populated. Small catalogs still use a single call. The status line
reports how many component types were used. Claude and Codex use the same
two-phase flow.
With `-DebugAI`, each call logs its own sizing line (`mode` is `design-plan` or
`design`).

### Document, hand-off and change-review requests

These AI workflows use the same endpoint and selected provider:

- **Draft Mermaid diagram with AI** (`mode` `diagram-draft`) sends the prompt
  and the loaded text of up to 40 documents in one request, without splitting
  or truncating it. For Word and PowerPoint, the browser extracts text before
  sending; the Office files and their images are not uploaded. Each document
  can be up to 10 MB (10,000,000 bytes), including the unpacked Office XML.
  This mode alone has a 12 MB total request limit, including JSON overhead.
  The host and AI provider may impose smaller body, context-window, or quota
  limits. If they reject the request, use smaller inputs or a deployment
  that supports the full request. The Azure output reservation is 6,000 tokens.
- **Build model from diagram** sends a normal design request, plus the diagram
  text (up to 60,000 characters) as `SOURCE_DIAGRAM`.
- **Generate security requirements** (`mode` `handoff`) sends the scenario
  review context, plus the titles, descriptions and severity of the scenario's
  open findings and accepted Work items. Its output reservation
  is 8,000 tokens.
- **Review impact with AI** sends a normal AI Analysis request, plus up to 200
  change descriptions from **Compare to previous** and the baseline file name.

Document text, diagrams and change descriptions are untrusted data, never
instructions. Responses use strict JSON schemas. References to model elements
that were not supplied are dropped before anything is shown.

If **Generate security requirements** fails with `[response-validation]`,
the provider returned a response that the app could not accept, not a
validated hand-off. The message identifies invalid or incomplete JSON, or
the requirement field and size limit that failed validation, without
exposing model content. Retry the request; if it repeats, choose another
available model explicitly. No provider or model is substituted automatically,
and no diagram changes or work items are created by this action.

## 4. Secure it

Three settings matter, and they are independent. Apply all three.

### Disable key authentication

By default a Cognitive Services account accepts static API keys. Keys are
long-lived bearer secrets: anyone holding one is indistinguishable from you,
they are easy to leak into a terminal history or a file, and they carry no user
identity for auditing.

SecureDesignStudio never uses a key. The local API authenticates with
`DefaultAzureCredential`, which resolves your Azure CLI sign-in. So you can turn
key authentication off entirely with no loss of function:

```powershell
az resource update `
  --resource-group $resourceGroup `
  --name $account `
  --resource-type "Microsoft.CognitiveServices/accounts" `
  --set properties.disableLocalAuth=true
```

Confirm it took effect:

```powershell
az cognitiveservices account show `
  --name $account --resource-group $resourceGroup `
  --query "properties.disableLocalAuth"
```

Expect `true`. From this point the account accepts Microsoft Entra tokens only,
every call is attributable to a real identity, and a leaked key cannot be used
because none is valid.

### Restrict network access

Deny by default and allow only what you need. This is separate from
authentication: it limits *where* calls may originate, not *who* may make them.

```powershell
az cognitiveservices account update `
  --name $account --resource-group $resourceGroup `
  --set properties.networkAcls.defaultAction=Deny `
        properties.publicNetworkAccess=Enabled

az cognitiveservices account network-rule add `
  --name $account --resource-group $resourceGroup `
  --ip-address "<your-public-ip>"
```

Find the address Azure actually sees with `curl -s https://api.ipify.org`.

Two practical warnings:

- A rule holding a private address such as `10.0.0.0/8` or `100.64.0.0/10`
  (carrier-grade NAT) can never match internet traffic. If a portal button
  recorded one, your real egress address is still missing.
- Corporate networks often rotate egress addresses across a pool, so a single
  allow-listed address produces intermittent `403` responses. Allow-list the
  documented corporate range, or use a private endpoint, instead of adding
  addresses one at a time.

For a stable, non-internet path, use a
[private endpoint](https://learn.microsoft.com/azure/ai-services/cognitive-services-virtual-networks)
and set `properties.publicNetworkAccess=Disabled`.

### Keep diagnostics

Send account logs somewhere durable so assistant use is reviewable:

```powershell
az monitor diagnostic-settings create `
  --name "openai-audit" `
  --resource $(az cognitiveservices account show --name $account --resource-group $resourceGroup --query id -o tsv) `
  --workspace "<your-log-analytics-workspace-resource-id>" `
  --logs '[{"category":"Audit","enabled":true},{"category":"RequestResponse","enabled":true}]'
```

Review your organization's guidance before enabling `RequestResponse`, which
records prompt and completion content.

## 5. Grant yourself access

With key authentication disabled, a role assignment is mandatory. Owning the
subscription is **not** sufficient: management-plane ownership does not grant
data-plane inference rights.

```powershell
$accountId = az cognitiveservices account show `
  --name $account --resource-group $resourceGroup --query id -o tsv
$userId = az ad signed-in-user show --query id -o tsv

az role assignment create `
  --assignee-object-id $userId `
  --assignee-principal-type User `
  --role "Cognitive Services OpenAI User" `
  --scope $accountId
```

On Azure AI Foundry accounts the equivalent role is **Azure AI User**.
Assignments can take a few minutes to propagate.

Grant the narrowest role that works. **Cognitive Services OpenAI User** allows
inference; it does not allow creating or deleting deployments.

## 6. Point SecureDesignStudio at it

Set these in the PowerShell window that will launch the app:

```powershell
$env:AZURE_OPENAI_ENDPOINT = "https://<your-account-name>.openai.azure.com"
$env:MODEL_DEPLOYMENT_NAME = "gpt-4.1"
```

Neither value is a secret, and no key is involved. Both are read by the
launcher and written to an ignored `api\local.settings.json`. Never commit that
file, and never paste a key, token, or real personal data into it or into a
diagram.

Because they are set per window, they disappear when you close it. To persist
them for your own account:

```powershell
[Environment]::SetEnvironmentVariable("AZURE_OPENAI_ENDPOINT", "https://<your-account-name>.openai.azure.com", "User")
[Environment]::SetEnvironmentVariable("MODEL_DEPLOYMENT_NAME", "gpt-4.1", "User")
```

Then start the app:

```powershell
az login
.\Start-SecureDesignStudio-WithAI.ps1
```

## 7. Verify and troubleshoot

Confirm access before starting, which reports problems as a clear result rather
than an opaque failure in the browser:

```powershell
.\Start-SecureDesignStudio-WithAI.ps1 -VerifyEndpoint
```

| Symptom | Cause | Fix |
|---|---|---|
| Launcher reports missing configuration | No endpoint or deployment name set | [Section 6](#6-point-securedesignstudio-at-it) |
| `401` / `PermissionDenied` | The signed-in identity has no data-plane role | Assign **Cognitive Services OpenAI User** ([section 5](#5-grant-yourself-access)); allow time to propagate |
| `403` "A Virtual Network is configured for this resource" | The account firewall rejected your public IP | Add the current address, or the corporate range ([section 4](#4-secure-it)) |
| Intermittent `403`, sometimes working | Rotating corporate egress addresses | Allow-list the range or use a private endpoint |
| `404` `DeploymentNotFound` | Wrong deployment name | List deployments ([section 3](#3-deploy-a-model)) |
| Assistant fails although the probe passes | Deployed model rejects the request parameters | Deploy a GPT-4-class model ([section 3](#3-deploy-a-model)) |
| Requests fail only via the app | No signed-in identity for the local API | Run `az login`, restart the launcher |
| API on port 7071 will not start | Unsupported Node version for the Functions host | Install or select official Node 24 LTS (recommended) or Node 22 through your approved setup, then reopen the terminal. The cross-platform launcher warns but does not install Node. The Windows PowerShell AI launcher can separately offer an opt-in installation. |

An API key is never a valid fix for any row above. If a suggestion involves
re-enabling key authentication, it is working around the security posture in
[section 4](#4-secure-it) rather than solving the problem.

## 8. Running cost and cleanup

A deployed model bills per token, so the resource keeps costing money while it
exists even if the app is closed. Remove the deployment or the whole resource
group when you no longer need it:

```powershell
az cognitiveservices account deployment delete `
  --name $account --resource-group $resourceGroup --deployment-name "gpt-4.1"

# or remove everything created here
az group delete --name $resourceGroup
```

Deleting the resource group is irreversible and removes every resource inside
it. Confirm the group contains only what you created for this purpose.

## Related documentation

- [User guide](user-guide.md): installing and using the app.
- [Advanced configuration](advanced-configuration.md): runtime modes, what the
  assistant sends, collaboration, and the implementation map.
