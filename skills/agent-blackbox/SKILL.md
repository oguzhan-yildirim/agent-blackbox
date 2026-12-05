---
name: agent-blackbox
description: >-
  Flight recorder for AI coding agents: auto-discover local Antigravity, Claude
  Code, and Codex sessions, scrub secrets and PII automatically, inspect
  step-by-step tool timelines, and export standalone shareable HTML replays. Use
  whenever the user asks to inspect past agent sessions, review transcripts,
  debug tool errors, redact sensitive logs, or export a shareable replay.
---

# Agent Blackbox

Use the `agent-blackbox` MCP tools to inspect local AI coding agent sessions,
verify automatic secret & PII redaction, and generate standalone interactive
HTML flight replays that are safe to attach to GitHub PRs or share with a team.

## Available MCP Tools

1. **`open_agent_blackbox`** — Opens the interactive Agent Blackbox Flight
   Recorder UI (inline, side pane, or full-page sidebar) listing discovered
   Antigravity, Claude Code, and Codex sessions with live timeline inspection
   and one-click HTML replay export.
2. **`list_agent_sessions`** — Scans local agent transcript directories
   (`~/.gemini/antigravity/brain`, `~/.claude/projects`, `~/.codex/sessions`)
   and returns redacted session summaries with duration, step count, tool calls,
   errors, and files touched.
3. **`inspect_agent_session`** — Parses a session by ID or custom `.jsonl` file
   path, scrubs all API keys, tokens, JWTs, emails, and home paths, and returns
   the step-by-step timeline plus exact redaction counts per category.
4. **`export_session_replay`** — Generates a self-contained, zero-dependency,
   XSS-safe interactive HTML flight replay file with dark/light toggle, KPIs,
   search, filters, collapsible tool blocks, and a Redaction Shield proof badge.

## Recommended Workflow

1. **Browse visually**: Call `open_agent_blackbox` when the user wants to
   explore their sessions or pick one interactively.
2. **Find a session**: Call `list_agent_sessions` with optional `agent`
   (`antigravity`, `claude`, `codex`) and `query` filters.
3. **Inspect & verify redaction**: Call `inspect_agent_session` with a session
   ID or custom `.jsonl` path to review tool calls, errors, and redaction proof.
4. **Export shareable replay**: Call `export_session_replay` and report the
   exact saved `.html` path and redaction summary so the user can open or share
   it with confidence.
