// Read-only preview of Mermaid flowcharts. Parsing never executes diagram text
// and the layout is deterministic, so the same source always renders the same way.

export type PreviewShape = "process" | "store" | "external" | "decision" | "circle";
export type PreviewDirection = "TB" | "BT" | "LR" | "RL";

export interface PreviewNode { id: string; label: string; shape: PreviewShape; groups: string[] }
export interface PreviewEdge { source: string; target: string; label: string; style: "solid" | "dotted" | "thick"; arrow: boolean }
export interface PreviewGroup { id: string; label: string; parent: string | null }
export interface ParsedFlowchart {
  direction: PreviewDirection;
  nodes: PreviewNode[];
  edges: PreviewEdge[];
  groups: PreviewGroup[];
  skipped: number;
}

export interface LaidOutNode extends PreviewNode { x: number; y: number; width: number; height: number; lines: string[] }
export interface LaidOutEdge extends PreviewEdge { path: string; labelX: number; labelY: number }
export interface LaidOutGroup extends PreviewGroup { x: number; y: number; width: number; height: number; depth: number }
export interface PreviewLayout {
  width: number;
  height: number;
  nodes: LaidOutNode[];
  edges: LaidOutEdge[];
  groups: LaidOutGroup[];
  skipped: number;
}

export const MAX_PREVIEW_NODES = 300;
export const MAX_PREVIEW_EDGES = 600;

const IGNORED = /^(classDef|class|style|linkStyle|click|direction|accTitle|accDescr)\b/;
const ID = /^[A-Za-z0-9_][\w.-]*/;
// Longest openers first so "[(" wins over "[".
const SHAPES: ReadonlyArray<{ open: string; close: readonly string[]; shape: PreviewShape }> = [
  { open: "[(", close: [")]"], shape: "store" },
  { open: "([", close: ["])"], shape: "process" },
  { open: "[[", close: ["]]"], shape: "process" },
  { open: "[/", close: ["/]", "\\]"], shape: "external" },
  { open: "[\\", close: ["\\]", "/]"], shape: "external" },
  { open: "(((", close: [")))"], shape: "circle" },
  { open: "((", close: ["))"], shape: "circle" },
  { open: "{{", close: ["}}"], shape: "process" },
  { open: "(", close: [")"], shape: "process" },
  { open: "[", close: ["]"], shape: "process" },
  { open: "{", close: ["}"], shape: "decision" },
  { open: ">", close: ["]"], shape: "process" },
];
const PLAIN_LINK = /^\s*<?(-{2,}>|-{3,}|={2,}>|={3,}|-\.+->|-\.+-|~~~)\s*(?:\|([^|]*)\|)?\s*/;
const TEXT_LINK = /^\s*<?(--|==|-\.)\s+(.+?)\s+(-{2,}>|-{3,}|={2,}>|={3,}|\.-+>|\.-+)\s*/;

function cleanLabel(value: string): string {
  return value.trim()
    .replace(/^"([\s\S]*)"$/, "$1")
    .replace(/^`([\s\S]*)`$/, "$1")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/#quot;/g, "\"")
    .replace(/#amp;/g, "&")
    .replace(/#lt;/g, "<")
    .replace(/#gt;/g, ">")
    .replace(/[ \t]+/g, " ")
    .trim();
}

function splitStatements(source: string): string[] {
  const statements: string[] = [];
  for (const raw of source.split(/\r?\n/)) {
    let current = "";
    let quoted = false;
    for (const character of raw) {
      if (character === "\"") quoted = !quoted;
      if (character === ";" && !quoted) {
        statements.push(current);
        current = "";
      } else current += character;
    }
    statements.push(current);
  }
  return statements.map(statement => statement.trim()).filter(statement => statement && !statement.startsWith("%%"));
}

type NodeRef = { id: string; label?: string; shape?: PreviewShape };

// Returns the node reference at the start of text and the remaining text.
function readNode(text: string): { node: NodeRef; rest: string } | null {
  const idMatch = ID.exec(text);
  if (!idMatch) return null;
  const id = idMatch[0];
  let rest = text.slice(id.length);
  const opener = SHAPES.find(candidate => rest.startsWith(candidate.open));
  if (!opener) return { node: { id }, rest: rest.replace(/^:::[\w-]+/, "") };
  rest = rest.slice(opener.open.length);
  let body: string;
  if (rest.startsWith("\"")) {
    const end = rest.indexOf("\"", 1);
    if (end < 0) return null;
    body = rest.slice(0, end + 1);
    rest = rest.slice(end + 1);
    const close = opener.close.find(candidate => rest.startsWith(candidate));
    if (!close) return null;
    rest = rest.slice(close.length);
  } else {
    const positions = opener.close.map(candidate => ({ candidate, index: rest.indexOf(candidate) }))
      .filter(entry => entry.index >= 0).sort((a, b) => a.index - b.index);
    if (!positions.length) return null;
    body = rest.slice(0, positions[0].index);
    rest = rest.slice(positions[0].index + positions[0].candidate.length);
  }
  return { node: { id, label: cleanLabel(body), shape: opener.shape }, rest: rest.replace(/^:::[\w-]+/, "") };
}

function readNodeList(text: string): { nodes: NodeRef[]; rest: string } | null {
  const nodes: NodeRef[] = [];
  let rest = text;
  for (;;) {
    const read = readNode(rest.trimStart());
    if (!read) return null;
    nodes.push(read.node);
    rest = read.rest;
    const amp = /^\s*&\s*/.exec(rest);
    if (!amp) return { nodes, rest };
    rest = rest.slice(amp[0].length);
  }
}

function readLink(text: string): { link: Omit<PreviewEdge, "source" | "target"> | null; rest: string } | null {
  const plain = PLAIN_LINK.exec(text);
  const textual = plain ? null : TEXT_LINK.exec(text);
  const match = plain ?? textual;
  if (!match) return null;
  const token = plain ? match[1] : `${match[1]}${match[3]}`;
  const rest = text.slice(match[0].length);
  if (token === "~~~") return { link: null, rest };
  const label = cleanLabel((plain ? match[2] : match[2]) ?? "");
  return {
    link: {
      label,
      style: token.includes(".") ? "dotted" : token.includes("=") ? "thick" : "solid",
      arrow: token.endsWith(">"),
    },
    rest,
  };
}

export function parseMermaidFlowchart(source: string): ParsedFlowchart {
  let text = source.trim();
  const fenced = /^```(?:mermaid)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(text);
  if (fenced) text = fenced[1];
  const statements = splitStatements(text);
  const header = /^(flowchart|graph)(?:\s+(TB|TD|BT|RL|LR))?$/i.exec(statements[0] ?? "");
  if (!header) throw new Error("The preview supports Mermaid flowcharts that start with \"flowchart\" or \"graph\".");
  const rawDirection = (header[2] ?? "TB").toUpperCase();
  const direction = (rawDirection === "TD" ? "TB" : rawDirection) as PreviewDirection;

  const nodes = new Map<string, PreviewNode>();
  const groups = new Map<string, PreviewGroup>();
  const edges: PreviewEdge[] = [];
  const stack: string[] = [];
  let skipped = 0;
  let anonymous = 0;

  const touch = (ref: NodeRef) => {
    if (groups.has(ref.id)) return;
    const existing = nodes.get(ref.id);
    if (existing) {
      if (ref.label !== undefined && existing.label === existing.id) existing.label = ref.label || ref.id;
      if (ref.shape && existing.shape === "process") existing.shape = ref.shape;
      return;
    }
    if (nodes.size >= MAX_PREVIEW_NODES) {
      throw new Error(`The preview supports at most ${MAX_PREVIEW_NODES} nodes. Edit the source to preview a smaller part.`);
    }
    nodes.set(ref.id, { id: ref.id, label: ref.label || ref.id, shape: ref.shape ?? "process", groups: [...stack] });
  };

  for (const statement of statements.slice(1)) {
    if (statement === "end") {
      if (stack.length) stack.pop();
      else skipped++;
      continue;
    }
    const subgraph = /^subgraph\b\s*(.*)$/.exec(statement);
    if (subgraph) {
      const body = subgraph[1].trim();
      let id: string;
      let label: string;
      const named = /^([A-Za-z0-9_][\w.-]*)\s*\[(.*)\]$/.exec(body);
      if (named) { id = named[1]; label = cleanLabel(named[2]); }
      else if (/^"[^"]*"$/.test(body) || !ID.test(body) || /\s/.test(body)) { id = `subgraph_${++anonymous}`; label = cleanLabel(body); }
      else { id = body; label = body; }
      if (groups.has(id)) id = `${id}_${++anonymous}`;
      if (groups.size >= MAX_PREVIEW_NODES) {
        throw new Error(`The preview supports at most ${MAX_PREVIEW_NODES} trust boundaries. Edit the source to preview a smaller part.`);
      }
      groups.set(id, { id, label: label || id, parent: stack.at(-1) ?? null });
      nodes.delete(id);
      stack.push(id);
      continue;
    }
    if (IGNORED.test(statement)) continue;

    const first = readNodeList(statement);
    if (!first) { skipped++; continue; }
    first.nodes.forEach(touch);
    if (!first.rest.trim() && stack.length) {
      for (const ref of first.nodes) {
        const existing = nodes.get(ref.id);
        if (existing) existing.groups = [...stack];
      }
    }
    let sources = first.nodes;
    let rest = first.rest;
    let valid = true;
    while (rest.trim()) {
      const link = readLink(rest);
      if (!link) { valid = false; break; }
      const targets = readNodeList(link.rest);
      if (!targets) { valid = false; break; }
      targets.nodes.forEach(touch);
      if (link.link) {
        for (const source of sources) {
          for (const target of targets.nodes) {
            if (!groups.has(source.id) && !groups.has(target.id)) {
              if (edges.length >= MAX_PREVIEW_EDGES) {
                throw new Error(`The preview supports at most ${MAX_PREVIEW_EDGES} flows. Edit the source to preview a smaller part.`);
              }
              edges.push({ source: source.id, target: target.id, ...link.link });
            }
          }
        }
      }
      sources = targets.nodes;
      rest = targets.rest;
    }
    if (!valid) skipped++;
  }

  if (nodes.size > MAX_PREVIEW_NODES || edges.length > MAX_PREVIEW_EDGES) {
    throw new Error(`The preview supports at most ${MAX_PREVIEW_NODES} nodes and ${MAX_PREVIEW_EDGES} flows. Edit the source to preview a smaller part.`);
  }
  return { direction, nodes: [...nodes.values()], edges, groups: [...groups.values()], skipped };
}

function wrap(label: string, limit = 24, maxLines = 4): string[] {
  const lines: string[] = [];
  for (const paragraph of label.split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      const candidate = line ? `${line} ${word}` : word;
      if (candidate.length <= limit || !line) line = candidate;
      else { lines.push(line); line = word; }
    }
    lines.push(line);
  }
  const clipped = lines.map(line => line.length > limit + 8 ? `${line.slice(0, limit + 7)}…` : line);
  return clipped.length > maxLines ? [...clipped.slice(0, maxLines - 1), `${clipped[maxLines - 1]}…`] : clipped;
}

const CHAR = 7;
const NODE_GAP = 36;
const RANK_GAP_TB = 84;
const RANK_GAP_LR = 120;
const GROUP_PAD = 18;
const GROUP_LABEL = 22;
const MARGIN = 24;

export function layoutFlowchart(parsed: ParsedFlowchart): PreviewLayout {
  const horizontal = parsed.direction === "LR" || parsed.direction === "RL";
  const groupById = new Map(parsed.groups.map(group => [group.id, group]));
  const depthOf = (id: string): number => {
    let depth = 0;
    for (let parent = groupById.get(id)?.parent; parent; parent = groupById.get(parent)?.parent ?? null) depth++;
    return depth;
  };
  const sized = parsed.nodes.map(node => {
    const lines = wrap(node.label);
    const longest = Math.max(...lines.map(line => line.length), 4);
    const width = Math.min(240, Math.max(96, longest * CHAR + (node.shape === "external" ? 48 : 30)));
    const height = lines.length * 16 + (node.shape === "store" ? 34 : 24);
    return { ...node, lines, width: node.shape === "circle" ? Math.max(width, height) : width,
      height: node.shape === "circle" ? Math.max(width, height) : node.shape === "decision" ? height + 20 : height };
  });
  const index = new Map(sized.map((node, position) => [node.id, position]));
  const outgoing = sized.map(() => [] as number[]);
  const incoming = sized.map(() => [] as number[]);
  for (const edge of parsed.edges) {
    const source = index.get(edge.source)!;
    const target = index.get(edge.target)!;
    if (source === target) continue;
    outgoing[source].push(target);
    incoming[target].push(source);
  }

  // Drop back edges found by DFS so ranks come from an acyclic graph.
  const state = new Uint8Array(sized.length);
  const forward = sized.map(() => new Set<number>());
  const visit = (start: number) => {
    const stack: Array<{ node: number; next: number }> = [{ node: start, next: 0 }];
    state[start] = 1;
    while (stack.length) {
      const frame = stack[stack.length - 1];
      if (frame.next >= outgoing[frame.node].length) {
        state[frame.node] = 2;
        stack.pop();
        continue;
      }
      const target = outgoing[frame.node][frame.next++];
      if (state[target] === 1) continue;
      forward[frame.node].add(target);
      if (state[target] === 0) {
        state[target] = 1;
        stack.push({ node: target, next: 0 });
      }
    }
  };
  sized.forEach((_, node) => { if (!incoming[node].length && !state[node]) visit(node); });
  sized.forEach((_, node) => { if (!state[node]) visit(node); });

  const rank = new Array<number>(sized.length).fill(0);
  const indegree = sized.map(() => 0);
  forward.forEach(targets => targets.forEach(target => indegree[target]++));
  const queue = sized.map((_, node) => node).filter(node => indegree[node] === 0);
  for (let head = 0; head < queue.length; head++) {
    const node = queue[head];
    for (const target of forward[node]) {
      rank[target] = Math.max(rank[target], rank[node] + 1);
      if (--indegree[target] === 0) queue.push(target);
    }
  }
  const ranks = Math.max(0, ...rank) + 1;

  // Each leaf subgraph owns one band across every rank, ordered depth-first so siblings sit side by side
  // and a parent's box wraps its children. Gaps grow with the boundaries that close and open between bands.
  const groupOrder = new Map(parsed.groups.map((group, position) => [group.id, position]));
  const below = new Map<string, number>();
  const levelsBelow = (id: string): number => {
    const known = below.get(id);
    if (known !== undefined) return known;
    const levels = Math.max(-1, ...parsed.groups.filter(other => other.parent === id).map(other => levelsBelow(other.id))) + 1;
    below.set(id, levels);
    return levels;
  };
  const padOf = (id: string) => GROUP_PAD + levelsBelow(id) * (GROUP_PAD + GROUP_LABEL);
  const bandKey = (node: { groups: string[] }) => node.groups.join("\u0000");
  const bandPath = new Map<string, string[]>();
  const topOrder: string[] = [];
  for (const node of sized) {
    bandPath.set(bandKey(node), node.groups);
    if (!topOrder.includes(node.groups[0] ?? "")) topOrder.push(node.groups[0] ?? "");
  }
  const pathOrder = (a: string[], b: string[]) => {
    for (let level = 0; level < Math.min(a.length, b.length); level++) {
      const difference = (groupOrder.get(a[level]) ?? 0) - (groupOrder.get(b[level]) ?? 0);
      if (difference) return difference;
    }
    return a.length - b.length;
  };
  const bands = [...bandPath.keys()].sort((a, b) => {
    const pa = bandPath.get(a)!, pb = bandPath.get(b)!;
    return topOrder.indexOf(pa[0] ?? "") - topOrder.indexOf(pb[0] ?? "") || pathOrder(pa, pb);
  });
  const cells = new Map<string, number[]>();
  const cellKey = (band: string, level: number) => `${band}\u0000\u0001${level}`;
  sized.forEach((node, position) => {
    const key = cellKey(bandKey(node), rank[position]);
    cells.set(key, [...(cells.get(key) ?? []), position]);
  });
  const subgroup = (position: number) => sized[position].groups.join("\u0000");

  const across = (node: { width: number; height: number }) => horizontal ? node.height : node.width;
  const along = (node: { width: number; height: number }) => horizontal ? node.width : node.height;
  const bandSize = new Map<string, number>();
  for (const band of bands) {
    let size = 0;
    for (let level = 0; level < ranks; level++) {
      const members = cells.get(cellKey(band, level)) ?? [];
      size = Math.max(size, members.reduce((total, member) => total + across(sized[member]) + NODE_GAP, -NODE_GAP));
    }
    bandSize.set(band, Math.max(size, 0));
  }
  const bandStart = new Map<string, number>();
  let cursor = MARGIN;
  bands.forEach((band, position) => {
    const path = bandPath.get(band)!;
    const previous = position ? bandPath.get(bands[position - 1])! : [];
    let shared = 0;
    while (shared < path.length && shared < previous.length && path[shared] === previous[shared]) shared++;
    const opening = shared < path.length ? padOf(path[shared]) + GROUP_LABEL : 0;
    if (position) {
      const closing = shared < previous.length ? padOf(previous[shared]) : 0;
      cursor += Math.max(NODE_GAP, 12 + closing + opening);
    } else cursor += opening;
    bandStart.set(band, cursor);
    cursor += bandSize.get(band)!;
  });

  const crossCenter = new Array<number>(sized.length).fill(0);
  const place = () => {
    for (const band of bands) {
      for (let level = 0; level < ranks; level++) {
        const members = cells.get(cellKey(band, level)) ?? [];
        const used = members.reduce((total, member) => total + across(sized[member]) + NODE_GAP, -NODE_GAP);
        let offset = bandStart.get(band)! + (bandSize.get(band)! - used) / 2;
        for (const member of members) {
          crossCenter[member] = offset + across(sized[member]) / 2;
          offset += across(sized[member]) + NODE_GAP;
        }
      }
    }
  };
  place();
  for (let sweep = 0; sweep < 6; sweep++) {
    for (const [, members] of cells) {
      const score = new Map(members.map(member => {
        const neighbours = sweep % 2 ? outgoing[member] : incoming[member];
        const values = neighbours.length ? neighbours : [...incoming[member], ...outgoing[member]];
        return [member, values.length ? values.reduce((total, other) => total + crossCenter[other], 0) / values.length : crossCenter[member]];
      }));
      members.sort((a, b) => subgroup(a).localeCompare(subgroup(b)) || score.get(a)! - score.get(b)! || a - b);
    }
    place();
  }

  const rankSize = new Array<number>(ranks).fill(0);
  sized.forEach((node, position) => { rankSize[rank[position]] = Math.max(rankSize[rank[position]], along(node)); });
  const rankStart: number[] = [];
  let offset = MARGIN + GROUP_LABEL + Math.max(GROUP_PAD * 2, ...parsed.groups.map(group => padOf(group.id)));
  const reverse = parsed.direction === "BT" || parsed.direction === "RL";
  const order = [...rankSize.keys()];
  if (reverse) order.reverse();
  for (const level of order) {
    rankStart[level] = offset;
    offset += rankSize[level] + (horizontal ? RANK_GAP_LR : RANK_GAP_TB);
  }

  const nodes: LaidOutNode[] = sized.map((node, position) => {
    const main = rankStart[rank[position]] + (rankSize[rank[position]] - along(node)) / 2;
    const cross = crossCenter[position] - across(node) / 2;
    return { ...node, x: horizontal ? main : cross, y: horizontal ? cross : main };
  });
  const byId = new Map(nodes.map(node => [node.id, node]));

  const groups: LaidOutGroup[] = parsed.groups.map(group => {
    const depth = depthOf(group.id);
    const members = nodes.filter(node => node.groups.includes(group.id));
    if (!members.length) return { ...group, depth, x: 0, y: 0, width: 0, height: 0 };
    const padding = padOf(group.id);
    const left = Math.min(...members.map(node => node.x)) - padding;
    const top = Math.min(...members.map(node => node.y)) - padding - GROUP_LABEL;
    const right = Math.max(...members.map(node => node.x + node.width)) + padding;
    const bottom = Math.max(...members.map(node => node.y + node.height)) + padding;
    return { ...group, depth, x: left, y: top, width: right - left, height: bottom - top };
  }).filter(group => group.width > 0).sort((a, b) => a.depth - b.depth);

  const pairCount = new Map<string, number>();
  const edges: LaidOutEdge[] = parsed.edges.map(edge => {
    const source = byId.get(edge.source)!;
    const target = byId.get(edge.target)!;
    const pair = [edge.source, edge.target].sort().join("\u0000");
    const ordinal = pairCount.get(pair) ?? 0;
    pairCount.set(pair, ordinal + 1);
    const bend = ordinal === 0 ? 0 : (ordinal % 2 ? 1 : -1) * Math.ceil(ordinal / 2) * 22;
    if (source === target) {
      const x = source.x + source.width;
      const y = source.y + source.height / 2;
      return { ...edge, path: `M ${x} ${y - 8} C ${x + 44} ${y - 30}, ${x + 44} ${y + 30}, ${x} ${y + 8}`, labelX: x + 40, labelY: y };
    }
    const sc = { x: source.x + source.width / 2, y: source.y + source.height / 2 };
    const tc = { x: target.x + target.width / 2, y: target.y + target.height / 2 };
    const clip = (node: LaidOutNode, from: { x: number; y: number }, to: { x: number; y: number }) => {
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const scale = Math.min(dx ? (node.width / 2) / Math.abs(dx) : Infinity, dy ? (node.height / 2) / Math.abs(dy) : Infinity);
      return { x: from.x + dx * scale, y: from.y + dy * scale };
    };
    const start = clip(source, sc, tc);
    const end = clip(target, tc, sc);
    const length = Math.hypot(end.x - start.x, end.y - start.y) || 1;
    const normal = { x: -(end.y - start.y) / length, y: (end.x - start.x) / length };
    const pull = Math.min(60, length / 3);
    const axis = horizontal ? { x: Math.sign(end.x - start.x) || 1, y: 0 } : { x: 0, y: Math.sign(end.y - start.y) || 1 };
    const c1 = { x: start.x + axis.x * pull + normal.x * bend, y: start.y + axis.y * pull + normal.y * bend };
    const c2 = { x: end.x - axis.x * pull + normal.x * bend, y: end.y - axis.y * pull + normal.y * bend };
    const labelX = 0.125 * start.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * end.x;
    const labelY = 0.125 * start.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * end.y;
    const round = (value: number) => Math.round(value * 10) / 10;
    return { ...edge, labelX: round(labelX), labelY: round(labelY),
      path: `M ${round(start.x)} ${round(start.y)} C ${round(c1.x)} ${round(c1.y)}, ${round(c2.x)} ${round(c2.y)}, ${round(end.x)} ${round(end.y)}` };
  });

  const extentX = Math.max(MARGIN, ...nodes.map(node => node.x + node.width), ...groups.map(group => group.x + group.width), ...edges.map(edge => edge.labelX + 120));
  const extentY = Math.max(MARGIN, ...nodes.map(node => node.y + node.height), ...groups.map(group => group.y + group.height), ...edges.map(edge => edge.labelY + 20));
  const minX = Math.min(0, ...groups.map(group => group.x - MARGIN));
  const minY = Math.min(0, ...groups.map(group => group.y - MARGIN));
  const shift = (value: number, by: number) => value - by;
  if (minX < 0 || minY < 0) {
    for (const node of nodes) { node.x = shift(node.x, minX); node.y = shift(node.y, minY); }
    for (const group of groups) { group.x = shift(group.x, minX); group.y = shift(group.y, minY); }
    for (const edge of edges) {
      edge.labelX = shift(edge.labelX, minX);
      edge.labelY = shift(edge.labelY, minY);
      edge.path = edge.path.replace(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g, (_, x, y) => `${shift(Number(x), minX)} ${shift(Number(y), minY)}`);
    }
  }
  return { width: Math.ceil(extentX - minX + MARGIN), height: Math.ceil(extentY - minY + MARGIN), nodes, edges, groups, skipped: parsed.skipped };
}

export function previewMermaid(source: string): PreviewLayout {
  return layoutFlowchart(parseMermaidFlowchart(source));
}
