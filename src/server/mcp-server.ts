import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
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

export const APP_URI = "ui://agent-blackbox/app.html";
export const APP_MIME_TYPE = "text/html;profile=mcp-app";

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
      version: "1.1.0",
    },
    {
      capabilities: {
        resources: {},
        tools: {},
      },
    }
  );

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
      title: "Agent Blackbox",
      description:
        "Open the interactive Agent Blackbox Flight Recorder UI to browse local Antigravity, Claude Code, and Codex sessions, inspect redacted timelines, and export shareable standalone HTML replays.",
      inputSchema: {
        agent: AgentFilterEnum.optional().describe("Optional initial agent filter (all, antigravity, claude, codex)"),
        query: z.string().optional().describe("Optional search query for session titles, IDs, or files"),
        sessionId: z.string().optional().describe("Optional session ID or .jsonl path to inspect immediately"),
        limit: z.number().int().min(1).max(100).optional().describe("Max sessions to load (default 40)"),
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
        "Auto-discover local AI coding sessions across Antigravity (~/.gemini/antigravity/brain), Claude Code (~/.claude/projects), and Codex (~/.codex/sessions) with redacted metadata.",
      inputSchema: {
        agent: AgentFilterEnum.optional().describe("Filter by agent: all (default), antigravity, claude, codex"),
        query: z.string().optional().describe("Filter by title, session ID, project, or touched file"),
        limit: z.number().int().min(1).max(100).optional().describe("Maximum sessions to return (default 25)"),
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
        "Parse and redact an Antigravity, Claude Code, Codex, or custom .jsonl session into a step-by-step flight timeline with exact secret & PII redaction counts.",
      inputSchema: {
        sessionIdOrPath: z
          .string()
          .min(1)
          .describe("Session ID (or unique prefix from list_agent_sessions) or absolute/~/ path to a .jsonl file"),
        maxSteps: z.number().int().min(1).max(1000).optional().describe("Maximum timeline steps to return (default 250)"),
        includeSystem: z.boolean().optional().describe("Include system/checkpoint records (default false)"),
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
        "Scrub secrets & PII and export an AI coding session as a single, zero-dependency, XSS-safe interactive HTML flight replay file.",
      inputSchema: {
        sessionIdOrPath: z
          .string()
          .min(1)
          .describe("Session ID (or unique prefix) or path to a .jsonl transcript file"),
        outputPath: z
          .string()
          .optional()
          .describe("Optional output .html path (defaults to <dataDir>/replays/<slug>-replay.html)"),
        title: z.string().optional().describe("Optional custom title for the exported HTML replay"),
        steps: z
          .string()
          .optional()
          .describe("Optional step range spec to export only a focused PR excerpt (e.g. '12-20' or '3,12-18,24')"),
        selectedSteps: z
          .array(z.number().int().min(1))
          .optional()
          .describe("Optional explicit list of 1-based step numbers to include in the HTML replay"),
        fromStep: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Optional 1-based start step index for a range excerpt"),
        toStep: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Optional 1-based end step index for a range excerpt"),
        includeSystem: z.boolean().optional().describe("Include system/checkpoint events (default false)"),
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

  // ─── APP-ONLY TOOLS (visibility: ["app"]) ──────────────────────────────────

  server.registerTool(
    "app_list_sessions",
    {
      title: "App: List Agent Sessions",
      description: "Internal UI tool to refresh and filter discovered local agent sessions.",
      inputSchema: {
        agent: AgentFilterEnum.optional(),
        query: z.string().optional(),
        limit: z.number().int().min(1).max(150).optional(),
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

  server.registerTool(
    "app_inspect_session",
    {
      title: "App: Inspect Agent Session",
      description: "Internal UI tool to inspect a session timeline with secret redaction.",
      inputSchema: {
        sessionIdOrPath: z.string().min(1),
        maxSteps: z.number().int().min(1).max(1000).optional(),
        includeSystem: z.boolean().optional(),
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

  server.registerTool(
    "app_export_replay",
    {
      title: "App: Export Standalone HTML Replay",
      description: "Internal UI tool to export a redacted standalone HTML replay file.",
      inputSchema: {
        sessionIdOrPath: z.string().min(1),
        outputPath: z.string().optional(),
        title: z.string().optional(),
        steps: z.string().optional(),
        selectedSteps: z.array(z.number().int().min(1)).optional(),
        fromStep: z.number().int().min(1).optional(),
        toStep: z.number().int().min(1).optional(),
        includeSystem: z.boolean().optional(),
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
