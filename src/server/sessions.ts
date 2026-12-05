import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AgentFilter,
  AgentKind,
  InspectedSession,
  RedactionCounts,
  ScannedRootInfo,
  SessionSummary,
  StepKind,
  TimelineStep,
  TokenUsageSummary,
} from "../shared/types.js";
import {
  SessionRedactor,
  redactDisplayPath,
  redactText,
} from "./redactor.js";

export interface SessionDiscoveryOptions {
  antigravityDir?: string;
  claudeDir?: string;
  codexDir?: string;
  homeDir?: string;
}

export interface ListSessionsOptions extends SessionDiscoveryOptions {
  agent?: AgentFilter;
  query?: string;
  limit?: number;
}

export interface InspectSessionOptions extends SessionDiscoveryOptions {
  maxSteps?: number;
  includeSystem?: boolean;
  maxFieldChars?: number;
}

export interface DiscoveredSessionsResult {
  sessions: SessionSummary[];
  totalDiscovered: number;
  countsByAgent: Record<AgentKind, number>;
  scannedRoots: ScannedRootInfo[];
}

interface CandidateFile {
  id: string;
  agent: AgentKind;
  filePath: string;
  sizeBytes: number;
  mtimeMs: number;
  birthtimeMs: number;
  projectHint?: string;
}

interface RawStep {
  kind: StepKind;
  timestamp: string;
  label: string;
  content: string;
  thinking?: string;
  toolName?: string;
  toolInput?: string;
  toolOutput?: string;
  isError?: boolean;
  status?: string;
  filesTouched: string[];
  tokens?: TokenUsageSummary;
}

const summaryCache = new Map<string, { sig: string; summary: SessionSummary }>();

export function clearSessionCache(): void {
  summaryCache.clear();
}

function getRoots(opts?: SessionDiscoveryOptions): {
  homeDir: string;
  antigravityDir: string;
  claudeDir: string;
  codexDir: string;
} {
  const homeDir = opts?.homeDir ?? os.homedir();
  return {
    homeDir,
    antigravityDir:
      opts?.antigravityDir ?? path.join(homeDir, ".gemini", "antigravity", "brain"),
    claudeDir: opts?.claudeDir ?? path.join(homeDir, ".claude", "projects"),
    codexDir: opts?.codexDir ?? path.join(homeDir, ".codex", "sessions"),
  };
}

function safeStat(p: string): fs.Stats | null {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}

function safeReadDir(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function walkJsonlFiles(dir: string, maxDepth: number, depth = 0): string[] {
  if (depth > maxDepth) return [];
  const entries = safeReadDir(dir);
  const out: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkJsonlFiles(full, maxDepth, depth + 1));
    } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      out.push(full);
    }
  }
  return out;
}

function deriveClaudeProjectName(slug: string): string {
  // Claude project folder slugs look like "-Users-alice-my-project"
  const stripped = slug
    .replace(/^-?(?:Users|home)-[^-]+-?/i, "")
    .replace(/^-+/, "");
  return stripped || slug;
}

function deriveCodexSessionId(filePath: string): string {
  const base = path.basename(filePath, ".jsonl");
  const uuidMatch =
    /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(base);
  return uuidMatch ? uuidMatch[1] : base;
}

function collectCandidateFiles(opts?: SessionDiscoveryOptions): {
  candidates: CandidateFile[];
  countsByAgent: Record<AgentKind, number>;
  scannedRoots: ScannedRootInfo[];
} {
  const roots = getRoots(opts);
  const candidates: CandidateFile[] = [];
  const countsByAgent: Record<AgentKind, number> = {
    antigravity: 0,
    claude: 0,
    codex: 0,
    custom: 0,
  };

  // 1. Antigravity: ~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl
  let agyCount = 0;
  for (const entry of safeReadDir(roots.antigravityDir)) {
    if (!entry.isDirectory()) continue;
    const transcriptPath = path.join(
      roots.antigravityDir,
      entry.name,
      ".system_generated",
      "logs",
      "transcript.jsonl"
    );
    const stat = safeStat(transcriptPath);
    if (!stat || !stat.isFile() || stat.size === 0) continue;
    agyCount += 1;
    candidates.push({
      id: entry.name,
      agent: "antigravity",
      filePath: transcriptPath,
      sizeBytes: stat.size,
      mtimeMs: stat.mtimeMs,
      birthtimeMs: stat.birthtimeMs || stat.mtimeMs,
    });
  }
  countsByAgent.antigravity = agyCount;

  // 2. Claude Code: ~/.claude/projects/*/*.jsonl
  let claudeCount = 0;
  for (const projEntry of safeReadDir(roots.claudeDir)) {
    if (!projEntry.isDirectory()) continue;
    const projDir = path.join(roots.claudeDir, projEntry.name);
    const projectHint = deriveClaudeProjectName(projEntry.name);
    for (const fileEntry of safeReadDir(projDir)) {
      if (!fileEntry.isFile() || !fileEntry.name.endsWith(".jsonl")) continue;
      const full = path.join(projDir, fileEntry.name);
      const stat = safeStat(full);
      if (!stat || !stat.isFile() || stat.size === 0) continue;
      claudeCount += 1;
      candidates.push({
        id: path.basename(fileEntry.name, ".jsonl"),
        agent: "claude",
        filePath: full,
        sizeBytes: stat.size,
        mtimeMs: stat.mtimeMs,
        birthtimeMs: stat.birthtimeMs || stat.mtimeMs,
        projectHint,
      });
    }
  }
  countsByAgent.claude = claudeCount;

  // 3. Codex: ~/.codex/sessions/**/*.jsonl
  let codexCount = 0;
  for (const full of walkJsonlFiles(roots.codexDir, 5)) {
    const stat = safeStat(full);
    if (!stat || !stat.isFile() || stat.size === 0) continue;
    codexCount += 1;
    candidates.push({
      id: deriveCodexSessionId(full),
      agent: "codex",
      filePath: full,
      sizeBytes: stat.size,
      mtimeMs: stat.mtimeMs,
      birthtimeMs: stat.birthtimeMs || stat.mtimeMs,
    });
  }
  countsByAgent.codex = codexCount;

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const scannedRoots: ScannedRootInfo[] = [
    { agent: "antigravity", path: redactDisplayPath(roots.antigravityDir), found: agyCount },
    { agent: "claude", path: redactDisplayPath(roots.claudeDir), found: claudeCount },
    { agent: "codex", path: redactDisplayPath(roots.codexDir), found: codexCount },
  ];

  return { candidates, countsByAgent, scannedRoots };
}

function normalizeTimestamp(raw: unknown): string | null {
  if (typeof raw === "string" && raw.trim()) {
    const ms = Date.parse(raw);
    if (!Number.isNaN(ms)) return new Date(ms).toISOString();
  }
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    return new Date(ms).toISOString();
  }
  return null;
}

function truncateField(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const omitted = text.length - maxChars;
  return `${text.slice(0, maxChars)}\n… [truncated ${omitted.toLocaleString()} chars]`;
}

function formatStructuredValue(val: unknown): string {
  if (val === undefined || val === null) return "";
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        return JSON.stringify(JSON.parse(trimmed), null, 2);
      } catch {
        return val;
      }
    }
    return val;
  }
  try {
    return JSON.stringify(val, null, 2);
  } catch {
    return String(val);
  }
}

const FILE_PATH_KEYS = new Set([
  "path",
  "Path",
  "file_path",
  "filePath",
  "FilePath",
  "TargetFile",
  "target_file",
  "AbsolutePath",
  "absolute_path",
  "NotebookPath",
  "notebook_path",
  "DestinationPath",
  "SourcePath",
  "SearchPath",
  "DirectoryPath",
  "filename",
  "file",
  "trackingPath",
]);

function looksLikePath(value: string): boolean {
  const s = value.trim();
  if (!s || s.length > 320 || s.includes("\n")) return false;
  if (/^https?:\/\//i.test(s)) return false;
  if (s.startsWith("/") || s.startsWith("~/") || s.startsWith("./") || s.startsWith("../")) {
    return true;
  }
  if (/^[A-Za-z]:\\/.test(s)) return true;
  // Relative file path like src/server/index.ts
  if (/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/.test(s)) return true;
  return false;
}

function extractFilesFromValue(val: unknown, out: Set<string>, depth = 0): void {
  if (depth > 5 || val === null || val === undefined || out.size >= 100) return;

  if (typeof val === "string") {
    // Check if JSON-encoded args
    const trimmed = val.trim();
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        extractFilesFromValue(JSON.parse(trimmed), out, depth + 1);
        return;
      } catch {
        // fall through to patch scan
      }
    }
    // Check apply_patch headers
    const patchMatches = val.matchAll(/\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+([^\r\n]+)/g);
    for (const m of patchMatches) {
      if (m[1]?.trim()) out.add(m[1].trim());
    }
    return;
  }

  if (Array.isArray(val)) {
    for (const item of val) {
      extractFilesFromValue(item, out, depth + 1);
    }
    return;
  }

  if (typeof val === "object") {
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (typeof v === "string" && FILE_PATH_KEYS.has(k) && looksLikePath(v)) {
        out.add(v.trim());
      } else if (typeof v === "object" || (typeof v === "string" && (k === "arguments" || k === "input" || k === "patch"))) {
        extractFilesFromValue(v, out, depth + 1);
      }
    }
  }
}

function extractTextFromBlocks(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block === "string") {
      parts.push(block);
    } else if (block && typeof block === "object") {
      const b = block as Record<string, unknown>;
      if (typeof b.text === "string") {
        parts.push(b.text);
      } else if (typeof b.content === "string") {
        parts.push(b.content);
      }
    }
  }
  return parts.join("\n").trim();
}

function cleanPromptTitle(raw: string): string {
  let text = raw.trim();
  // Strip Antigravity subagent wrapper header if present anywhere near start
  const msgMatch = /\[Message\][^\n]*?\bcontent=([\s\S]+)/.exec(text);
  if (msgMatch && msgMatch[1]) {
    text = msgMatch[1].trim();
  }
  // Remove leading XML tags such as <USER_REQUEST>, <SYSTEM_MESSAGE>, etc.
  text = text.replace(/<\/?[A-Z_][A-Z0-9_-]*>/g, " ");
  // Collapse markdown headings & whitespace
  text = text.replace(/^#+\s*/gm, "").replace(/\s+/g, " ").trim();
  if (text.length > 110) {
    text = `${text.slice(0, 107).trimEnd()}…`;
  }
  return text;
}

function isBoilerplateUserMessage(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith("<environment_context>")) return true;
  if (trimmed.startsWith("# AGENTS.md instructions")) return true;
  if (trimmed.startsWith("<permissions instructions>")) return true;
  if (trimmed.startsWith("<collaboration_mode>")) return true;
  if (trimmed.startsWith("<turn_aborted>")) return true;
  return false;
}

function detectErrorInToolOutput(output: string): boolean {
  if (!output) return false;
  const head = output.slice(0, 600);
  if (/\bCommand exited with code [1-9]\d*\b/i.test(head)) return true;
  if (/^\s*Error:/m.test(head)) return true;
  if (/"isError"\s*:\s*true/i.test(head)) return true;
  return false;
}

function detectAgentFromPathAndLines(
  filePath: string,
  parsedSample: Record<string, unknown>[],
  hint?: AgentKind
): AgentKind {
  if (hint && hint !== "custom") return hint;
  const normalized = filePath.replace(/\\/g, "/");
  if (normalized.includes("/.gemini/antigravity/brain/")) return "antigravity";
  if (normalized.includes("/.claude/projects/")) return "claude";
  if (normalized.includes("/.codex/sessions/")) return "codex";

  for (const obj of parsedSample) {
    if (
      obj.type === "PLANNER_RESPONSE" ||
      obj.type === "USER_INPUT" ||
      obj.source === "USER_EXPLICIT"
    ) {
      return "antigravity";
    }
    if (obj.type === "session_meta" || obj.type === "response_item") {
      return "codex";
    }
    if (
      (obj.type === "user" || obj.type === "assistant") &&
      typeof obj.sessionId === "string" &&
      obj.message &&
      typeof obj.message === "object"
    ) {
      return "claude";
    }
  }
  return "custom";
}

const CLAUDE_SKIP_TYPES = new Set([
  "tools-used",
  "derived-from",
  "queue-operation",
  "api-request",
  "api-request-blob",
  "api-request-shape",
  "atis-latch",
  "data-flow-incomplete",
  "data-flow-records",
  "file-history-snapshot",
  "last-prompt",
  "attachment",
  "cost-state",
  "progress",
  "summary",
]);

interface ParseInternalResult {
  summary: SessionSummary;
  steps: TimelineStep[];
  redactions: RedactionCounts;
  totalStepsInFile: number;
  truncatedSteps: boolean;
}

export function parseSessionFile(
  filePath: string,
  opts?: {
    agentHint?: AgentKind;
    sessionIdHint?: string;
    projectHint?: string;
    maxSteps?: number;
    includeSystem?: boolean;
    maxFieldChars?: number;
  }
): ParseInternalResult {
  const stat = fs.statSync(filePath);
  const rawText = fs.readFileSync(filePath, "utf8");
  const lines = rawText.split(/\r?\n/);

  const parsedObjects: Record<string, unknown>[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        parsedObjects.push(obj as Record<string, unknown>);
      }
    } catch {
      // Tolerate truncated trailing JSONL lines gracefully
    }
  }

  const agent = detectAgentFromPathAndLines(
    filePath,
    parsedObjects.slice(0, 20),
    opts?.agentHint
  );

  const rawSteps: RawStep[] = [];
  const pendingAgyTools: RawStep[] = [];
  const toolStepByCallId = new Map<string, RawStep>();
  const globalFiles = new Set<string>();

  let discoveredId = opts?.sessionIdHint;
  let projectName = opts?.projectHint;
  let modelName: string | undefined;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheReadTokens = 0;
  let hasTokens = false;
  let firstTsMs: number | null = null;
  let lastTsMs: number | null = null;

  const fallbackIso = new Date(stat.mtimeMs).toISOString();

  const recordTimestamp = (ts: string | null): string => {
    if (ts) {
      const ms = Date.parse(ts);
      if (!Number.isNaN(ms)) {
        if (firstTsMs === null || ms < firstTsMs) firstTsMs = ms;
        if (lastTsMs === null || ms > lastTsMs) lastTsMs = ms;
      }
      return ts;
    }
    return fallbackIso;
  };

  for (const obj of parsedObjects) {
    const ts = recordTimestamp(
      normalizeTimestamp(obj.created_at ?? obj.timestamp ?? obj.time)
    );

    if (typeof obj.sessionId === "string" && !discoveredId) {
      discoveredId = obj.sessionId;
    }
    if (typeof obj.cwd === "string" && !projectName) {
      projectName = path.basename(obj.cwd);
    }

    // ─── FORMAT 1: ANTIGRAVITY ───────────────────────────────────────────────
    if (
      obj.type === "USER_INPUT" ||
      obj.type === "PLANNER_RESPONSE" ||
      obj.type === "GENERIC" ||
      obj.type === "ERROR_MESSAGE" ||
      obj.type === "SYSTEM_MESSAGE" ||
      obj.type === "CHECKPOINT"
    ) {
      const type = String(obj.type);
      const status = typeof obj.status === "string" ? obj.status : undefined;

      if (type === "USER_INPUT") {
        pendingAgyTools.length = 0;
        const content = typeof obj.content === "string" ? obj.content : formatStructuredValue(obj.content);
        if (content.trim()) {
          rawSteps.push({
            kind: "user",
            timestamp: ts,
            label: "User Prompt",
            content,
            status,
            filesTouched: [],
          });
        }
        continue;
      }

      if (type === "PLANNER_RESPONSE") {
        pendingAgyTools.length = 0;
        const tokens: TokenUsageSummary = {};
        if (typeof obj.input_tokens === "number") {
          tokens.input = obj.input_tokens;
          totalInputTokens += obj.input_tokens;
          hasTokens = true;
        }
        if (typeof obj.output_tokens === "number") {
          tokens.output = obj.output_tokens;
          totalOutputTokens += obj.output_tokens;
          hasTokens = true;
        }
        if (typeof obj.cache_read_tokens === "number") {
          tokens.cacheRead = obj.cache_read_tokens;
          totalCacheReadTokens += obj.cache_read_tokens;
          hasTokens = true;
        }

        const thinking = typeof obj.thinking === "string" && obj.thinking.trim() ? obj.thinking : undefined;
        const content = typeof obj.content === "string" ? obj.content : "";
        const toolCalls = Array.isArray(obj.tool_calls) ? obj.tool_calls : [];

        if (content.trim() || (thinking && toolCalls.length === 0)) {
          rawSteps.push({
            kind: status === "ERROR" ? "error" : "assistant",
            timestamp: ts,
            label: status === "ERROR" ? "Model Error" : "Agent Reply",
            content: content.trim() || (typeof obj.error === "string" ? obj.error : ""),
            thinking,
            isError: status === "ERROR" || Boolean(obj.error),
            status,
            filesTouched: [],
            tokens: Object.keys(tokens).length > 0 ? tokens : undefined,
          });
        }

        let attachedThinking = Boolean(content.trim());
        for (const tc of toolCalls) {
          if (!tc || typeof tc !== "object") continue;
          const tcObj = tc as Record<string, unknown>;
          const toolName = String(tcObj.name ?? tcObj.tool_name ?? "tool_call");
          const toolArgs = tcObj.args ?? tcObj.arguments ?? tcObj.input;
          const stepFiles = new Set<string>();
          extractFilesFromValue(toolArgs, stepFiles);
          for (const f of stepFiles) globalFiles.add(f);

          const step: RawStep = {
            kind: "tool",
            timestamp: ts,
            label: toolName,
            content: "",
            thinking: !attachedThinking ? thinking : undefined,
            toolName,
            toolInput: formatStructuredValue(toolArgs),
            status,
            filesTouched: [...stepFiles],
            tokens: !attachedThinking && Object.keys(tokens).length > 0 ? tokens : undefined,
          };
          attachedThinking = true;
          rawSteps.push(step);
          pendingAgyTools.push(step);
        }

        if (status === "ERROR" && typeof obj.error === "string" && !content.trim()) {
          rawSteps.push({
            kind: "error",
            timestamp: ts,
            label: "Planner Error",
            content: obj.error,
            isError: true,
            status,
            filesTouched: [],
          });
        }
        continue;
      }

      if (type === "GENERIC") {
        const output = typeof obj.content === "string" ? obj.content : formatStructuredValue(obj.content);
        const isErr = status === "ERROR" || Boolean(obj.error) || detectErrorInToolOutput(output);
        const pending = pendingAgyTools.shift();
        if (pending) {
          pending.toolOutput = output || (typeof obj.error === "string" ? obj.error : "");
          if (isErr) pending.isError = true;
          if (status) pending.status = status;
        } else if (output.trim() || obj.error) {
          rawSteps.push({
            kind: isErr ? "error" : "tool",
            timestamp: ts,
            label: isErr ? "Tool Error" : "Tool Output",
            content: isErr ? (typeof obj.error === "string" ? obj.error : output) : "",
            toolName: "tool_output",
            toolOutput: output,
            isError: isErr,
            status,
            filesTouched: [],
          });
        }
        continue;
      }

      if (type === "ERROR_MESSAGE") {
        const errMsg =
          typeof obj.error === "string"
            ? obj.error
            : typeof obj.content === "string"
              ? obj.content
              : formatStructuredValue(obj.error ?? obj.content);
        rawSteps.push({
          kind: "error",
          timestamp: ts,
          label: "Error",
          content: errMsg || "Unknown error",
          isError: true,
          status,
          filesTouched: [],
        });
        continue;
      }

      if (type === "SYSTEM_MESSAGE" || type === "CHECKPOINT") {
        const content = typeof obj.content === "string" ? obj.content : "";
        if (content.trim()) {
          rawSteps.push({
            kind: "system",
            timestamp: ts,
            label: type === "CHECKPOINT" ? "Checkpoint" : "System Event",
            content,
            status,
            filesTouched: [],
          });
        }
        continue;
      }
    }

    // ─── FORMAT 2: CLAUDE CODE ───────────────────────────────────────────────
    if (typeof obj.type === "string" && CLAUDE_SKIP_TYPES.has(obj.type)) {
      continue;
    }

    if (obj.type === "file-history-delta") {
      if (typeof obj.trackingPath === "string" && looksLikePath(obj.trackingPath)) {
        globalFiles.add(obj.trackingPath);
      }
      continue;
    }

    if (obj.type === "system" && typeof obj.subtype === "string") {
      // Skip verbose hook summaries unless there is an explicit hook error
      if (Array.isArray(obj.hookErrors) && obj.hookErrors.length > 0) {
        rawSteps.push({
          kind: "error",
          timestamp: ts,
          label: `Hook Error (${obj.subtype})`,
          content: formatStructuredValue(obj.hookErrors),
          isError: true,
          filesTouched: [],
        });
      }
      continue;
    }

    if ((obj.type === "user" || obj.type === "assistant") && obj.message && typeof obj.message === "object") {
      const msg = obj.message as Record<string, unknown>;
      if (typeof msg.model === "string" && !modelName) {
        modelName = msg.model;
      }
      const usage = msg.usage as Record<string, unknown> | undefined;
      if (usage && typeof usage === "object") {
        if (typeof usage.input_tokens === "number") {
          totalInputTokens += usage.input_tokens;
          hasTokens = true;
        }
        if (typeof usage.output_tokens === "number") {
          totalOutputTokens += usage.output_tokens;
          hasTokens = true;
        }
        if (typeof usage.cache_read_input_tokens === "number") {
          totalCacheReadTokens += usage.cache_read_input_tokens;
          hasTokens = true;
        }
      }

      if (obj.type === "user") {
        const isMeta = Boolean(obj.isMeta);
        if (typeof msg.content === "string") {
          if (msg.content.trim() && !isMeta) {
            rawSteps.push({
              kind: "user",
              timestamp: ts,
              label: "User Prompt",
              content: msg.content,
              filesTouched: [],
            });
          }
        } else if (Array.isArray(msg.content)) {
          const textParts: string[] = [];
          for (const block of msg.content) {
            if (!block || typeof block !== "object") continue;
            const b = block as Record<string, unknown>;
            if (b.type === "text" && typeof b.text === "string" && !isMeta) {
              textParts.push(b.text);
            } else if (b.type === "tool_result") {
              const callId = typeof b.tool_use_id === "string" ? b.tool_use_id : "";
              const outText =
                typeof b.content === "string"
                  ? b.content
                  : extractTextFromBlocks(b.content) || formatStructuredValue(b.content);
              const isErr = Boolean(b.is_error) || detectErrorInToolOutput(outText);
              const linked = callId ? toolStepByCallId.get(callId) : undefined;
              if (linked) {
                linked.toolOutput = outText;
                if (isErr) linked.isError = true;
              } else {
                rawSteps.push({
                  kind: isErr ? "error" : "tool",
                  timestamp: ts,
                  label: isErr ? "Tool Error" : "Tool Result",
                  content: isErr ? outText : "",
                  toolName: "tool_result",
                  toolOutput: outText,
                  isError: isErr,
                  filesTouched: [],
                });
              }
            }
          }
          if (textParts.length > 0 && textParts.join("\n").trim()) {
            rawSteps.push({
              kind: "user",
              timestamp: ts,
              label: "User Prompt",
              content: textParts.join("\n"),
              filesTouched: [],
            });
          }
        }
        continue;
      }

      if (obj.type === "assistant") {
        if (typeof msg.content === "string") {
          if (msg.content.trim()) {
            rawSteps.push({
              kind: "assistant",
              timestamp: ts,
              label: "Agent Reply",
              content: msg.content,
              filesTouched: [],
            });
          }
        } else if (Array.isArray(msg.content)) {
          let pendingThinking = "";
          for (const block of msg.content) {
            if (!block || typeof block !== "object") continue;
            const b = block as Record<string, unknown>;
            if (b.type === "thinking" && typeof b.thinking === "string") {
              pendingThinking = pendingThinking
                ? `${pendingThinking}\n${b.thinking}`
                : b.thinking;
            } else if (b.type === "text" && typeof b.text === "string" && b.text.trim()) {
              rawSteps.push({
                kind: "assistant",
                timestamp: ts,
                label: "Agent Reply",
                content: b.text,
                thinking: pendingThinking || undefined,
                filesTouched: [],
              });
              pendingThinking = "";
            } else if (b.type === "tool_use") {
              const toolName = String(b.name ?? "tool_use");
              const callId = typeof b.id === "string" ? b.id : "";
              const stepFiles = new Set<string>();
              extractFilesFromValue(b.input, stepFiles);
              for (const f of stepFiles) globalFiles.add(f);

              const step: RawStep = {
                kind: "tool",
                timestamp: ts,
                label: toolName,
                content: "",
                thinking: pendingThinking || undefined,
                toolName,
                toolInput: formatStructuredValue(b.input),
                filesTouched: [...stepFiles],
              };
              pendingThinking = "";
              rawSteps.push(step);
              if (callId) toolStepByCallId.set(callId, step);
            }
          }
        }
        continue;
      }
    }

    // ─── FORMAT 3: CODEX ─────────────────────────────────────────────────────
    if (obj.type === "session_meta" && obj.payload && typeof obj.payload === "object") {
      const p = obj.payload as Record<string, unknown>;
      if (typeof p.session_id === "string" && !discoveredId) discoveredId = p.session_id;
      if (typeof p.id === "string" && !discoveredId) discoveredId = p.id;
      if (typeof p.cwd === "string" && !projectName) projectName = path.basename(p.cwd);
      if (typeof p.timestamp === "string") recordTimestamp(normalizeTimestamp(p.timestamp));
      continue;
    }

    if (obj.type === "token_usage_record" && obj.payload && typeof obj.payload === "object") {
      const p = obj.payload as Record<string, unknown>;
      const usage = p.usage as Record<string, unknown> | undefined;
      if (usage && typeof usage === "object") {
        if (typeof usage.input_tokens === "number") {
          totalInputTokens += usage.input_tokens;
          hasTokens = true;
        }
        if (typeof usage.output_tokens === "number") {
          totalOutputTokens += usage.output_tokens;
          hasTokens = true;
        }
      }
      continue;
    }

    if (
      obj.type === "event_msg" ||
      obj.type === "world_state" ||
      obj.type === "turn_context" ||
      obj.type === "inter_agent_communication_metadata"
    ) {
      continue;
    }

    if (obj.type === "response_item" && obj.payload && typeof obj.payload === "object") {
      const p = obj.payload as Record<string, unknown>;
      const pType = String(p.type ?? "");

      if (pType === "message") {
        const role = String(p.role ?? "");
        const text = extractTextFromBlocks(p.content);
        if (!text.trim()) continue;
        if (role === "user") {
          rawSteps.push({
            kind: isBoilerplateUserMessage(text) ? "system" : "user",
            timestamp: ts,
            label: isBoilerplateUserMessage(text) ? "Environment Context" : "User Prompt",
            content: text,
            filesTouched: [],
          });
        } else if (role === "assistant") {
          rawSteps.push({
            kind: "assistant",
            timestamp: ts,
            label: "Agent Reply",
            content: text,
            filesTouched: [],
          });
        } else if (role === "developer" || role === "system") {
          rawSteps.push({
            kind: "system",
            timestamp: ts,
            label: "Developer Instructions",
            content: text,
            filesTouched: [],
          });
        }
        continue;
      }

      if (pType === "function_call" || pType === "custom_tool_call") {
        const toolName = String(p.name ?? "tool_call");
        const callId = typeof p.call_id === "string" ? p.call_id : "";
        const rawArgs = p.arguments ?? p.input;
        const stepFiles = new Set<string>();
        extractFilesFromValue(rawArgs, stepFiles);
        for (const f of stepFiles) globalFiles.add(f);

        const step: RawStep = {
          kind: "tool",
          timestamp: ts,
          label: toolName,
          content: "",
          toolName,
          toolInput: formatStructuredValue(rawArgs),
          status: typeof p.status === "string" ? p.status : undefined,
          filesTouched: [...stepFiles],
        };
        rawSteps.push(step);
        if (callId) toolStepByCallId.set(callId, step);
        continue;
      }

      if (pType === "function_call_output" || pType === "custom_tool_call_output") {
        const callId = typeof p.call_id === "string" ? p.call_id : "";
        const outText = formatStructuredValue(p.output);
        const isErr = detectErrorInToolOutput(outText);
        const linked = callId ? toolStepByCallId.get(callId) : undefined;
        if (linked) {
          linked.toolOutput = outText;
          if (isErr) linked.isError = true;
        } else if (outText.trim()) {
          rawSteps.push({
            kind: isErr ? "error" : "tool",
            timestamp: ts,
            label: isErr ? "Tool Error" : "Tool Output",
            content: isErr ? outText : "",
            toolName: "tool_output",
            toolOutput: outText,
            isError: isErr,
            filesTouched: [],
          });
        }
        continue;
      }

      if (pType === "reasoning" && Array.isArray(p.summary)) {
        const summaryText = extractTextFromBlocks(p.summary);
        if (summaryText.trim()) {
          rawSteps.push({
            kind: "assistant",
            timestamp: ts,
            label: "Reasoning Summary",
            content: "",
            thinking: summaryText,
            filesTouched: [],
          });
        }
        continue;
      }
      continue;
    }

    // ─── FORMAT 4: GENERIC / CUSTOM / OPENAI / GEMINI PARTS JSONL ────────────
    const role = typeof obj.role === "string" ? obj.role.toLowerCase() : "";
    const recType = typeof obj.type === "string" ? obj.type.toLowerCase() : "";
    const hasError = Boolean(obj.error) || Boolean(obj.is_error) || recType === "error";

    if (hasError && !obj.tool_name && role !== "tool") {
      const errText =
        typeof obj.error === "string"
          ? obj.error
          : typeof obj.content === "string"
            ? obj.content
            : formatStructuredValue(obj.error ?? obj.message ?? obj);
      rawSteps.push({
        kind: "error",
        timestamp: ts,
        label: "Error",
        content: errText,
        isError: true,
        filesTouched: [],
      });
      continue;
    }

    // Gemini-style parts array
    if (Array.isArray(obj.parts)) {
      for (const part of obj.parts) {
        if (!part || typeof part !== "object") continue;
        const p = part as Record<string, unknown>;
        if (typeof p.text === "string" && p.text.trim()) {
          const kind: StepKind = role === "user" ? "user" : role === "system" ? "system" : "assistant";
          rawSteps.push({
            kind,
            timestamp: ts,
            label: kind === "user" ? "User Prompt" : kind === "system" ? "System" : "Agent Reply",
            content: p.text,
            filesTouched: [],
          });
        } else if (p.functionCall && typeof p.functionCall === "object") {
          const fc = p.functionCall as Record<string, unknown>;
          const toolName = String(fc.name ?? "functionCall");
          const stepFiles = new Set<string>();
          extractFilesFromValue(fc.args, stepFiles);
          for (const f of stepFiles) globalFiles.add(f);
          rawSteps.push({
            kind: "tool",
            timestamp: ts,
            label: toolName,
            content: "",
            toolName,
            toolInput: formatStructuredValue(fc.args),
            filesTouched: [...stepFiles],
          });
        } else if (p.functionResponse && typeof p.functionResponse === "object") {
          const fr = p.functionResponse as Record<string, unknown>;
          const toolName = String(fr.name ?? "functionResponse");
          const outText = formatStructuredValue(fr.response);
          const isErr = detectErrorInToolOutput(outText);
          rawSteps.push({
            kind: isErr ? "error" : "tool",
            timestamp: ts,
            label: toolName,
            content: isErr ? outText : "",
            toolName,
            toolOutput: outText,
            isError: isErr,
            filesTouched: [],
          });
        }
      }
      continue;
    }

    // Explicit tool record
    if (
      role === "tool" ||
      recType === "tool" ||
      recType === "tool_call" ||
      typeof obj.tool_name === "string"
    ) {
      const toolName = String(obj.tool_name ?? obj.name ?? "tool");
      const rawInput = obj.args ?? obj.arguments ?? obj.input;
      const rawOutput = obj.output ?? obj.result ?? (role === "tool" ? obj.content : undefined);
      const stepFiles = new Set<string>();
      extractFilesFromValue(rawInput, stepFiles);
      for (const f of stepFiles) globalFiles.add(f);
      const outStr = rawOutput !== undefined ? formatStructuredValue(rawOutput) : undefined;
      const isErr = hasError || (outStr ? detectErrorInToolOutput(outStr) : false);

      rawSteps.push({
        kind: "tool",
        timestamp: ts,
        label: toolName,
        content: typeof obj.error === "string" ? obj.error : "",
        toolName,
        toolInput: rawInput !== undefined ? formatStructuredValue(rawInput) : undefined,
        toolOutput: outStr,
        isError: isErr,
        filesTouched: [...stepFiles],
      });
      continue;
    }

    // Standard role-based message (OpenAI / generic)
    if (role === "user" || role === "assistant" || role === "model" || role === "system") {
      const textContent =
        typeof obj.content === "string"
          ? obj.content
          : Array.isArray(obj.content)
            ? extractTextFromBlocks(obj.content)
            : typeof obj.text === "string"
              ? obj.text
              : "";

      if (textContent.trim()) {
        const kind: StepKind =
          role === "user" ? "user" : role === "system" ? "system" : "assistant";
        rawSteps.push({
          kind,
          timestamp: ts,
          label:
            kind === "user"
              ? "User Prompt"
              : kind === "system"
                ? "System"
                : "Agent Reply",
          content: textContent,
          filesTouched: [],
        });
      }

      if (Array.isArray(obj.tool_calls)) {
        for (const tc of obj.tool_calls) {
          if (!tc || typeof tc !== "object") continue;
          const tcObj = tc as Record<string, unknown>;
          const fn = (tcObj.function as Record<string, unknown> | undefined) ?? tcObj;
          const toolName = String(fn.name ?? tcObj.name ?? "tool_call");
          const toolArgs = fn.arguments ?? tcObj.args ?? tcObj.input;
          const stepFiles = new Set<string>();
          extractFilesFromValue(toolArgs, stepFiles);
          for (const f of stepFiles) globalFiles.add(f);

          rawSteps.push({
            kind: "tool",
            timestamp: ts,
            label: toolName,
            content: "",
            toolName,
            toolInput: formatStructuredValue(toolArgs),
            filesTouched: [...stepFiles],
          });
        }
      }
      continue;
    }
  }

  // Filter system steps if requested
  const includeSystem = opts?.includeSystem ?? false;
  const filteredSteps = includeSystem
    ? rawSteps
    : rawSteps.filter((s) => s.kind !== "system");

  // If filtering out system steps leaves 0 steps (e.g. a system-only subagent log), keep system steps!
  const effectiveRawSteps = filteredSteps.length > 0 ? filteredSteps : rawSteps;

  // Determine start/end times and duration
  const startedAtMs = firstTsMs ?? (stat.birthtimeMs || stat.mtimeMs);
  const updatedAtMs = Math.max(startedAtMs, lastTsMs ?? stat.mtimeMs);
  const startedAt = new Date(startedAtMs).toISOString();
  const updatedAt = new Date(updatedAtMs).toISOString();
  const durationSec = Math.max(0, Math.round((updatedAtMs - startedAtMs) / 1000));

  const maxFieldChars = opts?.maxFieldChars ?? 16000;
  const maxSteps = opts?.maxSteps ?? effectiveRawSteps.length;
  const totalStepsInFile = effectiveRawSteps.length;
  const truncatedSteps = totalStepsInFile > maxSteps;
  const slicedRaw = truncatedSteps ? effectiveRawSteps.slice(0, maxSteps) : effectiveRawSteps;

  // Redact every step through one authoritative SessionRedactor so counts are exact
  const redactor = new SessionRedactor();
  const redactedSteps: TimelineStep[] = [];
  const redactedFilesSet = new Set<string>();

  for (let i = 0; i < slicedRaw.length; i++) {
    const raw = slicedRaw[i];
    const stepMs = Date.parse(raw.timestamp);
    const offsetSec = Number.isNaN(stepMs)
      ? 0
      : Math.max(0, Math.round((stepMs - startedAtMs) / 1000));

    const content = redactor.redact(truncateField(raw.content, maxFieldChars));
    const thinking = raw.thinking
      ? redactor.redact(truncateField(raw.thinking, Math.min(maxFieldChars, 6000)))
      : undefined;
    const toolInput = raw.toolInput
      ? redactor.redact(truncateField(raw.toolInput, maxFieldChars))
      : undefined;
    const toolOutput = raw.toolOutput
      ? redactor.redact(truncateField(raw.toolOutput, maxFieldChars))
      : undefined;

    const stepFiles = raw.filesTouched.map((f) => {
      const clean = redactor.redact(f);
      redactedFilesSet.add(clean);
      return clean;
    });

    redactedSteps.push({
      index: i + 1,
      kind: raw.kind,
      timestamp: raw.timestamp,
      offsetSec,
      label: raw.label,
      content,
      thinking,
      toolName: raw.toolName,
      toolInput,
      toolOutput,
      isError: raw.isError,
      status: raw.status,
      filesTouched: stepFiles.length > 0 ? stepFiles : undefined,
      tokens: raw.tokens,
    });
  }

  // Add any remaining globalFiles (e.g. from file-history-delta or steps beyond maxSteps)
  for (const f of globalFiles) {
    const clean = redactDisplayPath(f);
    if (!redactedFilesSet.has(clean)) {
      redactedFilesSet.add(clean);
    }
  }

  // Derive redacted title from first non-boilerplate user prompt (or fallback)
  let title = "";
  const firstUserStep = redactedSteps.find(
    (s) => s.kind === "user" && !isBoilerplateUserMessage(s.content)
  );
  if (firstUserStep) {
    title = cleanPromptTitle(firstUserStep.content);
  } else {
    // Check rawSteps (in case system step held a subagent task prompt)
    const fallbackStep = rawSteps.find((s) => s.content.trim().length > 0);
    if (fallbackStep) {
      title = cleanPromptTitle(redactText(fallbackStep.content).text);
    }
  }

  const sessionId = discoveredId || path.basename(filePath, ".jsonl");
  if (!title) {
    title = `${agent} session ${sessionId.slice(0, 8)}`;
  }

  // Compute full-session KPIs across effectiveRawSteps so stats stay accurate even when sliced
  let toolCallCount = 0;
  let errorCount = 0;
  for (const s of effectiveRawSteps) {
    if (s.kind === "tool") toolCallCount += 1;
    if (s.kind === "error" || s.isError) errorCount += 1;
  }

  const summary: SessionSummary = {
    id: sessionId,
    agent,
    title,
    startedAt,
    updatedAt,
    durationSec,
    stepCount: effectiveRawSteps.length,
    toolCallCount,
    errorCount,
    filesTouched: [...redactedFilesSet].slice(0, 100),
    sizeBytes: stat.size,
    filePath: redactDisplayPath(filePath),
    projectName: projectName ? redactDisplayPath(projectName) : undefined,
    model: modelName,
    tokenUsage: hasTokens
      ? {
          input: totalInputTokens || undefined,
          output: totalOutputTokens || undefined,
          cacheRead: totalCacheReadTokens || undefined,
        }
      : undefined,
  };

  return {
    summary,
    steps: redactedSteps,
    redactions: redactor.snapshot(),
    totalStepsInFile,
    truncatedSteps,
  };
}

function summarizeCandidate(candidate: CandidateFile): SessionSummary | null {
  const sig = `${candidate.mtimeMs}:${candidate.sizeBytes}`;
  const cached = summaryCache.get(candidate.filePath);
  if (cached && cached.sig === sig) {
    return cached.summary;
  }

  try {
    const parsed = parseSessionFile(candidate.filePath, {
      agentHint: candidate.agent,
      sessionIdHint: candidate.id,
      projectHint: candidate.projectHint,
      maxSteps: 5000,
      maxFieldChars: 2000,
    });
    summaryCache.set(candidate.filePath, { sig, summary: parsed.summary });
    return parsed.summary;
  } catch {
    return null;
  }
}

export function listSessions(opts?: ListSessionsOptions): DiscoveredSessionsResult {
  const agentFilter: AgentFilter = opts?.agent ?? "all";
  const query = (opts?.query ?? "").trim().toLowerCase();
  const limit = Math.max(1, Math.min(opts?.limit ?? 30, 200));

  const { candidates, countsByAgent, scannedRoots } = collectCandidateFiles(opts);
  const filteredCandidates =
    agentFilter === "all"
      ? candidates
      : candidates.filter((c) => c.agent === agentFilter);

  const sessions: SessionSummary[] = [];
  const maxToScan = query ? Math.min(filteredCandidates.length, 200) : Math.min(filteredCandidates.length, Math.max(limit + 15, 60));

  for (let i = 0; i < maxToScan; i++) {
    const candidate = filteredCandidates[i];
    const summary = summarizeCandidate(candidate);
    if (!summary) continue;

    if (query) {
      const hay = [
        summary.title,
        summary.id,
        summary.agent,
        summary.projectName ?? "",
        summary.model ?? "",
        ...summary.filesTouched,
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(query)) continue;
    }

    sessions.push(summary);
    if (sessions.length >= limit) break;
  }

  return {
    sessions,
    totalDiscovered: candidates.length,
    countsByAgent,
    scannedRoots,
  };
}

export function resolveSessionFile(
  sessionIdOrPath: string,
  opts?: SessionDiscoveryOptions
): { filePath: string; agentHint?: AgentKind; sessionIdHint?: string; projectHint?: string } {
  const raw = sessionIdOrPath.trim();
  if (!raw) {
    throw new Error("Session ID or .jsonl file path is required.");
  }

  const homeDir = opts?.homeDir ?? os.homedir();
  const expanded = raw.startsWith("~/") ? path.join(homeDir, raw.slice(2)) : raw;

  // 1. Direct filesystem path
  const directStat = safeStat(expanded);
  if (directStat && directStat.isFile()) {
    return { filePath: path.resolve(expanded) };
  }

  // 2. Discover local sessions & match by exact ID, path, or ID prefix
  const { candidates } = collectCandidateFiles(opts);

  const exactId = candidates.find((c) => c.id === raw);
  if (exactId) {
    return {
      filePath: exactId.filePath,
      agentHint: exactId.agent,
      sessionIdHint: exactId.id,
      projectHint: exactId.projectHint,
    };
  }

  const byDisplayPath = candidates.find(
    (c) => redactDisplayPath(c.filePath) === raw || c.filePath === expanded
  );
  if (byDisplayPath) {
    return {
      filePath: byDisplayPath.filePath,
      agentHint: byDisplayPath.agent,
      sessionIdHint: byDisplayPath.id,
      projectHint: byDisplayPath.projectHint,
    };
  }

  const lower = raw.toLowerCase();
  const prefixMatches = candidates.filter((c) => c.id.toLowerCase().startsWith(lower));
  if (prefixMatches.length === 1) {
    const match = prefixMatches[0];
    return {
      filePath: match.filePath,
      agentHint: match.agent,
      sessionIdHint: match.id,
      projectHint: match.projectHint,
    };
  }
  if (prefixMatches.length > 1) {
    throw new Error(
      `Ambiguous session prefix "${raw}" matched ${prefixMatches.length} sessions: ${prefixMatches
        .slice(0, 5)
        .map((m) => m.id)
        .join(", ")}`
    );
  }

  throw new Error(
    `Session not found: "${raw}". Provide a valid session ID (from list_agent_sessions) or path to a .jsonl transcript file.`
  );
}

export function inspectSession(
  sessionIdOrPath: string,
  opts?: InspectSessionOptions
): InspectedSession {
  const resolved = resolveSessionFile(sessionIdOrPath, opts);
  return parseSessionFile(resolved.filePath, {
    agentHint: resolved.agentHint,
    sessionIdHint: resolved.sessionIdHint,
    projectHint: resolved.projectHint,
    maxSteps: opts?.maxSteps ?? 400,
    includeSystem: opts?.includeSystem ?? false,
    maxFieldChars: opts?.maxFieldChars ?? 16000,
  });
}
