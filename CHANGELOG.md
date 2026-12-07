# Changelog

All notable changes to **Agent Blackbox** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
