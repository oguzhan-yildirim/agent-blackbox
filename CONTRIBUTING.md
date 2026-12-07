# Contributing to Agent Blackbox

Thank you for helping improve **Agent Blackbox**! Bug reports, regression tests, documentation fixes, and focused Pull Requests are all welcome.

## Local Development Setup

Requires **Node.js >= 20**.

```bash
git clone https://github.com/oguzhan-yildirim/agent-blackbox.git
cd agent-blackbox
npm install
```

### Common Commands

```bash
npm run typecheck    # TypeScript strict check (tsc --noEmit)
npm run build        # Build single-file MCP App UI (Vite) + standalone server/CLI (esbuild)
npm test             # Run Vitest unit & MCP protocol tests
npm run pack:check   # Verify npm tarball contents cleanly
```

## Pull Request Guidelines

1. **Keep PRs focused:** One bug fix or feature per PR makes review fast and safe.
2. **Add regression tests:** Every bug fix or new rule/parser should include a Vitest test under `test/`.
3. **Preserve local-first & zero-telemetry principles:** Do not introduce outbound analytics, tracking beacons, or silent network calls.
4. **Verify before opening:** Make sure `npm run typecheck`, `npm run build`, and `npm test` all pass locally.
5. **Update `CHANGELOG.md`** under an `Unreleased` heading if your change affects CLI flags, MCP tool schemas, or UI behavior.

## Reporting Issues

- For bugs or feature ideas, open an issue using the repository templates under `.github/ISSUE_TEMPLATE/`.
- For security vulnerabilities, please follow [SECURITY.md](./SECURITY.md) instead of opening a public issue.
