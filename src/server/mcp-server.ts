import fs from "node:fs";
import path from "node:path";
import { McpServer, type RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getUiCapability } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import type {
  AgentFilter,
  BlackboxDashboardPayload,
  ExportReplayResult,
  InspectedSession,
  SessionSummary,
} from "../shared/types.js";
import {
  exportSessionReplay,
  formatBytes,
  formatDuration,
  getReplaysDir,
} from "./exporter.js";
import { redactDisplayPath } from "./redactor.js";
import {
  inspectSession,
  listSessions,
  type SessionDiscoveryOptions,
} from "./sessions.js";

export const VERSION = "1.1.2";

/** Known MCP App UI hosts whose client name may predate explicit extension capability advertisement. */
const UI_CLIENTS = /\b(?:antigravity|agent-blackbox)\b/i;

export const APP_URI = "ui://agent-blackbox/app.html";
export const APP_MIME_TYPE = "text/html;profile=mcp-app";

/** Public model-callable tools exposed to all MCP clients (including headless/terminal hosts). */
export const PUBLIC_TOOLS = [
  "open_agent_blackbox",
  "list_agent_sessions",
  "inspect_agent_session",
  "export_session_replay",
] as const;

/** Internal UI bridge tools gated default-deny behind MCP Apps UI capability or known UI host name. */
export const APP_TOOLS = [
  "app_list_sessions",
  "app_inspect_session",
  "app_export_replay",
] as const;

const PANE_META: Record<string, unknown> = {
  ui: { resourceUri: APP_URI },
  "com.google.antigravity/ui": {
    entrypoints: [
      { type: "aux_pane", title: "Agent Blackbox" },
      { type: "global", title: "Agent Blackbox" },
    ],
  },
};

const APP_ONLY_META: Record<string, unknown> = {
  ui: { visibility: ["app"] },
};

const AgentFilterEnum = z.enum(["all", "antigravity", "claude", "codex", "custom"]);

export interface CreateServerOptions {
  dataDir?: string;
  appHtmlPath: string;
  discovery?: SessionDiscoveryOptions;
}

function loadAppHtml(appHtmlPath: string): string {
  const override = process.env.AGENT_BLACKBOX_APP_HTML;
  const resolved = override ? path.resolve(override) : appHtmlPath;
  if (fs.existsSync(resolved)) {
    return fs.readFileSync(resolved, "utf8");
  }
  return `<!doctype html><html><body style="font-family:system-ui;padding:24px;"><h2>Agent Blackbox UI not built</h2><p>Run <code>npm run build</code> to generate <code>dist/app.html</code>.</p></body></html>`;
}

function formatSessionListMarkdown(payload: BlackboxDashboardPayload): string {
  const lines: string[] = [];
  lines.push("### Agent Blackbox — Local Coding Sessions");
  lines.push(
    `Discovered **${payload.totalDiscovered}** local sessions (` +
      `Antigravity: ${payload.countsByAgent.antigravity}, ` +
      `Claude Code: ${payload.countsByAgent.claude}, ` +
      `Codex: ${payload.countsByAgent.codex}).`
  );
  lines.push("");

  if (payload.sessions.length === 0) {
    lines.push("No matching sessions found for the current filter.");
  } else {
    for (const s of payload.sessions.slice(0, 15)) {
      const errTag = s.errorCount > 0 ? ` · ⚠ ${s.errorCount} err` : "";
      lines.push(
        `- **[${s.agent}]** \`${s.id}\` — ${s.title}\n` +
          `  ${formatDuration(s.durationSec)} · ${s.stepCount} steps · ${s.toolCallCount} tools · ${s.filesTouched.length} files${errTag}`
      );
    }
  }
  return lines.join("\n");
}

function formatInspectedMarkdown(inspected: InspectedSession): string {
  const { summary, redactions, steps } = inspected;
  const lines: string[] = [];
  lines.push(`### Flight Log: ${summary.title}`);
  lines.push(
    `**Agent:** ${summary.agent} | **ID:** \`${summary.id}\` | **Duration:** ${formatDuration(summary.durationSec)} | **Steps:** ${summary.stepCount} | **Tools:** ${summary.toolCallCount} | **Errors:** ${summary.errorCount}`
  );
  lines.push(
    `**Redaction Shield:** ${redactions.total} item(s) scrubbed (` +
      `${redactions.apiKeys} API keys, ${redactions.tokens} tokens, ${redactions.emails} emails, ${redactions.paths} home paths)`
  );
  if (summary.filesTouched.length > 0) {
    lines.push(
      `**Files Touched (${summary.filesTouched.length}):** ${summary.filesTouched
        .slice(0, 12)
        .map((f) => `\`${f}\``)
        .join(", ")}${summary.filesTouched.length > 12 ? " …" : ""}`
    );
  }
  lines.push("");
  lines.push(`#### Timeline Preview (${steps.length} of ${inspected.totalStepsInFile} steps)`);
  for (const st of steps.slice(0, 20)) {
    const badge = st.isError ? `${st.kind.toUpperCase()} ERROR` : st.kind.toUpperCase();
    const snippet = (st.content || st.toolInput || st.toolOutput || "")
      .replace(/\s+/g, " ")
      .slice(0, 140);
    lines.push(`- **#${st.index} [${badge}] ${st.label}** (+${st.offsetSec}s): ${snippet}`);
  }
  return lines.join("\n");
}

function formatExportMarkdown(res: ExportReplayResult): string {
  const stepsLine =
    res.stepSelectionLabel && res.totalSessionSteps
      ? `- **Steps Exported:** ${res.stepCount} of ${res.totalSessionSteps} (${res.stepSelectionLabel} — PR excerpt)`
      : `- **Steps Exported:** ${res.stepCount}`;

  return [
    `### Standalone HTML Flight Replay Exported`,
    `- **Title:** ${res.title}`,
    `- **Agent:** ${res.agent} (\`${res.sessionId}\`)`,
    `- **Saved to:** \`${res.outputPath}\` (${formatBytes(res.sizeBytes)})`,
    stepsLine,
    `- **Redaction Shield:** ${res.redactions.total} item(s) scrubbed (${res.redactions.apiKeys} API keys, ${res.redactions.tokens} tokens, ${res.redactions.emails} emails, ${res.redactions.paths} home paths)`,
  ].join("\n");
}

function resolveDiscoveryOptions(override?: SessionDiscoveryOptions): SessionDiscoveryOptions {
  return {
    antigravityDir: override?.antigravityDir ?? process.env.AGENT_BLACKBOX_ANTIGRAVITY_DIR,
    claudeDir: override?.claudeDir ?? process.env.AGENT_BLACKBOX_CLAUDE_DIR,
    codexDir: override?.codexDir ?? process.env.AGENT_BLACKBOX_CODEX_DIR,
    homeDir: override?.homeDir,
  };
}

export function createAgentBlackboxServer(options: CreateServerOptions): {
  server: McpServer;
} {
  const discovery = resolveDiscoveryOptions(options.discovery);
  const replaysDir = getReplaysDir(options.dataDir);
  const displayReplaysDir = redactDisplayPath(replaysDir);

  const server = new McpServer(
    {
      name: "agent-blackbox",
      version: VERSION,
    },
    {
      capabilities: {
        resources: {},
        tools: {},
      },
    }
  );

  const appTools: RegisteredTool[] = [];

  // App-only UI bridge tools are default-deny: enabled only when the client
  // advertises MCP Apps UI support (io.modelcontextprotocol/ui), matches a known
  // MCP App host (Antigravity / agent-blackbox), or sets AGENT_BLACKBOX_FORCE_APP_TOOLS=1.
  // Headless and terminal MCP clients (Claude Code, Codex, Cursor, Windsurf, Cline,
  // Glama, etc.) receive only the 4 public tools — preventing internal UI bridge
  // exposure and cutting per-turn tool schema token overhead.
  server.server.oninitialized = () => {
    if (process.env.AGENT_BLACKBOX_FORCE_APP_TOOLS === "1") return;
    const caps = server.server.getClientCapabilities();
    if (getUiCapability(caps)) return;
    const name = server.server.getClientVersion()?.name ?? "";
    if (UI_CLIENTS.test(name)) return;
    for (const t of appTools) t.disable();
  };
  const appTool = ((...args: unknown[]) => {
    const t = (server.registerTool as (...a: unknown[]) => RegisteredTool)(...args);
    appTools.push(t);
    return t;
  }) as typeof server.registerTool;

  // Register self-contained MCP App UI resource
  server.registerResource(
    "agent-blackbox-ui",
    APP_URI,
    {
      title: "Agent Blackbox UI",
      description:
        "Interactive AI coding agent flight recorder with secret redaction, timeline viewer, and one-click HTML replay export",
      mimeType: APP_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    } as Record<string, unknown>,
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: APP_MIME_TYPE,
          text: loadAppHtml(options.appHtmlPath),
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    })
  );

  const buildDashboardPayload = (args?: {
    agent?: AgentFilter;
    query?: string;
    sessionId?: string;
    limit?: number;
  }): BlackboxDashboardPayload => {
    const agentFilter: AgentFilter = args?.agent ?? "all";
    const query = (args?.query ?? "").trim();
    const limit = args?.limit ?? 40;

    const discovered = listSessions({
      ...discovery,
      agent: agentFilter,
      query,
      limit,
    });

    let selectedSession: InspectedSession | null = null;
    let error: string | undefined;

    if (args?.sessionId && args.sessionId.trim()) {
      try {
        selectedSession = inspectSession(args.sessionId.trim(), {
          ...discovery,
          maxSteps: 250,
          maxFieldChars: 8000,
        });
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
    }

    return {
      sessions: discovered.sessions,
      totalDiscovered: discovered.totalDiscovered,
      countsByAgent: discovered.countsByAgent,
      agentFilter,
      query,
      replaysDir: displayReplaysDir,
      scannedRoots: discovered.scannedRoots,
      selectedSession,
      error,
    };
  };

  // 1. Primary UI entrypoint tool (works with `{}`)
  server.registerTool(
    "open_agent_blackbox",
    {
      title: "Open Agent Blackbox UI",
      description:
        "Open the interactive Agent Blackbox Flight Recorder UI pane to visually browse local Antigravity, Claude Code, and Codex sessions, inspect redacted timelines, and export standalone HTML replays. Use when the user asks to open the visual dashboard or inspect sessions interactively; use list_agent_sessions, inspect_agent_session, or export_session_replay instead for headless text queries or programmatic workflows.",
      inputSchema: {
        agent: AgentFilterEnum.optional().describe(
          "Initial coding agent filter: 'all' (default), 'antigravity', 'claude', 'codex', or 'custom'"
        ),
        query: z
          .string()
          .optional()
          .describe(
            "Case-insensitive substring filter matching session titles, IDs, project paths, or touched filenames (default: empty, matches all)"
          ),
        sessionId: z
          .string()
          .optional()
          .describe(
            "Session ID, unique ID prefix, or local .jsonl transcript path to pre-select and inspect immediately on open (default: none)"
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Maximum number of discovered sessions to load into the UI list (integer 1–100, default: 40)"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: PANE_META,
    },
    async (args) => {
      const payload = buildDashboardPayload(args);
      return {
        content: [{ type: "text", text: formatSessionListMarkdown(payload) }],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    }
  );

  // 2. Model tool: list_agent_sessions
  server.registerTool(
    "list_agent_sessions",
    {
      title: "List Local Agent Sessions",
      description:
        "Discover and list redacted summary metadata for local AI coding sessions across Antigravity (~/.gemini/antigravity/brain), Claude Code (~/.claude/projects), and Codex (~/.codex/sessions), including IDs, titles, durations, step/tool/error counts, and touched files. Call this first to find session IDs before calling inspect_agent_session or export_session_replay; use open_agent_blackbox instead when the user wants the interactive UI.",
      inputSchema: {
        agent: AgentFilterEnum.optional().describe(
          "Filter by coding agent source: 'all' (default), 'antigravity', 'claude', 'codex', or 'custom'"
        ),
        query: z
          .string()
          .optional()
          .describe(
            "Case-insensitive substring filter matching session title, ID, project path, or touched file paths (default: empty, no filter)"
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Maximum number of most-recent matching sessions to return (integer 1–100, default: 25)"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const payload = buildDashboardPayload({
        agent: args?.agent,
        query: args?.query,
        limit: args?.limit ?? 25,
      });
      return {
        content: [{ type: "text", text: formatSessionListMarkdown(payload) }],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    }
  );

  // 3. Model tool: inspect_agent_session
  server.registerTool(
    "inspect_agent_session",
    {
      title: "Inspect Agent Session Timeline",
      description:
        "Parse and redact a single local Antigravity, Claude Code, Codex, or custom .jsonl transcript into a step-by-step flight timeline with exact secret and PII redaction counts (API keys, tokens, emails, home paths). Use after list_agent_sessions to inspect tool calls, errors, or message steps in text/JSON; use export_session_replay instead to write a shareable standalone HTML replay file to disk.",
      inputSchema: {
        sessionIdOrPath: z
          .string()
          .min(1)
          .describe(
            "Required non-empty session ID (or unique prefix from list_agent_sessions) or local path (absolute or ~/...) to a .jsonl transcript file"
          ),
        maxSteps: z
          .number()
          .int()
          .min(1)
          .max(1000)
          .optional()
          .describe("Maximum number of timeline steps to return (integer 1–1000, default: 250)"),
        includeSystem: z
          .boolean()
          .optional()
          .describe("Set true to include internal system and checkpoint records in the timeline (default: false)"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const inspected = inspectSession(args.sessionIdOrPath, {
          ...discovery,
          maxSteps: args.maxSteps ?? 250,
          includeSystem: args.includeSystem ?? false,
          maxFieldChars: 10000,
        });
        return {
          content: [{ type: "text", text: formatInspectedMarkdown(inspected) }],
          structuredContent: inspected as unknown as Record<string, unknown>,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to inspect session: ${msg}` }],
        };
      }
    }
  );

  // 4. Model tool: export_session_replay
  server.registerTool(
    "export_session_replay",
    {
      title: "Export Standalone HTML Replay",
      description:
        "Scrub secrets and PII from a local AI coding session and write a single, zero-dependency, XSS-safe standalone HTML flight replay file to disk, optionally filtered to specific steps or ranges for PR reviews and bug reports. Use when the user wants a shareable HTML replay file; use inspect_agent_session instead for read-only timeline inspection without writing files.",
      inputSchema: {
        sessionIdOrPath: z
          .string()
          .min(1)
          .describe(
            "Required non-empty session ID (or unique prefix from list_agent_sessions) or local path (absolute or ~/...) to a .jsonl transcript file"
          ),
        outputPath: z
          .string()
          .optional()
          .describe(
            "Output .html file path, absolute or ~/... (default: <dataDir>/replays/<session-slug>[-steps-...]-replay.html)"
          ),
        title: z
          .string()
          .optional()
          .describe("Custom display title shown in the exported HTML replay header (default: redacted session title)"),
        steps: z
          .string()
          .optional()
          .describe(
            "Comma-separated 1-based step numbers and inclusive ranges to export as a focused excerpt, e.g. '12-20' or '3,12-18,24' (default: all steps)"
          ),
        selectedSteps: z
          .array(z.number().int().min(1))
          .optional()
          .describe(
            "Explicit array of 1-based positive integer step numbers to include, e.g. [2, 5, 6]; combined with steps/fromStep/toStep if provided (default: all steps)"
          ),
        fromStep: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(
            "Inclusive 1-based start step index (integer >= 1) for a contiguous range excerpt (default: 1 when toStep is set)"
          ),
        toStep: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(
            "Inclusive 1-based end step index (integer >= 1) for a contiguous range excerpt (default: last step when fromStep is set)"
          ),
        includeSystem: z
          .boolean()
          .optional()
          .describe(
            "Set true to include internal system and checkpoint events before step selection and HTML export (default: false)"
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const res = exportSessionReplay(args.sessionIdOrPath, {
          ...discovery,
          dataDir: options.dataDir,
          outputPath: args.outputPath,
          title: args.title,
          steps: args.steps,
          selectedSteps: args.selectedSteps,
          fromStep: args.fromStep,
          toStep: args.toStep,
          includeSystem: args.includeSystem ?? false,
        });
        return {
          content: [{ type: "text", text: formatExportMarkdown(res) }],
          structuredContent: res as unknown as Record<string, unknown>,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to export replay: ${msg}` }],
        };
      }
    }
  );

  // ─── APP-ONLY UI BRIDGE TOOLS (default-deny; visibility: ["app"]) ─────────

  appTool(
    "app_list_sessions",
    {
      title: "App: List Agent Sessions",
      description:
        "UI bridge only (never call from autonomous agents; use list_agent_sessions instead): refresh and filter discovered local Antigravity, Claude Code, and Codex sessions for the Agent Blackbox UI.",
      inputSchema: {
        agent: AgentFilterEnum.optional().describe(
          "Filter by coding agent source: 'all' (default), 'antigravity', 'claude', 'codex', or 'custom'"
        ),
        query: z
          .string()
          .optional()
          .describe("Case-insensitive search query matching titles, IDs, projects, or files (default: empty)"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(150)
          .optional()
          .describe("Maximum number of sessions to return for UI rendering (integer 1–150, default: 50)"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const payload = buildDashboardPayload({
        agent: args?.agent,
        query: args?.query,
        limit: args?.limit ?? 50,
      });
      return {
        content: [{ type: "text", text: `${payload.sessions.length} sessions loaded.` }],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    }
  );

  appTool(
    "app_inspect_session",
    {
      title: "App: Inspect Agent Session",
      description:
        "UI bridge only (never call from autonomous agents; use inspect_agent_session instead): load a redacted step-by-step session timeline into the Agent Blackbox UI.",
      inputSchema: {
        sessionIdOrPath: z
          .string()
          .min(1)
          .describe("Required non-empty session ID, unique prefix, or local .jsonl transcript file path"),
        maxSteps: z
          .number()
          .int()
          .min(1)
          .max(1000)
          .optional()
          .describe("Maximum timeline steps to return for UI rendering (integer 1–1000, default: 350)"),
        includeSystem: z
          .boolean()
          .optional()
          .describe("Set true to include internal system and checkpoint records (default: false)"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        const inspected = inspectSession(args.sessionIdOrPath, {
          ...discovery,
          maxSteps: args.maxSteps ?? 350,
          includeSystem: args.includeSystem ?? false,
          maxFieldChars: 12000,
        });
        return {
          content: [{ type: "text", text: `Loaded ${inspected.steps.length} steps.` }],
          structuredContent: inspected as unknown as Record<string, unknown>,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: "text", text: msg }],
        };
      }
    }
  );

  appTool(
    "app_export_replay",
    {
      title: "App: Export Standalone HTML Replay",
      description:
        "UI bridge only (never call from autonomous agents; use export_session_replay instead): export a secret-redacted standalone HTML flight replay triggered from the Agent Blackbox UI.",
      inputSchema: {
        sessionIdOrPath: z
          .string()
          .min(1)
          .describe("Required non-empty session ID, unique prefix, or local .jsonl transcript file path"),
        outputPath: z
          .string()
          .optional()
          .describe("Output .html file path, absolute or ~/... (default: <dataDir>/replays/<session-slug>[-steps-...]-replay.html)"),
        title: z
          .string()
          .optional()
          .describe("Custom display title for the exported HTML replay (default: redacted session title)"),
        steps: z
          .string()
          .optional()
          .describe("Comma-separated 1-based step numbers or ranges, e.g. '12-20' or '3,12-18,24' (default: all steps)"),
        selectedSteps: z
          .array(z.number().int().min(1))
          .optional()
          .describe("Explicit array of 1-based positive integer step numbers to include (default: all steps)"),
        fromStep: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Inclusive 1-based start step index (integer >= 1) for a range excerpt"),
        toStep: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Inclusive 1-based end step index (integer >= 1) for a range excerpt"),
        includeSystem: z
          .boolean()
          .optional()
          .describe("Set true to include internal system and checkpoint events before export (default: false)"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        const res = exportSessionReplay(args.sessionIdOrPath, {
          ...discovery,
          dataDir: options.dataDir,
          outputPath: args.outputPath,
          title: args.title,
          steps: args.steps,
          selectedSteps: args.selectedSteps,
          fromStep: args.fromStep,
          toStep: args.toStep,
          includeSystem: args.includeSystem ?? false,
        });
        return {
          content: [{ type: "text", text: `Exported replay to ${res.outputPath}` }],
          structuredContent: res as unknown as Record<string, unknown>,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: "text", text: msg }],
        };
      }
    }
  );

  return { server };
}

export type { SessionSummary };
