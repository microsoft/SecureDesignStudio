# TM7 drawing compatibility

[Home](../README.md) → [Advanced reference](advanced-configuration.md#import-and-export) → TM7 compatibility

**Save `.tma` for the full-detail model.** TM7 is a bounded drawing projection,
not another extensible SecureDesignStudio document format. File > Save as >
Microsoft Threat Modeling Tool previews losses before download. File > Import >
Threat Modeling Tool parses and previews losses before replacing the diagram.
Cancel makes no change; replacement uses the existing undoable native import.
Keep the original TM7 when importing unsupported content.

## Supported role and scope mapping

| Effective DFD role | Native generic type | Instance / representation |
|---|---|---|
| Process | `GE.P` | `StencilEllipse` / `Ellipse` |
| Data Store | `GE.DS` | `StencilParallelLines` / `ParallelLines` |
| External Interactor | `GE.EI` | `StencilRectangle` / `Rectangle` |

These are existing native definitions, not custom stencil semantics. The writer
declares each in its embedded KnowledgeBase. Roles come from the shared DFD
resolver: explicit node override, catalog default, or the existing legacy
Process fallback. Titles never classify a node. An unresolved role blocks
export rather than silently asserting a Process mapping.

Each scenario becomes a tab. Its node occurrence gets **Out Of Scope** and
**Reason For Out Of Scope** only when the shared resolver says it is effectively
out of scope. External Interactors always export false/empty; inactive evidence
is reported as a loss. LLM eligibility never removes nodes or flows from export.
With no scenarios, the fallback Diagram includes the graph and resolved roles
but has no scenario exclusion.

On import, recognized generic types become explicit DFD overrides; service
types stay blank because native stencils are not SDS service catalog entries.
Node scope reasons remain per scenario. A true flag without a reason does not
invent one; it is noted and left in scope. A false/absent flag with a reason
does not activate an exclusion: the reason is noted and kept as a
`TMT scope reason on "<tab>" (Out Of Scope not set): …` description line.
External reasons are retained only as inactive evidence. Unknown node roles
remain unresolved with diagnostics.
Conflicting shared roles or connector endpoints block replacement.

Template stencils (for example `Request`, `Response` or `Azure Key Vault`)
are resolved through the `<KnowledgeBase>` template embedded in the file. A
stencil whose template `ParentId` chain reaches the drawn generic element
imports as that element without a loss notice, and its name is kept as
`TMT stencil: …` description text. Only stencil types that the file's
template does not declare, or declares under a different generic element,
are reported. List properties are read from their `SelectedIndex`; TMT's
leading `Select` option and false Booleans count as unset. Set template
properties on nodes and flows are kept as `Name: value` description lines
but are not evaluated; they are summarized once on the template notice.
Template boundary types with a built-in SDS subtype are mapped
(`AzureTrustBoundary` → Azure; `AzureIaaSVMTrustBoundary` and
`MachineTrustBoundary` → Machine). Other template boundary types import as
security boundaries without a subtype and are named in a notice. The
template's threat-generation rules are not imported; one template notice says
so and counts the elements whose property values were kept.

SDS scopes nodes only, and the review includes a flow unless it connects an
External Interactor to an out-of-scope node. Out Of Scope on a TMT flow is
therefore not applied; its flag and reason are kept per tab as a
`TMT Out Of Scope on "<tab>": …` description line and reported once.
Out Of Scope on boundaries is not imported. Notices are grouped per cause,
name elements by title rather than GUID, and list up to three affected
titles; graph changes come first, then scope, then everything else. The
import confirmation shows them under "Notes to review (none of these block
the import)". For example, nine untouched `Request` / `Response` flows
produce no per-flow notices.

## Identity and integrity

Tab GUIDs are derived from scenario IDs, not names. Valid imported tab GUIDs
remain scenario IDs. Legacy tabs without a GUID get a new ID with a notice.
Node/flow/boundary/annotation GUIDs keep the existing deterministic ID mapping.
Same-direction parallel flows remain separate objects. Every connector must
resolve to node occurrences on its own tab to become a flow.

An explicitly unattached endpoint (blank or all-zero GUID) is first checked
against the drawing. TMT leaves a connector end unattached when it is dropped
on a shape without snapping, so an end whose stored coordinates lie on exactly
one node of the same tab (outline included, within 6 px) is attached to that
node. This applies only when every loose end resolves, the result is not a
self-loop, and it agrees with any real endpoint the same flow declares on
another tab. Inferred endpoints are reconciled across tabs before attachment;
if drawing-only candidates disagree, the loose occurrences stay unattached
and are omitted with a grouped explanation. Conflicting genuine endpoint
declarations still block import. Attached flows are listed by title in one
"Connected … verify these flows" notice. Otherwise the connector is a recoverable drawing
connector, not a graph edge. Import retains the valid diagram and lists the
omitted connectors once per tab, by title and unattached end(s). A nonempty
label is preserved verbatim as a separate canvas text annotation positioned at
the midpoint of the stored connector endpoints, an explicit approximation when
no label box is available. No placeholder nodes are created. Nonzero
missing/malformed endpoints still fail, including an invalid opposite end of
an unattached connector. A valid shared flow on another tab never adds the
omitted occurrence to this tab.

## Free-floating text

Standard `StencilRectangle` / `GE.A` annotations import as native,
**nonsemantic canvas text**, not nodes, privacy data or review comments.
The complete `Name` text (spaces, blank lines and Unicode) and the source
Left/Top/Width/Height are retained, with membership on each scenario.
Text-only tabs and models are supported. Different text or geometry for the
same GUID across tabs is preserved as separate annotations with a diagnostic,
not silently reduced to the first occurrence.

Export writes standard `GE.A` rectangles and full escaped plain text for every
included occurrence. As with other drawing elements, TM7 export translates
each tab to a positive origin and rounds coordinates to integers. Source font
and decoration are not retained. Keep `.tma` or portable application HTML for
exact native placement and all model metadata.

`prepareTm7Export(doc, options)` returns `{ xml, diagnostics, references }`.
`references` contains **only emitted occurrences**, with `kind`, `entityId`,
`scenarioId` (null on fallback), `tabGuid`, `objectGuid`, and `serializationId`.
The serialization ID is allocated by the same file-wide allocator used to
render the occurrence. The authored-threat adapter consumes this seam; it does
not match titles, independently hash IDs, or reference omitted objects.
`exportTm7` retains its existing string-returning API; interactive callers must
use the prepared result to present diagnostics before downloading.

Duplicate/colliding IDs, missing memberships/endpoints, conflicting dictionary
keys, unsupported serialization references, invalid XML text and malformed XML
fail explicitly. XML `z:Ref` object reuse is not supported by this bounded
reader. Cross-tab differences in node/flow/boundary labels, authentication or
layout keep the first occurrence and are disclosed; annotations instead retain
all variants. No claim of arbitrary-template fidelity is made.

## Intentional losses

The projection retains node titles, existing inventory labels/IDs, flow titles,
authentication labels and IDs, direction, exported numbers, basic layout,
scenario membership, security boundary labels, and effective role/scope.
Authentication definitions/behavior, service types, catalog/override provenance,
additional metadata, privacy boundaries, data/retention/attachments, comments,
issues, deviations and work items are not fully represented. Security boundary
subtypes become label text. Node and flow descriptions, endpoint patterns,
production identity, audience, constraints, required access rights and waypoint
geometry are omitted. The loss preview counts distinct exported flows with
nonblank required-rights text, once per shared flow even across multiple tabs.
Blank text and flows outside the exported tabs do not trigger that notice.
No native rights property is created; retain `.tma` or portable application HTML
for the exact declaration, or use the HTML review report to read it.
Scenario descriptions are omitted. When scenarios exist, objects outside every
scenario are omitted; the no-scenario Diagram fallback includes the graph.

Flow numbers are exported, but the existing importer sorts and compacts them
to sequential numbers. This limitation is disclosed, not repaired here.
Unsupported input properties, template behavior and native threat sections
are reported before replacement, grouped into one line per cause.

**Explicit authored threat notes are exported as native User-defined records.**
See [Threat notes](threat-notes.md) for the precise field mapping, aggregation,
single-tab projection, workflow/priority limitations and required native
acceptance evidence. Ordinary comments, untyped legacy issues, accepted AI
findings and analyzer issues are not promoted to authored threats.
Missing optional explanation is not an error. TM7 re-import still reports
native threat data as unsupported before replacement; keep the `.tma` original.

## Evidence boundary

Tests in `tests/authentication/tm7-semantics.test.mjs` cover roles,
scope, native-shaped independent inputs, references, parallel flows, conflicts,
escaping, losses and no-mutation behavior. Run them with:

```powershell
node --test tests\authentication\tm7-semantics.test.mjs
```

These tests and a frontend build do not establish native TMT open/save/reopen
compatibility, browser File interaction behavior, or human usability. Those
gates require separate observations on the exact candidate. Installed standard
template declarations corroborate role representations but are not a native
runtime pass.
