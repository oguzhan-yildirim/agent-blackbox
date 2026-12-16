import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  APP_MIME_TYPE,
  APP_TOOLS,
  PUBLIC_TOOLS,
  createAgentBlackboxServer,
} from "../src/server/mcp-server.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const UI_EXT = "io.modelcontextprotocol/ui";

interface ToolCallResult {
  isError?: boolean;
  content: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
}

function createSampleFixture() {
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

  return { tmpRoot, tmpData, agyBrain, claudeDir, codexDir, sampleSessionId };
}

describe("Agent Blackbox MCP Server & MCP App Protocol E2E", () => {
  it("exposes MCP tools, Antigravity UI entrypoints, ui:// resource, TDQS schemas, and full inspect/export flow for UI-capable clients", async () => {
    const { tmpRoot, tmpData, agyBrain, claudeDir, codexDir, sampleSessionId } =
      createSampleFixture();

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

    const client = new Client(
      { name: "abx-test-client", version: "1.0.0" },
      {
        capabilities: {
          extensions: {
            [UI_EXT]: { mimeTypes: [APP_MIME_TYPE] },
          },
        } as Record<string, unknown>,
      }
    );

    try {
      await client.connect(transport);
      await client.ping();

      // 1. Verify exposed tools, TDQS metadata, and annotations
      const toolsRes = await client.listTools();
      const toolNames = toolsRes.tools.map((t) => t.name);
      expect(toolNames).toHaveLength(7);
      for (const name of [...PUBLIC_TOOLS, ...APP_TOOLS]) {
        expect(toolNames).toContain(name);
      }

      for (const tool of toolsRes.tools) {
        expect(tool.title?.trim().length).toBeGreaterThan(0);
        expect(tool.description?.trim().length).toBeGreaterThan(20);
        expect(typeof tool.annotations?.readOnlyHint).toBe("boolean");
        expect(typeof tool.annotations?.destructiveHint).toBe("boolean");
        expect(typeof tool.annotations?.idempotentHint).toBe("boolean");
        expect(typeof tool.annotations?.openWorldHint).toBe("boolean");

        const props = (tool.inputSchema?.properties ?? {}) as Record<
          string,
          { description?: string }
        >;
        for (const [paramName, schema] of Object.entries(props)) {
          expect(
            schema.description?.trim().length,
            `${tool.name}.${paramName} must have a clear description`
          ).toBeGreaterThan(10);
        }
      }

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
      expect(uiRes?.mimeType).toBe(APP_MIME_TYPE);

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
      expect(inspected.steps?.length ?? 0).toBeGreaterThanOrEqual(3);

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

  it("exposes ONLY the 4 public tools over stdio to a headless MCP client", async () => {
    const { tmpRoot, tmpData, agyBrain, claudeDir, codexDir } = createSampleFixture();
    const env = { ...process.env };
    delete env.AGENT_BLACKBOX_FORCE_APP_TOOLS;

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.join(repoRoot, "dist/server.js"), `--data-dir=${tmpData}`],
      env: {
        ...env,
        AGENT_BLACKBOX_ANTIGRAVITY_DIR: agyBrain,
        AGENT_BLACKBOX_CLAUDE_DIR: claudeDir,
        AGENT_BLACKBOX_CODEX_DIR: codexDir,
      },
    });

    const client = new Client({ name: "glama-scanner", version: "1.0.0" });

    try {
      await client.connect(transport);
      await client.ping();

      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names.filter((n) => n.startsWith("app_"))).toEqual([]);
      expect([...names].sort()).toEqual([...PUBLIC_TOOLS].sort());
      expect(names).toHaveLength(4);
    } finally {
      await client.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("app-only UI bridge tools are gated by client (default-deny)", () => {
  const { tmpRoot, tmpData, agyBrain, claudeDir, codexDir, sampleSessionId } =
    createSampleFixture();
  const appHtmlPath = path.join(repoRoot, "dist/app.html");
  const open: Array<() => Promise<void>> = [];

  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    for (const closeFn of open) await closeFn();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  async function connect(name: string, capabilities: Record<string, unknown> = {}) {
    const { server } = createAgentBlackboxServer({
      dataDir: tmpData,
      appHtmlPath,
      discovery: {
        antigravityDir: agyBrain,
        claudeDir,
        codexDir,
      },
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    const client = new Client({ name, version: "1.0.0" }, { capabilities });
    await client.connect(ct);
    open.push(async () => {
      await client.close();
      await server.close();
    });
    // Round-trip once so the server has processed notifications/initialized.
    await client.ping();
    return { client, server };
  }

  const listToolNames = async (client: Client) =>
    (await client.listTools()).tools.map((t) => t.name);

  async function callOutcome(client: Client, name: string, args: Record<string, unknown>) {
    try {
      const r = (await client.callTool({ name, arguments: args })) as ToolCallResult;
      return {
        isError: r.isError === true,
        text: r.content.map((c) => c.text ?? "").join("\n"),
      };
    } catch (e) {
      return { isError: true, text: e instanceof Error ? e.message : String(e) };
    }
  }

  it.each([
    "claude-code",
    "Codex",
    "cursor-agent",
    "gemini-cli-mcp-client",
    "opencode",
    "zed",
    "windsurf",
    "glama-scanner",
    "unknown-agent",
    "abx-test-client",
  ])("headless non-UI host %s sees ONLY the 4 public tools (0 app_* tools)", async (name) => {
    const { client } = await connect(name);
    const names = await listToolNames(client);
    expect(names.filter((n) => n.startsWith("app_"))).toEqual([]);
    expect([...names].sort()).toEqual([...PUBLIC_TOOLS].sort());
    expect(names).toHaveLength(4);
  });

  it("headless non-UI hosts cannot invoke disabled app_* tools while public tools remain callable", async () => {
    for (const host of ["claude-code", "glama-scanner", "unknown-agent"]) {
      const { client } = await connect(host);
      const listApp = await callOutcome(client, "app_list_sessions", {});
      expect(listApp.isError).toBe(true);
      expect(listApp.text).toMatch(/disabled/i);

      const inspectApp = await callOutcome(client, "app_inspect_session", {
        sessionIdOrPath: sampleSessionId,
      });
      expect(inspectApp.isError).toBe(true);
      expect(inspectApp.text).toMatch(/disabled/i);

      const exportApp = await callOutcome(client, "app_export_replay", {
        sessionIdOrPath: sampleSessionId,
      });
      expect(exportApp.isError).toBe(true);
      expect(exportApp.text).toMatch(/disabled/i);

      // Public tools continue to work normally.
      expect((await callOutcome(client, "list_agent_sessions", {})).isError).toBe(false);
    }
  });

  it("client advertising io.modelcontextprotocol/ui capability sees all 7 tools and can call app_* tools", async () => {
    const { client, server } = await connect("claude-code", {
      extensions: { [UI_EXT]: { mimeTypes: [APP_MIME_TYPE] } },
    });
    expect(server.server.getClientCapabilities()?.extensions?.[UI_EXT]).toEqual({
      mimeTypes: [APP_MIME_TYPE],
    });
    const names = await listToolNames(client);
    expect(names).toHaveLength(7);
    expect([...names].sort()).toEqual([...PUBLIC_TOOLS, ...APP_TOOLS].sort());

    const res = await callOutcome(client, "app_list_sessions", {});
    expect(res.isError).toBe(false);
  });

  it.each(["antigravity", "agent-blackbox"])(
    "known MCP App host %s sees all 7 tools without advertising UI extension capability",
    async (name) => {
      const { client } = await connect(name);
      const names = await listToolNames(client);
      expect(names).toHaveLength(7);
      expect([...names].sort()).toEqual([...PUBLIC_TOOLS, ...APP_TOOLS].sort());

      const res = await callOutcome(client, "app_list_sessions", {});
      expect(res.isError).toBe(false);
    }
  );

  it("AGENT_BLACKBOX_FORCE_APP_TOOLS=1 exposes all 7 tools even for headless clients", async () => {
    vi.stubEnv("AGENT_BLACKBOX_FORCE_APP_TOOLS", "1");
    const { client } = await connect("codex");
    const names = await listToolNames(client);
    expect(names).toHaveLength(7);
    expect([...names].sort()).toEqual([...PUBLIC_TOOLS, ...APP_TOOLS].sort());

    const res = await callOutcome(client, "app_list_sessions", {});
    expect(res.isError).toBe(false);
  });
});
