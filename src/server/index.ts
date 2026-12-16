import path from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { AgentFilter } from "../shared/types.js";
import {
  exportSessionReplay,
  formatBytes,
  formatDuration,
  formatOffset,
} from "./exporter.js";
import { createAgentBlackboxServer, VERSION } from "./mcp-server.js";
import { inspectSession, listSessions } from "./sessions.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function parseCliFlags(argv: string[]): {
  command?: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
} {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith("-")) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (arg === "-h") {
      flags.help = true;
    } else if (arg === "-v") {
      flags.version = true;
    } else {
      positionals.push(arg);
    }
  }

  return {
    command: positionals[0],
    positionals: positionals.slice(1),
    flags,
  };
}

function printHelp(): void {
  console.log(
    `
agent-blackbox v${VERSION} — Flight recorder & redacted HTML replay exporter for AI coding agents

Usage:
  agent-blackbox                                        Start MCP stdio server (default)
  agent-blackbox list [--agent=all|antigravity|claude|codex] [--query=...] [--limit=20]
  agent-blackbox inspect <id-or-path> [--limit=40] [--system] [--json]
  agent-blackbox export <id-or-path> [--steps=12-20,25] [--out=file.html] [--title="..."] [--system]

Options:
  --data-dir=<path>    Persistent data directory for saved replays (default: ~/.agent-blackbox)
  --app-html=<path>    Custom path to built MCP App HTML
  --agent=<kind>       Filter sessions: all, antigravity, claude, codex
  --steps=<spec>       Export only selected step range(s), e.g. '12-20' or '3,12-18,24'
  --from=<n>           Start 1-based step index for range export
  --to=<n>             End 1-based step index for range export
  --out=<file.html>    Output HTML file path for 'export'
  --json               Print structured JSON output
  -h, --help           Show help
  -v, --version        Show version
`.trim()
  );
}

async function runCli(
  command: string,
  positionals: string[],
  flags: Record<string, string | boolean>,
  dataDir?: string
): Promise<void> {
  switch (command) {
    case "list": {
      const agent = (typeof flags.agent === "string" ? flags.agent : "all") as AgentFilter;
      const query = typeof flags.query === "string" ? flags.query : "";
      const limit =
        typeof flags.limit === "string" && !Number.isNaN(Number(flags.limit))
          ? Number(flags.limit)
          : 20;

      const res = listSessions({ agent, query, limit });
      if (flags.json) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }

      console.log(
        `\nAgent Blackbox — Discovered ${res.totalDiscovered} session(s) ` +
          `(Antigravity: ${res.countsByAgent.antigravity}, Claude: ${res.countsByAgent.claude}, Codex: ${res.countsByAgent.codex})\n`
      );
      if (res.sessions.length === 0) {
        console.log("No matching sessions found.");
        return;
      }
      for (const s of res.sessions) {
        const err = s.errorCount > 0 ? `  [${s.errorCount} err]` : "";
        console.log(
          `[${s.agent.padEnd(11)}] ${s.id.slice(0, 12).padEnd(12)}  ${formatDuration(s.durationSec).padStart(7)}  ` +
            `${String(s.stepCount).padStart(4)} steps  ${String(s.toolCallCount).padStart(3)} tools${err}`
        );
        console.log(`              ${s.title}`);
        console.log(`              ${s.filePath} (${formatBytes(s.sizeBytes)})\n`);
      }
      return;
    }

    case "inspect": {
      const target = positionals[0];
      if (!target) {
        console.error("Usage: agent-blackbox inspect <id-or-path> [--limit=40] [--system] [--json]");
        process.exit(1);
      }
      const maxSteps =
        typeof flags.limit === "string" && !Number.isNaN(Number(flags.limit))
          ? Number(flags.limit)
          : 40;
      const includeSystem = Boolean(flags.system);

      const inspected = inspectSession(target, { maxSteps, includeSystem });
      if (flags.json) {
        console.log(JSON.stringify(inspected, null, 2));
        return;
      }

      const { summary, redactions, steps } = inspected;
      console.log(`\n${summary.title}`);
      console.log(
        `Agent: ${summary.agent} | ID: ${summary.id} | Duration: ${formatDuration(summary.durationSec)} | Steps: ${summary.stepCount} | Tools: ${summary.toolCallCount} | Errors: ${summary.errorCount}`
      );
      console.log(
        `Redaction Shield: ${redactions.total} scrubbed (${redactions.apiKeys} keys, ${redactions.tokens} tokens, ${redactions.emails} emails, ${redactions.paths} paths)`
      );
      if (summary.filesTouched.length > 0) {
        console.log(`Files Touched (${summary.filesTouched.length}): ${summary.filesTouched.slice(0, 8).join(", ")}`);
      }
      console.log("");
      for (const st of steps) {
        const badge = st.isError ? `${st.kind.toUpperCase()}!` : st.kind.toUpperCase();
        const snippet = (st.content || st.toolInput || st.toolOutput || "")
          .replace(/\s+/g, " ")
          .slice(0, 120);
        console.log(
          `#${String(st.index).padStart(2, "0")} ${formatOffset(st.offsetSec).padEnd(8)} [${badge.padEnd(9)}] ${st.label}`
        );
        if (snippet) console.log(`    ${snippet}`);
      }
      console.log("");
      return;
    }

    case "export": {
      const target = positionals[0];
      if (!target) {
        console.error("Usage: agent-blackbox export <id-or-path> [--out=file.html] [--title=...]");
        process.exit(1);
      }
      const outputPath = typeof flags.out === "string" ? flags.out : undefined;
      const title = typeof flags.title === "string" ? flags.title : undefined;
      const stepsSpec = typeof flags.steps === "string" ? flags.steps : undefined;
      const fromStep =
        typeof flags.from === "string" && !Number.isNaN(Number(flags.from))
          ? Number(flags.from)
          : undefined;
      const toStep =
        typeof flags.to === "string" && !Number.isNaN(Number(flags.to))
          ? Number(flags.to)
          : undefined;
      const includeSystem = Boolean(flags.system);

      const result = exportSessionReplay(target, {
        dataDir,
        outputPath,
        title,
        steps: stepsSpec,
        fromStep,
        toStep,
        includeSystem,
      });

      if (flags.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }

      console.log(`\n✓ Exported standalone redacted HTML flight replay`);
      console.log(`  Title:     ${result.title}`);
      console.log(`  Agent:     ${result.agent} (${result.sessionId})`);
      console.log(`  File:      ${result.outputPath} (${formatBytes(result.sizeBytes)})`);
      console.log(
        `  Steps:     ${
          result.stepSelectionLabel && result.totalSessionSteps
            ? `${result.stepCount} of ${result.totalSessionSteps} (${result.stepSelectionLabel})`
            : result.stepCount
        }`
      );
      console.log(
        `  Redacted:  ${result.redactions.total} total (${result.redactions.apiKeys} API keys, ${result.redactions.tokens} tokens, ${result.redactions.emails} emails, ${result.redactions.paths} home paths)\n`
      );
      return;
    }

    default:
      console.error(`Unknown command: ${command}`);
      printHelp();
      process.exit(1);
  }
}

async function main(): Promise<void> {
  const { command, positionals, flags } = parseCliFlags(process.argv.slice(2));

  if (flags.help) {
    printHelp();
    return;
  }
  if (flags.version) {
    console.log(VERSION);
    return;
  }

  const dataDir =
    typeof flags["data-dir"] === "string"
      ? flags["data-dir"]
      : typeof flags["data_dir"] === "string"
        ? flags["data_dir"]
        : undefined;

  if (command && command !== "serve") {
    await runCli(command, positionals, flags, dataDir);
    return;
  }

  // Default: MCP stdio server mode
  const appHtmlPath =
    typeof flags["app-html"] === "string"
      ? path.resolve(flags["app-html"])
      : path.resolve(__dirname, "app.html");

  const { server } = createAgentBlackboxServer({
    dataDir,
    appHtmlPath,
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[agent-blackbox] Fatal error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
