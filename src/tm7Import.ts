// Importer for Microsoft Threat Modeling Tool (.tm7) files.
//
// Mirrors `tm7Export.ts` on the reverse path: each `<DrawingSurfaceModel>`
// becomes a SecureDesignStudio Scenario, each stencil becomes a PsNode, each
// BorderBoundary becomes a security PsBoundary, and each Connector
// becomes a PsEdge. Nodes / edges / boundaries are deduped by their TM7
// Guid so an element that appears on multiple tabs only materializes
// once; per-scenario membership is recorded via Scenario.nodeIds /
// edgeIds / boundaryIds.
//
// What's mapped:
//   - StencilEllipse (GE.P)            -> PsNode
//   - StencilRectangle (GE.EI)         -> PsNode  (type left blank — TM7's
//                                         stencil classes don't line up
//                                         with SecureDesignStudio's policy-bearing
//                                         NodeTypes)
//   - StencilParallelLines (GE.DS)     -> PsNode
//   - BorderBoundary (GE.TB.B)         -> PsBoundary  (security; Azure and
//                                         machine/VM template boundaries
//                                         get the matching SDS subtype)
//   - Connector (GE.DF)                -> PsEdge
//   - StencilRectangle (GE.A)          -> nonsemantic canvas text annotation
//
// What's intentionally dropped (with counters/diagnostics before replacement):
//   - LineBoundary (GE.TB.L) — PsBoundary is rectangle-only, no surface
//     for representing a free-floating line. Future improvement.
// A loose connector end drawn on exactly one node of its tab is attached to
// that node and disclosed. Other unattached connectors are omitted with
// warnings and labels retained as annotations. Nonzero broken references and
// conflicting identities fail.
//
// Round-trip decorations from `tm7Export.ts` are reversed when present:
//   - Node "Name" of the form "Title\nST: <guid>" splits into
//     PsNode.title + PsNode.serviceTreeId.
//   - Edge "Name" of the form "N. Title\nAuth: A, B" splits into
//     edgeNumber, PsEdge.title, and PsEdge.authenticationTypes. Names
//     that don't match the export shape are kept verbatim as the edge
//     title (and seq is assigned by source order on the surface).
//
// Caller contract: pass the raw XML string. Returns a PsDocument plus
// metadata for an import-summary alert. Throws Tm7ImportError on
// structural failure (bad XML, missing root element).

import {
  AUTH_TYPE_DEFS,
  legacyAuthenticationIdentity,
  isAuthenticationType,
  type AuthenticationType,
  type DfdValue,
  type DfdRole,
  DEFAULT_NODE_TYPES,
  type PsBoundary,
  type PsDocument,
  type PsEdge,
  type PsNode,
  type PsTextAnnotation,
  type Scenario,
  uid,
} from "./types";
import { chooseHandles } from "./tmcImport";
import { normalizeDfdValue } from "./dfdSemantics";
import { containsRect, type Rect } from "./boundaryGeometry";

export class Tm7ImportError extends Error {}

export interface Tm7ImportSummary {
  scenarioCount: number;
  nodeCount: number;
  edgeCount: number;
  boundaryCount: number;
  annotationCount: number;
  // Surfaces seen in the file (= scenarios that will exist).
  surfaceCount: number;
  // Only explicitly unattached (blank/zero) endpoints are omitted.
  skippedDanglingEdgeCount: number;
  // Retained for consumers; supported GE.A text is no longer dropped.
  skippedAnnotationCount: number;
  // Line boundaries (GE.TB.L) dropped on import.
  skippedLineBoundaryCount: number;
}

export interface Tm7ImportResult {
  doc: PsDocument;
  activeScenarioId: string | null;
  summary: Tm7ImportSummary;
  diagnostics: string[];
}

// Lowercased TM7 GenericTypeId constants. Centralized so a future
// rename in the export doesn't drift silently.
const GTI_PROCESS = "GE.P";
const GTI_EXTERNAL = "GE.EI";
const GTI_DATASTORE = "GE.DS";
const GTI_ANNOTATION = "GE.A";
const GTI_DATAFLOW = "GE.DF";
const GTI_BORDER_BOUNDARY = "GE.TB.B";
const GTI_LINE_BOUNDARY = "GE.TB.L";

const NODE_GTIS = new Set([GTI_PROCESS, GTI_EXTERNAL, GTI_DATASTORE]);

const ZERO_GUID = "00000000-0000-0000-0000-000000000000";
const NATIVE_PROPERTY_NAMES: Record<string, string> = {
  "71f3d9aa-b8ef-4e54-8126-607a1d903103": "Out Of Scope",
  "752473b6-52d4-4776-9a24-202153f7d579": "Reason For Out Of Scope",
  "15ccd509-98eb-49ad-b9c2-b4a2926d1780": "Dataflow Order",
};

// Maps the lowercased AuthenticationType label (as emitted by
// tm7Export.ts via `authTypeLabel`) back to its enum id. Built lazily so
// the bundle doesn't pay for it on cold start.
let _authLabelToId: Map<string, AuthenticationType> | null = null;
function authLabelToId(): Map<string, AuthenticationType> {
  if (_authLabelToId) return _authLabelToId;
  const m = new Map<string, AuthenticationType>();
  for (const def of AUTH_TYPE_DEFS) {
    for (const alias of def.aliases) m.set(alias.toLowerCase(), def.id);
    m.set(def.label.trim().toLowerCase(), def.id as AuthenticationType);
    // Also accept the id verbatim — handles round-trips of an edge
    // whose label was hand-edited to use the enum value directly.
    m.set(def.id.toLowerCase(), def.id as AuthenticationType);
  }
  _authLabelToId = m;
  return m;
}

// ---- DOM helpers --------------------------------------------------------

// Return direct-child Elements with the given local name. Works the same
// in browser DOM and @xmldom/xmldom; we never rely on namespace URI
// lookup so any prefix mapping in the file is fine.
function childElements(parent: Element, localName: string): Element[] {
  const out: Element[] = [];
  for (let n = parent.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && (n as Element).localName === localName) {
      out.push(n as Element);
    }
  }
  return out;
}

function firstChild(parent: Element, localName: string): Element | null {
  for (let n = parent.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && (n as Element).localName === localName) {
      return n as Element;
    }
  }
  return null;
}

function textOf(el: Element | null): string {
  if (!el) return "";
  return (el.textContent ?? "").trim();
}

function readXsiType(element: Element): string {
  return (element.getAttributeNS("http://www.w3.org/2001/XMLSchema-instance", "type")
    || element.getAttribute("i:type") || element.getAttribute("type") || "").split(":").pop()!;
}

function validGuid(value: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) || value.toLowerCase() === ZERO_GUID) {
    throw new Tm7ImportError(`Invalid TM7 GUID "${value}".`);
  }
  return value.toLowerCase();
}

function validateEntry(entry: Element, seen: Set<string>): Element {
  const value = firstChild(entry, "Value");
  if (!value) throw new Tm7ImportError("A drawing entry has no Value.");
  const id = validGuid(textOf(firstChild(value, "Guid")));
  const key = textOf(firstChild(entry, "Key"));
  if (key && validGuid(key) !== id) throw new Tm7ImportError(`Drawing key and object GUID disagree for ${id}.`);
  if (seen.has(id)) throw new Tm7ImportError(`Duplicate object GUID ${id} on one tab.`);
  seen.add(id);
  return value;
}

function validateSerialization(root: Element): void {
  const seen = new Set<string>();
  for (const el of [root, ...Array.from(root.getElementsByTagName("*"))]) {
    const ns = "http://schemas.microsoft.com/2003/10/Serialization/";
    const id = el.getAttributeNS(ns, "Id");
    const ref = el.getAttributeNS(ns, "Ref");
    if (ref) throw new Tm7ImportError(`Serialization reference ${ref} is unsupported; save an expanded native TM7 before importing.`);
    if (id && seen.has(id)) throw new Tm7ImportError(`Duplicate XML serialization ID ${id}.`);
    if (id) seen.add(id);
  }
}

function hasElementChildren(element: Element): boolean {
  for (let child = element.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) return true;
  }
  return false;
}

function readNodeScope(value: Element, node: ParsedNode, notices: ImportNotices): DfdValue | undefined {
  const props = firstChild(value, "Properties");
  const flag = textOf(findPropertyValue(props, "Out Of Scope"));
  const reason = textOf(findPropertyValue(props, "Reason For Out Of Scope"));
  const enabled = flag === "true" || flag === "1";
  const note = (key: string, render: (who: string) => string) => notices.add(`scope:${key}`, "node", node.id, node.title, render);
  const normalizedReason = normalizeDfdValue(reason);
  if (typeof normalizedReason !== "string") {
    note("oversized", who => `The scope reason on ${who} exceeds the native model's supported text bound; only inactive, truncated recovery evidence is retained. Keep the original TM7.`);
    return normalizedReason;
  }
  if (flag && !["true", "false", "1", "0"].includes(flag)) {
    note(`flag:${flag}`, who => `Unrecognized scope flag "${flag}" on ${who}; scope is not activated and its reason is omitted.`);
    return undefined;
  }
  if (node.role === "ExternalInteractor") {
    if (enabled || reason) note("external", who => `External Interactors cannot be out of scope: ${who}; any reason is retained only as inactive evidence.`);
    return reason || undefined;
  }
  if (enabled && !reason) {
    note("no-reason", who => `Out Of Scope without a reason on ${who}: not applied, because SDS scope needs a reason. Add one in Properties to exclude.`);
    return undefined;
  }
  if (!enabled && reason) {
    node.inactiveScopeReason = reason;
    note("stale-reason", who => `Scope reason without Out Of Scope set on ${who}: kept in the description; scope is not applied.`);
    return undefined;
  }
  return enabled ? reason : undefined;
}

// ---- Template stencils and properties -----------------------------------
//
// TMT embeds the template that defined each stencil in <KnowledgeBase>.
// Standard stencils (for example "Request", "Response" or "Azure Key Vault")
// derive from a generic GE.* element through ParentId, so they import as
// that generic role without loss notices. Only types the file's template
// does not declare, or declares under a different generic element, are
// reported.

interface TemplateCatalog {
  name: string;
  elements: Map<string, { name: string; parentId: string }>;
}

function readTemplateCatalog(root: Element): TemplateCatalog | null {
  const knowledgeBase = firstChild(root, "KnowledgeBase");
  if (!knowledgeBase) return null;
  const elements = new Map<string, { name: string; parentId: string }>();
  for (let section = knowledgeBase.firstChild; section; section = section.nextSibling) {
    if (section.nodeType !== 1) continue;
    for (const type of childElements(section as Element, "ElementType")) {
      const id = textOf(firstChild(type, "Id"));
      if (id && !elements.has(id)) {
        elements.set(id, { name: textOf(firstChild(type, "Name")), parentId: textOf(firstChild(type, "ParentId")) });
      }
    }
  }
  const manifest = firstChild(knowledgeBase, "Manifest");
  return { name: manifest ? textOf(firstChild(manifest, "Name")) : "", elements };
}

type StencilStatus = "generic" | "standard" | "unknown" | "mismatch";

interface StencilInfo {
  typeId: string;
  status: StencilStatus;
  label: string;
  declaredGeneric: string;
}

function resolveStencil(value: Element, catalog: TemplateCatalog | null): StencilInfo {
  const typeId = textOf(firstChild(value, "TypeId"));
  const genericTypeId = textOf(firstChild(value, "GenericTypeId"));
  const label = readStencilHeader(firstChild(value, "Properties"));
  if (!typeId || typeId === genericTypeId) return { typeId, status: "generic", label, declaredGeneric: genericTypeId };
  const definition = catalog?.elements.get(typeId);
  if (!definition) return { typeId, status: "unknown", label: label || typeId, declaredGeneric: "" };
  let root = typeId;
  const visited = new Set<string>();
  while (root && !root.startsWith("GE.") && !visited.has(root)) {
    visited.add(root);
    root = catalog!.elements.get(root)?.parentId ?? "";
  }
  return {
    typeId,
    status: root === genericTypeId ? "standard" : "mismatch",
    label: definition.name || label || typeId,
    declaredGeneric: root,
  };
}

const NATIVE_PROPERTY_DISPLAY_NAMES = new Set(["Name", "Out Of Scope", "Reason For Out Of Scope", "Dataflow Order"]);

// Microsoft template boundary stencils with a built-in SDS security subtype
// (see src/data/securityBoundaryTypes.json).
const TEMPLATE_BOUNDARY_SUBTYPES: Record<string, string> = {
  "SE.TB.TMCore.AzureTrustBoundary": "Azure",
  "SE.TB.TMCore.AzureIaaSVMTrustBoundary": "Machine",
  "SE.TB.TMCore.MachineTrustBoundary": "Machine",
};

function templateBoundarySubtype(stencil: StencilInfo): string | undefined {
  return stencil.status === "standard" ? TEMPLATE_BOUNDARY_SUBTYPES[stencil.typeId] : undefined;
}

// List properties store every option in <Value> and the choice in
// <SelectedIndex>; TMT's leading "Select" option means nothing was chosen.
// A false Boolean is TMT's unset default.
function propertyValue(attribute: Element): string {
  const value = firstChild(attribute, "Value");
  if (!value) return "";
  const options = childElements(value, "string");
  if (readXsiType(attribute) === "ListDisplayAttribute" || options.length) {
    const index = Number(textOf(firstChild(attribute, "SelectedIndex")));
    const selected = Number.isInteger(index) && index >= 0 ? textOf(options[index] ?? null) : "";
    return /^select$/i.test(selected) ? "" : selected;
  }
  const text = textOf(value);
  if (readXsiType(attribute) === "BooleanDisplayAttribute" && (text === "false" || text === "0")) return "";
  return text;
}

function readSetProperties(value: Element): { name: string; value: string }[] {
  const props = firstChild(value, "Properties");
  if (!props) return [];
  const out: { name: string; value: string }[] = [];
  for (const attr of childElements(props, "anyType")) {
    if (readXsiType(attr) === "HeaderDisplayAttribute") continue;
    const name = propertyName(attr);
    if (NATIVE_PROPERTY_DISPLAY_NAMES.has(name)) continue;
    const setValue = propertyValue(attr);
    if (setValue) out.push({ name: name || "(unnamed)", value: setValue });
  }
  return out;
}

type ElementKind = "node" | "flow" | "boundary" | "annotation" | "line boundary" | "element";

const PLURAL: Record<ElementKind, string> = {
  node: "nodes", flow: "flows", boundary: "boundaries", annotation: "annotations",
  "line boundary": "line boundaries", element: "elements",
};

// Groups repeated per-element notices (one per stencil type or property)
// so a large model yields one readable line per cause, not one per GUID.
class ImportNotices {
  private groups = new Map<string, { kind: ElementKind; render: (who: string) => string; ids: Set<string>; titles: string[] }>();
  private kept = new Map<ElementKind, Set<string>>();
  private keptNames: string[] = [];

  add(key: string, kind: ElementKind, id: string, title: string, render: (who: string) => string): void {
    let group = this.groups.get(key);
    if (!group) this.groups.set(key, group = { kind, render, ids: new Set(), titles: [] });
    if (group.ids.has(id)) return;
    group.ids.add(id);
    const short = shortTitle(title);
    if (short && !group.titles.includes(short)) group.titles.push(short);
  }

  // Property values retained as description text are summarized in one line.
  keep(kind: ElementKind, id: string, name: string): void {
    let ids = this.kept.get(kind);
    if (!ids) this.kept.set(kind, ids = new Set());
    ids.add(id);
    if (!this.keptNames.includes(name)) this.keptNames.push(name);
  }

  keptCounts(): string {
    return [...this.kept].map(([kind, ids]) => `${ids.size} ${ids.size === 1 ? kind : PLURAL[kind]}`).join(" and ");
  }

  keptSummary(): string {
    if (!this.kept.size) return "";
    return `values on ${this.keptCounts()} (${listOf(this.keptNames, 3, name => name)}) are kept as description text`;
  }

  messages(): string[] {
    const rank = (key: string) => key === "snapped" || key === "inferred-conflict" ? 0 : key.startsWith("scope:") ? 1 : 2;
    return [...this.groups].sort(([a], [b]) => rank(a) - rank(b)).map(([, group]) => {
      const count = group.ids.size;
      const names = group.titles.length ? ` (${listOf(group.titles, 3, title => `"${title}"`)})` : "";
      return group.render(`${count} ${count === 1 ? group.kind : PLURAL[group.kind]}${names}`);
    });
  }
}

function shortTitle(title: string): string {
  const label = title.replace(/\s+/g, " ").trim();
  return label.length > 40 ? `${label.slice(0, 39)}…` : label;
}

function listOf(items: string[], limit: number, format: (item: string) => string): string {
  const shown = items.slice(0, limit).map(format).join(", ");
  return items.length > limit ? `${shown} and ${items.length - limit} more` : shown;
}

interface ElementExtras {
  stencil: StencilInfo;
  properties: { name: string; value: string }[];
}

function readExtras(value: Element, catalog: TemplateCatalog | null): ElementExtras {
  return { stencil: resolveStencil(value, catalog), properties: readSetProperties(value) };
}

function describeExtras(extras: ElementExtras): string[] {
  return extras.properties.map(property => `${property.name}: ${property.value}`);
}

function reportExtras(notices: ImportNotices, kind: ElementKind, id: string, title: string, extras: ElementExtras, keptInDescription: boolean): void {
  const { stencil } = extras;
  if (stencil.status === "unknown") {
    notices.add(`unknown:${kind}:${stencil.typeId}`, kind, id, title, who =>
      `Stencil type "${stencil.typeId}" on ${who} is not defined in the file's template; imported as the generic shape without its custom behavior.`);
  } else if (stencil.status === "mismatch") {
    notices.add(`mismatch:${kind}:${stencil.typeId}`, kind, id, title, who =>
      `Stencil type "${stencil.typeId}" on ${who} is declared under ${stencil.declaredGeneric || "no generic element"} in the file's template but drawn as a different generic element; the drawn element is used.`);
  } else if (stencil.status === "standard" && kind === "boundary" && !templateBoundarySubtype(stencil)) {
    notices.add(`boundary-stencil:${stencil.typeId}`, kind, id, title, who =>
      `Template boundary type "${stencil.label}" on ${who} has no SDS equivalent; imported as a security boundary without a subtype.`);
  }
  for (const property of extras.properties) {
    if (keptInDescription) {
      notices.keep(kind, id, property.name);
      continue;
    }
    notices.add(`property:${kind}:${property.name}`, kind, id, title, who =>
      `Template property "${property.name}" on ${who} is not imported.`);
  }
}

function propertyName(attribute: Element): string {
  const id = textOf(firstChild(attribute, "Name")).toLowerCase();
  return Object.hasOwn(NATIVE_PROPERTY_NAMES, id) ? NATIVE_PROPERTY_NAMES[id]
    : textOf(firstChild(attribute, "DisplayName"));
}

// Find a child by local name regardless of nesting depth (BFS). Returns
// the first match. Used for digging into Properties / Value subtrees
// where exact namespace prefixes differ across emitters.
function descendant(root: Element, localName: string): Element | null {
  const queue: Element[] = [root];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (let n = cur.firstChild; n; n = n.nextSibling) {
      if (n.nodeType !== 1) continue;
      const el = n as Element;
      if (el.localName === localName) return el;
      queue.push(el);
    }
  }
  return null;
}

// Find the StringDisplayAttribute / BooleanDisplayAttribute / etc. in a
// <Properties> block whose `<b:DisplayName>` equals `displayName`. The
// `<b:Value>` element is returned (caller reads text). Returns null when
// the property is absent or has no value child.
function findPropertyValue(
  properties: Element | null,
  displayName: string,
): Element | null {
  if (!properties) return null;
  let result: Element | null = null;
  let found = false;
  for (const child of childElements(properties, "anyType")) {
    const dn = propertyName(child);
    if (dn !== displayName) continue;
    if (found) throw new Tm7ImportError(`Duplicate native property "${displayName}".`);
    found = true;
    result = firstChild(child, "Value");
  }
  return result;
}

// Read the stencil's "headline" — first HeaderDisplayAttribute in the
// Properties block (e.g. "Web API", "Azure Cosmos DB"). Used as the
// stencil's TMT class identity; preserved in the imported node's
// description for context.
function readStencilHeader(properties: Element | null): string {
  if (!properties) return "";
  for (const child of childElements(properties, "anyType")) {
    const xsiType = readXsiType(child);
    if (!xsiType) continue;
    if (!/HeaderDisplayAttribute$/.test(xsiType)) continue;
    return textOf(firstChild(child, "DisplayName"));
  }
  return "";
}

// ---- Parsers per element -----------------------------------------------

interface ParsedNode {
  id: string;
  sourceBounds: Rect;
  title: string;
  serviceTreeId: string;
  description: string;
  position: { x: number; y: number };
  role: DfdValue;
  scopeReason?: DfdValue;
  // Kept in the description, never in scenario scope.
  inactiveScopeReason?: string;
}

interface ParsedBoundary {
  id: string;
  title: string;
  position: { x: number; y: number };
  size: { width: number; height: number };
  securitySubtype?: string;
}

type Point = { x: number; y: number };

interface ParsedEdge {
  id: string;
  source: string;
  target: string;
  title: string;
  authenticationTypes: AuthenticationType[];
  dataflowOrder: number | null;
  // True when SourceGuid / TargetGuid were zero-sentinel rather than a
  // real node id — used by caller to decide whether to skip.
  endpointMissing: boolean;
  rawName: string;
  description: string;
  labelPosition: Point;
  sourcePoint: Point | null;
  targetPoint: Point | null;
  tmtScope?: TmtScope;
}

type TmtScope = { enabled: boolean; reason: string };

// Split a TM7 "Name" cell. Lines come in with `\r\n` (TMT writes
// Windows-style line breaks); normalize to `\n` before splitting.
function splitLines(s: string): string[] {
  return s.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
}

function parseNodeLabel(raw: string): {
  title: string;
  serviceTreeId: string;
} {
  const lines = splitLines(raw);
  let serviceTreeId = "";
  const titleLines: string[] = [];
  for (const line of lines) {
    const m = line.match(/^\s*(?:ST|Inventory ID|ServiceTreeId|ServiceTree ID):\s*(.+?)\s*$/i);
    if (m) {
      // Only treat as a service tree id when it parses like one. The
      // export emits it verbatim from PsNode.serviceTreeId so this is
      // typically a GUID, but we don't require that — any non-blank id
      // is preserved.
      serviceTreeId = m[1].trim();
      continue;
    }
    titleLines.push(line);
  }
  return { title: titleLines.join("\n").trim(), serviceTreeId };
}

function parseEdgeLabel(raw: string): {
  title: string;
  seq: number | null;
  authenticationTypes: AuthenticationType[];
} {
  const lines = splitLines(raw);
  const authIds: AuthenticationType[] = [];
  const bodyLines: string[] = [];
  const labelToId = authLabelToId();
  let explicitIds: AuthenticationType[] | undefined;
  for (const line of lines) {
    const idsLine = line.match(/^\s*Auth IDs:\s*(.+)\s*$/);
    if (idsLine) {
      let ids: unknown;
      try { ids = JSON.parse(idsLine[1]); }
      catch { throw new Tm7ImportError("Invalid Auth IDs JSON in flow label; authentication data was not removed."); }
      if (!Array.isArray(ids) || !ids.every(isAuthenticationType)) {
        throw new Tm7ImportError("Invalid authentication ID in flow label.");
      }
      explicitIds = [...new Set(ids)];
      continue;
    }
    const m = line.match(/^\s*Auth:\s*(.+)\s*$/);
    if (m) {
      // Comma-separated list of auth labels.
      for (const piece of m[1].split(",")) {
        const key = piece.trim().toLowerCase();
        const id = labelToId.get(key) ?? legacyAuthenticationIdentity(piece.trim());
        if (id && !authIds.includes(id)) authIds.push(id);
      }
      continue;
    }
    bodyLines.push(line);
  }
  let body = bodyLines.join("\n").trim();
  let seq: number | null = null;
  // Leading "N. " is a sequence number from the export; pull it off the
  // body so PsEdge.title doesn't carry display noise.
  const seqMatch = body.match(/^\s*(\d+)\.\s+/);
  if (seqMatch) {
    seq = parseInt(seqMatch[1], 10);
    body = body.slice(seqMatch[0].length);
  }
  return { title: body.trim(), seq, authenticationTypes: explicitIds ?? authIds };
}

function parseInt0(s: string): number {
  const n = parseInt(s, 10);
  return Number.isFinite(n) ? n : 0;
}

// Parse a KeyValueOfguidanyType representing a Borders entry (node or
// border boundary). Returns either a node, a boundary, or null when
// the kind is unsupported (LineBoundary appears under Lines, not here,
// but we tolerate it for safety; free-text annotations are surfaced
// via the discriminator).
function parseBorderEntry(entry: Element): {
  kind: "node" | "boundary" | "annotation" | "other";
  node?: ParsedNode;
  boundary?: ParsedBoundary;
  annotation?: PsTextAnnotation;
} {
  const value = firstChild(entry, "Value");
  if (!value) return { kind: "other" };
  const xsiType = readXsiType(value);
  const genericTypeId = textOf(firstChild(value, "GenericTypeId"));
  const guid = textOf(firstChild(value, "Guid"));
  if (!guid || guid === ZERO_GUID) return { kind: "other" };

  const properties = firstChild(value, "Properties");
  const nameValue = findPropertyValue(properties, "Name");
  const rawName = textOf(nameValue);
  const left = parseInt0(textOf(firstChild(value, "Left")));
  const top = parseInt0(textOf(firstChild(value, "Top")));
  const width = parseInt0(textOf(firstChild(value, "Width")));
  const height = parseInt0(textOf(firstChild(value, "Height")));

  if (genericTypeId === GTI_ANNOTATION) {
    if (xsiType && xsiType !== "StencilRectangle") {
      throw new Tm7ImportError(`Annotation ${guid} has conflicting native shape ${xsiType}.`);
    }
    const typeId = textOf(firstChild(value, "TypeId"));
    if (typeId !== GTI_ANNOTATION && (NODE_GTIS.has(typeId) ||
        [GTI_DATAFLOW, GTI_BORDER_BOUNDARY, GTI_LINE_BOUNDARY].includes(typeId))) {
      throw new Tm7ImportError(`Annotation ${guid} has conflicting native type ${typeId}.`);
    }
    const dimension = (name: string, positive = false) => {
      const raw = textOf(firstChild(value, name));
      const number = Number(raw);
      if (!raw || !Number.isFinite(number) || (positive && number <= 0)) {
        throw new Tm7ImportError(`Annotation ${guid} has invalid ${name}.`);
      }
      return number;
    };
    return { kind: "annotation", annotation: {
      id: guid.toLowerCase(), text: nameValue?.textContent ?? "",
      position: { x: dimension("Left"), y: dimension("Top") },
      size: { width: dimension("Width", true), height: dimension("Height", true) },
    } };
  }

  if (NODE_GTIS.has(genericTypeId) || xsiType === "StencilEllipse" ||
      xsiType === "StencilRectangle" || xsiType === "StencilParallelLines") {
    // Free-text annotations are StencilRectangle/GE.A — already handled
    // above. Anything else maps to a node.
    const { title, serviceTreeId } = parseNodeLabel(rawName);
    const header = readStencilHeader(properties);
    const roles: Record<string, { role: DfdRole; shape: string }> = {
      [GTI_PROCESS]: { role: "Process", shape: "StencilEllipse" },
      [GTI_EXTERNAL]: { role: "ExternalInteractor", shape: "StencilRectangle" },
      [GTI_DATASTORE]: { role: "DataStore", shape: "StencilParallelLines" },
    };
    const native = NODE_GTIS.has(genericTypeId) ? roles[genericTypeId] : undefined;
    if (native && xsiType && native.shape !== xsiType) {
      throw new Tm7ImportError(`Node ${guid} has conflicting native role ${genericTypeId} and shape ${xsiType}.`);
    }
    const typeId = textOf(firstChild(value, "TypeId"));
    if (native && NODE_GTIS.has(typeId) && typeId !== genericTypeId) {
      throw new Tm7ImportError(`Node ${guid} has conflicting native role IDs ${genericTypeId} and ${typeId}.`);
    }
    // Position: TM7 stores top-left of the stencil bounding box. The
    // export side back-computes from `position.x - NODE_W/2`. Restore
    // the centerpoint so re-export round-trips cleanly.
    const w = width > 0 ? width : 100;
    const h = height > 0 ? height : 100;
    return {
      kind: "node",
      node: {
        id: guid.toLowerCase(),
        title: title || "(unnamed)",
        serviceTreeId,
        description: header ? `TMT stencil: ${header}` : "",
        position: { x: left + w / 2, y: top + h / 2 },
        sourceBounds: { position: { x: left, y: top }, size: { width: w, height: h } },
        role: native?.role ?? { invalid: `Unsupported TM7 role ${genericTypeId || xsiType}` },
      },
    };
  }

  if (genericTypeId === GTI_BORDER_BOUNDARY || xsiType === "BorderBoundary") {
    return {
      kind: "boundary",
      boundary: {
        id: guid.toLowerCase(),
        title: rawName || "(unnamed boundary)",
        position: { x: left, y: top },
        size: { width: Math.max(40, width), height: Math.max(40, height) },
      },
    };
  }

  return { kind: "other" };
}

interface ParseLineResult {
  kind: "edge" | "lineBoundary" | "other";
  edge?: ParsedEdge;
}

function parseLineEntry(entry: Element): ParseLineResult {
  const value = firstChild(entry, "Value");
  if (!value) return { kind: "other" };
  const xsiType = readXsiType(value);
  const genericTypeId = textOf(firstChild(value, "GenericTypeId"));
  const guid = textOf(firstChild(value, "Guid"));

  if (genericTypeId === GTI_LINE_BOUNDARY || xsiType === "LineBoundary") {
    return { kind: "lineBoundary" };
  }
  if (genericTypeId !== GTI_DATAFLOW && xsiType !== "Connector") {
    return { kind: "other" };
  }
  if (!guid || guid === ZERO_GUID) return { kind: "other" };

  const properties = firstChild(value, "Properties");
  const rawName = textOf(findPropertyValue(properties, "Name"));
  const labelText = findPropertyValue(properties, "Name")?.textContent ?? "";
  const rawOrder = textOf(findPropertyValue(properties, "Dataflow Order"));
  const sourceGuidRaw = textOf(firstChild(value, "SourceGuid"));
  const targetGuidRaw = textOf(firstChild(value, "TargetGuid"));
  const sourceGuid = sourceGuidRaw.toLowerCase();
  const targetGuid = targetGuidRaw.toLowerCase();
  const endpointMissing =
    !sourceGuid ||
    !targetGuid ||
    sourceGuid === ZERO_GUID ||
    targetGuid === ZERO_GUID;

  const { title, seq, authenticationTypes } = parseEdgeLabel(rawName);
  // Dataflow Order, when present, beats the seq we sniffed from the
  // label — TMT keeps it as the canonical sort key. Fall back to the
  // label sniff so files that omit Dataflow Order (e.g. older exports)
  // still get sensible numbering.
  const orderFromProp = parseInt(rawOrder, 10);
  const dataflowOrder = Number.isFinite(orderFromProp) && orderFromProp > 0
    ? orderFromProp
    : seq;

  return {
    kind: "edge",
    edge: {
      id: guid.toLowerCase(),
      source: sourceGuid,
      target: targetGuid,
      title: title || "(untitled)",
      authenticationTypes,
      dataflowOrder,
      endpointMissing,
      rawName: labelText,
      description: "",
      labelPosition: {
        x: (parseInt0(textOf(firstChild(value, "SourceX"))) + parseInt0(textOf(firstChild(value, "TargetX")))) / 2,
        y: (parseInt0(textOf(firstChild(value, "SourceY"))) + parseInt0(textOf(firstChild(value, "TargetY")))) / 2,
      },
      sourcePoint: readPoint(value, "Source"),
      targetPoint: readPoint(value, "Target"),
    },
  };
}

function readPoint(value: Element, end: "Source" | "Target"): Point | null {
  const xText = textOf(firstChild(value, `${end}X`)), yText = textOf(firstChild(value, `${end}Y`));
  const point = { x: Number(xText), y: Number(yText) };
  return xText && yText && Number.isFinite(point.x) && Number.isFinite(point.y) ? point : null;
}

// TMT keeps a connector end unattached when it was dropped on a shape
// without snapping to it. An end lying on exactly one node of the tab
// (outline included, within a small tolerance) is attached to that node.
const SNAP_TOLERANCE = 6;

function nodeAtPoint(nodes: ParsedNode[], point: Point | null): string | null {
  if (!point) return null;
  const hits = new Set(nodes.filter(({ sourceBounds: { position, size } }) =>
    point.x >= position.x - SNAP_TOLERANCE && point.x <= position.x + size.width + SNAP_TOLERANCE &&
    point.y >= position.y - SNAP_TOLERANCE && point.y <= position.y + size.height + SNAP_TOLERANCE,
  ).map(node => node.id));
  return hits.size === 1 ? [...hits][0] : null;
}

// ---- Surface walk -------------------------------------------------------

interface ParsedSurface {
  id: string;
  name: string;
  nodes: ParsedNode[];
  boundaries: ParsedBoundary[];
  // Edges as they appear on this surface, in source order. dataflowOrder
  // is honored when present; otherwise we use the source order for
  // numbering.
  edges: ParsedEdge[];
  annotations: PsTextAnnotation[];
  lineBoundaries: number;
}

function parseSurface(surface: Element, diagnostics: string[], notices: ImportNotices, catalog: TemplateCatalog | null): ParsedSurface {
  const nativeId = textOf(firstChild(surface, "Guid"));
  const out: ParsedSurface = {
    id: nativeId ? validGuid(nativeId) : uid("s"),
    name: "Diagram",
    nodes: [],
    boundaries: [],
    edges: [],
    annotations: [],
    lineBoundaries: 0,
  };
  if (!nativeId) diagnostics.push("A tab has no native GUID; a new scenario identity was assigned.");

  // Tab name lives in Properties as a StringDisplayAttribute "Name".
  const properties = firstChild(surface, "Properties");
  const tabName = textOf(findPropertyValue(properties, "Name"));
  if (tabName) out.name = tabName;

  const borders = firstChild(surface, "Borders");
  const seen = new Set<string>();
  if (borders) {
    for (const entry of childElements(borders, "KeyValueOfguidanyType")) {
      const value = validateEntry(entry, seen);
      const parsed = parseBorderEntry(entry);
      const extras = readExtras(value, catalog);
      const objectId = textOf(firstChild(value, "Guid")).toLowerCase();
      if (parsed.kind === "node" && parsed.node) {
        parsed.node.scopeReason = readNodeScope(value, parsed.node, notices);
        if (typeof parsed.node.role !== "string") {
          diagnostics.push(`Node ${parsed.node.id} on "${out.name}": ${parsed.node.role.invalid}. Retained as an unresolved DFD override, not a verified Process.`);
        }
        parsed.node.description = [
          parsed.node.description || (extras.stencil.status === "generic" ? "" : `TMT stencil: ${extras.stencil.label}`),
          ...describeExtras(extras),
        ].filter(Boolean).join("\n");
        reportExtras(notices, "node", parsed.node.id, parsed.node.title, extras, true);
        out.nodes.push(parsed.node);
      } else if (parsed.kind === "boundary" && parsed.boundary) {
        parsed.boundary.securitySubtype = templateBoundarySubtype(extras.stencil);
        out.boundaries.push(parsed.boundary);
        reportExtras(notices, "boundary", parsed.boundary.id, parsed.boundary.title, extras, false);
        if (readElementScope(value)) {
          notices.add("scope:boundary", "boundary", parsed.boundary.id, parsed.boundary.title, who =>
            `Out Of Scope on ${who}: not imported; SDS scopes nodes, not boundaries.`);
        }
      } else if (parsed.kind === "annotation" && parsed.annotation) {
        out.annotations.push(parsed.annotation);
        reportExtras(notices, "annotation", parsed.annotation.id, parsed.annotation.text, extras, false);
      } else {
        diagnostics.push(`Unsupported border ${textOf(firstChild(value, "Guid"))} on "${out.name}" is omitted.`);
        reportExtras(notices, "element", objectId, objectId, extras, false);
      }
    }
  }

  const lines = firstChild(surface, "Lines");
  if (lines) {
    for (const entry of childElements(lines, "KeyValueOfguidanyType")) {
      const value = validateEntry(entry, seen);
      const parsed = parseLineEntry(entry);
      const extras = readExtras(value, catalog);
      const objectId = textOf(firstChild(value, "Guid")).toLowerCase();
      if (parsed.kind === "edge" && parsed.edge) {
        const { stencil } = extras;
        parsed.edge.description = [
          stencil.status === "generic" ? "" : `TMT stencil: ${stencil.label}`,
          ...describeExtras(extras),
        ].filter(Boolean).join("\n");
        reportExtras(notices, "flow", parsed.edge.id, parsed.edge.title, extras, true);
        const scope = parsed.edge.tmtScope = readElementScope(value);
        if (scope) {
          notices.add(scope.enabled ? "scope:flow" : "scope:flow-stale", "flow", parsed.edge.id, parsed.edge.title, who => scope.enabled
            ? `Out Of Scope on ${who}: kept in the description but not applied; SDS scopes nodes, not flows.`
            : `Scope reason without Out Of Scope set on ${who}: kept in the description; scope is not applied.`);
        }
        out.edges.push(parsed.edge);
      } else if (parsed.kind === "lineBoundary") {
        out.lineBoundaries++;
        reportExtras(notices, "line boundary", objectId, objectId, extras, false);
      } else {
        diagnostics.push(`Unsupported line ${textOf(firstChild(value, "Guid"))} on "${out.name}" is omitted.`);
        reportExtras(notices, "element", objectId, objectId, extras, false);
      }
    }
  }

  return out;
}

// SDS scopes nodes per scenario; TMT scope on flows and boundaries has no
// SDS equivalent.
function readElementScope(value: Element): TmtScope | undefined {
  const props = firstChild(value, "Properties");
  const enabled = ["true", "1"].includes(textOf(findPropertyValue(props, "Out Of Scope")));
  const reason = textOf(findPropertyValue(props, "Reason For Out Of Scope"));
  return enabled || reason ? { enabled, reason } : undefined;
}

// ---- Entry point --------------------------------------------------------

export function parseTm7(xmlText: string): Tm7ImportResult {
  if (/<!DOCTYPE|<!ENTITY/i.test(xmlText)) {
    throw new Tm7ImportError("DTD/entity declarations are not supported in TM7 imports.");
  }
  // Use the browser's built-in DOMParser. The Node-side test harness
  // polyfills `globalThis.DOMParser` from @xmldom/xmldom before calling
  // this function.
  const Parser = (globalThis as { DOMParser?: typeof DOMParser }).DOMParser;
  if (!Parser) {
    throw new Tm7ImportError(
      "DOMParser is not available in this environment.",
    );
  }
  let doc: Document;
  try {
    doc = new Parser().parseFromString(xmlText, "text/xml");
  } catch (e) {
    throw new Tm7ImportError(
      `Failed to parse XML: ${(e as Error).message ?? "(no message)"}`,
    );
  }
  // Browser DOMParser surfaces XML errors as a <parsererror> element in
  // the document instead of throwing; xmldom may emit a non-Element root.
  // Both cases hit here.
  if (!doc || !doc.documentElement) {
    throw new Tm7ImportError("Empty or unparseable TM7 document.");
  }
  if (doc.getElementsByTagNameNS("*", "parsererror").length) {
    throw new Tm7ImportError("Malformed TM7 XML. The current diagram has not been replaced.");
  }
  if (doc.documentElement.localName !== "ThreatModel") {
    throw new Tm7ImportError(
      `Unexpected root element <${doc.documentElement.nodeName}>; expected <ThreatModel>.`,
    );
  }

  const surfaceList = descendant(doc.documentElement, "DrawingSurfaceList");
  const surfaces = surfaceList
    ? childElements(surfaceList, "DrawingSurfaceModel")
    : [];
  if (surfaces.length === 0) {
    throw new Tm7ImportError(
      "No <DrawingSurfaceModel> tabs were found in this TM7 file.",
    );
  }

  validateSerialization(doc.documentElement);
  const diagnostics: string[] = [];
  const catalog = readTemplateCatalog(doc.documentElement);
  const notices = new ImportNotices();
  const parsedSurfaces = surfaces.map(surface => parseSurface(surface, diagnostics, notices, catalog));
  const surfaceIds = new Set<string>();
  const objectKinds = new Map<string, string>();
  for (const surface of parsedSurfaces) {
    if (surfaceIds.has(surface.id)) throw new Tm7ImportError(`Duplicate tab GUID ${surface.id}.`);
    surfaceIds.add(surface.id);
    for (const [kind, objects] of [["node", surface.nodes], ["edge", surface.edges], ["boundary", surface.boundaries], ["annotation", surface.annotations]] as const) {
      for (const object of objects) {
        const previous = objectKinds.get(object.id);
        if (previous && previous !== kind) throw new Tm7ImportError(`GUID ${object.id} is shared by incompatible object kinds.`);
        objectKinds.set(object.id, kind);
      }
    }
  }
  for (const id of surfaceIds) {
    if (objectKinds.has(id)) throw new Tm7ImportError(`GUID ${id} is shared by a tab and an object.`);
  }
  const threats = firstChild(doc.documentElement, "ThreatInstances");
  if (threats && hasElementChildren(threats)) {
    diagnostics.push("Native threat instances, authored text, mitigation/justification and status are not imported. Keep the original TM7; this is not a complete threat import.");
  }
  for (const name of ["Notes", "MetaInformation"]) {
    const section = firstChild(doc.documentElement, name);
    if (textOf(section)) diagnostics.push(`${name} content is not imported.`);
  }

  // ---- Cross-tab dedup ----
  //
  // Build the unified PsNode / PsEdge / PsBoundary sets keyed by TM7
  // Guid. First-seen properties win; later occurrences only register
  // membership in their scenario's nodeIds / etc.
  const nodesByGuid = new Map<string, PsNode>();
  const boundariesByGuid = new Map<string, PsBoundary>();
  const edgesByGuid = new Map<string, PsEdge>();
  const annotationsById = new Map<string, PsTextAnnotation>();
  const occupiedIds = new Set([...objectKinds.keys(), ...surfaceIds]);
  const distinctAnnotationId = () => {
    let id: string;
    do { id = uid("a"); } while (occupiedIds.has(id));
    occupiedIds.add(id);
    return id;
  };
  const skipped = {
    annotation: 0,
    lineBoundary: 0,
    danglingEdge: 0,
  };

  for (const surf of parsedSurfaces) {
    for (const n of surf.nodes) {
      const previous = nodesByGuid.get(n.id);
      if (previous) {
        if (JSON.stringify(previous.dfdRoleOverride) !== JSON.stringify(n.role)) {
          throw new Tm7ImportError(`Node ${n.id} has conflicting DFD roles across tabs. Correct the original TM7 before importing.`);
        }
        if (previous.title !== n.title || previous.serviceTreeId !== n.serviceTreeId ||
            previous.description !== n.description || JSON.stringify(previous.position) !== JSON.stringify(n.position)) {
          notices.add("shared-node", "node", n.id, previous.title, who =>
            `Shared ${who} have different labels, metadata or positions across tabs; the first occurrence is retained.`);
        }
        continue;
      }
      nodesByGuid.set(n.id, {
        id: n.id,
        title: n.title,
        description: n.description,
        // Type intentionally blank — TM7's stencil identity doesn't map
        // cleanly to SecureDesignStudio's policy-bearing NodeType list.
        type: "",
        serviceTreeId: n.serviceTreeId,
        endpointRegex: "",
        position: n.position,
        dfdRoleOverride: n.role,
      });
    }
    for (const b of surf.boundaries) {
      const previous = boundariesByGuid.get(b.id);
      if (previous) {
        if (previous.title !== b.title || previous.securitySubtype !== b.securitySubtype || JSON.stringify(previous.position) !== JSON.stringify(b.position) ||
            JSON.stringify(previous.size) !== JSON.stringify(b.size)) {
          notices.add("shared-boundary", "boundary", b.id, previous.title, who =>
            `Shared ${who} differ across tabs; the first occurrence is retained.`);
        }
        continue;
      }
      boundariesByGuid.set(b.id, {
        id: b.id,
        type: "security",
        ...(b.securitySubtype ? { securitySubtype: b.securitySubtype } : {}),
        title: b.title,
        position: b.position,
        size: b.size,
        nodeIds: [],
      });
    }
    surf.annotations = surf.annotations.map(annotation => {
      const previous = annotationsById.get(annotation.id);
      if (previous && JSON.stringify(previous) !== JSON.stringify(annotation)) {
        const originalId = annotation.id;
        annotation = { ...annotation, id: distinctAnnotationId() };
        diagnostics.push(`Annotation ${originalId} on "${surf.name}" differs across tabs; preserved as separate annotation ${annotation.id}.`);
      }
      annotationsById.set(annotation.id, annotation);
      return annotation;
    });
    skipped.lineBoundary += surf.lineBoundaries;
  }

  // Infer from original per-tab rectangles, before shared geometry is reduced
  // to its first occurrence or React measures the imported nodes.
  const boundaryContainment = new Map<string, Map<string, boolean>>();
  for (const surf of parsedSurfaces) for (const boundary of surf.boundaries) {
    let containment = boundaryContainment.get(boundary.id);
    if (!containment) {
      containment = new Map();
      boundaryContainment.set(boundary.id, containment);
    }
    for (const node of surf.nodes) {
      const inside = containsRect(boundary, node.sourceBounds);
      if (containment.has(node.id) && containment.get(node.id) !== inside) {
        notices.add("shared-containment", "boundary", boundary.id, boundary.title, who =>
          `Boundary containment differs across tabs for ${who}; the first occurrence is retained.`);
      } else {
        containment.set(node.id, inside);
      }
    }
  }
  for (const [id, containment] of boundaryContainment) {
    boundariesByGuid.get(id)!.nodeIds = [...containment].filter(([, inside]) => inside).map(([nodeId]) => nodeId);
  }

  // Each connector must resolve to node occurrences on its own tab.
  const isLoose = (end: string) => !end || end === ZERO_GUID;
  const realEndpoints = new Map<string, { source?: string; target?: string }>();
  for (const surf of parsedSurfaces) for (const e of surf.edges) {
    const ends = realEndpoints.get(e.id) ?? {};
    if ((!isLoose(e.source) && ends.source && ends.source !== e.source) ||
        (!isLoose(e.target) && ends.target && ends.target !== e.target)) {
      throw new Tm7ImportError(`Flow ${e.id} has conflicting endpoints across tabs.`);
    }
    if (!isLoose(e.source)) ends.source ??= e.source;
    if (!isLoose(e.target)) ends.target ??= e.target;
    realEndpoints.set(e.id, ends);
  }
  // Reconcile all drawing-only candidates before mutating any occurrence.
  // Unlike genuine declarations, contradictory guesses must not reject a file.
  const candidates = new Map<ParsedEdge, { source: string; target: string }>();
  const inferredEndpoints = new Map<string, { source: string; target: string }>();
  const inferredConflicts = new Set<string>();
  for (const surf of parsedSurfaces) for (const e of surf.edges) {
    if (!e.endpointMissing) continue;
    const known = realEndpoints.get(e.id)!;
    const source = isLoose(e.source) ? nodeAtPoint(surf.nodes, e.sourcePoint) : e.source;
    const target = isLoose(e.target) ? nodeAtPoint(surf.nodes, e.targetPoint) : e.target;
    if (!source || !target || source === target ||
        (known.source && known.source !== source) || (known.target && known.target !== target)) continue;
    const candidate = { source, target };
    const previous = inferredEndpoints.get(e.id);
    if (previous && (previous.source !== source || previous.target !== target)) inferredConflicts.add(e.id);
    inferredEndpoints.set(e.id, candidate);
    candidates.set(e, candidate);
  }
  const declaredEndpoints = new Map<string, { source?: string; target?: string }>();
  for (const surf of parsedSurfaces) {
    const localNodes = new Set(surf.nodes.map(node => node.id));
    const omitted: { title: string; ends: string; label: boolean }[] = [];
    for (const e of surf.edges) {
      const candidate = candidates.get(e);
      if (candidate) {
        if (inferredConflicts.has(e.id)) {
          notices.add("inferred-conflict", "flow", e.id, e.title, who =>
            `Inferred endpoints for ${who} disagree across tabs; loose occurrences remain unattached and are omitted, with labels kept as text annotations.`);
        } else {
          Object.assign(e, candidate, { endpointMissing: false });
          notices.add("snapped", "flow", e.id, e.title, who =>
            `Connected ${who} to the node each loose end was drawn on in TMT; verify these flows.`);
        }
      }
      const sourceMissing = isLoose(e.source);
      const targetMissing = isLoose(e.target);
      const declared = declaredEndpoints.get(e.id) ?? {};
      if ((!sourceMissing && declared.source && declared.source !== e.source) ||
          (!targetMissing && declared.target && declared.target !== e.target)) {
        throw new Tm7ImportError(`Flow ${e.id} has conflicting endpoints across tabs.`);
      }
      declaredEndpoints.set(e.id, {
        source: sourceMissing ? declared.source : e.source,
        target: targetMissing ? declared.target : e.target,
      });
      if ((!sourceMissing && !localNodes.has(e.source)) || (!targetMissing && !localNodes.has(e.target))) {
        throw new Tm7ImportError(`Flow ${e.id} on "${surf.name}" has an endpoint missing from that tab. Correct its references before importing.`);
      }
      if (e.endpointMissing) {
        skipped.danglingEdge++;
        if (e.rawName.length > 0) {
          const annotation: PsTextAnnotation = {
            id: distinctAnnotationId(), text: e.rawName, position: e.labelPosition,
            size: { width: 300, height: Math.max(60, e.rawName.split("\n").length * 22) },
          };
          annotationsById.set(annotation.id, annotation);
          surf.annotations.push(annotation);
        }
        omitted.push({
          title: shortTitle(e.rawName) || shortTitle(e.title),
          ends: sourceMissing && targetMissing ? "source and target are" : sourceMissing ? "source is" : "target is",
          label: e.rawName.length > 0,
        });
        continue;
      }
      const previous = edgesByGuid.get(e.id);
      if (previous) {
        if (previous.source !== e.source || previous.target !== e.target) {
          throw new Tm7ImportError(`Flow ${e.id} has conflicting endpoints across tabs.`);
        }
        if (previous.title !== e.title || previous.description !== e.description ||
            JSON.stringify(previous.authenticationTypes) !== JSON.stringify(e.authenticationTypes)) {
          notices.add("shared-flow", "flow", e.id, previous.title, who =>
            `Shared ${who} have different labels, metadata or authentication across tabs; the first occurrence is retained.`);
        }
        continue;
      }
      const srcNode = nodesByGuid.get(e.source);
      const tgtNode = nodesByGuid.get(e.target);
      // Pick connector sides based on relative node positions so the edge
      // exits the source on the side facing the target (e.g. a left-to-right
      // pair gets right→left). TM7 doesn't persist handle positions, so
      // without this every imported edge would default to top→top and the
      // diagram would be a tangle.
      const { sourceHandle, targetHandle } = chooseHandles(
        srcNode?.position,
        tgtNode?.position,
      );
      edgesByGuid.set(e.id, {
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle,
        targetHandle,
        title: e.title,
        description: e.description,
        authenticationTypes: e.authenticationTypes,
        waypoints: [],
      });
    }
    if (omitted.length) {
      const one = omitted.length === 1;
      const labelled = omitted.filter(flow => flow.label).length;
      const list = listOf(omitted.map(flow => `${flow.title ? `"${flow.title}"` : "an unlabeled flow"} (${flow.ends} unattached)`), 5, item => item);
      const labels = labelled === 0 ? "No visible label was present."
        : labelled < omitted.length ? "Non-empty labels are kept as text annotations."
        : one ? "Its complete label is kept as a text annotation." : "Their complete labels are kept as text annotations.";
      diagnostics.push(`Omitted unattached flow${one ? "" : "s"} on "${surf.name}": ${list}. ${labels}`);
    }
  }

  // TMT scope SDS cannot apply is kept as description text. This runs after
  // the cross-tab merge so per-tab scope never makes shared elements differ.
  const appendLine = (target: { description?: string } | undefined, line: string) => {
    if (!target || target.description?.split("\n").includes(line)) return;
    target.description = target.description ? `${target.description}\n${line}` : line;
  };
  for (const surf of parsedSurfaces) {
    for (const n of surf.nodes) {
      if (n.inactiveScopeReason) {
        appendLine(nodesByGuid.get(n.id), `TMT scope reason on "${surf.name}" (Out Of Scope not set): ${n.inactiveScopeReason}`);
      }
    }
    for (const e of surf.edges) {
      if (!e.tmtScope || e.endpointMissing) continue;
      appendLine(edgesByGuid.get(e.id), e.tmtScope.enabled
        ? `TMT Out Of Scope on "${surf.name}"${e.tmtScope.reason ? `: ${e.tmtScope.reason}` : " (no reason given)"}`
        : `TMT scope reason on "${surf.name}" (Out Of Scope not set): ${e.tmtScope.reason}`);
    }
  }

  // ---- Materialize scenarios ----
  const scenarios: Scenario[] = parsedSurfaces.map((surf) => {
    const sid = surf.id;
    const surfaceNodeIds = new Set<string>();
    for (const n of surf.nodes) {
      if (nodesByGuid.has(n.id)) surfaceNodeIds.add(n.id);
    }
    const surfaceBoundaryIds = new Set<string>();
    for (const b of surf.boundaries) {
      if (boundariesByGuid.has(b.id)) surfaceBoundaryIds.add(b.id);
    }
    // Edges on this surface, in display order. Dataflow Order (when
    // present) wins over source order; ties fall back to source order
    // for stability.
    const surfaceEdges = surf.edges
      .filter((e) => !e.endpointMissing && edgesByGuid.has(e.id))
      .map((e, idx) => ({ e, idx }))
      .sort((a, b) => {
        const ao = a.e.dataflowOrder;
        const bo = b.e.dataflowOrder;
        if (ao != null && bo != null && ao !== bo) return ao - bo;
        if (ao != null && bo == null) return -1;
        if (ao == null && bo != null) return 1;
        return a.idx - b.idx;
      })
      .map(({ e }) => e);
    // Dedup edge ids inside the scenario — a connector can appear twice
    // in the source XML if TMT was unhappy at save time; keep the first.
    const seenEdge = new Set<string>();
    const edgeIds: string[] = [];
    for (const e of surfaceEdges) {
      if (seenEdge.has(e.id)) continue;
      seenEdge.add(e.id);
      edgeIds.push(e.id);
    }
    const edgeNumbers: Record<string, number> = {};
    edgeIds.forEach((id, i) => (edgeNumbers[id] = i + 1));
    if (surfaceEdges.some(e => e.dataflowOrder !== null && e.dataflowOrder !== edgeNumbers[e.id])) {
      diagnostics.push(`Flow numbering on "${surf.name}" is compacted to sequential values on import.`);
    }

    return {
      id: sid,
      name: surf.name || "Diagram",
      description: "",
      nodeIds: [...surfaceNodeIds],
      nodeScopeReasons: Object.fromEntries(surf.nodes.filter(n => n.scopeReason !== undefined).map(n => [n.id, n.scopeReason!])),
      edgeIds,
      edgeNumbers,
      boundaryIds: [...surfaceBoundaryIds],
      ...(surf.annotations.length ? { textAnnotationIds: surf.annotations.map(annotation => annotation.id) } : {}),
      nodeData: {},
      edgeRequestData: {},
      edgeResponseData: {},
    };
  });

  const psDoc: PsDocument = {
    version: 1,
    nodeTypes: [...DEFAULT_NODE_TYPES],
    nodes: [...nodesByGuid.values()],
    edges: [...edgesByGuid.values()],
    boundaries: [...boundariesByGuid.values()],
    ...(annotationsById.size ? { textAnnotations: [...annotationsById.values()] } : {}),
    scenarios,
    data: [],
    comments: [],
    issues: [],
    deviations: [],
    workItems: [],
  };

  diagnostics.push(...notices.messages());
  const kept = notices.keptSummary();
  if (catalog) {
    diagnostics.push(`TMT template${catalog.name ? ` "${catalog.name}"` : ""}: its threat-generation rules are not imported; stencil names${kept ? ` and property values on ${notices.keptCounts()}` : ""} are kept in descriptions.`);
  } else if (kept) {
    diagnostics.push(`Property ${kept}; they are not evaluated.`);
  }

  return {
    diagnostics: [...new Set(diagnostics)],
    doc: psDoc,
    activeScenarioId: scenarios.length > 0 ? scenarios[0].id : null,
    summary: {
      scenarioCount: scenarios.length,
      nodeCount: nodesByGuid.size,
      edgeCount: edgesByGuid.size,
      boundaryCount: boundariesByGuid.size,
      annotationCount: annotationsById.size,
      surfaceCount: parsedSurfaces.length,
      skippedDanglingEdgeCount: skipped.danglingEdge,
      skippedAnnotationCount: skipped.annotation,
      skippedLineBoundaryCount: skipped.lineBoundary,
    },
  };
}
