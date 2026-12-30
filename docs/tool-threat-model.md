# Threat model of SecureDesignStudio itself

*Updated: 2026-12-30 - Live room collaboration is retired: TB2 and S8 closed in source.*

This page models the tool, not the systems you model with it. It is meant for
maintainers and for anyone who deploys or hosts SecureDesignStudio (SDS).
Review IDs such as **S1** are local references defined in the open-items table
below; this repository does not include the originating audit report.
Report vulnerabilities through [SECURITY.md](../SECURITY.md), not through issues.

## System at a glance

SDS is a React single-page app that runs in a Chromium browser. There is no
Electron shell, no native installer and no IPC surface. It runs in one of
three ways:

- **Local:** `npm run dev` or a launcher starts the Vite dev server on
  `http://localhost:5173` (bound to `localhost`, `strictPort`). Models persist
  in browser storage only.
- **Standalone:** one self-contained HTML file (`dist-single/index.html`, or a
  model exported as application HTML) opened from disk.
- **Hosted (optional):** an explicitly configured application host with three Azure Functions:
  `api/design-assistant`, `api/ado-work-items` and the retired
  `api/collab-token`, which always returns 410.

Connected features are off by default and need explicit configuration:
the AI Design Assistant (Azure
OpenAI when hosted; Azure, Claude Code, Codex CLI or GitHub Copilot when local), plus Azure
DevOps work-item submission. Local ADO uses the separate `npm run dev:ado`
mode with an administrator-supplied SPA registration; ordinary local startup
does not enable the ADO relay or AI. Live room collaboration (Yjs over Azure
Web PubSub) is retired and cannot be enabled by configuration.

## Assets

| Asset | Why it matters |
|---|---|
| Threat models (`.tma` and autosave) | Describe a system's architecture, weaknesses and open issues. Disclosure helps an attacker; tampering hides risk |
| User's AI subscription or Azure deployment | Paid capacity; misuse costs money and sends model content to a provider |
| Caller ADO access token and work items | A confirmed submission writes reviewed model content to the user's chosen ADO project |
| The user's machine (files, shell, credentials) | Reachable only if the local AI bridge or a CLI escapes its isolation |
| Integrity of exported artifacts | Reports and TM7/VSDX files are shared with reviewers who trust them |
| Hosted Azure resources and identities | Azure OpenAI and the API host's managed identity |
| Build output and dependencies | What users actually run; the dev server is the end-user runtime |

## Trust boundaries

| ID | Boundary | Untrusted side |
|---|---|---|
| TB1 | Browser app ↔ model files and libraries | Any imported file: `.tma`, `.tm7`, `.tmc`, `.pmexp`, scenario JSON, custom libraries |
| TB2 | *Retired:* browser app ↔ collaboration peers via Azure Web PubSub | None in current builds; older deployments still have this boundary |
| TB3 | Local AI bridge on the Vite dev server ↔ browser pages and the `claude`/`codex` CLIs | Other web origins, other local processes, model text acting as a prompt, CLI output |
| TB4 | Hosted application and its API ↔ the internet | Anonymous and signed-in callers |
| TB5 | SDS ↔ readers of exported artifacts | Wherever a report, standalone HTML, `.tm7` or `.vsdx` ends up |
| TB6 | Source and dependencies ↔ the build | npm packages, GitHub Actions, contributors |

## Entry points

| Entry point | Boundary | Reached by |
|---|---|---|
| File open and import dialogs | TB1 | A user opening a file someone sent |
| Autosave in browser storage | TB1 | Reloading the app |
| `SDS_LIBRARY_PATHS` library manifests | TB1 | Deployment configuration, read at dev-server start or build |
| `POST`/`GET /api/design-assistant` on the dev server (AI mode only) | TB3 | Browser pages and local processes |
| CLI stdout and event stream | TB3 | The provider's model response |
| `GET /api/collab-token` (retired) | TB4 | Anyone on the internet; always answers 410 |
| `POST /api/design-assistant` (hosted) | TB4 | Users authenticated by the hosting layer |
| `POST /api/ado-work-items` (explicit local ADO or hosted mode) | TB3, TB4 | Same-origin callers presenting their own ADO bearer token |
| Exported HTML report, standalone HTML, `.tm7`, `.vsdx`, PNG | TB5 | Recipients opening them |
| `npm ci` and the CI workflow | TB6 | Package registry and Actions marketplace |

## Threats and mitigations

### TB1: model files and libraries

Every imported model goes through `normalizeDoc` in `src/store.tsx`.

| STRIDE | Threat | Mitigation in place | Residual |
|---|---|---|---|
| Tampering, EoP | Script injection through text fields | React renders model text as text; no `innerHTML`, `dangerouslySetInnerHTML`, `eval` or `window.open` in `src/` and `shared/` | None known |
| Tampering, EoP | `javascript:` or `data:` links in work items and references | `src/urlSafety.ts` allows only absolute `http`, `https` and `mailto` URLs; link render sites use it or an equivalent `http(s)` check. Import also drops dangerous schemes after removing control characters | None known (S1 fixed) |
| Info disclosure, DoS | XXE or entity expansion in `.tm7` | `<!DOCTYPE` and `<!ENTITY` are rejected before `DOMParser` runs (`src/tm7Import.ts`) | None known |
| Tampering, DoS | Zip slip or zip bomb | Design with AI reads selected Word/PowerPoint ZIP entries in browser memory, never to filesystem paths; compressed files and extracted XML have bounded sizes. Visio export reads only the bundled template | Images and embedded objects are not imported |
| DoS | A non-string field (`"title": {}`) crashes rendering, and autosave keeps the bad model | `normalizeDoc` accepts only strings for rendered text (names, descriptions, comment and issue text, edge handles and notes) and only finite numbers for positions, waypoints, boundary sizes, edge numbers and timestamps (`src/store.tsx`). A top-level error boundary (`src/components/AppErrorBoundary.tsx`) replaces a blank page with Reload, Download autosave and a confirmed Discard | Fields outside `normalizeDoc`'s text and position checks rely on the error boundary (S4 fixed) |
| DoS | Catastrophic regex in a node type's `endpointRegex` (length-capped at 1000, compiled, then run on pasted text) | Length cap only | **S5, open**; reachability from document data unconfirmed |
| DoS, Tampering | Very large imports; `__proto__` keys | Prototype changes stay on a local object (no global pollution) | **S9, open** (Info; self-DoS only) |
| EoP | Custom library carries code | Libraries are declarative JSON only. Selected by deployment config, at most 16 paths, 1 MiB per manifest, 4 MiB total, resolved with `realpath` | Confidential libraries are baked into builds; see TB5 |

### TB2: collaboration peers (retired)

Current builds have no collaboration peers. The ID is kept so existing
references stay valid.

| STRIDE | Threat | Mitigation in place | Residual |
|---|---|---|---|
| Info disclosure, Tampering | Live rooms exchange model content with other people | Collaboration always resolves to disabled (`src/serviceConfiguration.ts`), whatever the build settings. Room links are left uninterpreted; no room, room cache, token request or WebSocket is created | Older deployments and older standalone HTML copies keep their original behavior until replaced |
| Info disclosure | A room cache from an older build stays in browser storage | Current builds do not open it | The cache stays on the device until the user clears site data |

### TB3: local AI bridge and CLIs

The bridge exists only in AI mode. It is Vite middleware on
`/api/design-assistant` that loads `api/design-assistant/index.ts` and invokes
the selected local provider through `api/design-assistant/localProviders.ts`.

| STRIDE | Threat | Mitigation in place | Residual |
|---|---|---|---|
| Spoofing (CSRF) | A web page makes the bridge spend the user's subscription | Every `POST` must carry `Origin: http://localhost:5173`; any other Origin is refused with 403. No wildcard CORS. The server binds `localhost`, and Vite's host check blocks DNS-rebinding hosts | A local non-browser process can send that Origin header. The bridge does not authenticate local processes |
| EoP | Prompt injection in model text makes a provider run commands or read files | Claude: `--tools ""`, `--strict-mcp-config` with no servers, `--setting-sources ""`, hooks and connectors disabled, `--safe-mode`, `--restricted`. Codex: `shell_tool` and hooks disabled, `--sandbox read-only`, `--ephemeral`, user config and rules ignored; any tool item voids the answer. GitHub Copilot SDK: `empty` mode, no available tools, MCP, skills, custom agents, config discovery, or extensions; permission requests and pre-tool hooks deny; any tool event voids the response | Depends on each official provider runtime honoring its documented controls |
| EoP | An old or policy-managed CLI ignores the isolation flags | The CLI's help output must list the required flags. Host-managed settings or policy abort the run instead of being overridden | None known |
| EoP | A planted `claude`/`codex` in the repository runs | Executables inside the repository are refused; `spawn` uses an absolute path and `shell: false` | A malicious binary elsewhere on PATH is out of scope |
| Info disclosure | The CLI or SDK picks up secrets or repository instructions | CLI children get an allow-listed environment and run in a fresh `mkdtemp` directory outside the repository. The SDK runtime gets an allow-listed environment, a fresh working directory, and a temporary Copilot home; config discovery and custom instructions are disabled. The GitHub token is passed via the SDK's supported option, not exposed to the model, browser, arguments, or logs | Model content goes to the chosen provider by design; GitHub CLI credentials are used when the user selects GitHub Copilot |
| Tampering | A crafted response changes the model | Responses are parsed against a strict schema and rendered as text; a failed validation applies nothing | Plausible but wrong suggestions; users review them |
| DoS | Oversized requests | `scripts/local-ai-vite.mjs` caps ordinary requests at 500,000 bytes and explicitly identified document-draft requests at 12,000,000 bytes; strict mode-specific validation still applies | Larger document drafts consume more local memory and provider capacity |
| Info disclosure | Debug logs keep model content | Off by default. `SDS_AI_DEBUG=1` writes a temp file with mode `0600`; content is logged only with `SDS_AI_DEBUG_CONTENT=1` | The bridge does not delete the log file |
| Tampering, EoP | Vite dev-server advisories | Vite 8.3.5 (#22); CI audits all app dependencies | None known (S2 fixed) |

### TB4: hosted application and API

| STRIDE | Threat | Mitigation in place | Residual |
|---|---|---|---|
| Spoofing, EoP | Anyone uses the hosted assistant | The hosting route allows only the `authenticated` role. The function calls Azure OpenAI with `DefaultAzureCredential`, so no key reaches the browser. Hosted requests may use only the `azure` provider | Function `authLevel` is `anonymous`; protection relies on the hosting route rule |
| Spoofing, Tampering, Info disclosure | A caller submits work to ADO or sends its token to another host | The hosted relay is default-off, requires same-origin HTTPS and a caller bearer token, validates destinations and drafts, and forwards only to the fixed ADO Services host with redirects rejected. Local ADO additionally requires exact loopback Host, Origin and socket checks; no service identity or retry is used | The host permits anonymous routing; ADO authorizes the caller token. Local non-browser processes can forge Origin. Reconcile ambiguous creation results before retrying |
| Spoofing, DoS | Anyone gets a collaboration token | The route returns 410 for every request. It loads no credentials and issues no tokens | Tokens issued by an older deployment last up to 60 minutes, and open connections persist until closed |
| Tampering, Info disclosure | Clickjacking, MIME sniffing, injected script on the hosted app | The hosting configuration sends a CSP (`script-src 'self'`, `frame-ancestors 'none'`, `object-src`/`base-uri 'none'`), `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. The standalone build carries a meta CSP that pins its inline script by SHA-256 | `connect-src` allows any `https:`/`wss:` because endpoints are configured per deployment. The Vite dev server used by `npm run dev` has no CSP (S6 fixed for hosted and standalone) |
| EoP | Vulnerable API dependency | `@azure/identity` 4.14.1 (#24) brings a fixed `@azure/msal-node` (GHSA-xcx6-jx8p-x3h5). CI audits API production dependencies | None known (S3 fixed) |
| Info disclosure | Secrets committed | `api/local.settings.json` and `.env*` are ignored; only a template is tracked | Ignore rules do not scan history or prevent deliberate secret commits; maintainers must review committed material |

### TB5: exported artifacts

| STRIDE | Threat | Mitigation in place | Residual |
|---|---|---|---|
| EoP | Stored XSS in the HTML review report when it is hosted on an intranet page | Model text is escaped with `escapeHtml`; work-item links are allow-listed; the report sets `default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'` | None known (S1 fixed) |
| EoP | Opening a standalone HTML file runs whatever code it contains | The user guide says to open only trusted standalone files | Inherent (S10). Exchange untrusted models as `.tma` |
| Tampering, DoS | A description containing `<!--<script>` makes an exported standalone file open without its model | The embedded JSON escapes every `<` and U+2028/U+2029 as unicode escapes (`src/embeddedDoc.ts`); a regression test covers it | None known (S7 fixed) |
| Tampering | Unescaped numbers in PNG-export SVG | The SVG renders through `<img>`, so it cannot run script | **S9, open** (Info) |
| Info disclosure | Exports carry more than intended | Exports hold the full model, including notes and justification. Builds and standalone files include every selected custom library | Users and deployers decide what to share |

### TB6: supply chain and build

| STRIDE | Threat | Mitigation in place | Residual |
|---|---|---|---|
| Tampering | A malicious or vulnerable npm package | Exact lockfile; CI runs `npm ci --ignore-scripts` and fails on high-severity advisories in all app dependencies (dev dependencies are runtime here) and in API production dependencies. The Copilot SDK and its optional platform runtime are pinned root dev dependencies used only by the local Vite bridge; the standalone inliner is repository code, not a plugin | The launchers run plain `npm ci` on users' machines, so install scripts run there |
| Tampering | A compromised GitHub Action | Every `uses:` is pinned to a commit SHA; the token has `contents: read`; checkout does not persist credentials | SHA pins need deliberate updates |
| Spoofing, Tampering | A user downloads a modified build | The release workflow builds from the version tag, publishes `SHA256SUMS`, a CycloneDX SBOM and a GitHub build-provenance attestation, and stops at a draft a maintainer reviews. [Verifying a release download](release-verification.md) explains the checks | Protects only users who run the checks. The workflow has not produced a release yet |
| Tampering | Line endings break shell scripts | The tracked `.gitattributes` enforces LF for `.sh` wrappers and CRLF for PowerShell scripts | Editors and external archive/copy tools must preserve the expected line endings |

## Assumptions and out of scope

- The user's machine, browser and OS account are not compromised. Anything
  running as the user can already read browser storage.
- AI providers, their CLIs, and the Copilot SDK behave as documented. SDS
  limits local tool access; it cannot verify provider handling of submitted data.
- The content of models is the user's responsibility. SDS findings are review
  aids, not proof that a mitigation exists.
- Native installers, Electron and Tauri are not used. If that changes, this
  model needs a new boundary for the shell and its update channel.

## Open items

| ID | Severity | Status (2026-11-02 working tree; S8 updated 2026-12-30) |
|---|---|---|
| S1 | Medium | Fixed: report link allow-list, import normalization, report CSP, regression test |
| S2 | High (advisory) | Fixed on `main` (#22): Vite 8.3.5; `npm audit` reports no advisories |
| S3 | Low | Fixed on `main` (#24): `@azure/identity` 4.14.1 |
| S4 | Low | Fixed: string and number checks across `normalizeDoc`, top-level error boundary; regression tests. In a standalone file the embedded model loads before autosave, so Discard can't remove a bad embedded model |
| S5 | Low | Open |
| S6 | Low | Fixed for hosted application (headers) and standalone (hashed meta CSP); dev server has none |
| S7 | Low | Fixed: every `<` in the embedded model is escaped; regression test |
| S8 | Low | Closed in source by retiring collaboration (below); existing deployments need operator action |
| S9 | Info | Partly fixed: positions, sizes and timestamps must be finite numbers (with S4). Prototype keys and import size cap open |
| S10 | Info | Accepted and documented |

## Decision: hosted collaboration is retired

Live room collaboration is not part of current builds, and anonymous token
issuance has been removed. That closes S8 in source.

It does not change deployments that are already running. Operators must deploy
the updated app and API, replace older standalone HTML copies, and close
remaining connections or shut down the Web PubSub resource. Until then, those
deployments keep their original collaboration risks. See
[collaboration retirement](advanced-configuration.md#collaboration).
