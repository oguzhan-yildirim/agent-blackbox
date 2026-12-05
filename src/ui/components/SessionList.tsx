import React from "react";
import {
  AlertTriangle,
  Clock,
  Download,
  FileCode2,
  Layers,
  Loader2,
  Play,
  Wrench,
} from "lucide-react";
import type { AgentKind, SessionSummary } from "../../shared/types.js";

interface SessionListProps {
  sessions: SessionSummary[];
  loading: boolean;
  selectedId: string | null;
  exportingId: string | null;
  onInspect: (session: SessionSummary) => void;
  onExport: (session: SessionSummary) => void;
}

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

function formatRelativeTime(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (Number.isNaN(ms) || ms < 0) return "just now";
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return `${Math.floor(days / 30)}mo ago`;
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
      return "Custom";
  }
}

export const SessionList: React.FC<SessionListProps> = ({
  sessions,
  loading,
  selectedId,
  exportingId,
  onInspect,
  onExport,
}) => {
  if (loading && sessions.length === 0) {
    return (
      <div className="abx-empty-card">
        <Loader2 size={22} className="abx-spin" />
        <p>Scanning local AI coding transcripts…</p>
      </div>
    );
  }

  if (sessions.length === 0) {
    return (
      <div className="abx-empty-card">
        <p className="abx-empty-title">No matching sessions found</p>
        <p className="abx-empty-sub">
          Try clearing filters, switching agents, or loading a custom <code>.jsonl</code> transcript path.
        </p>
      </div>
    );
  }

  return (
    <div className="abx-session-list" role="list">
      {sessions.map((s) => {
        const isSelected = selectedId === s.id;
        const isExporting = exportingId === s.id;

        return (
          <article
            key={`${s.agent}:${s.id}:${s.filePath}`}
            className={`abx-session-card ${isSelected ? "is-selected" : ""}`}
            role="listitem"
          >
            <div className="abx-session-top">
              <div className="abx-session-badges">
                <span className={`abx-agent-badge agent-${s.agent}`}>
                  {agentLabel(s.agent)}
                </span>
                {s.projectName && (
                  <span className="abx-project-tag" title={s.projectName}>
                    {s.projectName}
                  </span>
                )}
                {s.errorCount > 0 && (
                  <span className="abx-error-pill" title={`${s.errorCount} error(s) in session`}>
                    <AlertTriangle size={11} />
                    {s.errorCount}
                  </span>
                )}
              </div>
              <span className="abx-session-age" title={s.updatedAt}>
                {formatRelativeTime(s.updatedAt)}
              </span>
            </div>

            <button
              type="button"
              className="abx-session-title-btn"
              onClick={() => onInspect(s)}
              title="Inspect redacted timeline"
            >
              {s.title}
            </button>

            <div className="abx-session-metrics">
              <span title="Duration">
                <Clock size={12} /> {formatDuration(s.durationSec)}
              </span>
              <span title="Steps">
                <Layers size={12} /> {s.stepCount} steps
              </span>
              <span title="Tool calls">
                <Wrench size={12} /> {s.toolCallCount} tools
              </span>
              <span title="Files touched">
                <FileCode2 size={12} /> {s.filesTouched.length} files
              </span>
            </div>

            {s.filesTouched.length > 0 && (
              <div className="abx-mini-files">
                {s.filesTouched.slice(0, 3).map((file) => {
                  const base = file.split("/").pop() || file;
                  return (
                    <span key={file} className="abx-mini-file" title={file}>
                      {base}
                    </span>
                  );
                })}
                {s.filesTouched.length > 3 && (
                  <span className="abx-mini-file is-more">
                    +{s.filesTouched.length - 3}
                  </span>
                )}
              </div>
            )}

            <div className="abx-session-actions">
              <button
                type="button"
                className="abx-btn abx-btn-primary"
                onClick={() => onInspect(s)}
              >
                <Play size={12} />
                Inspect Timeline
              </button>
              <button
                type="button"
                className="abx-btn abx-btn-secondary"
                disabled={isExporting}
                onClick={() => onExport(s)}
              >
                {isExporting ? (
                  <Loader2 size={12} className="abx-spin" />
                ) : (
                  <Download size={12} />
                )}
                Export Redacted HTML
              </button>
            </div>
          </article>
        );
      })}
    </div>
  );
};
