import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { DesignTurn } from "../../shared/designContract";
import { aiRequestTimeout, COPILOT_DESIGN_MODEL_IDS, COPILOT_STRUCTURED_OUTPUT_HINT } from "../../shared/aiProviders";
import {
  DESIGN_DOCUMENT_EXTENSIONS, MAX_DESIGN_DOCUMENTS, MAX_SOURCE_DIAGRAM_CHARS,
  isDiagramSourceName, type DesignDocument,
} from "../../shared/workflowContract";
import { draftDiagramFromDocuments, runThreatModelDesign } from "../designAssistant";
import { readDesignDocuments } from "../designDocuments";
import { SERVICES } from "../services";
import { useStore } from "../store";
import { useUiShell } from "../uiShell";
import { useAiProvider } from "../aiProvider";
import { useCopilotModel } from "./CopilotModelPicker";
import { DiagramPreview } from "./DiagramPreview";

type Message = DesignTurn & { assumptions?: string[] };
type Source = "describe" | "documents" | "diagram";
type Step = 1 | 2 | 3 | 4;
type DraftNotes = { answer: string; assumptions: string[]; openQuestions: string[] };

const DOCUMENT_ACCEPT = DESIGN_DOCUMENT_EXTENSIONS.join(",");
const DIAGRAM_ACCEPT = DESIGN_DOCUMENT_EXTENSIONS.filter(extension => extension !== ".docx" && extension !== ".pptx").join(",");
const STEPS = ["Source", "Details", "Review", "Build"] as const;
const EXAMPLES = [
  "I need a web server to securely host documents for authenticated users.",
  "A mobile app that syncs health readings to a cloud API and stores them in a database.",
  "An on-premises cluster operator that ingests uploaded files into an analytics store.",
] as const;
const SOURCES: ReadonlyArray<{ id: Source; title: string; text: string; icon: string }> = [
  { id: "describe", icon: "✎", title: "Describe your system", text: "Write a short description. AI builds nodes, flows, data and trust boundaries on the canvas." },
  { id: "documents", icon: "▤", title: "Start from documents", text: "Load design documents or a folder. AI drafts a diagram you review before anything is built." },
  { id: "diagram", icon: "◇", title: "Start from a diagram", text: "Paste or load a Mermaid or PlantUML diagram. Preview it, then build the model from it." },
];

const formatBytes = (bytes: number) => bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB`
  : bytes >= 1_000 ? `${Math.round(bytes / 1_000)} KB` : `${bytes} bytes`;
const FILE_TYPES: Record<string, string> = {
  docx: "Word", pptx: "PowerPoint", md: "Markdown", markdown: "Markdown", txt: "Text",
  mmd: "Mermaid", mermaid: "Mermaid", puml: "PlantUML", plantuml: "PlantUML", uml: "UML",
};
const fileType = (name: string) => FILE_TYPES[name.split(".").pop()?.toLowerCase() ?? ""] ?? "File";
// Folder pickers prefix every name with the chosen folder; show it once instead.
function commonFolder(names: readonly string[]) {
  const first = names[0]?.split("/");
  if (!first || first.length < 2) return "";
  return names.every(name => name.startsWith(`${first[0]}/`)) ? first[0] : "";
}
const isRetryable = (message: string) =>
  message.includes(COPILOT_STRUCTURED_OUTPUT_HINT) || /timed out/i.test(message) || /could not complete or validate/i.test(message);

type Outcome = { answer: string; headline: string; changes: string; details: string; assumptions: string[]; changed: boolean };

export function DesignWizard({ modelChoice, inspectorClosed, onModelChange, onAnalyze }: {
  modelChoice: string; inspectorClosed: boolean; onModelChange: (modelId: string) => void; onAnalyze: () => void;
}) {
  const aiProvider = useAiProvider();
  const model = useCopilotModel(modelChoice);
  const {
    doc, activeScenario, prepareThreatModelDesign, prepareThreatModelDesignPlan, applyThreatModelDesign,
    undo, redo, canUndo, canRedo, setViewMode, filter, clearFilter, setActiveScenarioId,
  } = useStore();
  const { requestFitView, setDiagramPreview, diagramPreview } = useUiShell();
  const [step, setStep] = useState<Step>(1);
  const [source, setSource] = useState<Source | null>(null);
  const [question, setQuestion] = useState("");
  const [instructions, setInstructions] = useState("");
  const [refinement, setRefinement] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [documents, setDocuments] = useState<DesignDocument[]>([]);
  const [skippedDocuments, setSkippedDocuments] = useState<Awaited<ReturnType<typeof readDesignDocuments>>["skipped"]>([]);
  const [diagramSource, setDiagramSource] = useState("");
  const [editingSource, setEditingSource] = useState(false);
  const [draftNotes, setDraftNotes] = useState<DraftNotes | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [retryOffer, setRetryOffer] = useState<{ message: string; id: string; name: string } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const retryRef = useRef<(() => void) | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const filesRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const diagramFileRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scenarioRef = useRef(activeScenario?.id ?? null);
  const createdScenarioRef = useRef<string | null>(null);
  const creationUndoneRef = useRef(false);
  // Scenario that was active before a new design was created, restored on Undo.
  const priorScenarioRef = useRef<string | null>(null);
  const providerRef = useRef(aiProvider.provider);
  const enabled = aiProvider.ready;
  const canRefine = aiProvider.ready && (Boolean(activeScenario) || doc.scenarios.length === 0);
  const greenfieldUndone = step === 4 && createdScenarioRef.current !== null && canRedo &&
    !doc.scenarios.some(scenario => scenario.id === createdScenarioRef.current);
  const [target, setTarget] = useState<"new" | "current">("new");
  const buildsNewScenario = !activeScenario || target === "new";
  const targetChoice = activeScenario && (
    <fieldset className="ps-wizard-target" disabled={busy}>
      <legend>Build into</legend>
      <label><input type="radio" name="ps-design-target" checked={target === "new"} onChange={() => setTarget("new")} />
        New scenario <small>(existing scenarios stay unchanged)</small></label>
      <label><input type="radio" name="ps-design-target" checked={target === "current"} onChange={() => setTarget("current")} />
        Add to “{activeScenario.name}”</label>
    </fieldset>
  );
  const canRequest = enabled && !busy && !model.unavailable;
  const filtered = Object.values(filter).some(Boolean);
  const previewTitle = source === "documents" ? "Diagram drafted from your documents" : "Diagram to build";

  const goTo = (next: Step, preserveOutsideFocus = false) => {
    const previousFocus = headingRef.current?.ownerDocument.activeElement;
    const focusInWizard = headingRef.current?.closest(".ps-wizard")?.contains(previousFocus ?? null);
    setStep(next);
    setError(null);
    requestAnimationFrame(() => {
      // A new step starts at its heading, not wherever the previous step was scrolled.
      rootRef.current?.scrollIntoView?.({ block: "start" });
      const heading = headingRef.current;
      if (!heading) return;
      const { activeElement, body } = heading.ownerDocument;
      if (preserveOutsideFocus && (!focusInWizard || (activeElement !== previousFocus && activeElement !== body))) return;
      heading.focus({ preventScroll: true });
    });
  };
  const offerRetry = (message: string, failedModel: string | undefined, rerun: (modelId: string) => void) => {
    retryRef.current = null;
    setRetryOffer(null);
    if (!model.active || !isRetryable(message)) return;
    const alternate = COPILOT_DESIGN_MODEL_IDS.map(id => model.models?.find(item => item.id === id))
      .find(item => item && item.id !== failedModel);
    if (!alternate) return;
    retryRef.current = () => rerun(alternate.id);
    setRetryOffer({ message, id: alternate.id, name: alternate.name });
  };
  const retryWithAlternate = () => {
    const rerun = retryRef.current;
    if (!rerun || !retryOffer) return;
    onModelChange(retryOffer.id);
    retryRef.current = null;
    setRetryOffer(null);
    setError(null);
    rerun();
  };
  useEffect(() => {
    if (!busy) { setElapsed(0); return; }
    const started = Date.now();
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [busy]);
  const cancelPending = (message?: string) => {
    if (!abortRef.current) return;
    abortRef.current.abort();
    abortRef.current = null;
    setBusy(false);
    if (message) setStatus(message);
  };

  useEffect(() => {
    if (providerRef.current === aiProvider.provider) return;
    providerRef.current = aiProvider.provider;
    if (!messages.length) return;
    setMessages([]);
    setOutcome(null);
    setRefinement("");
    setError(null);
    if (step === 4) setStep(1);
    setStatus("AI provider changed. A new design conversation has started.");
  }, [aiProvider.provider]);
  useEffect(() => {
    const id = activeScenario?.id ?? null;
    if (id === scenarioRef.current) return;
    scenarioRef.current = id;
    cancelPending();
    if (greenfieldUndone || (step === 4 && id !== null && id === createdScenarioRef.current)) return;
    createdScenarioRef.current = null;
    setMessages([]);
    setOutcome(null);
    setRefinement("");
    setError(null);
    if (step === 4) setStep(1);
    setStatus("Scenario changed. A new design conversation has started.");
  }, [activeScenario?.id]);
  useLayoutEffect(() => {
    const justRemoved = greenfieldUndone && !creationUndoneRef.current;
    creationUndoneRef.current = greenfieldUndone;
    const prior = priorScenarioRef.current;
    if (justRemoved && prior && activeScenario?.id !== prior &&
        doc.scenarios.some(scenario => scenario.id === prior)) {
      setActiveScenarioId(prior);
    }
  }, [greenfieldUndone, activeScenario?.id, doc.scenarios, setActiveScenarioId]);
  useLayoutEffect(() => {
    if (inspectorClosed) cancelPending("The pending design request was cancelled when the inspector closed. No pending AI changes were applied.");
  }, [inspectorClosed]);
  useEffect(() => () => { abortRef.current?.abort(); abortRef.current = null; }, []);

  const showPreview = (text = diagramSource) => {
    if (text.trim()) setDiagramPreview({ source: text, title: previewTitle });
  };
  const resetAll = () => {
    cancelPending();
    createdScenarioRef.current = null;
    setStep(1);
    setSource(null);
    setMessages([]);
    setTarget("new");
    setQuestion("");
    setInstructions("");
    setRefinement("");
    setDocuments([]);
    setSkippedDocuments([]);
    setDiagramSource("");
    setDraftNotes(null);
    setOutcome(null);
    setEditingSource(false);
    setError(null);
    setStatus("");
    setDiagramPreview(null);
    requestAnimationFrame(() => headingRef.current?.focus());
  };

  // Builds from a new source create a new scenario; refinements edit the active one.
  const build = async (prompt: string, sourceDiagram?: string, newScenario = false, modelOverride?: string) => {
    if (!prompt || !canRequest || abortRef.current || (!newScenario && !canRefine)) return;
    const priorScenarioId = activeScenario?.id ?? null;
    const modelId = modelOverride ?? model.modelId;
    const finishRequest = aiProvider.beginRequest();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setError(null);
    setStatus("Designing your model…");
    const timer = window.setTimeout(() => controller.abort(), aiRequestTimeout(aiProvider.provider, 180_000, 2));
    try {
      const history = messages.slice(-12).map(({ role, text }) => ({ role, text }));
      // Required in-use guidance is checked before any call; large libraries plan
      // once, then send one scoped design request. Nothing is applied until a
      // validated response is checked against the current model below.
      const { response, expected, scopeNote, coverage } = await runThreatModelDesign({
        question: prompt, history,
        ...(__PS_LOCAL_AI__ ? { provider: aiProvider.provider } : {}),
        ...(modelId ? { modelId } : {}),
        ...(sourceDiagram ? { sourceDiagram } : {}),
        prepareDesign: selection => prepareThreatModelDesign(
          selection?.nodeTypeIds, selection?.protocolIds, selection?.authenticationIds, newScenario),
        preparePlan: () => prepareThreatModelDesignPlan(newScenario),
        signal: controller.signal,
        onStatus: message => { if (abortRef.current === controller) setStatus(message); },
      });
      if (controller.signal.aborted || abortRef.current !== controller) return;
      const applied = applyThreatModelDesign(response, expected);
      if (expected.scenarioId === null && applied.changed) {
        createdScenarioRef.current = applied.scenarioId;
        priorScenarioRef.current = priorScenarioId;
      }
      scenarioRef.current = applied.scenarioId;
      const answer = applied.partial ? applied.warning ?? "Human interaction required; see the canvas annotation." : response.answer;
      setMessages(current => [
        ...current, { role: "user", text: sourceDiagram ? `${prompt} (from a ${sourceDiagram.length}-character diagram)` : prompt },
        { role: "assistant", text: answer, assumptions: applied.partial ? [] : response.assumptions },
      ]);
      const headline = (applied.changed ? `${applied.partial ? "Partial design added for human review." : "Design applied to the diagram."} Undo reverses this entire response.`
        : applied.partial ? "The design still requires human interaction. No additional changes were applied."
        : response.design ? "The requested design already matches the model. No changes were applied."
        : "No model changes were applied. The diagram has not changed.") +
        (applied.warning && !applied.partial ? ` Warning: ${applied.warning}` : "");
      const details = [scopeNote, coverage].map(part => part.trim()).filter(Boolean).join(" ");
      setOutcome({ answer, headline, changes: applied.changed ? applied.summary.trim() : "", details, assumptions: applied.partial ? [] : response.assumptions, changed: applied.changed });
      setStatus("");
      setRefinement("");
      if (applied.changed) {
        const edit = response.design;
        const orderOnly = edit?.edgeOrder != null && !edit.nodes.length && !edit.edges.length &&
          !edit.boundaries.length && !edit.data.length &&
          !edit.remove?.nodeIds.length && !edit.remove?.edgeIds.length && !edit.remove?.boundaryIds.length;
        if (!orderOnly) {
          setDiagramPreview(null);
          setViewMode("graph");
          requestFitView();
        }
      }
      goTo(4, true);
    } catch (cause) {
      if (abortRef.current === controller) {
        const message = controller.signal.aborted ? "The design request timed out. No changes were applied; try a smaller prompt."
          : cause instanceof Error ? cause.message : "The AI design could not be applied. No changes were applied.";
        setStatus("");
        setError(message);
        offerRetry(message, modelId, id => void build(prompt, sourceDiagram, newScenario, id));
      }
    } finally {
      finishRequest();
      window.clearTimeout(timer);
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy(false);
      }
    }
  };

  const loadDocuments = async (list: FileList | null, diagramOnly = false) => {
    const files = list ? Array.from(list) : [];
    if (!files.length || busy) return;
    setError(null);
    setBusy(true);
    setStatus("Reading selected files…");
    if (!diagramOnly) setSkippedDocuments([]);
    try {
      const { documents: loaded, skipped } = await readDesignDocuments(files, diagramOnly);
      if (diagramOnly) {
        if (!loaded.length) {
          setStatus("");
          setError("The selected file is not a supported diagram text file or contains no readable text.");
          return;
        }
        setDiagramSource(loaded[0].text.slice(0, MAX_SOURCE_DIAGRAM_CHARS));
        setStatus(`Loaded ${loaded[0].name}.${loaded[0].text.length > MAX_SOURCE_DIAGRAM_CHARS ? ` Only the first ${MAX_SOURCE_DIAGRAM_CHARS} characters are used.` : ""}`);
        return;
      }
      setDocuments(loaded);
      setSkippedDocuments(skipped);
      setDraftNotes(null);
      setStatus(loaded.length ? `Loaded ${loaded.length} document${loaded.length === 1 ? "" : "s"}.` : "");
      if (!loaded.length) setError(`No readable documents were found. Supported types: ${DESIGN_DOCUMENT_EXTENSIONS.join(", ")}.`);
    } catch (cause) {
      setStatus("");
      setError(cause instanceof Error ? cause.message : "The selected files could not be read.");
    } finally {
      setBusy(false);
      for (const input of [filesRef.current, folderRef.current, diagramFileRef.current]) if (input) input.value = "";
    }
  };

  const draftDiagram = async (modelOverride?: string) => {
    if (!documents.length || !aiProvider.ready || busy || model.unavailable || abortRef.current) return;
    const modelId = modelOverride ?? model.modelId;
    // A single diagram file is reviewed as-is; no AI request is needed to draft it.
    if (documents.length === 1 && isDiagramSourceName(documents[0].name)) {
      const text = documents[0].text.slice(0, MAX_SOURCE_DIAGRAM_CHARS);
      setDiagramSource(text);
      setDraftNotes(null);
      setStatus("The loaded file is already a diagram. Review it, then build the model.");
      showPreview(text);
      goTo(3, true);
      return;
    }
    const finishRequest = aiProvider.beginRequest();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setError(null);
    setStatus("Reading your documents and drafting a Mermaid diagram. This usually takes under a minute…");
    const timer = window.setTimeout(() => controller.abort(), aiRequestTimeout(aiProvider.provider, 180_000));
    try {
      const draft = await draftDiagramFromDocuments({
        question: question.trim() || "Draft a data-flow diagram of the system these documents describe.",
        documents,
        ...(__PS_LOCAL_AI__ ? { provider: aiProvider.provider } : {}),
        ...(modelId ? { modelId } : {}),
      }, controller.signal);
      if (controller.signal.aborted || abortRef.current !== controller) return;
      setDiagramSource(draft.mermaid);
      setDraftNotes({ answer: draft.answer, assumptions: draft.assumptions, openQuestions: draft.openQuestions });
      setEditingSource(false);
      setStatus("Diagram drafted. Nothing was applied to the model yet.");
      setDiagramPreview({ source: draft.mermaid, title: "Diagram drafted from your documents" });
      goTo(3);
    } catch (cause) {
      if (abortRef.current === controller) {
        const message = controller.signal.aborted ? "The diagram request timed out or was stopped. Nothing was applied; try fewer documents."
          : cause instanceof Error ? cause.message : "The diagram could not be drafted. Nothing was applied.";
        setStatus("");
        setError(message);
        offerRetry(message, modelId, id => void draftDiagram(id));
      }
    } finally {
      finishRequest();
      window.clearTimeout(timer);
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy(false);
      }
    }
  };

  const stepState = (index: number) => {
    const number = (index + 1) as Step;
    if (number === 3 && source === "describe") return "skipped";
    return number < step ? "done" : number === step ? "current" : "upcoming";
  };
  const canVisit = (number: Step) => !busy && number < step && !(number === 3 && source === "describe");
  const documentRows = useMemo(() => {
    const encoder = new TextEncoder();
    const folder = commonFolder(documents.map(item => item.name));
    return {
      folder,
      rows: documents.map(item => ({
        key: item.name,
        label: folder ? item.name.slice(folder.length + 1) : item.name,
        type: fileType(item.name),
        bytes: encoder.encode(item.text).length,
      })),
    };
  }, [documents]);
  const documentBytes = documentRows.rows.reduce((total, row) => total + row.bytes, 0);
  const feedback = <>
    {busy && <div className="ps-wizard-progress" role="status">
      <div className="ps-wizard-spinner" aria-hidden="true" />
      <span>{status || "Working…"}</span>
      {elapsed >= 3 && <span className="ps-wizard-elapsed" aria-hidden="true">{elapsed} s</span>}
      {abortRef.current && <button type="button" onClick={() => { cancelPending("Stopped. No pending AI changes were applied."); }}>Stop</button>}
    </div>}
    {!busy && status && <p className="ps-wizard-status" role="status">{status}</p>}
    {error && <div className="ps-assistant-error" role="alert">
      {error}
      {retryOffer?.message === error && <div className="ps-wizard-retry">
        <button type="button" className="ps-wizard-primary" onClick={retryWithAlternate}>Retry with {retryOffer.name}</button>
        <small>Retries the same request with this available model. Nothing is applied until the build succeeds.</small>
      </div>}
    </div>}
  </>;
  // Feedback and navigation stay pinned to the bottom of the panel so the primary action is never below the fold.
  const actions = (buttons: ReactNode) => <div className="ps-wizard-actions">
    {feedback}
    <div className="ps-wizard-nav">{buttons}</div>
  </div>;

  return (
    <div className="ps-wizard" ref={rootRef}>
      <ol className="ps-wizard-steps" aria-label="Design with AI steps">
        {STEPS.map((label, index) => {
          const number = (index + 1) as Step;
          const state = stepState(index);
          return (
            <li key={label} className={`is-${state}`} aria-current={state === "current" ? "step" : undefined}>
              <button type="button" disabled={!canVisit(number)} onClick={() => goTo(number)}
                aria-label={`Step ${number}: ${label}${state === "done" ? " (completed)" : state === "skipped" ? " (not needed)" : ""}`}>
                <span className="ps-wizard-dot" aria-hidden="true">{state === "done" ? "✓" : number}</span>
                <span className="ps-wizard-label">{label}</span>
              </button>
            </li>
          );
        })}
      </ol>

      {!SERVICES.assistant.enabled && <div className="ps-assistant-notice" role="status">{SERVICES.assistant.message}</div>}
      {step === 4 && doc.scenarios.length > 0 && !activeScenario && !greenfieldUndone && <div className="ps-assistant-notice" role="status">
        Select a scenario instead of Show all to refine with AI.
      </div>}

      {step === 1 && <section className="ps-wizard-card" aria-labelledby="ps-wizard-heading">
        <h3 id="ps-wizard-heading" ref={headingRef} tabIndex={-1}>How do you want to start?</h3>
        <p className="ps-wizard-lead">AI proposes a design from what you provide, sent to the selected AI provider.
          You choose whether it becomes a new scenario or is added to the open one, and every build is one undoable change.</p>
        <div className="ps-wizard-sources" role="group" aria-label="Starting point">
          {SOURCES.map(option => (
            <button key={option.id} type="button" className={`ps-wizard-source${source === option.id ? " is-selected" : ""}`}
              disabled={busy} onClick={() => { setSource(option.id); setError(null); goTo(2); }}>
              <span className="ps-wizard-source-icon" aria-hidden="true">{option.icon}</span>
              <span><strong>{option.title}</strong><small>{option.text}</small></span>
            </button>
          ))}
        </div>
        {feedback}
      </section>}

      {step === 2 && source === "describe" && <section className="ps-wizard-card" aria-labelledby="ps-wizard-heading">
        <h3 id="ps-wizard-heading" ref={headingRef} tabIndex={-1}>Describe your system</h3>
        <p className="ps-wizard-lead">Name the users, components, data and constraints. AI selects catalog components and builds the scenario.</p>
        <label htmlFor="ps-design-prompt">What would you like to design or change?</label>
        <textarea id="ps-design-prompt" value={question} maxLength={4000} rows={5} disabled={!enabled || busy}
          placeholder="Describe your system, users, data and constraints"
          onChange={event => setQuestion(event.target.value)}
          onKeyDown={event => {
            if (!event.nativeEvent.isComposing && event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void build(question.trim(), undefined, buildsNewScenario); }
          }} />
        {targetChoice}
        <div className="ps-wizard-chips" aria-label="Example prompts">
          {EXAMPLES.map(example => <button key={example} type="button" disabled={!enabled || busy}
            onClick={() => setQuestion(example)}>{example}</button>)}
        </div>
        {actions(<>
          <button type="button" disabled={busy} onClick={() => goTo(1)}>Back</button>
          <button type="button" className="ps-wizard-primary" disabled={!canRequest || !question.trim()}
            onClick={() => void build(question.trim(), undefined, buildsNewScenario)}>Build design</button>
        </>)}
      </section>}

      {step === 2 && source === "documents" && <section className="ps-wizard-card" aria-labelledby="ps-wizard-heading">
        <h3 id="ps-wizard-heading" ref={headingRef} tabIndex={-1}>Add your design documents</h3>
        <p className="ps-wizard-lead">Word (.docx), PowerPoint (.pptx), Markdown, text, Mermaid or PlantUML. Up to {MAX_DESIGN_DOCUMENTS} files, 10 MB each and 12 MB in total.</p>
        <div className="ps-wizard-drop">
          <button type="button" disabled={busy} onClick={() => filesRef.current?.click()}>Choose files…</button>
          <button type="button" disabled={busy} onClick={() => folderRef.current?.click()}>Choose folder…</button>
          {(documents.length > 0 || skippedDocuments.length > 0) && <button type="button" className="ps-wizard-link" disabled={busy}
            onClick={() => { setDocuments([]); setSkippedDocuments([]); setDraftNotes(null); setError(null); setStatus("Documents cleared."); }}>Clear</button>}
        </div>
        <input ref={filesRef} type="file" multiple hidden accept={DOCUMENT_ACCEPT} aria-label="Design documents"
          onChange={event => void loadDocuments(event.currentTarget.files)} />
        <input ref={folderRef} type="file" multiple hidden aria-label="Design document folder"
          {...{ webkitdirectory: "", directory: "" }}
          onChange={event => void loadDocuments(event.currentTarget.files)} />
        {documents.length > 0 ? <>
          {documentRows.folder && <p className="ps-wizard-note">From folder <strong>{documentRows.folder}</strong></p>}
          <ul className="ps-wizard-files" aria-label="Loaded documents">
            {documentRows.rows.map(row => <li key={row.key}>
              <span aria-hidden="true">▤</span>
              <span className="ps-wizard-file-name">{row.label}</span>
              <small>{row.type} · {formatBytes(row.bytes)}</small>
            </li>)}
            <li className="ps-wizard-files-total">{documents.length} file{documents.length === 1 ? "" : "s"} · {formatBytes(documentBytes)} of text</li>
          </ul>
        </> : <p className="ps-wizard-empty">No documents loaded yet.</p>}
        {skippedDocuments.length > 0 && <details>
          <summary>Skipped {skippedDocuments.length} {skippedDocuments.length === 1 ? "file" : "files"}</summary>
          <ul className="ps-wizard-files" aria-label="Skipped documents">
            {skippedDocuments.map(({ name, reason }) => <li key={name}>
              {documentRows.folder && name.startsWith(`${documentRows.folder}/`) ? name.slice(documentRows.folder.length + 1) : name} — {reason}
            </li>)}
          </ul>
        </details>}
        <label htmlFor="ps-design-focus">Focus (optional)</label>
        <textarea id="ps-design-focus" value={question} maxLength={4000} rows={2} disabled={busy}
          placeholder="For example: only the ingestion pipeline and its storage"
          onChange={event => setQuestion(event.target.value)} />
        <p className="ps-wizard-note">Only text is sent to the selected AI provider. Office images and embedded objects are not included. Nothing changes in the model until you build it.</p>
        {actions(<>
          <button type="button" disabled={busy} onClick={() => goTo(1)}>Back</button>
          <button type="button" className="ps-wizard-primary" disabled={!aiProvider.ready || busy || model.unavailable || !documents.length}
            onClick={() => void draftDiagram()}>Draft diagram with AI</button>
        </>)}
      </section>}

      {step === 2 && source === "diagram" && <section className="ps-wizard-card" aria-labelledby="ps-wizard-heading">
        <h3 id="ps-wizard-heading" ref={headingRef} tabIndex={-1}>Add your diagram</h3>
        <p className="ps-wizard-lead">Paste Mermaid, PlantUML or other UML text, or load it from a file.</p>
        <div className="ps-wizard-drop">
          <button type="button" disabled={busy} onClick={() => diagramFileRef.current?.click()}>Load diagram file…</button>
        </div>
        <input ref={diagramFileRef} type="file" hidden accept={DIAGRAM_ACCEPT} aria-label="Diagram file"
          onChange={event => void loadDocuments(event.currentTarget.files, true)} />
        <label htmlFor="ps-design-diagram">Diagram source</label>
        <textarea id="ps-design-diagram" className="ps-wizard-code" value={diagramSource} maxLength={MAX_SOURCE_DIAGRAM_CHARS} rows={10}
          spellCheck={false} disabled={busy} placeholder={'flowchart LR\n  user[/"User"/] -->|"Upload: HTTPS"| web["Web app"]'}
          onChange={event => setDiagramSource(event.target.value)} />
        {actions(<>
          <button type="button" disabled={busy} onClick={() => goTo(1)}>Back</button>
          <button type="button" className="ps-wizard-primary" disabled={busy || !diagramSource.trim()}
            onClick={() => { setDraftNotes(null); setEditingSource(false); showPreview(); goTo(3); }}>Preview diagram</button>
        </>)}
      </section>}

      {step === 3 && <section className="ps-wizard-card" aria-labelledby="ps-wizard-heading">
        <h3 id="ps-wizard-heading" ref={headingRef} tabIndex={-1}>Review the diagram</h3>
        <p className="ps-wizard-lead">Check components, flows and trust boundaries. Edit the source if anything is wrong. Nothing is in the model yet.</p>
        {draftNotes?.answer && <p className="ps-wizard-summary">{draftNotes.answer}</p>}
        <div className="ps-wizard-toggle" role="group" aria-label="Diagram view">
          <button type="button" aria-pressed={!editingSource} onClick={() => setEditingSource(false)}>Preview</button>
          <button type="button" aria-pressed={editingSource} onClick={() => setEditingSource(true)}>Edit source</button>
          <button type="button" className="ps-wizard-link" disabled={!diagramSource.trim()}
            onClick={() => showPreview()}>{diagramPreview ? "Refresh in main window" : "Open in main window"}</button>
        </div>
        {editingSource
          ? <textarea id="ps-design-review-source" aria-label="Diagram source" className="ps-wizard-code" value={diagramSource}
              maxLength={MAX_SOURCE_DIAGRAM_CHARS} rows={14} spellCheck={false} disabled={busy}
              onChange={event => { setDiagramSource(event.target.value); if (diagramPreview) setDiagramPreview({ source: event.target.value, title: previewTitle }); }} />
          : <DiagramPreview source={diagramSource} title={previewTitle} onExpand={() => showPreview()} />}
        {draftNotes && draftNotes.assumptions.length > 0 && <details className="ps-wizard-details">
          <summary>Assumptions ({draftNotes.assumptions.length})</summary>
          <ul>{draftNotes.assumptions.map((entry, index) => <li key={index}>{entry}</li>)}</ul>
        </details>}
        {draftNotes && draftNotes.openQuestions.length > 0 && <details className="ps-wizard-details" open>
          <summary>Open questions ({draftNotes.openQuestions.length})</summary>
          <ul>{draftNotes.openQuestions.map((entry, index) => <li key={index}>{entry}</li>)}</ul>
        </details>}
        {targetChoice}
        <label htmlFor="ps-design-instructions">Extra instructions for the build (optional)</label>
        <textarea id="ps-design-instructions" value={instructions} maxLength={4000} rows={2} disabled={busy}
          placeholder="For example: treat the upload service as internet-facing"
          onChange={event => setInstructions(event.target.value)} />
        {actions(<>
          <button type="button" disabled={busy} onClick={() => goTo(2)}>Back</button>
          <button type="button" className="ps-wizard-primary" disabled={!canRequest || !diagramSource.trim()}
            onClick={() => void build(instructions.trim() || "Build this scenario from SOURCE_DIAGRAM.", diagramSource.trim(), buildsNewScenario)}>
            Build model
          </button>
        </>)}
      </section>}

      {step === 4 && <section className="ps-wizard-card" aria-labelledby="ps-wizard-heading">
        <h3 id="ps-wizard-heading" ref={headingRef} tabIndex={-1}>
          {greenfieldUndone ? "Design undone" : outcome?.changed ? "Your design is on the canvas" : "Design result"}
        </h3>
        {outcome?.changed && !greenfieldUndone && activeScenario && <>
          <ul className="ps-wizard-stats" aria-label={`Contents of ${activeScenario.name}`}>
            <li><strong>{activeScenario.nodeIds.length}</strong><span>Components</span></li>
            <li><strong>{activeScenario.edgeIds.length}</strong><span>Data flows</span></li>
            <li><strong>{activeScenario.boundaryIds.length}</strong><span>Trust boundaries</span></li>
          </ul>
          <div className="ps-wizard-inline">
            <button type="button" onClick={() => { setViewMode("graph"); requestFitView(); }}>Show whole design</button>
            <button type="button" onClick={onAnalyze}>Continue to AI Analysis</button>
          </div>
        </>}
        {greenfieldUndone ? <p className="ps-wizard-summary">The generated scenario was removed. Use Redo to restore it.</p>
          : outcome && <div className="ps-wizard-summary">
            {outcome.answer && <p className="ps-wizard-answer">{outcome.answer}</p>}
            <p className="ps-wizard-headline">{outcome.headline}</p>
            {outcome.changes && <p className="ps-wizard-changes">{outcome.changes}</p>}
            {outcome.details && <details className="ps-wizard-details">
              <summary>Build details</summary>
              <p>{outcome.details}</p>
            </details>}
          </div>}
        {!!outcome?.assumptions.length && <details className="ps-wizard-details">
          <summary>Design assumptions ({outcome.assumptions.length})</summary>
          <ul>{outcome.assumptions.map((entry, index) => <li key={index}>{entry}</li>)}</ul>
        </details>}
        {filtered && <div className="ps-assistant-notice" role="status">
          Active filters may hide your design.{" "}
          <button type="button" className="ps-wizard-link" onClick={() => { clearFilter(); setViewMode("graph"); requestFitView(); }}>
            Clear filters and show design
          </button>
        </div>}
        <div className="ps-wizard-inline">
          <button type="button" disabled={busy || !canUndo} onClick={() => {
            undo();
            setStatus("Undid the last model change.");
          }}>Undo model change</button>
          <button type="button" disabled={busy || !canRedo} onClick={() => {
            const restoring = greenfieldUndone ? createdScenarioRef.current : null;
            redo();
            if (restoring) setActiveScenarioId(restoring);
            setStatus("Redid the last model change.");
          }}>Redo</button>
        </div>
        <label htmlFor="ps-design-refine">Refine the design</label>
        <textarea id="ps-design-refine" value={refinement} maxLength={4000} rows={3} disabled={!canRefine || busy || greenfieldUndone}
          placeholder="For example: add a WAF in front of the web app and encrypt the database"
          onChange={event => setRefinement(event.target.value)}
          onKeyDown={event => {
            if (!event.nativeEvent.isComposing && event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void build(refinement.trim()); }
          }} />
        {messages.length > 0 && <details className="ps-wizard-details">
          <summary>Conversation ({messages.length / 2} request{messages.length === 2 ? "" : "s"})</summary>
          {messages.map((message, index) => <article key={index} className={`ps-assistant-message is-${message.role}`}>
            <strong>{message.role === "user" ? "You" : "Design with AI"}</strong>
            <p>{message.text}</p>
          </article>)}
        </details>}
        {actions(<>
          <button type="button" disabled={busy} onClick={resetAll}>Start a new design</button>
          <button type="button" className="ps-wizard-primary" disabled={!canRequest || !canRefine || greenfieldUndone || !refinement.trim()}
            onClick={() => void build(refinement.trim())}>Apply refinement</button>
        </>)}
      </section>}
    </div>
  );
}
