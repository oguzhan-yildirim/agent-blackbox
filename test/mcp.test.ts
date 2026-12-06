import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

describe("Agent Blackbox MCP Server & MCP App Protocol E2E", () => {
  it("exposes MCP tools, Antigravity UI entrypoints, ui:// resource, and full inspect/export flow", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "abx-mcp-e2e-"));
    const tmpData = path.join(tmpRoot, "data");
    const agyBrain = path.join(tmpRoot, "agy-brain");
    const claudeDir = path.join(tmpRoot, "claude-projects");
    const codexDir = path.join(tmpRoot, "codex-sessions");

    const sampleSessionId = "aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb";
    const sampleTranscript = path.join(
      agyBrain,
      sampleSessionId,
      ".system_generated",
      "logs",
      "transcript.jsonl"
    );
    fs.mkdirSync(path.dirname(sampleTranscript), { recursive: true });
    fs.writeFileSync(
      sampleTranscript,
      [
        JSON.stringify({
          step_index: 1,
          source: "USER_EXPLICIT",
          type: "USER_INPUT",
          status: "DONE",
          created_at: "2026-12-05T15:00:00Z",
          content: "Build flight recorder with token ghp_1234567890abcdefghijklmnop for ops@example.com",
        }),
        JSON.stringify({
          step_index: 2,
          source: "MODEL",
          type: "PLANNER_RESPONSE",
          status: "DONE",
          created_at: "2026-12-05T15:00:15Z",
          content: "Inspecting workspace files now.",
          tool_calls: [
            {
              name: "write_file",
              args: { Path: "/Users/pilot/agent-blackbox/src/index.ts" },
            },
          ],
        }),
        JSON.stringify({
          step_index: 3,
          source: "MODEL",
          type: "GENERIC",
          status: "DONE",
          created_at: "2026-12-05T15:00:18Z",
          content: "Created file successfully.",
        }),
      ].join("\n"),
      "utf8"
    );

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.join(repoRoot, "dist/server.js"), `--data-dir=${tmpData}`],
      env: {
        ...process.env,
        AGENT_BLACKBOX_ANTIGRAVITY_DIR: agyBrain,
        AGENT_BLACKBOX_CLAUDE_DIR: claudeDir,
        AGENT_BLACKBOX_CODEX_DIR: codexDir,
      },
    });

    const client = new Client({ name: "abx-test-client", version: "1.0.0" });

    try {
      await client.connect(transport);

      // 1. Verify exposed tools and metadata
      const toolsRes = await client.listTools();
      const toolNames = toolsRes.tools.map((t) => t.name);
      expect(toolNames).toContain("open_agent_blackbox");
      expect(toolNames).toContain("list_agent_sessions");
      expect(toolNames).toContain("inspect_agent_session");
      expect(toolNames).toContain("export_session_replay");
      expect(toolNames).toContain("app_list_sessions");
      expect(toolNames).toContain("app_inspect_session");
      expect(toolNames).toContain("app_export_replay");

      const openTool = toolsRes.tools.find((t) => t.name === "open_agent_blackbox");
      const openMeta = (openTool as { _meta?: Record<string, unknown> })?._meta;
      expect((openMeta?.ui as { resourceUri?: string })?.resourceUri).toBe(
        "ui://agent-blackbox/app.html"
      );
      const agyUi = openMeta?.["com.google.antigravity/ui"] as {
        entrypoints?: Array<{ type: string; title: string }>;
      };
      expect(agyUi?.entrypoints).toEqual([
        { type: "aux_pane", title: "Agent Blackbox" },
        { type: "global", title: "Agent Blackbox" },
      ]);

      const appListTool = toolsRes.tools.find((t) => t.name === "app_list_sessions");
      const appListMeta = (appListTool as { _meta?: Record<string, unknown> })?._meta;
      expect((appListMeta?.ui as { visibility?: string[] })?.visibility).toEqual(["app"]);

      // 2. Verify self-contained MCP App UI resource
      const resourcesRes = await client.listResources();
      const uiRes = resourcesRes.resources.find((r) => r.uri === "ui://agent-blackbox/app.html");
      expect(uiRes).toBeDefined();
      expect(uiRes?.mimeType).toBe("text/html;profile=mcp-app");

      const htmlRes = await client.readResource({ uri: "ui://agent-blackbox/app.html" });
      const first = htmlRes.contents[0];
      expect("text" in first && first.text).toContain("<!doctype html>");
      expect("text" in first && first.text.length).toBeGreaterThan(50000);

      // 3. Verify entrypoint empty-object launch `{}` returns discovered sessions cleanly
      const launchRes = await client.callTool({ name: "open_agent_blackbox", arguments: {} });
      expect(launchRes.isError).toBeFalsy();
      const dash = launchRes.structuredContent as {
        sessions?: Array<{ id: string; title: string }>;
        totalDiscovered?: number;
      };
      expect(dash.totalDiscovered).toBe(1);
      expect(dash.sessions?.[0]?.id).toBe(sampleSessionId);
      expect(dash.sessions?.[0]?.title).toContain("[REDACTED_GITHUB_TOKEN]");

      // 4. Verify inspect_agent_session
      const inspectRes = await client.callTool({
        name: "inspect_agent_session",
        arguments: { sessionIdOrPath: sampleSessionId },
      });
      expect(inspectRes.isError).toBeFalsy();
      const inspected = inspectRes.structuredContent as {
        redactions?: { apiKeys: number; emails: number; paths: number; total: number };
        steps?: unknown[];
      };
      expect(inspected.redactions?.apiKeys).toBe(1);
      expect(inspected.redactions?.emails).toBe(1);
      expect((inspected.steps?.length ?? 0)).toBeGreaterThanOrEqual(3);

      // 5. Verify export_session_replay writes real standalone HTML to dataDir/replays/
      const exportRes = await client.callTool({
        name: "export_session_replay",
        arguments: { sessionIdOrPath: sampleSessionId },
      });
      expect(exportRes.isError).toBeFalsy();
      const exported = exportRes.structuredContent as { outputPath?: string; sizeBytes?: number };
      expect(exported.outputPath).toBeTruthy();
      expect(exported.outputPath?.startsWith(path.join(tmpData, "replays"))).toBe(true);
      expect(fs.existsSync(exported.outputPath!)).toBe(true);
      const savedHtml = fs.readFileSync(exported.outputPath!, "utf8");
      expect(savedHtml).toContain("Redaction Shield Active");
      expect(savedHtml).not.toContain("ghp_123456");
      expect(savedHtml).not.toContain("ops@example.com");

      // 6. Verify focused PR excerpt export via `steps` range parameter
      const excerptRes = await client.callTool({
        name: "export_session_replay",
        arguments: { sessionIdOrPath: sampleSessionId, steps: "2-3" },
      });
      expect(excerptRes.isError).toBeFalsy();
      const excerpt = excerptRes.structuredContent as {
        outputPath?: string;
        stepCount?: number;
        stepSelectionLabel?: string;
        selectedSteps?: number[];
      };
      expect(excerpt.stepCount).toBe(2);
      expect(excerpt.selectedSteps).toEqual([2, 3]);
      expect(excerpt.stepSelectionLabel).toBe("Steps 2–3");
      const excerptHtml = fs.readFileSync(excerpt.outputPath!, "utf8");
      expect(excerptHtml).toContain("EXCERPT · Steps 2–3");
      expect(excerptHtml).toContain('<span class="step-index">#02</span>');
      expect(excerptHtml).toContain('<span class="step-index">#03</span>');
      expect(excerptHtml).not.toContain('<span class="step-index">#01</span>');
    } finally {
      await client.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
