import { MAX_DIAGRAM_DRAFT_REQUEST_BYTES } from "../shared/aiDesignGuidance";
import {
  MAX_DESIGN_DOCUMENT_BYTES, MAX_DESIGN_DOCUMENTS, isDesignDocumentName,
  type DesignDocument,
} from "../shared/workflowContract";

const officeNamespaces = {
  transitional: "http://schemas.openxmlformats.org",
  strict: "http://purl.oclc.org/ooxml",
};
const slidePart = /^ppt\/slides\/[^/]+\.xml$/;
const presentationPart = "ppt/presentation.xml";
const relationshipsPart = "ppt/_rels/presentation.xml.rels";
const wordPart = "word/document.xml";
const utf8 = new TextEncoder();

function elements(root: Document | Element, namespace: string, tag: string): Element[] {
  return Array.from(root.getElementsByTagNameNS(namespace, tag));
}

function officeNamespace(base: string, part: string, suffix = "main"): string {
  return `${base}/${part}${base === officeNamespaces.transitional ? "/2006" : ""}/${suffix}`;
}

function officeBase(root: Element, part: string, tag: string): string {
  const base = Object.values(officeNamespaces).find(uri => officeNamespace(uri, part) === root.namespaceURI);
  if (!base || root.localName !== tag) throw new Error(`Expected Office XML element "${tag}".`);
  return base;
}

function paragraphs(root: Element, namespace: string): string {
  const lines = new Map<Element, string[]>();
  for (const element of elements(root, namespace, "*")) {
    if (element.localName === "p") lines.set(element, []);
    if (element.localName !== "t" && element.localName !== "tab" && element.localName !== "br") continue;
    let parent = element.parentElement;
    while (parent && parent !== root && !lines.has(parent)) parent = parent.parentElement;
    if (parent) lines.get(parent)?.push(element.localName === "tab" ? "\t" :
      element.localName === "br" ? "\n" : Array.from(element.childNodes, child =>
        child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE ? child.nodeValue : "").join(""));
  }
  return Array.from(lines.values(), runs => runs.join("").trim()).filter(Boolean).join("\n");
}

const invalidArchive = () => new Error("Invalid Office archive.");

async function inflateRaw(data: Uint8Array, expectedBytes: number): Promise<Uint8Array> {
  const output = new Uint8Array(expectedBytes);
  let offset = 0;
  const reader = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > expectedBytes) throw invalidArchive();
      output.set(value, offset);
      offset += value.byteLength;
    }
  } catch (cause) {
    await reader.cancel().catch(() => undefined);
    throw cause instanceof Error && cause.message === invalidArchive().message ? cause : invalidArchive();
  }
  if (offset !== expectedBytes) throw invalidArchive();
  return output;
}

// Reads the needed parts of an Office ZIP package with the browser's native DecompressionStream.
async function unzipParts(bytes: Uint8Array, needed: (name: string) => boolean): Promise<Record<string, Uint8Array>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let at = bytes.byteLength - 22; at >= Math.max(0, bytes.byteLength - 22 - 0xffff); at--) {
    if (view.getUint32(at, true) === 0x06054b50) { end = at; break; }
  }
  if (end < 0) throw invalidArchive();
  const count = view.getUint16(end + 10, true);
  const directorySize = view.getUint32(end + 12, true);
  let at = view.getUint32(end + 16, true);
  if (count === 0xffff || at === 0xffffffff || at + directorySize > end || count * 46 > directorySize) {
    throw new Error("Unsupported or invalid Office archive directory.");
  }
  const names = new TextDecoder();
  const selected: Array<{ name: string; method: number; compressed: number; size: number; local: number }> = [];
  const seen = new Set<string>();
  let expandedBytes = 0;
  for (let index = 0; index < count; index++) {
    if (at + 46 > end || view.getUint32(at, true) !== 0x02014b50) throw invalidArchive();
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const compressed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const next = at + 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (next > end) throw invalidArchive();
    const name = names.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    const local = view.getUint32(at + 42, true);
    at = next;
    if (!needed(name)) continue;
    if (seen.has(name) || flags & 1 || (method !== 0 && method !== 8) || (method === 0 && compressed !== size)) {
      throw new Error(`Invalid Office archive entry "${name}".`);
    }
    seen.add(name);
    expandedBytes += size;
    if (expandedBytes > MAX_DESIGN_DOCUMENT_BYTES) throw new Error("The unpacked Office XML exceeds 10 MB.");
    selected.push({ name, method, compressed, size, local });
  }
  const parts: Record<string, Uint8Array> = {};
  for (const entry of selected) {
    if (entry.local + 30 > bytes.byteLength || view.getUint32(entry.local, true) !== 0x04034b50) throw invalidArchive();
    const start = entry.local + 30 + view.getUint16(entry.local + 26, true) + view.getUint16(entry.local + 28, true);
    if (start + entry.compressed > bytes.byteLength) throw invalidArchive();
    const data = bytes.subarray(start, start + entry.compressed);
    parts[entry.name] = entry.method === 0 ? data : await inflateRaw(data, entry.size);
  }
  return parts;
}

async function readOfficeText(bytes: Uint8Array, word: boolean): Promise<string> {
  const parts = await unzipParts(bytes, name =>
    word ? name === wordPart : name === presentationPart || name === relationshipsPart || slidePart.test(name));

  const xml = (part: string) => {
    if (!Object.hasOwn(parts, part)) throw new Error(`Missing Office document part "${part}".`);
    const data = parts[part];
    const encoding = data[0] === 0xff && data[1] === 0xfe ? "utf-16le"
      : data[0] === 0xfe && data[1] === 0xff ? "utf-16be" : "utf-8";
    const source = new TextDecoder(encoding, { fatal: true }).decode(data);
    if (source.includes("<!DOCTYPE")) throw new Error("Office XML must not contain a document type declaration.");
    const parsed = new DOMParser().parseFromString(source, "application/xml");
    if (parsed.getElementsByTagNameNS("*", "parsererror").length) throw new Error(`Invalid Office XML in "${part}".`);
    return parsed.documentElement;
  };
  if (word) {
    const document = xml(wordPart);
    const namespace = officeNamespace(officeBase(document, "wordprocessingml", "document"), "wordprocessingml");
    const body = elements(document, namespace, "body")[0];
    if (!body) throw new Error("Missing Word document body.");
    return paragraphs(body, namespace);
  }

  const presentation = xml(presentationPart);
  const base = officeBase(presentation, "presentationml", "presentation");
  const slideIds = elements(presentation, officeNamespace(base, "presentationml"), "sldId");
  if (!slideIds.length) return "";
  const officeRelationships = officeNamespace(base, "officeDocument", "relationships");
  const relationships = new Map(elements(xml(relationshipsPart),
    `${officeNamespaces.transitional}/package/2006/relationships`, "Relationship")
    .filter(relation => relation.getAttribute("Type") === `${officeRelationships}/slide` &&
      relation.getAttribute("TargetMode") !== "External")
    .map(relation => [relation.getAttribute("Id"), relation.getAttribute("Target")]));
  const packageBase = "https://office.invalid";
  const seenSlides = new Set<string>();
  return slideIds.map((slideId, index) => {
    const id = slideId.getAttributeNS(officeRelationships, "id");
    const target = relationships.get(id);
    if (!target) throw new Error(`Missing PowerPoint slide ${index + 1}.`);
    const url = new URL(target, `${packageBase}/${presentationPart}`);
    const part = decodeURIComponent(url.pathname.slice(1));
    if (url.origin !== packageBase || url.search || url.hash || !slidePart.test(part) || seenSlides.has(part)) {
      throw new Error(`Invalid PowerPoint slide ${index + 1} path.`);
    }
    seenSlides.add(part);
    const slide = xml(part);
    const slideBase = officeBase(slide, "presentationml", "sld");
    const text = paragraphs(slide, officeNamespace(slideBase, "drawingml"));
    return text ? `Slide ${index + 1}\n${text}` : "";
  }).filter(Boolean).join("\n\n");
}

const fileName = (file: File) => file.webkitRelativePath || file.name;

function skipReason(name: string, diagramOnly: boolean) {
  if (/(^|\/)~\$[^/]*$/.test(name)) return "Temporary Office lock file";
  if (isDesignDocumentName(name)) {
    return diagramOnly && /\.(docx|pptx)$/i.test(name) ? "Unsupported file type. Load Mermaid or PlantUML text here" : "";
  }
  if (/\.pdf$/i.test(name)) return "Unsupported file type. PDFs are not read yet; save or export it as Word (.docx) or text";
  if (/\.(png|jpe?g|gif|bmp|svg|webp|vsdx?)$/i.test(name)) return "Unsupported file type. Images and Visio diagrams are not read; describe them in text or export as Mermaid";
  if (/\.(xlsx?|csv)$/i.test(name)) return "Unsupported file type. Spreadsheets are not read; copy the relevant rows into Word or text";
  if (/\.(doc|ppt)$/i.test(name)) return "Unsupported file type. Save the legacy Office file as .docx or .pptx";
  return "Unsupported file type";
}

export async function readDesignDocuments(files: readonly File[], diagramOnly = false) {
  const skipped: Array<{ name: string; reason: string }> = [];
  const accepted = files.filter(file => {
    const name = fileName(file);
    const reason = skipReason(name, diagramOnly);
    if (!reason) return true;
    skipped.push({ name, reason });
    return false;
  });
  if (accepted.length > MAX_DESIGN_DOCUMENTS) {
    throw new Error(`Select at most ${MAX_DESIGN_DOCUMENTS} design documents; ${accepted.length} were supported. Nothing was loaded.`);
  }
  const oversized = accepted.find(file => file.size > MAX_DESIGN_DOCUMENT_BYTES);
  if (oversized) throw new Error(`"${fileName(oversized)}" is larger than 10 MB. Nothing was loaded.`);
  if (accepted.reduce((bytes, file) => bytes + file.size, 0) > MAX_DIAGRAM_DRAFT_REQUEST_BYTES) {
    throw new Error("The selected documents exceed the 12 MB request limit. Select fewer or smaller documents; nothing was loaded.");
  }
  const documents: DesignDocument[] = [];
  let totalBytes = 0;
  for (const file of accepted) {
    const name = fileName(file);
    const word = /\.docx$/i.test(name);
    let text: string;
    try {
      text = word || /\.pptx$/i.test(name)
        ? await readOfficeText(new Uint8Array(await file.arrayBuffer()), word) : await file.text();
    } catch (cause) {
      const detail = cause instanceof Error ? ` ${cause.message}` : "";
      throw new Error(`Could not read "${name}".${detail} Nothing was loaded.`, { cause });
    }
    if (!text.trim()) {
      skipped.push({ name, reason: "No readable text" });
      continue;
    }
    const size = utf8.encode(text).byteLength;
    if (size > MAX_DESIGN_DOCUMENT_BYTES) throw new Error(`Extracted text in "${name}" exceeds 10 MB. Nothing was loaded.`);
    totalBytes += size;
    if (totalBytes > MAX_DIAGRAM_DRAFT_REQUEST_BYTES) {
      throw new Error("The extracted document text exceeds 12 MB. Select fewer or smaller documents; nothing was loaded.");
    }
    documents.push({ name, text });
  }
  return { documents, skipped };
}
