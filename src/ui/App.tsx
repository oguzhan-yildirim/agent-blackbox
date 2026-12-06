import React, { useCallback, useEffect, useRef, useState } from "react";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { z } from "zod";
import {
  Activity,
  AlertTriangle,
  FileInput,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import type {
  AgentFilter,
  AgentKind,
  BlackboxDashboardPayload,
  ExportReplayResult,
  InspectedSession,
  SessionSummary,
} from "../shared/types.js";
import { SessionList } from "./components/SessionList.js";
import { TimelineViewer } from "./components/TimelineViewer.js";

const DEFAULT_COUNTS: Record<AgentKind, number> = {
  antigravity: 0,
  claude: 0,
  codex: 0,
  custom: 0,
};

const AGENT_TABS: Array<{ id: AgentFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "antigravity", label: "Antigravity" },
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
];

const ToggleAuxPaneResultSchema = z
  .object({
    isError: z.boolean().optional(),
  })
  .passthrough();

export const AppView: React.FC = () => {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [totalDiscovered, setTotalDiscovered] = useState(0);
  const [countsByAgent, setCountsByAgent] = useState<Record<AgentKind, number>>(DEFAULT_COUNTS);
  const [agentFilter, setAgentFilter] = useState<AgentFilter>("all");
  const [queryInput, setQueryInput] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [replaysDir, setReplaysDir] = useState("~/.agent-blackbox/replays");

  const [loading, setLoading] = useState(true);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const [selectedSession, setSelectedSession] = useState<InspectedSession | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [includeSystem, setIncludeSystem] = useState(false);

  const [exportingId, setExportingId] = useState<string | null>(null);
  const [exportResult, setExportResult] = useState<ExportReplayResult | null>(null);

  const [showCustomOpen, setShowCustomOpen] = useState(false);
  const [customFilePath, setCustomFilePath] = useState("");

  const [toast, setToast] = useState<{ text: string; isError?: boolean } | null>(null);
  const receivedInitialRef = useRef(false);

  const showToast = useCallback((text: string, isError = false) => {
    setToast({ text, isError });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const hydrateDashboard = useCallback((payload: BlackboxDashboardPayload) => {
    receivedInitialRef.current = true;
    setSessions(payload.sessions || []);
    setTotalDiscovered(payload.totalDiscovered || 0);
    if (payload.countsByAgent) setCountsByAgent(payload.countsByAgent);
    if (payload.agentFilter) setAgentFilter(payload.agentFilter);
    if (payload.query !== undefined) {
      setQueryInput(payload.query);
      setSubmittedQuery(payload.query);
    }
    if (payload.replaysDir) setReplaysDir(payload.replaysDir);
    if (payload.selectedSession) setSelectedSession(payload.selectedSession);
    setBannerError(payload.error || null);
    setLoading(false);
  }, []);

  const { app, isConnected, error: connectError } = useApp({
    appInfo: { name: "Agent Blackbox", version: "1.1.0" },
    capabilities: {},
    onAppCreated: (createdApp) => {
      createdApp.ontoolinput = (params) => {
        setLoading(true);
        const args = params.arguments as Record<string, unknown> | undefined;
        if (typeof args?.query === "string") {
          setQueryInput(args.query);
          setSubmittedQuery(args.query);
        }
        if (typeof args?.agent === "string") {
          setAgentFilter(args.agent as AgentFilter);
        }
      };
      createdApp.ontoolresult = (result) => {
        const sc = result.structuredContent as unknown as
          | BlackboxDashboardPayload
          | InspectedSession
          | undefined;
        if (sc && "sessions" in sc && Array.isArray(sc.sessions)) {
          hydrateDashboard(sc);
        } else if (sc && "summary" in sc && "steps" in sc) {
          receivedInitialRef.current = true;
          setSelectedSession(sc);
          setLoading(false);
        } else {
          setLoading(false);
        }
      };
      createdApp.ontoolcancelled = () => {
        setLoading(false);
      };
    },
  });

  useHostStyles(app, app?.getHostContext());

  const callTool = useCallback(
    async <T,>(name: string, args: Record<string, unknown>): Promise<T> => {
      if (!app) throw new Error("Not connected to MCP host");
      const res = await app.callServerTool({ name, arguments: args });
      if (res.isError) {
        const errText =
          res.content?.find((c) => c.type === "text")?.text || `Tool ${name} failed`;
        throw new Error(errText);
      }
      return res.structuredContent as unknown as T;
    },
    [app]
  );

  const fetchSessions = useCallback(
    async (overrides?: { agent?: AgentFilter; query?: string }) => {
      if (!app) return;
      const nextAgent = overrides?.agent ?? agentFilter;
      const nextQuery = overrides?.query !== undefined ? overrides.query : submittedQuery;

      setLoading(true);
      setBannerError(null);
      try {
        const payload = await callTool<BlackboxDashboardPayload>("app_list_sessions", {
          agent: nextAgent,
          query: nextQuery,
          limit: 50,
        });
        hydrateDashboard(payload);
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      }
    },
    [app, agentFilter, submittedQuery, callTool, hydrateDashboard]
  );

  // Fallback load if host opens view without replaying toolResult
  useEffect(() => {
    if (!isConnected || !app) return;
    const timer = window.setTimeout(() => {
      if (!receivedInitialRef.current) {
        void fetchSessions({ agent: "all", query: "" });
      }
    }, 450);
    return () => window.clearTimeout(timer);
  }, [isConnected, app, fetchSessions]);

  const handleInspect = useCallback(
    async (sessionIdOrPath: string, withSystem = includeSystem) => {
      if (!app) return;
      setInspectLoading(true);
      setBannerError(null);
      try {
        const inspected = await callTool<InspectedSession>("app_inspect_session", {
          sessionIdOrPath,
          maxSteps: 350,
          includeSystem: withSystem,
        });
        setSelectedSession(inspected);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setBannerError(msg);
        showToast(msg, true);
      } finally {
        setInspectLoading(false);
      }
    },
    [app, includeSystem, callTool, showToast]
  );

  const handleExport = useCallback(
    async (
      sessionIdOrPath: string,
      trackId: string,
      opts?: { outputPath?: string; selectedSteps?: number[] }
    ) => {
      if (!app) return;
      setExportingId(trackId);
      setBannerError(null);
      try {
        const result = await callTool<ExportReplayResult>("app_export_replay", {
          sessionIdOrPath,
          outputPath: opts?.outputPath,
          selectedSteps: opts?.selectedSteps,
          includeSystem,
        });
        setExportResult(result);
        const excerptNote = result.stepSelectionLabel
          ? `${result.stepSelectionLabel} · `
          : "";
        showToast(
          `Saved HTML replay (${excerptNote}${result.redactions.total} secrets/paths redacted) → ${result.displayPath}`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setBannerError(msg);
        showToast(msg, true);
      } finally {
        setExportingId(null);
      }
    },
    [app, includeSystem, callTool, showToast]
  );

  const handleOpenExportedFile = useCallback(
    async (filePath: string) => {
      if (!app) return;
      try {
        const uri = filePath.startsWith("file://") ? filePath : `file://${filePath}`;
        const res = await app.request(
          {
            method: "com.google.antigravity/toggle-aux-pane",
            params: { tabType: "fileView", uri },
          },
          ToggleAuxPaneResultSchema
        );
        if (res.isError) {
          showToast(`Replay saved at ${filePath}`);
        }
      } catch {
        showToast(`Replay saved at ${filePath}`);
      }
    },
    [app, showToast]
  );

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = queryInput.trim();
    setSubmittedQuery(q);
    void fetchSessions({ query: q });
  };

  const handleAgentTab = (next: AgentFilter) => {
    setAgentFilter(next);
    void fetchSessions({ agent: next });
  };

  const handleCustomOpenSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const p = customFilePath.trim();
    if (!p) return;
    setShowCustomOpen(false);
    void handleInspect(p, includeSystem);
  };

  const handleToggleSystem = (next: boolean) => {
    setIncludeSystem(next);
    if (selectedSession) {
      void handleInspect(selectedSession.summary.filePath || selectedSession.summary.id, next);
    }
  };

  const getTabCount = (id: AgentFilter): number => {
    if (id === "all") return totalDiscovered;
    return countsByAgent[id] ?? 0;
  };

  return (
    <div className="abx-shell">
      <header className="abx-topbar">
        <div className="abx-brand">
          <div className="abx-logo-mark" aria-hidden="true">
            <Activity size={17} />
          </div>
          <div>
            <div className="abx-brand-title">
              <h1>Agent Blackbox</h1>
              <span className="abx-rec-pill">
                <span className="abx-rec-dot" />
                FLIGHT RECORDER
              </span>
            </div>
            <p className="abx-brand-sub">
              {totalDiscovered} local session{totalDiscovered === 1 ? "" : "s"} &middot;{" "}
              <ShieldCheck size={12} className="abx-inline-icon" /> Auto secret &amp; PII redaction
            </p>
          </div>
        </div>

        <div className="abx-topbar-actions">
          <button
            type="button"
            className="abx-btn abx-btn-ghost"
            onClick={() => setShowCustomOpen((v) => !v)}
            title="Inspect any custom .jsonl transcript file"
          >
            <FileInput size={13} />
            Open .jsonl
          </button>
          <button
            type="button"
            className="abx-btn abx-btn-ghost"
            disabled={loading}
            onClick={() => void fetchSessions()}
            title="Rescan local transcripts"
          >
            <RefreshCw size={13} className={loading ? "abx-spin" : ""} />
            Refresh
          </button>
        </div>
      </header>

      {showCustomOpen && (
        <form className="abx-custom-open" onSubmit={handleCustomOpenSubmit}>
          <input
            type="text"
            className="abx-input"
            value={customFilePath}
            onChange={(e) => setCustomFilePath(e.target.value)}
            placeholder="Paste path to any .jsonl session file (e.g. ~/path/to/transcript.jsonl)"
          />
          <button type="submit" className="abx-btn abx-btn-primary">
            Inspect
          </button>
          <button
            type="button"
            className="abx-icon-btn"
            onClick={() => setShowCustomOpen(false)}
            aria-label="Close"
          >
            <X size={14} />
          </button>
        </form>
      )}

      {(connectError || bannerError) && (
        <div className="abx-error-banner" role="alert">
          <AlertTriangle size={15} />
          <span>{connectError?.message || bannerError}</span>
          <button
            type="button"
            className="abx-icon-btn"
            onClick={() => setBannerError(null)}
            aria-label="Dismiss error"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {selectedSession ? (
        <TimelineViewer
          session={selectedSession}
          loading={inspectLoading}
          exporting={exportingId === selectedSession.summary.id}
          exportResult={exportResult}
          includeSystem={includeSystem}
          canOpenFile={Boolean(app)}
          onBack={() => setSelectedSession(null)}
          onExport={(exportOpts) =>
            void handleExport(
              selectedSession.summary.filePath || selectedSession.summary.id,
              selectedSession.summary.id,
              exportOpts
            )
          }
          onToggleSystem={handleToggleSystem}
          onOpenExportedFile={(p) => void handleOpenExportedFile(p)}
        />
      ) : (
        <main className="abx-main">
          <div className="abx-controls">
            <div className="abx-agent-tabs" role="tablist" aria-label="Filter by AI coding agent">
              {AGENT_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={agentFilter === tab.id}
                  className={`abx-agent-tab ${agentFilter === tab.id ? "is-active" : ""}`}
                  onClick={() => handleAgentTab(tab.id)}
                >
                  <span>{tab.label}</span>
                  <span className="abx-tab-count">{getTabCount(tab.id)}</span>
                </button>
              ))}
            </div>

            <form className="abx-search-form" onSubmit={handleSearchSubmit}>
              <div className="abx-search-wrap">
                <Search size={14} />
                <input
                  type="search"
                  className="abx-search-input"
                  value={queryInput}
                  onChange={(e) => setQueryInput(e.target.value)}
                  placeholder="Search session titles, IDs, projects, or files…"
                />
                {queryInput && (
                  <button
                    type="button"
                    className="abx-icon-btn"
                    onClick={() => {
                      setQueryInput("");
                      setSubmittedQuery("");
                      void fetchSessions({ query: "" });
                    }}
                    aria-label="Clear search"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
              <button type="submit" className="abx-btn abx-btn-secondary">
                Search
              </button>
            </form>
          </div>

          {inspectLoading && (
            <div className="abx-inline-loading">
              <Loader2 size={14} className="abx-spin" /> Scrubbing secrets and parsing flight timeline…
            </div>
          )}

          {exportResult && !selectedSession && (
            <div className="abx-export-success" role="status">
              <div className="abx-export-success-head">
                <ShieldCheck size={16} />
                <span>
                  Exported <strong>{exportResult.title}</strong> ({exportResult.redactions.total}{" "}
                  secrets/paths scrubbed)
                </span>
              </div>
              <code className="abx-export-path">{exportResult.outputPath}</code>
            </div>
          )}

          <SessionList
            sessions={sessions}
            loading={loading}
            selectedId={null}
            exportingId={exportingId}
            onInspect={(s) => void handleInspect(s.filePath || s.id)}
            onExport={(s) => void handleExport(s.filePath || s.id, s.id)}
          />

          <footer className="abx-footer-note">
            Replays save to <code>{replaysDir}</code> &middot; All exports scrub API keys, tokens,
            emails &amp; local paths before writing HTML.
          </footer>
        </main>
      )}

      {toast && (
        <div className={`abx-toast ${toast.isError ? "is-error" : ""}`} role="status">
          {toast.text}
        </div>
      )}
    </div>
  );
};
