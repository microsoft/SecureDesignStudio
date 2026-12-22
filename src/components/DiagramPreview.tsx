import { useEffect, useId, useMemo, useRef, useState } from "react";
import { previewMermaid, type LaidOutNode, type PreviewLayout } from "../mermaidPreview";
import { useUiShell } from "../uiShell";

function usePreview(source: string): { layout: PreviewLayout | null; error: string | null } {
  return useMemo(() => {
    if (!source.trim()) return { layout: null, error: "There is no diagram source to preview yet." };
    try {
      return { layout: previewMermaid(source), error: null };
    } catch (cause) {
      return { layout: null, error: cause instanceof Error ? cause.message : "This diagram cannot be previewed." };
    }
  }, [source]);
}

function NodeShape({ node }: { node: LaidOutNode }) {
  const { x, y, width, height } = node;
  if (node.shape === "store") {
    const ry = 7;
    return <path className="ps-mmd-shape" d={`M ${x} ${y + ry} A ${width / 2} ${ry} 0 0 1 ${x + width} ${y + ry} V ${y + height - ry} A ${width / 2} ${ry} 0 0 1 ${x} ${y + height - ry} Z M ${x} ${y + ry} A ${width / 2} ${ry} 0 0 0 ${x + width} ${y + ry}`} />;
  }
  if (node.shape === "external") {
    const slant = 12;
    return <polygon className="ps-mmd-shape" points={`${x + slant},${y} ${x + width},${y} ${x + width - slant},${y + height} ${x},${y + height}`} />;
  }
  if (node.shape === "decision") {
    return <polygon className="ps-mmd-shape" points={`${x + width / 2},${y} ${x + width},${y + height / 2} ${x + width / 2},${y + height} ${x},${y + height / 2}`} />;
  }
  if (node.shape === "circle") return <ellipse className="ps-mmd-shape" cx={x + width / 2} cy={y + height / 2} rx={width / 2} ry={height / 2} />;
  return <rect className="ps-mmd-shape" x={x} y={y} width={width} height={height} rx={8} />;
}

export function DiagramSvg({ layout, title, scale = 1, labels = true }: { layout: PreviewLayout; title: string; scale?: number; labels?: boolean }) {
  const markerId = `ps-mmd-arrow-${useId().replace(/:/g, "")}`;
  return (
    <svg className="ps-mmd" role="img" aria-label={`${title}: ${layout.nodes.length} components, ${layout.edges.length} flows, ${layout.groups.length} trust boundaries`}
      viewBox={`0 0 ${layout.width} ${layout.height}`} width={layout.width * scale} height={layout.height * scale}>
      <defs>
        <marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" className="ps-mmd-arrowhead" />
        </marker>
      </defs>
      {layout.groups.map(group => (
        <g key={group.id} className="ps-mmd-group">
          <rect x={group.x} y={group.y} width={group.width} height={group.height} rx={10} />
          <text x={group.x + 10} y={group.y + 16}>{group.label}</text>
        </g>
      ))}
      {layout.edges.map((edge, index) => (
        <path key={index} className={`ps-mmd-edge is-${edge.style}`} d={edge.path}
          markerEnd={edge.arrow ? `url(#${markerId})` : undefined} />
      ))}
      {layout.nodes.map(node => (
        <g key={node.id} className={`ps-mmd-node is-${node.shape}`}>
          <title>{`${node.label} (${node.id})`}</title>
          <NodeShape node={node} />
          <text x={node.x + node.width / 2} y={node.y + node.height / 2 - (node.lines.length - 1) * 8 + (node.shape === "store" ? 4 : 0)}
            textAnchor="middle" dominantBaseline="central">
            {node.lines.map((line, index) => <tspan key={index} x={node.x + node.width / 2} dy={index ? 16 : 0}>{line}</tspan>)}
          </text>
        </g>
      ))}
      {labels && layout.edges.map((edge, index) => edge.label && (
        <g key={index} className="ps-mmd-edge-label">
          <title>{edge.label}</title>
          <text x={edge.labelX} y={edge.labelY} textAnchor="middle" dominantBaseline="central">
            {edge.label.length > 42 ? `${edge.label.slice(0, 41)}…` : edge.label}
          </text>
        </g>
      ))}
    </svg>
  );
}

// Compact preview for the Design with AI review step.
export function DiagramPreview({ source, title, onExpand }: { source: string; title: string; onExpand?: () => void }) {
  const { layout, error } = usePreview(source);
  if (!layout) return <p className="ps-mmd-empty" role="status">{error}</p>;
  return (
    <figure className="ps-mmd-thumb">
      <button type="button" className="ps-mmd-thumb-frame" onClick={onExpand} disabled={!onExpand}
        aria-label={`Open ${title} in the main window`} title="Open in the main window">
        <DiagramSvg layout={layout} title={title} labels={false} />
      </button>
      <figcaption>
        {layout.nodes.length} components · {layout.edges.length} flows · {layout.groups.length} trust boundaries
        {layout.skipped > 0 && ` · ${layout.skipped} unsupported line${layout.skipped === 1 ? "" : "s"} not shown`}
      </figcaption>
    </figure>
  );
}

const ZOOMS = [0.5, 0.67, 0.8, 1, 1.25, 1.5, 2] as const;
const LABEL_MIN_SCALE = 0.5;

// Large read-only preview over the canvas; it is never added to the model.
export function DiagramPreviewOverlay() {
  const { diagramPreview, setDiagramPreview } = useUiShell();
  const { layout, error } = usePreview(diagramPreview?.source ?? "");
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [frame, setFrame] = useState({ width: 0, height: 0 });
  const [rightInset, setRightInset] = useState(0);
  const overlayRef = useRef<HTMLElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  // On narrow screens the docked inspector floats over the canvas; keep the preview beside it.
  useEffect(() => {
    if (!diagramPreview) return;
    const measure = () => {
      const canvas = overlayRef.current?.parentElement?.getBoundingClientRect();
      const inspector = document.querySelector(".ps-inspector.is-docked")?.getBoundingClientRect();
      const overlap = canvas && inspector && inspector.width > 0 && inspector.left < canvas.right && inspector.right > canvas.left
        ? canvas.right - inspector.left : 0;
      setRightInset(Math.max(0, Math.round(overlap)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    const inspector = document.querySelector(".ps-inspector.is-docked");
    if (inspector) observer.observe(inspector);
    if (overlayRef.current?.parentElement) observer.observe(overlayRef.current.parentElement);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, [diagramPreview !== null]);

  useEffect(() => {
    if (!diagramPreview) return;
    setZoom("fit");
  }, [diagramPreview?.source]);
  useEffect(() => {
    if (diagramPreview) closeRef.current?.focus({ preventScroll: true });
  }, [diagramPreview !== null]);
  useEffect(() => {
    const element = frameRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setFrame({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    return () => observer.disconnect();
  }, [diagramPreview !== null]);

  if (!diagramPreview) return null;
  const fit = layout ? Math.min(1.5, Math.max(0.2, Math.min((frame.width - 32) / layout.width, (frame.height - 32) / layout.height))) : 1;
  const scale = zoom === "fit" ? fit : zoom;
  const step = (direction: 1 | -1) => {
    const current = scale;
    const next = direction > 0 ? ZOOMS.find(value => value > current + 0.01) : [...ZOOMS].reverse().find(value => value < current - 0.01);
    setZoom(next ?? (direction > 0 ? ZOOMS[ZOOMS.length - 1] : ZOOMS[0]));
  };

  return (
    <section ref={overlayRef} className="ps-mmd-overlay" role="region" aria-labelledby="ps-mmd-overlay-title"
      style={rightInset ? { right: rightInset + 12 } : undefined}
      onKeyDown={event => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        setDiagramPreview(null);
      }}>
      <header>
        <div>
          <span className="ps-mmd-eyebrow">Draft preview · not in the model yet</span>
          <h2 id="ps-mmd-overlay-title">{diagramPreview.title}</h2>
        </div>
        <div className="ps-mmd-tools" role="group" aria-label="Preview zoom">
          <button type="button" onClick={() => step(-1)} aria-label="Zoom out">−</button>
          <button type="button" onClick={() => setZoom("fit")} aria-pressed={zoom === "fit"}>Fit</button>
          <button type="button" onClick={() => setZoom(1)} aria-pressed={zoom === 1}>100%</button>
          <button type="button" onClick={() => step(1)} aria-label="Zoom in">+</button>
          <button ref={closeRef} type="button" onClick={() => setDiagramPreview(null)}>Close preview</button>
        </div>
      </header>
      <div ref={frameRef} className="ps-mmd-overlay-frame" tabIndex={0} aria-label="Diagram preview">
        {layout ? <DiagramSvg layout={layout} title={diagramPreview.title} scale={scale} labels={scale >= LABEL_MIN_SCALE} />
          : <p className="ps-mmd-empty" role="alert">{error}</p>}
      </div>
      <footer>
        <span className="ps-mmd-legend"><i className="is-external" />External interactor</span>
        <span className="ps-mmd-legend"><i className="is-process" />Process</span>
        <span className="ps-mmd-legend"><i className="is-store" />Data store</span>
        <span className="ps-mmd-legend"><i className="is-boundary" />Trust boundary</span>
        {layout && scale < LABEL_MIN_SCALE && layout.edges.some(edge => edge.label) && <span>Flow labels appear when you zoom in.</span>}
        <span>Review it, then choose <strong>Build model</strong> in the AI Assistant to add it to the canvas.</span>
      </footer>
    </section>
  );
}
