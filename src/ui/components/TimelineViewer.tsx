import React, { useEffect, useMemo, useState } from "react";
import {
  AlertOctagon,
  ArrowLeft,
  Bot,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FolderOpen,
  Layers,
  Loader2,
  Scissors,
  Search,
  Terminal,
  User,
  Wrench,
  X,
} from "lucide-react";
import type {
  AgentKind,
  ExportReplayResult,
  InspectedSession,
  TimelineStep,
} from "../../shared/types.js";
import { RedactionBadge } from "./RedactionBadge.js";

interface TimelineViewerProps {
  session: InspectedSession;
  loading: boolean;
  exporting: boolean;
  exportResult: ExportReplayResult | null;
  includeSystem: boolean;
  canOpenFile: boolean;
  onBack: () => void;
  onExport: (opts?: { outputPath?: string; selectedSteps?: number[] }) => void;
  onToggleSystem: (next: boolean) => void;
  onOpenExportedFile?: (filePath: string) => void;
}

type TimelineFilter = "all" | "user" | "tool" | "error";

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return `${m}m ${String(remS).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return `${h}h ${String(remM).padStart(2, "0")}m`;
}

function formatOffset(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return `+${String(m).padStart(2, "0")}:${String(remS).padStart(2, "0")}`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return `+${h}:${String(remM).padStart(2, "0")}:${String(remS).padStart(2, "0")}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function agentLabel(agent: AgentKind): string {
  switch (agent) {
    case "antigravity":
      return "Antigravity";
    case "claude":
      return "Claude Code";
    case "codex":
      return "Codex";
    default:
      return "Custom JSONL";
  }
}

function formatSelectedLabel(stepNumbers: number[]): string {
  const sorted = Array.from(new Set(stepNumbers)).sort((a, b) => a - b);
  if (sorted.length === 0) return "";
  if (sorted.length === 1) return `Step #${sorted[0]}`;
  const ranges: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    const curr = sorted[i];
    if (curr === prev + 1) {
      prev = curr;
    } else {
      ranges.push(start === prev ? `${start}` : `${start}–${prev}`);
      start = curr;
      prev = curr;
    }
  }
  ranges.push(start === prev ? `${start}` : `${start}–${prev}`);
  return `Steps ${ranges.join(", ")}`;
}

const StepIcon: React.FC<{ step: TimelineStep }> = ({ step }) => {
  if (step.isError || step.kind === "error") return <AlertOctagon size={13} />;
  if (step.kind === "user") return <User size={13} />;
  if (step.kind === "tool") return <Wrench size={13} />;
  if (step.kind === "assistant") return <Bot size={13} />;
  return <Terminal size={13} />;
};

export const TimelineViewer: React.FC<TimelineViewerProps> = ({
  session,
  loading,
  exporting,
  exportResult,
  includeSystem,
  canOpenFile,
  onBack,
  onExport,
  onToggleSystem,
  onOpenExportedFile,
}) => {
  const [filter, setFilter] = useState<TimelineFilter>("all");
  const [search, setSearch] = useState("");
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [expandAll, setExpandAll] = useState(false);
  const [expandedBlocks, setExpandedBlocks] = useState<Record<string, boolean>>({});
  const [showCustomPath, setShowCustomPath] = useState(false);
  const [customOutputPath, setCustomOutputPath] = useState("");
  const [copiedPath, setCopiedPath] = useState(false);
  const [selectedStepSet, setSelectedStepSet] = useState<Set<number>>(() => new Set());
  const [lastAnchorStep, setLastAnchorStep] = useState<number | null>(null);

  const { summary, steps, redactions } = session;

  // Reset step selection when switching to a different session
  useEffect(() => {
    setSelectedStepSet(new Set());
    setLastAnchorStep(null);
  }, [summary.id]);

  const selectedStepsSorted = useMemo(
    () => Array.from(selectedStepSet).sort((a, b) => a - b),
    [selectedStepSet]
  );

  const selectedLabel = useMemo(
    () => formatSelectedLabel(selectedStepsSorted),
    [selectedStepsSorted]
  );

  const counts = useMemo(() => {
    let user = 0;
    let tool = 0;
    let error = 0;
    for (const st of steps) {
      if (st.kind === "user") user += 1;
      if (st.kind === "tool") tool += 1;
      if (st.kind === "error" || st.isError) error += 1;
    }
    return { all: steps.length, user, tool, error };
  }, [steps]);

  const visibleSteps = useMemo(() => {
    const q = search.trim().toLowerCase();
    return steps.filter((st) => {
      if (filter === "user" && st.kind !== "user") return false;
      if (filter === "tool" && st.kind !== "tool") return false;
      if (filter === "error" && st.kind !== "error" && !st.isError) return false;
      if (selectedFile && !(st.filesTouched ?? []).includes(selectedFile)) return false;
      if (q) {
        const hay = [
          st.label,
          st.content,
          st.thinking ?? "",
          st.toolName ?? "",
          st.toolInput ?? "",
          st.toolOutput ?? "",
          ...(st.filesTouched ?? []),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [steps, filter, search, selectedFile]);

  const isBlockOpen = (key: string, defaultOpen = false): boolean => {
    if (key in expandedBlocks) return expandedBlocks[key];
    return expandAll || defaultOpen;
  };

  const toggleBlock = (key: string, defaultOpen = false) => {
    setExpandedBlocks((prev) => ({
      ...prev,
      [key]: !(key in prev ? prev[key] : expandAll || defaultOpen),
    }));
  };

  const handleToggleExpandAll = () => {
    const next = !expandAll;
    setExpandAll(next);
    setExpandedBlocks({});
  };

  const handleToggleStep = (stepIndex: number, shiftKey: boolean) => {
    setSelectedStepSet((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastAnchorStep !== null) {
        const visibleIds = visibleSteps.map((s) => s.index);
        const a = visibleIds.indexOf(lastAnchorStep);
        const b = visibleIds.indexOf(stepIndex);
        if (a !== -1 && b !== -1) {
          const [lo, hi] = a < b ? [a, b] : [b, a];
          for (let i = lo; i <= hi; i++) {
            next.add(visibleIds[i]);
          }
          return next;
        }
      }
      if (next.has(stepIndex)) {
        next.delete(stepIndex);
      } else {
        next.add(stepIndex);
      }
      return next;
    });
    setLastAnchorStep(stepIndex);
  };

  const handleSelectAroundErrors = (radius = 2) => {
    const next = new Set<number>();
    for (let i = 0; i < steps.length; i++) {
      if (steps[i].isError || steps[i].kind === "error") {
        const lo = Math.max(0, i - radius);
        const hi = Math.min(steps.length - 1, i + radius);
        for (let j = lo; j <= hi; j++) {
          next.add(steps[j].index);
        }
      }
    }
    setSelectedStepSet(next);
    setLastAnchorStep(null);
  };

  const handleSelectVisible = () => {
    setSelectedStepSet(new Set(visibleSteps.map((s) => s.index)));
    setLastAnchorStep(null);
  };

  const handleClearSelection = () => {
    setSelectedStepSet(new Set());
    setLastAnchorStep(null);
  };

  const triggerExport = (onlySelected: boolean) => {
    const outputPath = showCustomPath ? customOutputPath.trim() || undefined : undefined;
    onExport({
      outputPath,
      selectedSteps: onlySelected && selectedStepsSorted.length > 0 ? selectedStepsSorted : undefined,
    });
  };

  const handleCopyPath = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedPath(true);
      window.setTimeout(() => setCopiedPath(false), 1800);
    } catch {
      // Clipboard may be restricted in sandboxed frame
    }
  };

  return (
    <div className="abx-timeline-view">
      <div className="abx-timeline-nav">
        <button type="button" className="abx-back-btn" onClick={onBack}>
          <ArrowLeft size={14} />
          Sessions
        </button>

        <div className="abx-nav-actions">
          <button
            type="button"
            className="abx-btn abx-btn-ghost"
            onClick={() => setShowCustomPath((v) => !v)}
            title="Set custom export file path"
          >
            <FolderOpen size={13} />
            Custom Path
          </button>
          {selectedStepsSorted.length > 0 ? (
            <>
              <button
                type="button"
                className="abx-btn abx-btn-secondary"
                disabled={exporting}
                onClick={() => triggerExport(false)}
                title="Export all steps in this session"
              >
                <Download size={13} />
                Export Full
              </button>
              <button
                type="button"
                className="abx-btn abx-btn-primary"
                disabled={exporting}
                onClick={() => triggerExport(true)}
                title={`Export focused PR excerpt (${selectedLabel})`}
              >
                {exporting ? (
                  <Loader2 size={13} className="abx-spin" />
                ) : (
                  <Scissors size={13} />
                )}
                Export Selected Steps ({selectedStepsSorted.length})
              </button>
            </>
          ) : (
            <button
              type="button"
              className="abx-btn abx-btn-primary"
              disabled={exporting}
              onClick={() => triggerExport(false)}
            >
              {exporting ? (
                <Loader2 size={13} className="abx-spin" />
              ) : (
                <Download size={13} />
              )}
              Export Shareable HTML Replay
            </button>
          )}
        </div>
      </div>

      {showCustomPath && (
        <div className="abx-custom-export-bar">
          <input
            type="text"
            className="abx-input"
            value={customOutputPath}
            onChange={(e) => setCustomOutputPath(e.target.value)}
            placeholder="Optional output path, e.g. ~/Desktop/pr-replay.html (leave empty for default)"
          />
          <button
            type="button"
            className="abx-btn abx-btn-primary"
            disabled={exporting}
            onClick={() => triggerExport(selectedStepsSorted.length > 0)}
          >
            {selectedStepsSorted.length > 0
              ? `Save Selected (${selectedStepsSorted.length})`
              : "Save HTML"}
          </button>
        </div>
      )}

      {exportResult && exportResult.sessionId === summary.id && (
        <div className="abx-export-success" role="status">
          <div className="abx-export-success-head">
            <CheckCircle2 size={16} />
            <span>
              {exportResult.stepSelectionLabel && exportResult.totalSessionSteps
                ? `Focused PR excerpt saved (${exportResult.stepSelectionLabel} · ${exportResult.stepCount} of ${exportResult.totalSessionSteps} steps, `
                : `Standalone HTML replay saved (${exportResult.stepCount} steps, `}
              {formatBytes(exportResult.sizeBytes)},{" "}
              {exportResult.redactions.total} secrets &amp; paths redacted)
            </span>
          </div>
          <div className="abx-export-path-row">
            <code className="abx-export-path">{exportResult.outputPath}</code>
            <div className="abx-export-path-btns">
              <button
                type="button"
                className="abx-btn abx-btn-ghost abx-btn-xs"
                onClick={() => void handleCopyPath(exportResult.outputPath)}
              >
                {copiedPath ? <Check size={12} /> : <Copy size={12} />}
                {copiedPath ? "Copied" : "Copy"}
              </button>
              {canOpenFile && onOpenExportedFile && (
                <button
                  type="button"
                  className="abx-btn abx-btn-ghost abx-btn-xs"
                  onClick={() => onOpenExportedFile(exportResult.outputPath)}
                >
                  <ExternalLink size={12} />
                  Open File
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      <section className="abx-detail-hero">
        <div className="abx-detail-kicker">
          <span className={`abx-agent-badge agent-${summary.agent}`}>
            {agentLabel(summary.agent)}
          </span>
          <span className="abx-mono-muted">ID: {summary.id}</span>
          {summary.projectName && (
            <span className="abx-project-tag">{summary.projectName}</span>
          )}
          {summary.model && <span className="abx-mono-muted">{summary.model}</span>}
        </div>

        <h2 className="abx-detail-title">{summary.title}</h2>

        <div className="abx-kpi-grid">
          <div className="abx-kpi">
            <span className="abx-kpi-label">
              <Clock size={11} /> Duration
            </span>
            <strong>{formatDuration(summary.durationSec)}</strong>
          </div>
          <div className="abx-kpi">
            <span className="abx-kpi-label">
              <Layers size={11} /> Steps
            </span>
            <strong>{summary.stepCount}</strong>
          </div>
          <div className="abx-kpi">
            <span className="abx-kpi-label">
              <Wrench size={11} /> Tools
            </span>
            <strong>{summary.toolCallCount}</strong>
          </div>
          <div className={`abx-kpi ${summary.errorCount > 0 ? "is-error" : ""}`}>
            <span className="abx-kpi-label">
              <AlertOctagon size={11} /> Errors
            </span>
            <strong>{summary.errorCount}</strong>
          </div>
          <div className="abx-kpi">
            <span className="abx-kpi-label">
              <FileCode2 size={11} /> Files
            </span>
            <strong>{summary.filesTouched.length}</strong>
          </div>
        </div>

        <RedactionBadge redactions={redactions} />

        {summary.filesTouched.length > 0 && (
          <div className="abx-files-strip">
            <div className="abx-files-strip-head">
              <span>Files Touched ({summary.filesTouched.length})</span>
              {selectedFile && (
                <button
                  type="button"
                  className="abx-link-btn"
                  onClick={() => setSelectedFile(null)}
                >
                  Clear file filter
                </button>
              )}
            </div>
            <div className="abx-files-pills">
              {summary.filesTouched.map((file) => (
                <button
                  key={file}
                  type="button"
                  className={`abx-file-pill ${selectedFile === file ? "is-active" : ""}`}
                  onClick={() => setSelectedFile((prev) => (prev === file ? null : file))}
                  title={`Filter timeline by ${file}`}
                >
                  {file}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      <div className="abx-timeline-toolbar">
        <div className="abx-filter-pills" role="tablist">
          {(
            [
              ["all", `All (${counts.all})`],
              ["user", `User (${counts.user})`],
              ["tool", `Tools (${counts.tool})`],
              ["error", `Errors (${counts.error})`],
            ] as Array<[TimelineFilter, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={filter === id}
              className={`abx-pill-tab ${filter === id ? "is-active" : ""}`}
              onClick={() => setFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="abx-timeline-tools">
          <div className="abx-search-wrap abx-search-sm">
            <Search size={13} />
            <input
              type="search"
              className="abx-search-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter timeline…"
            />
          </div>
          <label className="abx-checkbox-label">
            <input
              type="checkbox"
              checked={includeSystem}
              onChange={(e) => onToggleSystem(e.target.checked)}
            />
            System
          </label>
          <button
            type="button"
            className="abx-btn abx-btn-ghost abx-btn-xs"
            onClick={handleToggleExpandAll}
          >
            {expandAll ? "Collapse All" : "Expand All"}
          </button>
        </div>
      </div>

      <div className="abx-selection-bar" aria-label="PR excerpt step selection">
        <div className="abx-selection-left">
          <Scissors size={13} className="abx-selection-icon" />
          {selectedStepsSorted.length > 0 ? (
            <span className="abx-selection-summary">
              <strong>{selectedStepsSorted.length}</strong> selected ({selectedLabel})
            </span>
          ) : (
            <span className="abx-selection-hint">
              Select steps for a focused PR replay (Shift+click for a range)
            </span>
          )}
        </div>
        <div className="abx-selection-actions">
          {counts.error > 0 && (
            <button
              type="button"
              className="abx-btn abx-btn-ghost abx-btn-xs"
              onClick={() => handleSelectAroundErrors(2)}
              title="Select every error step plus 2 surrounding calls before and after"
            >
              <AlertOctagon size={12} />
              Around Errors (&plusmn;2)
            </button>
          )}
          <button
            type="button"
            className="abx-btn abx-btn-ghost abx-btn-xs"
            onClick={handleSelectVisible}
            disabled={visibleSteps.length === 0}
          >
            <CheckSquare size={12} />
            Select Visible ({visibleSteps.length})
          </button>
          {selectedStepsSorted.length > 0 && (
            <button
              type="button"
              className="abx-btn abx-btn-ghost abx-btn-xs"
              onClick={handleClearSelection}
            >
              <X size={12} />
              Clear
            </button>
          )}
        </div>
      </div>

      {loading && (
        <div className="abx-inline-loading">
          <Loader2 size={14} className="abx-spin" /> Refreshing flight log…
        </div>
      )}

      {session.truncatedSteps && (
        <div className="abx-info-strip">
          Showing first {steps.length} of {session.totalStepsInFile} steps in the live viewer. Exporting HTML includes up to 1,500 steps.
        </div>
      )}

      <div className="abx-flight-log">
        {visibleSteps.length === 0 ? (
          <div className="abx-empty-card">
            <p className="abx-empty-title">No steps match your current filter</p>
          </div>
        ) : (
          visibleSteps.map((step) => {
            const visualKind = step.isError || step.kind === "error" ? "error" : step.kind;
            const inputKey = `${step.index}:in`;
            const outputKey = `${step.index}:out`;
            const thinkKey = `${step.index}:think`;
            const inputOpen = isBlockOpen(inputKey, false);
            const outputOpen = isBlockOpen(outputKey, Boolean(step.isError));
            const thinkOpen = isBlockOpen(thinkKey, false);
            const isSelected = selectedStepSet.has(step.index);

            return (
              <article
                key={step.index}
                className={`abx-step kind-${visualKind}${isSelected ? " is-selected" : ""}`}
              >
                <div className="abx-step-rail" aria-hidden="true">
                  <span className={`abx-rail-dot dot-${visualKind}`} />
                  <span className="abx-rail-line" />
                </div>

                <div className="abx-step-card">
                  <header className="abx-step-head">
                    <div className="abx-step-head-left">
                      <label
                        className="abx-step-select"
                        title="Select step for PR excerpt (Shift+click for range)"
                        onClick={(e) => {
                          e.preventDefault();
                          handleToggleStep(step.index, e.shiftKey);
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => {}}
                          aria-label={`Select step #${step.index}`}
                        />
                      </label>
                      <span className="abx-step-idx">
                        #{String(step.index).padStart(2, "0")}
                      </span>
                      <span className={`abx-kind-tag tag-${visualKind}`}>
                        <StepIcon step={step} />
                        {step.kind === "tool" && step.isError
                          ? "TOOL ERROR"
                          : step.kind.toUpperCase()}
                      </span>
                      <span className="abx-step-label" title={step.label}>
                        {step.label}
                      </span>
                    </div>
                    <span className="abx-step-offset" title={step.timestamp}>
                      {formatOffset(step.offsetSec)}
                    </span>
                  </header>

                  <div className="abx-step-body">
                    {step.thinking && (
                      <div className="abx-collapsible">
                        <button
                          type="button"
                          className="abx-collapsible-head"
                          onClick={() => toggleBlock(thinkKey, false)}
                        >
                          <span>
                            {thinkOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                            Reasoning Trace
                          </span>
                          <span className="abx-mono-muted">
                            {step.thinking.length.toLocaleString()} chars
                          </span>
                        </button>
                        {thinkOpen && (
                          <pre className="abx-code-block">{step.thinking}</pre>
                        )}
                      </div>
                    )}

                    {step.content && (
                      <div className="abx-step-text">{step.content}</div>
                    )}

                    {step.toolInput && (
                      <div className="abx-collapsible">
                        <button
                          type="button"
                          className="abx-collapsible-head"
                          onClick={() => toggleBlock(inputKey, false)}
                        >
                          <span>
                            {inputOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                            Tool Input{step.toolName ? ` · ${step.toolName}` : ""}
                          </span>
                          <span className="abx-mono-muted">
                            {step.toolInput.length.toLocaleString()} chars
                          </span>
                        </button>
                        {inputOpen && (
                          <pre className="abx-code-block">{step.toolInput}</pre>
                        )}
                      </div>
                    )}

                    {step.toolOutput && (
                      <div
                        className={`abx-collapsible ${step.isError ? "is-error" : ""}`}
                      >
                        <button
                          type="button"
                          className="abx-collapsible-head"
                          onClick={() => toggleBlock(outputKey, Boolean(step.isError))}
                        >
                          <span>
                            {outputOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                            {step.isError ? "Tool Output (Error)" : "Tool Output"}
                          </span>
                          <span className="abx-mono-muted">
                            {step.toolOutput.length.toLocaleString()} chars
                          </span>
                        </button>
                        {outputOpen && (
                          <pre className="abx-code-block">{step.toolOutput}</pre>
                        )}
                      </div>
                    )}

                    {step.filesTouched && step.filesTouched.length > 0 && (
                      <div className="abx-step-files">
                        {step.filesTouched.map((f) => (
                          <span key={f} className="abx-mini-file" title={f}>
                            {f}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </article>
            );
          })
        )}
      </div>
    </div>
  );
};
