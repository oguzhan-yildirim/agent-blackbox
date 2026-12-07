# Security Policy

## Supported Versions

Security fixes are applied to the latest released minor version of **Agent Blackbox**:

| Version | Supported |
| :--- | :---: |
| `1.1.1` (latest) | ✅ |

## Security Posture

- **Local-first & zero telemetry:** Session logs are read locally and never uploaded anywhere.
- **Deterministic secret & PII redaction:** API tokens, private keys, auth headers, and sensitive values are scrubbed before rendering or exporting HTML replays.
- **XSS-safe standalone HTML exports:** All user, model, and tool payloads are safely escaped when generating shareable replay files.
- If you discover a secret pattern that escapes redaction or an HTML escaping bypass, please report it privately via GitHub Security Advisories.

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report them privately via GitHub Security Advisories:

- https://github.com/oguzhan-yildirim/agent-blackbox/security/advisories/new

Please include:
- A clear description of the vulnerability and potential impact.
- Minimal reproduction steps or a proof-of-concept fixture.
- Your Node.js version and host client (Claude Code, Antigravity, Cursor, Codex, or CLI).

You can expect an acknowledgement within **72 hours** and a coordinated fix + advisory once verified.
