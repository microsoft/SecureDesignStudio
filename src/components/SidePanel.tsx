import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import { useUiShell, type InspectorTab } from "../uiShell";
import { inspectorViewLabels, useReviewNavigation, useReviewNavigationLifecycle } from "../reviewNavigation";
import { AllCommentsPanel } from "./AllCommentsPanel";
import { AllDeviationsPanel } from "./AllDeviationsPanel";
import { BoundaryDetails } from "./BoundaryDetails";
import { scenarioDocument } from "../declutterLayout";
import { TextAnnotationDetails } from "./TextAnnotationDetails";
import { ChangesPanel } from "./ChangesPanel";
import { DataModal } from "./DataModal";
import { InspectorSurface } from "./AssistantReviewSurface";
import { DesignAssistantPanel } from "./DesignAssistantPanel";
import { FindingsPanel } from "./FindingsPanel";
import { ReviewOutputs, type Handoff, type OutputRequest, type ReviewOutput } from "./ReviewOutputs";
import { collectFindings, groupFindings, isDecidable } from "../findingsView";
import { EdgeDetails } from "./EdgeDetails";
import { EdgeTable } from "./EdgeTable";
import { NodeDetails } from "./NodeDetails";
import { ScenarioDetails } from "./ScenarioDetails";
import { WorkItemsModal } from "./WorkItemsModal";

const NARROW_MIN_WIDTH = 320;
const DESKTOP_MIN_WIDTH = 500;
const MAX_WIDTH = 720;
const DEFAULT_WIDTH = 500;
const CANVAS_MIN_WIDTH = 240;

function maximumWidth(): number {
  if (window.innerWidth <= 640) return window.innerWidth;
  if (window.innerWidth <= 1024) {
    return Math.min(
      520,
      Math.floor(window.innerWidth * 0.7),
      window.innerWidth - CANVAS_MIN_WIDTH,
    );
  }
  return Math.min(
    MAX_WIDTH,
    Math.floor(window.innerWidth * 0.55),
    window.innerWidth - CANVAS_MIN_WIDTH,
  );
}

function minimumWidth(): number {
  const preferredWidth =
    window.innerWidth > 700 ? DESKTOP_MIN_WIDTH : NARROW_MIN_WIDTH;
  return Math.min(preferredWidth, maximumWidth());
}

function clampWidth(width: number): number {
  return Math.min(maximumWidth(), Math.max(minimumWidth(), width));
}

export function SidePanel() {
  const store = useStore();
  const {
    selection,
    doc,
    activeScenario,
    diffChanges,
    diffFileName,
    setAllCommentsViewOpen,
    setDiffViewOpen,
    assistantFindings,
  } = store;
  const {
    inspectorVisible,
    inspectorWidth,
    inspectorPinned,
    inspectorActiveTab,
    inspectorPresentation,
    inspectorHostRef,
    closeInspector,
    setInspectorWidth,
    setInspectorPinned,
    setInspectorActiveTab,
    focusInspectorTab,
    reviewNavigation,
    openInspector,
  } = useUiShell();
  const assistantTask = inspectorActiveTab === "assistant" || inspectorActiveTab === "design" || inspectorActiveTab === "chat";
  const session = `${store.documentSessionId}:${store.collab.room ?? ""}`;
  const [handoffs, setHandoffs] = useState<{ session: string; byScenario: ReadonlyMap<string, Handoff> } | null>(null);
  const [outputRequest, setOutputRequest] = useState<OutputRequest | null>(null);
  const launcherVisible = useRef(false);
  useLayoutEffect(() => { launcherVisible.current = inspectorVisible && inspectorActiveTab === "assistant"; }, [inspectorVisible, inspectorActiveTab]);
  useLayoutEffect(() => { setHandoffs(null); setOutputRequest(null); }, [session]);
  const keepHandoff = (value: Handoff) => setHandoffs(previous => ({
    session, byScenario: new Map(previous?.session === session ? previous.byScenario : []).set(value.scenarioId, value),
  }));
  const showGeneratedOutput = (kind: ReviewOutput) => {
    if (!launcherVisible.current) return;
    setOutputRequest({ kind });
    openInspector("comments", undefined, { focus: false });
  };
  const { back, dismiss, inspectPreview } = useReviewNavigation();
  useReviewNavigationLifecycle();
  const previousNavigationRef = useRef(reviewNavigation.revision);
  const returnPoint = reviewNavigation.returns.at(-1);
  const [inspectorExpanded, setInspectorExpanded] = useState(false);
  const expandButtonRef = useRef<HTMLButtonElement>(null);
  const expandButtonFocusedRef = useRef(false);
  const tabsRef = useRef(new Map<InspectorTab, HTMLButtonElement | null>());
  tabsRef.current = new Map();

  useLayoutEffect(() => {
    const tab = tabsRef.current.get(inspectorActiveTab);
    const strip = tab?.parentElement;
    if (!tab || !strip?.clientWidth) return;
    const target = tab.getBoundingClientRect();
    const bounds = strip.getBoundingClientRect();
    if (target.left < bounds.left) strip.scrollLeft += target.left - bounds.left;
    else if (target.right > bounds.right) strip.scrollLeft += target.right - bounds.right;
  }, [inspectorActiveTab, inspectorVisible, inspectorPresentation]);

  useEffect(() => {
    if ((assistantTask || inspectorActiveTab === "findings" || inspectorActiveTab === "comments" || returnPoint) && window.innerWidth <= 640) setInspectorExpanded(true);
  }, [inspectorActiveTab, returnPoint]);

  const selectionKey = selection
    ? selection.kind === "waypoint"
      ? `waypoint:${selection.edgeId}:${selection.waypointId}`
      : `${selection.kind}:${selection.id}`
    : null;
  const lastSelection = useRef({ key: selectionKey, value: selection });

  useEffect(() => {
    const previous = lastSelection.current;
    lastSelection.current = { key: selectionKey, value: selection };
    if (previousNavigationRef.current !== reviewNavigation.revision) {
      previousNavigationRef.current = reviewNavigation.revision;
      return;
    }
    if (
      // A direct click can select the very same object just previewed from a review.
      (previous.key !== selectionKey || ((inspectorActiveTab === "findings" || reviewNavigation.preview?.canvasTarget) &&
        selection !== null && previous.value !== selection)) &&
      inspectorVisible &&
      inspectorActiveTab !== "edges" &&
      inspectorActiveTab !== "changes" &&
      !inspectorPinned
    ) {
      if (inspectPreview()) return;
      const active = inspectorHostRef.current?.ownerDocument.activeElement;
      const focusWasInInspector = !!active && inspectorHostRef.current?.contains(active);
      setInspectorActiveTab("properties", { automatic: true });
      if (focusWasInInspector) {
        focusInspectorTab("properties");
      }
    }
  }, [
    selectionKey,
    selection,
    inspectorVisible,
    inspectorActiveTab,
    inspectorPinned,
    setInspectorActiveTab,
    reviewNavigation.revision,
  ]);

  useEffect(() => {
    setAllCommentsViewOpen(
      inspectorVisible && inspectorActiveTab === "comments",
    );
    setDiffViewOpen(inspectorVisible && inspectorActiveTab === "changes");
  }, [
    inspectorVisible,
    inspectorActiveTab,
    setAllCommentsViewOpen,
    setDiffViewOpen,
  ]);

  useEffect(() => {
    if (inspectorActiveTab === "changes" && !diffFileName) {
      const focusWasInChanges = inspectorHostRef.current?.ownerDocument.activeElement
        ?.closest("#ps-inspector-tab-changes, #ps-inspector-panel-changes") != null;
      setInspectorActiveTab("properties");
      if (focusWasInChanges) {
        requestAnimationFrame(() =>
          tabsRef.current.get("properties")?.focus(),
        );
      }
    }
  }, [inspectorActiveTab, diffFileName, setInspectorActiveTab]);

  useEffect(() => {
    if (inspectorActiveTab === "deviations" && doc.deviations.length === 0) {
      const focusWasInDeviations =
        inspectorHostRef.current?.ownerDocument.activeElement?.closest(
          "#ps-inspector-tab-deviations, #ps-inspector-panel-deviations",
        ) != null;
      setInspectorActiveTab("properties");
      if (focusWasInDeviations) {
        requestAnimationFrame(() =>
          tabsRef.current.get("properties")?.focus(),
        );
      }
    }
  }, [inspectorActiveTab, doc.deviations.length, setInspectorActiveTab]);

  useEffect(() => {
    const onResize = () => {
      setInspectorWidth(clampWidth(inspectorWidth));
      if (window.innerWidth > 640) {
        setInspectorExpanded(false);
        if (expandButtonFocusedRef.current || document.activeElement === expandButtonRef.current) {
          expandButtonFocusedRef.current = false;
          requestAnimationFrame(() =>
            tabsRef.current.get(inspectorActiveTab)?.focus({ preventScroll: true }),
          );
        }
      } else if (assistantTask || inspectorActiveTab === "findings" || inspectorActiveTab === "comments" || returnPoint) {
        setInspectorExpanded(true);
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [inspectorWidth, inspectorActiveTab, setInspectorWidth, returnPoint]);

  useEffect(() => {
    if (!inspectorVisible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (
        (inspectorHostRef.current?.ownerDocument ?? document).querySelector(
          ".ps-modal-overlay, [data-ps-temporary-surface='true']",
        )
      ) {
        return;
      }
      event.preventDefault();
      closeInspector();
    };
    const owner = inspectorHostRef.current?.ownerDocument ?? document;
    owner.addEventListener("keydown", onKeyDown);
    return () => owner.removeEventListener("keydown", onKeyDown);
  }, [inspectorVisible, inspectorPresentation, closeInspector]);

  const diagramDoc = useMemo(() => scenarioDocument(doc, activeScenario?.id ?? null), [doc, activeScenario]);
  const detail = useMemo(() => {
    if (selection?.kind === "annotation") {
      const annotation = diagramDoc.textAnnotations?.find(item => item.id === selection.id);
      if (annotation) return <TextAnnotationDetails key={annotation.id} annotation={annotation} />;
    }
    if (selection?.kind === "node") {
      const node = diagramDoc.nodes.find((candidate) => candidate.id === selection.id);
      if (node) return <NodeDetails node={node} />;
    } else if (selection?.kind === "edge") {
      const edge = diagramDoc.edges.find((candidate) => candidate.id === selection.id);
      if (edge) return <EdgeDetails edge={edge} />;
    } else if (selection?.kind === "waypoint") {
      const edge = diagramDoc.edges.find(
        (candidate) => candidate.id === selection.edgeId,
      );
      if (edge) {
        return (
          <>
            <div className="ps-waypoint-banner">
              Waypoint selected — press <kbd>Delete</kbd> to remove it.
            </div>
            <EdgeDetails edge={edge} />
          </>
        );
      }
    } else if (selection?.kind === "boundary") {
      const boundary = diagramDoc.boundaries.find(
        (candidate) => candidate.id === selection.id,
      );
      if (boundary) return <BoundaryDetails boundary={boundary} />;
    }
    if (activeScenario) return <ScenarioDetails scenario={activeScenario} />;
    return (
      <div className="ps-details ps-details-empty">
        <p>
          Select or create a scenario from the command bar — all diagram
          nodes and flows must be added inside a scenario. Free text can also
          be added in Show all using Model &gt; New text annotation.
        </p>
      </div>
    );
  }, [selection, diagramDoc, activeScenario]);

  const contextLabel = useMemo(() => {
    if (selection?.kind === "node") {
      return (
        doc.nodes.find((candidate) => candidate.id === selection.id)?.title ||
        "Selected node"
      );
    }
    if (selection?.kind === "edge") {
      return (
        doc.edges.find((candidate) => candidate.id === selection.id)?.title ||
        "Selected edge"
      );
    }
    if (selection?.kind === "boundary") return "Selected boundary";
    if (selection?.kind === "annotation") return "Selected text annotation";
    if (selection?.kind === "waypoint") return "Selected waypoint";
    return activeScenario?.name ?? "Show all scenarios";
  }, [selection, doc.nodes, doc.edges, activeScenario]);

  // Only what still needs triage, so the badge reaches zero when the review is done.
  const findingsCount = useMemo(() => groupFindings(collectFindings(store)
    .filter(finding => !finding.review.decided && isDecidable(finding))).length,
    [doc, store.documentSessionId, assistantFindings, store.assistantAnalysis]);
  const tabs: { id: InspectorTab; label: string; count?: number }[] = [
    { id: "properties", label: "Properties" },
    { id: "findings", label: "Findings", count: findingsCount },
    { id: "edges", label: "Edges", count: activeScenario?.edgeIds.length ?? 0 },
    { id: "comments", label: inspectorViewLabels.comments, count: doc.comments.length },
    ...(doc.deviations.length > 0
      ? [{
          id: "deviations" as const,
          label: "Deviations",
          count: doc.deviations.length,
        }]
      : []),
    ...(diffFileName
      ? [{ id: "changes" as const, label: "Changes", count: diffChanges.length }]
      : []),
    { id: "data", label: "Data", count: doc.data.length },
    { id: "work", label: "Work", count: doc.workItems.length },
    { id: "assistant", label: "AI Assistant" },
    ...(inspectorActiveTab === "design" || inspectorActiveTab === "chat"
      ? [{ id: inspectorActiveTab, label: inspectorViewLabels[inspectorActiveTab] }] : []),
  ];

  const selectTab = (tab: InspectorTab, focus = false) => {
    setInspectorActiveTab(tab);
    if (focus) {
      requestAnimationFrame(() => tabsRef.current.get(tab)?.focus());
    }
  };

  const onTabKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      return;
    }
    event.preventDefault();
    let nextIndex = index;
    if (event.key === "ArrowLeft") {
      nextIndex = (index - 1 + tabs.length) % tabs.length;
    } else if (event.key === "ArrowRight") {
      nextIndex = (index + 1) % tabs.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = tabs.length - 1;
    }
    selectTab(tabs[nextIndex].id, true);
  };

  const onResizeStart = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = inspectorWidth;
    const onMove = (pointerEvent: PointerEvent) => {
      setInspectorWidth(
        clampWidth(startWidth + (startX - pointerEvent.clientX)),
      );
    };
    const onUp = () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
      document.body.classList.remove("ps-resizing-h");
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onUp);
    document.body.classList.add("ps-resizing-h");
  };

  return (
    <InspectorSurface dockWidth={clampWidth(inspectorWidth)}
      className={`${inspectorExpanded ? "ps-inspector-expanded" : ""}${assistantTask ? " ps-inspector-assistant" : ""}${inspectorActiveTab === "findings" ? " ps-inspector-findings" : ""}`}>
      {inspectorPresentation === "docked" && <div
        className="ps-side-resizer"
        onPointerDown={onResizeStart}
        onDoubleClick={() => setInspectorWidth(DEFAULT_WIDTH)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          const delta = event.shiftKey ? 48 : 16;
          setInspectorWidth(
            clampWidth(
              inspectorWidth +
                (event.key === "ArrowLeft" ? delta : -delta),
            ),
          );
        }}
        tabIndex={0}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize inspector"
        aria-valuemin={Math.round(minimumWidth())}
        aria-valuemax={Math.round(maximumWidth())}
        aria-valuenow={Math.round(clampWidth(inspectorWidth))}
        title="Drag or use arrow keys to resize; double-click to reset"
      />}
      <header className="ps-inspector-header">
        <div>
          <h2 id="ps-inspector-title">
            {inspectorActiveTab === "assistant" ? (
              <>
                <span className="ps-assistant-mark" aria-hidden="true">
                  <span>✦</span>
                  <span>✦</span>
                </span>
                AI Assistant
              </>
            ) : (
              inspectorActiveTab === "findings" || inspectorActiveTab === "comments" || assistantTask ? inspectorViewLabels[inspectorActiveTab] : "Inspector"
            )}
          </h2>
          <p>
            {inspectorActiveTab === "assistant"
              ? "Choose a task. Generated outputs open in Review Comment."
              : inspectorActiveTab === "comments" ? "Review outputs and scenario discussions."
              : inspectorActiveTab === "findings" ? "STRIDE evidence. One list, one detail view." : contextLabel}
          </p>
        </div>
        {inspectorPresentation === "docked" && <button
          ref={expandButtonRef}
          type="button"
          className="ps-inspector-icon ps-inspector-expand"
          aria-label={inspectorExpanded ? "Restore inspector size" : "Expand inspector"}
          aria-expanded={inspectorExpanded}
          aria-controls="ps-inspector-panel"
          title={inspectorExpanded ? "Restore inspector size" : "Expand inspector"}
          onClick={() => setInspectorExpanded((expanded) => !expanded)}
          onFocus={() => { expandButtonFocusedRef.current = true; }}
          onBlur={() => {
            // A desktop resize can hide/blur the toggle before the resize event.
            if (window.innerWidth <= 640) expandButtonFocusedRef.current = false;
          }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d={inspectorExpanded ? "M3 5l5 5 5-5" : "M3 11l5-5 5 5"} />
          </svg>
        </button>}
        <button
          type="button"
          className="ps-inspector-icon"
          aria-label={inspectorPinned ? "Unpin inspector tab" : "Pin inspector tab"}
          aria-pressed={inspectorPinned}
          title={
            inspectorPinned
              ? "Allow Properties to follow selection"
              : "Keep the current tab when selection changes"
          }
          onClick={() => setInspectorPinned(!inspectorPinned)}
        >
          {inspectorPinned ? "◆" : "◇"}
        </button>
        <button
          type="button"
          className="ps-inspector-icon"
          aria-label="Close inspector"
          title="Close inspector (Escape)"
          onClick={() => closeInspector()}
        >
          ×
        </button>
      </header>
      <div
        className="ps-inspector-tabs"
        role="tablist"
        aria-label="Inspector views"
      >
        {tabs.map((tab, index) => (
          <button
            key={tab.id}
            ref={(element) => tabsRef.current.set(tab.id, element)}
            type="button"
            role="tab"
            id={`ps-inspector-tab-${tab.id}`}
            aria-selected={inspectorActiveTab === tab.id}
            aria-controls={`ps-inspector-panel-${tab.id}`}
            aria-label={typeof tab.count === "number" ? `${tab.label} (${tab.count})` : tab.label}
            tabIndex={inspectorActiveTab === tab.id ? 0 : -1}
            onClick={() => selectTab(tab.id)}
            onKeyDown={(event) => onTabKeyDown(event, index)}
          >
            {tab.label}
            {typeof tab.count === "number" && (
              <span className="ps-inspector-tab-count">{tab.count}</span>
            )}
          </button>
        ))}
      </div>
      {returnPoint && (
        <div className="ps-review-return" aria-label="Review return navigation">
          <button type="button" onClick={back}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M7 3 2 8l5 5M2 8h12" />
            </svg>
            Back to {returnPoint.tab === "findings" && returnPoint.findingDetail ? "finding" : inspectorViewLabels[returnPoint.tab]}
          </button>
          <button type="button" className="ps-review-return-dismiss" aria-label="Dismiss return navigation"
            title="Stay here and dismiss return navigation" onClick={dismiss}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="m4 4 8 8m0-8-8 8" />
            </svg>
          </button>
        </div>
      )}
      {reviewNavigation.notice && <p className="ps-review-navigation-notice" role="status">{reviewNavigation.notice}</p>}
      <div
        id="ps-inspector-panel"
        className={`ps-inspector-panel${
          assistantTask
            ? " ps-inspector-panel-assistant-active"
            : inspectorActiveTab === "findings" ? " ps-inspector-panel-findings-active" : ""
        }`}
      >
        <section
          id="ps-inspector-panel-properties"
          role="tabpanel"
          tabIndex={-1}
          aria-labelledby="ps-inspector-tab-properties"
          hidden={inspectorActiveTab !== "properties"}
        >
          {detail}
        </section>
        <section
          id="ps-inspector-panel-edges"
          role="tabpanel"
          tabIndex={-1}
          aria-labelledby="ps-inspector-tab-edges"
          hidden={inspectorActiveTab !== "edges"}
        >
          <EdgeTable />
        </section>
        <div className="ps-assistant-host" hidden={!assistantTask}>
          <div className="ps-assistant-surface-body"><DesignAssistantPanel
            visible={inspectorVisible && assistantTask} inspectorClosed={!inspectorVisible}
            onHandoff={keepHandoff} onOutput={showGeneratedOutput}
          /></div>
        </div>
        <section
          id="ps-inspector-panel-findings"
          role="tabpanel"
          tabIndex={-1}
          aria-labelledby="ps-inspector-tab-findings"
          hidden={inspectorActiveTab !== "findings"}
        >
          <FindingsPanel />
        </section>
        <section
          id="ps-inspector-panel-comments"
          role="tabpanel"
          tabIndex={-1}
          aria-labelledby="ps-inspector-tab-comments"
          hidden={inspectorActiveTab !== "comments"}
        >
          <ReviewOutputs handoff={handoffs?.session === session && activeScenario
            ? handoffs.byScenario.get(activeScenario.id) ?? null : null} request={outputRequest} />
          <AllCommentsPanel embedded />
        </section>
        {doc.deviations.length > 0 && (
          <section
            id="ps-inspector-panel-deviations"
            role="tabpanel"
            tabIndex={-1}
            aria-labelledby="ps-inspector-tab-deviations"
            hidden={inspectorActiveTab !== "deviations"}
          >
            <AllDeviationsPanel />
          </section>
        )}
        {diffFileName && (
          <section
            id="ps-inspector-panel-changes"
            role="tabpanel"
            tabIndex={-1}
            aria-labelledby="ps-inspector-tab-changes"
            hidden={inspectorActiveTab !== "changes"}
          >
            <ChangesPanel embedded />
          </section>
        )}
        <section
          id="ps-inspector-panel-data"
          role="tabpanel"
          tabIndex={-1}
          aria-labelledby="ps-inspector-tab-data"
          hidden={inspectorActiveTab !== "data"}
        >
          <DataModal embedded />
        </section>
        <section
          id="ps-inspector-panel-work"
          role="tabpanel"
          tabIndex={-1}
          aria-labelledby="ps-inspector-tab-work"
          hidden={inspectorActiveTab !== "work"}
        >
          <WorkItemsModal embedded />
        </section>
      </div>
    </InspectorSurface>
  );
}
