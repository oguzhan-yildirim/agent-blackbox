import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AgentKind,
  ExportReplayResult,
  InspectedSession,
  RedactionCounts,
  TimelineStep,
} from "../shared/types.js";
import { redactDisplayPath, redactText } from "./redactor.js";
import { inspectSession, type SessionDiscoveryOptions } from "./sessions.js";

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  const remSec = s % 60;
  if (mins < 60) return `${mins}m ${String(remSec).padStart(2, "0")}s`;
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return `${hrs}h ${String(remMin).padStart(2, "0")}m`;
}

export function formatOffset(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `+${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `+${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function agentDisplayName(agent: AgentKind): string {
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

export function buildSessionSlug(title: string, id: string): string {
  const cleanTitle = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 42)
    .replace(/-+$/g, "");
  const shortId = id
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 8);
  if (cleanTitle && shortId) return `${cleanTitle}-${shortId}`;
  return cleanTitle || shortId || "session";
}

/**
 * Parses a human-friendly step range expression such as:
 *   "12-20", "3,12-18,24", "10-", "-5"
 * into a sorted, deduplicated list of 1-based step numbers.
 */
export function parseStepSelection(spec: string, maxStep?: number): number[] {
  const trimmed = spec.trim();
  if (!trimmed) return [];

  const chosen = new Set<number>();
  const parts = trimmed.split(",").map((p) => p.trim()).filter(Boolean);

  for (const part of parts) {
    if (part.includes("-")) {
      const [rawStart, rawEnd, ...extra] = part.split("-").map((s) => s.trim());
      if (extra.length > 0 || (!rawStart && !rawEnd)) {
        throw new Error(`Invalid step range: "${part}". Use formats like "12-20" or "3,12-18".`);
      }
      const startNum = rawStart ? Number(rawStart) : 1;
      const endNum = rawEnd ? Number(rawEnd) : maxStep ?? startNum;
      if (
        !Number.isInteger(startNum) ||
        !Number.isInteger(endNum) ||
        startNum < 1 ||
        endNum < 1
      ) {
        throw new Error(`Invalid step range: "${part}". Step numbers must be positive integers.`);
      }
      const lo = Math.min(startNum, endNum);
      const hi = maxStep ? Math.min(Math.max(startNum, endNum), maxStep) : Math.max(startNum, endNum);
      for (let n = lo; n <= hi; n++) {
        chosen.add(n);
      }
    } else {
      const num = Number(part);
      if (!Number.isInteger(num) || num < 1) {
        throw new Error(`Invalid step number: "${part}". Step numbers must be positive integers.`);
      }
      if (!maxStep || num <= maxStep) {
        chosen.add(num);
      }
    }
  }

  return Array.from(chosen).sort((a, b) => a - b);
}

/**
 * Formats a sorted list of 1-based step indices into a compact human label,
 * e.g. [3, 12, 13, 14, 15, 22] -> "Steps 3, 12–15, 22".
 */
export function formatStepSelectionLabel(stepNumbers: number[]): string {
  const sorted = Array.from(new Set(stepNumbers.filter((n) => Number.isInteger(n) && n >= 1))).sort(
    (a, b) => a - b
  );
  if (sorted.length === 0) return "";
  if (sorted.length === 1) return `Step ${sorted[0]}`;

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

/**
 * Encodes an exact sorted list of 1-based step indices into a collision-free
 * filename slug where `-` denotes a contiguous range and `_` separates disjoint
 * selections:
 *   [5]               -> "5"
 *   [2, 4]            -> "2_4"
 *   [2, 3, 4]         -> "2-4"
 *   [3, 12, 13, 14]   -> "3_12-14"
 * Very long selections are truncated and suffixed with a short deterministic
 * SHA-256 hash of the exact selection so distinct excerpts never collide.
 */
export function buildStepSelectionSlug(stepNumbers: number[]): string {
  const sorted = Array.from(new Set(stepNumbers.filter((n) => Number.isInteger(n) && n >= 1))).sort(
    (a, b) => a - b
  );
  if (sorted.length === 0) return "";

  const segments: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    const curr = sorted[i];
    if (curr === prev + 1) {
      prev = curr;
    } else {
      segments.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = curr;
      prev = curr;
    }
  }
  segments.push(start === prev ? `${start}` : `${start}-${prev}`);

  const fullSlug = segments.join("_");
  if (fullSlug.length <= 36) return fullSlug;

  const digest = crypto
    .createHash("sha256")
    .update(sorted.join(","))
    .digest("hex")
    .slice(0, 6);
  const clipped = fullSlug.slice(0, 28).replace(/[_-]+$/, "");
  return `${clipped}_${digest}`;
}

export interface StepSelectionOptions {
  steps?: string;
  selectedSteps?: number[];
  fromStep?: number;
  toStep?: number;
}

export function filterSessionByStepSelection(
  inspected: InspectedSession,
  selection?: StepSelectionOptions
): {
  session: InspectedSession;
  selectedSteps?: number[];
  selectionLabel?: string;
  totalSessionSteps: number;
} {
  const totalSessionSteps = inspected.steps.length;
  const hasSpec = Boolean(selection?.steps && selection.steps.trim());
  const hasArray = Boolean(selection?.selectedSteps && selection.selectedSteps.length > 0);
  const hasBounds =
    typeof selection?.fromStep === "number" || typeof selection?.toStep === "number";

  if (!hasSpec && !hasArray && !hasBounds) {
    return { session: inspected, totalSessionSteps };
  }

  const maxStepIndex = inspected.steps.reduce((acc, s) => Math.max(acc, s.index), 0);
  const allowed = new Set<number>();

  if (hasSpec && selection?.steps) {
    for (const n of parseStepSelection(selection.steps, maxStepIndex)) {
      allowed.add(n);
    }
  }

  if (hasArray && selection?.selectedSteps) {
    for (const n of selection.selectedSteps) {
      if (Number.isInteger(n) && n >= 1) allowed.add(n);
    }
  }

  if (hasBounds) {
    const lo = Math.max(1, selection?.fromStep ?? 1);
    const hi = Math.max(lo, selection?.toStep ?? maxStepIndex);
    for (let n = lo; n <= hi; n++) {
      allowed.add(n);
    }
  }

  const filteredSteps = inspected.steps.filter((st) => allowed.has(st.index));
  if (filteredSteps.length === 0) {
    throw new Error(
      `No steps matched the requested selection (session has ${totalSessionSteps} step${totalSessionSteps === 1 ? "" : "s"}).`
    );
  }

  const matchedIndices = filteredSteps.map((s) => s.index);
  const selectionLabel = formatStepSelectionLabel(matchedIndices);

  const filesSet = new Set<string>();
  let toolCallCount = 0;
  let errorCount = 0;
  for (const st of filteredSteps) {
    if (st.kind === "tool") toolCallCount += 1;
    if (st.kind === "error" || st.isError) errorCount += 1;
    for (const f of st.filesTouched ?? []) {
      filesSet.add(f);
    }
  }

  const firstOffset = filteredSteps[0].offsetSec;
  const lastOffset = filteredSteps[filteredSteps.length - 1].offsetSec;
  const durationSec = Math.max(0, lastOffset - firstOffset);

  const excerptSession: InspectedSession = {
    ...inspected,
    steps: filteredSteps,
    summary: {
      ...inspected.summary,
      stepCount: filteredSteps.length,
      toolCallCount,
      errorCount,
      durationSec,
      filesTouched: Array.from(filesSet),
    },
  };

  return {
    session: excerptSession,
    selectedSteps: matchedIndices,
    selectionLabel,
    totalSessionSteps,
  };
}

function formatRedactionBreakdown(r: RedactionCounts): string {
  const parts: string[] = [];
  if (r.apiKeys > 0) parts.push(`${r.apiKeys} API key${r.apiKeys === 1 ? "" : "s"}`);
  if (r.tokens > 0) parts.push(`${r.tokens} token${r.tokens === 1 ? "" : "s"}`);
  if (r.emails > 0) parts.push(`${r.emails} email${r.emails === 1 ? "" : "s"}`);
  if (r.paths > 0) parts.push(`${r.paths} home path${r.paths === 1 ? "" : "s"}`);
  return parts.length > 0 ? parts.join(" · ") : "Zero secrets detected — verified clean";
}

function renderStepHtml(step: TimelineStep): string {
  const kindClass = step.isError ? "error" : step.kind;
  const kindLabel =
    step.kind === "user"
      ? "USER"
      : step.kind === "assistant"
        ? "AGENT"
        : step.kind === "tool"
          ? step.isError
            ? "TOOL ERROR"
            : "TOOL"
          : step.kind === "error"
            ? "ERROR"
            : "SYSTEM";

  const dataFiles = escapeHtml((step.filesTouched ?? []).join("|"));
  const stepNum = `#${String(step.index).padStart(2, "0")}`;
  const timeShort = escapeHtml(step.timestamp.replace("T", " ").replace(/\.\d+Z$/, "Z"));
  const offset = escapeHtml(formatOffset(step.offsetSec));

  const sections: string[] = [];

  if (step.thinking) {
    sections.push(`
      <details class="block block-thinking">
        <summary>
          <span class="summary-title">Reasoning Trace</span>
          <span class="summary-meta">${step.thinking.length.toLocaleString()} chars</span>
        </summary>
        <div class="code-wrap">
          <button type="button" class="copy-btn" data-copy="1">Copy</button>
          <pre class="code-block"><code>${escapeHtml(step.thinking)}</code></pre>
        </div>
      </details>
    `);
  }

  if (step.content) {
    sections.push(`<div class="step-content">${escapeHtml(step.content)}</div>`);
  }

  if (step.toolInput) {
    sections.push(`
      <details class="block block-input">
        <summary>
          <span class="summary-title">Tool Input${step.toolName ? ` · ${escapeHtml(step.toolName)}` : ""}</span>
          <span class="summary-meta">${step.toolInput.length.toLocaleString()} chars</span>
        </summary>
        <div class="code-wrap">
          <button type="button" class="copy-btn" data-copy="1">Copy</button>
          <pre class="code-block"><code>${escapeHtml(step.toolInput)}</code></pre>
        </div>
      </details>
    `);
  }

  if (step.toolOutput) {
    sections.push(`
      <details class="block block-output${step.isError ? " block-error" : ""}"${step.isError ? " open" : ""}>
        <summary>
          <span class="summary-title">${step.isError ? "Tool Output (Error)" : "Tool Output"}</span>
          <span class="summary-meta">${step.toolOutput.length.toLocaleString()} chars</span>
        </summary>
        <div class="code-wrap">
          <button type="button" class="copy-btn" data-copy="1">Copy</button>
          <pre class="code-block"><code>${escapeHtml(step.toolOutput)}</code></pre>
        </div>
      </details>
    `);
  }

  const fileChips =
    step.filesTouched && step.filesTouched.length > 0
      ? `<div class="step-files">${step.filesTouched
          .map((f) => `<span class="file-chip">${escapeHtml(f)}</span>`)
          .join("")}</div>`
      : "";

  return `
    <article class="step step-${kindClass}" data-kind="${escapeHtml(step.kind)}" data-error="${step.isError || step.kind === "error" ? "1" : "0"}" data-files="${dataFiles}">
      <div class="step-rail">
        <span class="rail-dot dot-${kindClass}"></span>
        <span class="rail-line"></span>
      </div>
      <div class="step-card">
        <header class="step-header">
          <div class="step-header-left">
            <span class="step-index">${stepNum}</span>
            <span class="kind-badge badge-${kindClass}">${kindLabel}</span>
            <span class="step-label">${escapeHtml(step.label)}</span>
          </div>
          <div class="step-header-right">
            <span class="step-offset" title="${timeShort}">${offset}</span>
            <time class="step-time" datetime="${escapeHtml(step.timestamp)}">${timeShort}</time>
          </div>
        </header>
        <div class="step-body">
          ${sections.join("\n")}
          ${fileChips}
        </div>
      </div>
    </article>
  `;
}

/**
 * Renders a completely self-contained, zero-dependency, XSS-safe interactive HTML
 * flight replay document from an inspected (already redacted) session.
 */
export function renderStandaloneReplayHtml(
  session: InspectedSession,
  options?: {
    titleOverride?: string;
    excerptInfo?: { label: string; totalSessionSteps: number };
  }
): string {
  const { summary, steps, redactions } = session;
  const rawTitle = options?.titleOverride?.trim()
    ? redactText(options.titleOverride.trim()).text
    : summary.title;
  const safeTitle = escapeHtml(rawTitle);
  const safeAgent = escapeHtml(agentDisplayName(summary.agent));
  const safeId = escapeHtml(summary.id);
  const safeStarted = escapeHtml(
    summary.startedAt.replace("T", " ").replace(/\.\d+Z$/, " UTC")
  );
  const safeBreakdown = escapeHtml(formatRedactionBreakdown(redactions));

  const userCount = steps.filter((s) => s.kind === "user").length;
  const toolCount = steps.filter((s) => s.kind === "tool").length;
  const errCount = steps.filter((s) => s.kind === "error" || s.isError).length;

  const filesSection =
    summary.filesTouched.length > 0
      ? `
      <section class="files-panel" aria-label="Files touched">
        <div class="files-panel-header">
          <span class="panel-kicker">FILES TOUCHED (${summary.filesTouched.length})</span>
          <button type="button" id="clear-file-filter" class="clear-file-btn" hidden>Clear file filter</button>
        </div>
        <div class="files-pills">
          ${summary.filesTouched
            .map(
              (f) =>
                `<button type="button" class="file-pill" data-file="${escapeHtml(f)}" title="Filter timeline to ${escapeHtml(f)}">${escapeHtml(f)}</button>`
            )
            .join("")}
        </div>
      </section>
    `
      : "";

  const excerptNotice = options?.excerptInfo
    ? `<div class="notice excerpt-notice">Focused PR excerpt: showing <strong>${escapeHtml(options.excerptInfo.label)}</strong> (${steps.length.toLocaleString()} of ${options.excerptInfo.totalSessionSteps.toLocaleString()} steps). Unrelated tool output omitted.</div>`
    : "";

  const truncatedNotice =
    !options?.excerptInfo && session.truncatedSteps
      ? `<div class="notice">Showing first ${steps.length.toLocaleString()} of ${session.totalStepsInFile.toLocaleString()} steps recorded in this transcript.</div>`
      : "";

  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle} — Agent Blackbox Flight Replay</title>
  <style>
    :root {
      --bg: #0c0b0a;
      --bg-elevated: #161412;
      --bg-card: #1b1815;
      --bg-code: #11100e;
      --border: #2c2723;
      --border-strong: #443b34;
      --text: #f5f2ee;
      --text-secondary: #b5aba2;
      --text-muted: #7f766d;
      --accent: #f97316;
      --accent-soft: rgba(249, 115, 22, 0.14);
      --amber: #f59e0b;
      --user: #38bdf8;
      --user-soft: rgba(56, 189, 248, 0.14);
      --agent: #34d399;
      --agent-soft: rgba(52, 211, 153, 0.13);
      --error: #ef4444;
      --error-soft: rgba(239, 68, 68, 0.15);
      --shield: #22c55e;
      --shield-soft: rgba(34, 197, 94, 0.14);
      --radius: 12px;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
      --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, Helvetica, Arial, sans-serif;
    }

    html[data-theme="light"] {
      --bg: #f6f4f0;
      --bg-elevated: #ffffff;
      --bg-card: #ffffff;
      --bg-code: #f5f3ef;
      --border: #e5dfd7;
      --border-strong: #cfc5b9;
      --text: #1c1917;
      --text-secondary: #57534e;
      --text-muted: #78716c;
      --accent: #ea580c;
      --accent-soft: rgba(234, 88, 12, 0.11);
      --amber: #d97706;
      --user: #0284c7;
      --user-soft: rgba(2, 132, 199, 0.11);
      --agent: #059669;
      --agent-soft: rgba(5, 150, 105, 0.11);
      --error: #dc2626;
      --error-soft: rgba(220, 38, 38, 0.1);
      --shield: #16a34a;
      --shield-soft: rgba(22, 163, 74, 0.12);
    }

    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: var(--sans);
      line-height: 1.55;
      -webkit-font-smoothing: antialiased;
    }

    .container {
      max-width: 1040px;
      margin: 0 auto;
      padding: 24px 20px 64px;
    }

    .hero {
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      border-top: 3px solid var(--accent);
      border-radius: var(--radius);
      padding: 20px 22px;
      margin-bottom: 16px;
    }

    .hero-top {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      flex-wrap: wrap;
    }

    .brand-row {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .brand-icon {
      width: 38px;
      height: 38px;
      flex-shrink: 0;
    }

    .kicker-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 11px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--text-muted);
      font-weight: 600;
    }

    .agent-pill {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--accent-soft);
      color: var(--accent);
      border: 1px solid rgba(249, 115, 22, 0.35);
      font-weight: 700;
    }

    .hero h1 {
      margin: 8px 0 6px;
      font-size: 20px;
      line-height: 1.3;
      font-weight: 700;
      word-break: break-word;
    }

    .meta-line {
      font-size: 12px;
      color: var(--text-muted);
      font-family: var(--mono);
      display: flex;
      gap: 14px;
      flex-wrap: wrap;
    }

    .theme-btn {
      background: var(--bg-card);
      color: var(--text);
      border: 1px solid var(--border-strong);
      border-radius: 8px;
      padding: 7px 12px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
    }
    .theme-btn:hover { border-color: var(--accent); }

    .shield-banner {
      margin-top: 14px;
      padding: 10px 14px;
      border-radius: 10px;
      background: var(--shield-soft);
      border: 1px solid rgba(34, 197, 94, 0.32);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      font-size: 13px;
    }

    .shield-left {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 600;
      color: var(--shield);
    }

    .shield-details {
      font-size: 12px;
      color: var(--text-secondary);
      font-family: var(--mono);
    }

    .kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
      gap: 10px;
      margin-bottom: 16px;
    }

    .kpi {
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px 14px;
    }

    .kpi-label {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-muted);
      font-weight: 600;
    }

    .kpi-value {
      font-size: 20px;
      font-weight: 700;
      font-family: var(--mono);
      margin-top: 2px;
    }

    .kpi-error .kpi-value { color: var(--error); }
    .kpi-shield .kpi-value { color: var(--shield); }

    .files-panel {
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px 14px;
      margin-bottom: 16px;
    }

    .files-panel-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 8px;
    }

    .panel-kicker {
      font-size: 11px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--text-muted);
      font-weight: 700;
    }

    .clear-file-btn {
      background: transparent;
      border: 1px solid var(--border-strong);
      color: var(--accent);
      border-radius: 6px;
      padding: 2px 8px;
      font-size: 11px;
      cursor: pointer;
    }

    .files-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      max-height: 112px;
      overflow-y: auto;
    }

    .file-pill {
      font-family: var(--mono);
      font-size: 11px;
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--bg-code);
      color: var(--text-secondary);
      cursor: pointer;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .file-pill:hover { border-color: var(--accent); color: var(--text); }
    .file-pill.active {
      background: var(--accent-soft);
      border-color: var(--accent);
      color: var(--accent);
      font-weight: 600;
    }

    .toolbar {
      position: sticky;
      top: 0;
      z-index: 20;
      background: var(--bg);
      padding: 10px 0 14px;
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
      justify-content: space-between;
      border-bottom: 1px solid var(--border);
      margin-bottom: 18px;
    }

    .filter-group {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }

    .filter-btn {
      background: var(--bg-elevated);
      color: var(--text-secondary);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 6px 11px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }

    .filter-btn:hover { border-color: var(--border-strong); color: var(--text); }
    .filter-btn.active {
      background: var(--accent);
      border-color: var(--accent);
      color: #ffffff;
    }

    .toolbar-right {
      display: flex;
      gap: 8px;
      align-items: center;
      flex: 1;
      justify-content: flex-end;
      min-width: 240px;
    }

    .search-input {
      flex: 1;
      max-width: 320px;
      min-width: 150px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-strong);
      color: var(--text);
      border-radius: 8px;
      padding: 7px 11px;
      font-size: 13px;
      outline: none;
    }

    .search-input:focus { border-color: var(--accent); }

    .toggle-details-btn {
      background: var(--bg-elevated);
      color: var(--text-secondary);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 7px 10px;
      font-size: 12px;
      cursor: pointer;
      white-space: nowrap;
    }
    .toggle-details-btn:hover { border-color: var(--accent); color: var(--text); }

    .notice {
      margin-bottom: 14px;
      padding: 10px 14px;
      border-radius: 8px;
      background: var(--accent-soft);
      border: 1px solid rgba(249, 115, 22, 0.3);
      color: var(--text);
      font-size: 12px;
    }

    .timeline {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .step {
      display: grid;
      grid-template-columns: 22px 1fr;
      gap: 12px;
    }

    .step[hidden] { display: none; }

    .step-rail {
      display: flex;
      flex-direction: column;
      align-items: center;
      padding-top: 14px;
    }

    .rail-dot {
      width: 11px;
      height: 11px;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .dot-user { background: var(--user); box-shadow: 0 0 0 3px var(--user-soft); }
    .dot-assistant { background: var(--agent); box-shadow: 0 0 0 3px var(--agent-soft); }
    .dot-tool { background: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
    .dot-error { background: var(--error); box-shadow: 0 0 0 3px var(--error-soft); }
    .dot-system { background: var(--text-muted); }

    .rail-line {
      width: 2px;
      flex: 1;
      background: var(--border);
      margin-top: 6px;
    }

    .step-card {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      overflow: hidden;
      min-width: 0;
    }

    .step-error .step-card {
      border-color: rgba(239, 68, 68, 0.55);
    }

    .step-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      padding: 10px 14px;
      border-bottom: 1px solid var(--border);
      background: rgba(255, 255, 255, 0.015);
    }

    .step-header-left, .step-header-right {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }

    .step-index {
      font-family: var(--mono);
      font-size: 11px;
      color: var(--text-muted);
    }

    .kind-badge {
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.05em;
      padding: 2px 7px;
      border-radius: 999px;
      font-family: var(--mono);
    }
    .badge-user { background: var(--user-soft); color: var(--user); }
    .badge-assistant { background: var(--agent-soft); color: var(--agent); }
    .badge-tool { background: var(--accent-soft); color: var(--accent); }
    .badge-error { background: var(--error-soft); color: var(--error); }
    .badge-system { background: var(--bg-code); color: var(--text-muted); }

    .step-label {
      font-size: 13px;
      font-weight: 600;
      font-family: var(--mono);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .step-offset {
      font-family: var(--mono);
      font-size: 11px;
      color: var(--accent);
      font-weight: 600;
    }

    .step-time {
      font-family: var(--mono);
      font-size: 11px;
      color: var(--text-muted);
    }

    .step-body {
      padding: 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .step-content {
      white-space: pre-wrap;
      word-break: break-word;
      font-size: 13.5px;
      line-height: 1.6;
    }

    .block {
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--bg-code);
      overflow: hidden;
    }

    .block-error {
      border-color: rgba(239, 68, 68, 0.45);
    }

    .block summary {
      padding: 8px 12px;
      cursor: pointer;
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 12px;
      font-weight: 600;
      color: var(--text-secondary);
      user-select: none;
    }

    .block summary:hover { color: var(--text); }
    .summary-meta {
      font-family: var(--mono);
      font-size: 11px;
      color: var(--text-muted);
      font-weight: 400;
    }

    .code-wrap {
      position: relative;
      border-top: 1px solid var(--border);
    }

    .copy-btn {
      position: absolute;
      top: 8px;
      right: 8px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-strong);
      color: var(--text-secondary);
      border-radius: 6px;
      padding: 3px 8px;
      font-size: 11px;
      cursor: pointer;
    }
    .copy-btn:hover { border-color: var(--accent); color: var(--text); }

    .code-block {
      margin: 0;
      padding: 12px;
      padding-right: 64px;
      overflow-x: auto;
      max-height: 360px;
      overflow-y: auto;
      font-family: var(--mono);
      font-size: 12px;
      line-height: 1.5;
      white-space: pre-wrap;
      word-break: break-word;
    }

    .step-files {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }

    .file-chip {
      font-family: var(--mono);
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 5px;
      background: var(--bg-code);
      border: 1px solid var(--border);
      color: var(--text-secondary);
    }

    .empty-state {
      text-align: center;
      padding: 40px 20px;
      color: var(--text-muted);
      background: var(--bg-elevated);
      border: 1px dashed var(--border-strong);
      border-radius: var(--radius);
    }

    .footer {
      margin-top: 32px;
      padding-top: 16px;
      border-top: 1px solid var(--border);
      font-size: 12px;
      color: var(--text-muted);
      display: flex;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
    }

    @media (max-width: 640px) {
      .step { grid-template-columns: 1fr; }
      .step-rail { display: none; }
      .step-time { display: none; }
    }
  </style>
</head>
<body>
  <main class="container">
    <header class="hero">
      <div class="hero-top">
        <div class="brand-row">
          <svg class="brand-icon" viewBox="0 0 256 256" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
            <rect x="26" y="26" width="204" height="204" rx="44" fill="#161412" stroke="#F97316" stroke-width="10"/>
            <rect x="74" y="48" width="108" height="12" rx="6" fill="#F97316"/>
            <rect x="52" y="76" width="152" height="110" rx="20" fill="#231812" stroke="#F97316" stroke-opacity="0.6" stroke-width="4"/>
            <circle cx="76" cy="96" r="7" fill="#EF4444"/>
            <path d="M66 138 L92 138 L104 112 L118 160 L132 98 L146 150 L158 126 L168 138 L192 138" fill="none" stroke="#FB923C" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <div>
            <div class="kicker-row">
              <span>AGENT BLACKBOX · FLIGHT REPLAY</span>
              <span class="agent-pill">${safeAgent}</span>
              ${
                options?.excerptInfo
                  ? `<span class="agent-pill">EXCERPT · ${escapeHtml(options.excerptInfo.label)}</span>`
                  : ""
              }
            </div>
            <h1>${safeTitle}</h1>
          </div>
        </div>
        <button type="button" id="theme-toggle" class="theme-btn" aria-label="Toggle light or dark theme">☀ Light Mode</button>
      </div>
      <div class="meta-line">
        <span>ID: ${safeId}</span>
        <span>Recorded: ${safeStarted}</span>
        ${summary.projectName ? `<span>Project: ${escapeHtml(summary.projectName)}</span>` : ""}
        ${summary.model ? `<span>Model: ${escapeHtml(summary.model)}</span>` : ""}
      </div>
      <div class="shield-banner" role="status">
        <div class="shield-left">
          <span>&#x1F6E1; Redaction Shield Active</span>
          <span>&middot;</span>
          <span>${redactions.total.toLocaleString()} item${redactions.total === 1 ? "" : "s"} scrubbed</span>
        </div>
        <div class="shield-details">${safeBreakdown}</div>
      </div>
    </header>

    <section class="kpis" aria-label="Session telemetry">
      <div class="kpi">
        <div class="kpi-label">Duration</div>
        <div class="kpi-value">${escapeHtml(formatDuration(summary.durationSec))}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Total Steps</div>
        <div class="kpi-value">${summary.stepCount.toLocaleString()}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Tool Calls</div>
        <div class="kpi-value">${summary.toolCallCount.toLocaleString()}</div>
      </div>
      <div class="kpi${summary.errorCount > 0 ? " kpi-error" : ""}">
        <div class="kpi-label">Errors</div>
        <div class="kpi-value">${summary.errorCount.toLocaleString()}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Files Touched</div>
        <div class="kpi-value">${summary.filesTouched.length.toLocaleString()}</div>
      </div>
      <div class="kpi kpi-shield">
        <div class="kpi-label">Secrets Redacted</div>
        <div class="kpi-value">${redactions.total.toLocaleString()}</div>
      </div>
    </section>

    ${filesSection}

    <section class="toolbar" aria-label="Timeline filters">
      <div class="filter-group" role="tablist">
        <button type="button" class="filter-btn active" data-filter="all">All (${steps.length})</button>
        <button type="button" class="filter-btn" data-filter="user">User (${userCount})</button>
        <button type="button" class="filter-btn" data-filter="tool">Tools (${toolCount})</button>
        <button type="button" class="filter-btn" data-filter="error">Errors (${errCount})</button>
      </div>
      <div class="toolbar-right">
        <input id="search-box" class="search-input" type="search" placeholder="Search prompts, tools, outputs…" aria-label="Search timeline" />
        <button type="button" id="toggle-details" class="toggle-details-btn">Expand All</button>
      </div>
    </section>

    ${excerptNotice}
    ${truncatedNotice}

    <section id="timeline" class="timeline" aria-label="Flight timeline">
      ${steps.map(renderStepHtml).join("\n")}
    </section>

    <div id="empty-state" class="empty-state" hidden>
      No steps match the current filter or search query.
    </div>

    <footer class="footer">
      <span>Generated by <strong>Agent Blackbox</strong> · Standalone zero-dependency HTML flight replay</span>
      <span>Redacted: ${redactions.apiKeys} keys · ${redactions.tokens} tokens · ${redactions.emails} emails · ${redactions.paths} paths</span>
    </footer>
  </main>

  <script>
    (function () {
      var root = document.documentElement;
      var themeBtn = document.getElementById("theme-toggle");
      var searchBox = document.getElementById("search-box");
      var toggleDetailsBtn = document.getElementById("toggle-details");
      var clearFileBtn = document.getElementById("clear-file-filter");
      var emptyState = document.getElementById("empty-state");
      var filterBtns = Array.prototype.slice.call(document.querySelectorAll(".filter-btn"));
      var filePills = Array.prototype.slice.call(document.querySelectorAll(".file-pill"));
      var stepEls = Array.prototype.slice.call(document.querySelectorAll(".step"));

      var activeFilter = "all";
      var activeFile = "";
      var allExpanded = false;

      if (themeBtn) {
        themeBtn.addEventListener("click", function () {
          var next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
          root.setAttribute("data-theme", next);
          themeBtn.textContent = next === "dark" ? "\u2600 Light Mode" : "\u263E Dark Mode";
        });
      }

      function applyFilters() {
        var q = (searchBox ? searchBox.value : "").trim().toLowerCase();
        var visible = 0;

        for (var i = 0; i < stepEls.length; i++) {
          var el = stepEls[i];
          var kind = el.getAttribute("data-kind") || "";
          var isErr = el.getAttribute("data-error") === "1";
          var files = (el.getAttribute("data-files") || "").split("|").filter(Boolean);

          var matchKind =
            activeFilter === "all" ||
            (activeFilter === "user" && kind === "user") ||
            (activeFilter === "tool" && kind === "tool") ||
            (activeFilter === "error" && (kind === "error" || isErr));

          var matchFile = !activeFile || files.indexOf(activeFile) !== -1;
          var matchQuery = !q || (el.textContent || "").toLowerCase().indexOf(q) !== -1;

          var show = matchKind && matchFile && matchQuery;
          el.hidden = !show;
          if (show) visible += 1;
        }

        if (emptyState) emptyState.hidden = visible > 0;
      }

      filterBtns.forEach(function (btn) {
        btn.addEventListener("click", function () {
          activeFilter = btn.getAttribute("data-filter") || "all";
          filterBtns.forEach(function (b) {
            b.classList.toggle("active", b === btn);
          });
          applyFilters();
        });
      });

      filePills.forEach(function (pill) {
        pill.addEventListener("click", function () {
          var f = pill.getAttribute("data-file") || "";
          activeFile = activeFile === f ? "" : f;
          filePills.forEach(function (p) {
            p.classList.toggle("active", p.getAttribute("data-file") === activeFile);
          });
          if (clearFileBtn) clearFileBtn.hidden = !activeFile;
          applyFilters();
        });
      });

      if (clearFileBtn) {
        clearFileBtn.addEventListener("click", function () {
          activeFile = "";
          filePills.forEach(function (p) { p.classList.remove("active"); });
          clearFileBtn.hidden = true;
          applyFilters();
        });
      }

      if (searchBox) {
        searchBox.addEventListener("input", applyFilters);
      }

      if (toggleDetailsBtn) {
        toggleDetailsBtn.addEventListener("click", function () {
          allExpanded = !allExpanded;
          var details = document.querySelectorAll("details.block");
          for (var i = 0; i < details.length; i++) {
            details[i].open = allExpanded;
          }
          toggleDetailsBtn.textContent = allExpanded ? "Collapse All" : "Expand All";
        });
      }

      document.addEventListener("click", function (ev) {
        var target = ev.target;
        if (!target || !target.getAttribute || target.getAttribute("data-copy") !== "1") return;
        var wrap = target.parentElement;
        var code = wrap ? wrap.querySelector("code") : null;
        if (!code || !navigator.clipboard) return;
        navigator.clipboard.writeText(code.textContent || "").then(function () {
          target.textContent = "Copied!";
          setTimeout(function () { target.textContent = "Copy"; }, 1400);
        }).catch(function () {});
      });
    })();
  </script>
</body>
</html>
`;
}

export interface ExportSessionReplayOptions
  extends SessionDiscoveryOptions,
    StepSelectionOptions {
  dataDir?: string;
  outputPath?: string;
  title?: string;
  includeSystem?: boolean;
  maxSteps?: number;
}

export function getReplaysDir(dataDir?: string): string {
  const base = dataDir?.trim()
    ? path.resolve(dataDir)
    : path.join(os.homedir(), ".agent-blackbox");
  return path.join(base, "replays");
}

export function exportSessionReplay(
  sessionIdOrPath: string,
  opts?: ExportSessionReplayOptions
): ExportReplayResult {
  const fullInspected = inspectSession(sessionIdOrPath, {
    antigravityDir: opts?.antigravityDir,
    claudeDir: opts?.claudeDir,
    codexDir: opts?.codexDir,
    homeDir: opts?.homeDir,
    includeSystem: opts?.includeSystem ?? false,
    maxSteps: opts?.maxSteps ?? 1500,
    maxFieldChars: 24000,
  });

  const {
    session: inspected,
    selectedSteps,
    selectionLabel,
    totalSessionSteps,
  } = filterSessionByStepSelection(fullInspected, {
    steps: opts?.steps,
    selectedSteps: opts?.selectedSteps,
    fromStep: opts?.fromStep,
    toStep: opts?.toStep,
  });

  const html = renderStandaloneReplayHtml(inspected, {
    titleOverride: opts?.title,
    excerptInfo:
      selectedSteps && selectionLabel
        ? { label: selectionLabel, totalSessionSteps }
        : undefined,
  });

  const replaysDir = getReplaysDir(opts?.dataDir);
  let targetPath: string;

  if (opts?.outputPath && opts.outputPath.trim()) {
    const rawOut = opts.outputPath.trim();
    const homeDir = opts?.homeDir ?? os.homedir();
    const expanded = rawOut.startsWith("~/") ? path.join(homeDir, rawOut.slice(2)) : rawOut;
    targetPath = path.resolve(expanded);
    if (!targetPath.toLowerCase().endsWith(".html")) {
      targetPath = `${targetPath}.html`;
    }
  } else {
    const slug = buildSessionSlug(
      opts?.title?.trim() || inspected.summary.title,
      inspected.summary.id
    );
    const suffix =
      selectedSteps && selectedSteps.length > 0
        ? `-steps-${buildStepSelectionSlug(selectedSteps)}-replay.html`
        : "-replay.html";
    targetPath = path.join(replaysDir, `${slug}${suffix}`);
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, html, "utf8");
  const stat = fs.statSync(targetPath);

  return {
    sessionId: inspected.summary.id,
    agent: inspected.summary.agent,
    title: opts?.title?.trim()
      ? redactText(opts.title.trim()).text
      : inspected.summary.title,
    outputPath: targetPath,
    displayPath: redactDisplayPath(targetPath),
    sizeBytes: stat.size,
    stepCount: inspected.steps.length,
    totalSessionSteps,
    selectedSteps,
    stepSelectionLabel: selectionLabel,
    redactions: inspected.redactions,
    exportedAt: new Date().toISOString(),
  };
}
