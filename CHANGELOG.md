# Changelog

All notable changes to **Agent Blackbox** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.2] - 2026-12-20

### Added
- **Official MCP Registry manifest (`server.json` & `mcpName`):** Added `server.json` and `"mcpName": "io.github.oguzhan-yildirim/agent-blackbox"` in `package.json`, validated against `https://registry.modelcontextprotocol.io` (`mcp-publisher validate`) and included `server.json` + `glama.json` in npm tarballs.

### Security & Quality
- **Default-deny `app_*` UI bridge gating:** Internal UI bridge tools (`app_list_sessions`, `app_inspect_session`, `app_export_replay`) are now disabled by default unless the client advertises the MCP Apps extension (`io.modelcontextprotocol/ui`), identifies as a known MCP App host (`antigravity` or `agent-blackbox`), or sets `AGENT_BLACKBOX_FORCE_APP_TOOLS=1`. Headless and terminal MCP clients now see only the 4 public tools.
- **Glama TDQS schema & annotation polish:** Added crisp titles, non-overlapping tool descriptions with sibling-tool routing guidance, detailed Zod parameter descriptions (formats, defaults, constraints), and accurate MCP tool annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) across all tools.

## [1.1.1] - 2026-12-06

### Fixed
- **Collision-free excerpt filenames:** Encoded exact step selections into exported HTML filenames (`steps-2_4` for discrete selections vs `steps-2-4` for contiguous ranges, plus a short SHA-256 suffix for long selections) so exporting different excerpts from the same session never overwrites earlier files.
- Added regression tests covering discrete vs. range selection filename generation.

## [1.1.0] - 2026-12-06

### Added
- **Export Selected Steps & Ranges:** Filter timeline exports to specific steps or ranges (`--steps=12-20,25` in CLI, checkbox + Shift-click range selection in the interactive UI).
- **One-Click "Around Errors ±2" preset** in the UI to extract concise failure excerpts for Pull Request reviews and bug reports.

## [1.0.0] - 2026-12-05

### Added
- Auto-discovery and fast local indexing for Antigravity, Claude Code, and Codex JSONL session logs.
- Deterministic secret and PII redactor (API keys, tokens, emails, private paths, bearer credentials).
- Standalone, zero-dependency, XSS-safe HTML session replay exporter and interactive MCP App timeline viewer.
