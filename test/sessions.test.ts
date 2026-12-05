import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearSessionCache,
  inspectSession,
  listSessions,
  parseSessionFile,
} from "../src/server/sessions.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "abx-sessions-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  clearSessionCache();
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("Multi-Agent Session Discovery & JSONL Parsers", () => {
  it("discovers and parses Antigravity, Claude Code, and Codex transcripts cleanly", () => {
    const root = makeTempDir();
    const agyRoot = path.join(root, ".gemini", "antigravity", "brain");
    const claudeRoot = path.join(root, ".claude", "projects");
    const codexRoot = path.join(root, ".codex", "sessions");

    // 1. Antigravity fixture
    const agyFile = path.join(
      agyRoot,
      "11111111-aaaa-bbbb-cccc-111111111111",
      ".system_generated",
      "logs",
      "transcript.jsonl"
    );
    fs.mkdirSync(path.dirname(agyFile), { recursive: true });
    fs.writeFileSync(
      agyFile,
      [
        JSON.stringify({
          step_index: 1,
          source: "USER_EXPLICIT",
          type: "USER_INPUT",
          status: "DONE",
          created_at: "2026-12-01T10:00:00Z",
          content: "Fix auth bug in /Users/alice/app/src/auth.ts using key ghp_aaaaaaaaaaaaaaaaaaaaaaaa",
        }),
        JSON.stringify({
          step_index: 2,
          source: "MODEL",
          type: "PLANNER_RESPONSE",
          status: "DONE",
          created_at: "2026-12-01T10:00:10Z",
          input_tokens: 1200,
          output_tokens: 150,
          thinking: "Let's read auth.ts first.",
          tool_calls: [
            {
              name: "read_file",
              args: { Path: "/Users/alice/app/src/auth.ts" },
            },
          ],
        }),
        JSON.stringify({
          step_index: 3,
          source: "MODEL",
          type: "GENERIC",
          status: "DONE",
          created_at: "2026-12-01T10:00:11Z",
          content: "export const email = 'alice@company.com';",
        }),
        JSON.stringify({
          step_index: 4,
          source: "SYSTEM",
          type: "ERROR_MESSAGE",
          status: "DONE",
          created_at: "2026-12-01T10:00:25Z",
          error: "Test suite exited with code 1",
        }),
        JSON.stringify({
          step_index: 5,
          source: "MODEL",
          type: "PLANNER_RESPONSE",
          status: "DONE",
          created_at: "2026-12-01T10:01:00Z",
          content: "Patched the token verifier and verified tests pass.",
        }),
      ].join("\n"),
      "utf8"
    );

    // 2. Claude Code fixture
    const claudeFile = path.join(claudeRoot, "-Users-alice-payments-api", "22222222-cccc-dddd-eeee-222222222222.jsonl");
    fs.mkdirSync(path.dirname(claudeFile), { recursive: true });
    fs.writeFileSync(
      claudeFile,
      [
        JSON.stringify({ type: "tools-used", tools: ["Edit"], sessionId: "22222222-cccc-dddd-eeee-222222222222" }),
        JSON.stringify({
          type: "user",
          timestamp: "2026-12-02T12:00:00Z",
          cwd: "/Users/alice/payments-api",
          sessionId: "22222222-cccc-dddd-eeee-222222222222",
          message: { role: "user", content: "Refactor Stripe webhook verification" },
        }),
        JSON.stringify({
          type: "assistant",
          timestamp: "2026-12-02T12:00:15Z",
          sessionId: "22222222-cccc-dddd-eeee-222222222222",
          message: {
            role: "assistant",
            model: "claude-opus-4-5",
            content: [
              { type: "thinking", thinking: "Inspecting webhook handler" },
              {
                type: "tool_use",
                id: "toolu_01",
                name: "Edit",
                input: { file_path: "/Users/alice/payments-api/webhook.ts" },
              },
            ],
          },
        }),
        JSON.stringify({
          type: "user",
          timestamp: "2026-12-02T12:00:20Z",
          sessionId: "22222222-cccc-dddd-eeee-222222222222",
          message: {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "toolu_01",
                content: "Permission denied on webhook.ts",
                is_error: true,
              },
            ],
          },
        }),
      ].join("\n"),
      "utf8"
    );

    // 3. Codex fixture
    const codexFile = path.join(
      codexRoot,
      "2026",
      "12",
      "03",
      "rollout-2026-12-03T14-00-00-33333333-4444-5555-6666-333333333333.jsonl"
    );
    fs.mkdirSync(path.dirname(codexFile), { recursive: true });
    fs.writeFileSync(
      codexFile,
      [
        JSON.stringify({
          timestamp: "2026-12-03T14:00:00Z",
          type: "session_meta",
          payload: {
            session_id: "33333333-4444-5555-6666-333333333333",
            cwd: "/Users/alice/cli-tool",
          },
        }),
        JSON.stringify({
          timestamp: "2026-12-03T14:00:02Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "Add --json flag to CLI list command" }],
          },
        }),
        JSON.stringify({
          timestamp: "2026-12-03T14:00:08Z",
          type: "response_item",
          payload: {
            type: "function_call",
            call_id: "call_1",
            name: "apply_patch",
            arguments: "*** Update File: src/cli.ts\n@@ -1 +1 @@\n+export const json = true;",
          },
        }),
        JSON.stringify({
          timestamp: "2026-12-03T14:00:10Z",
          type: "response_item",
          payload: {
            type: "function_call_output",
            call_id: "call_1",
            output: "Success. Updated 1 file.",
          },
        }),
        JSON.stringify({
          timestamp: "2026-12-03T14:00:32Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "Added the --json flag to src/cli.ts." }],
          },
        }),
      ].join("\n"),
      "utf8"
    );

    const opts = {
      homeDir: root,
      antigravityDir: agyRoot,
      claudeDir: claudeRoot,
      codexDir: codexRoot,
    };

    const listed = listSessions(opts);
    expect(listed.totalDiscovered).toBe(3);
    expect(listed.countsByAgent).toEqual({
      antigravity: 1,
      claude: 1,
      codex: 1,
      custom: 0,
    });

    // Verify Antigravity inspection, pairing, redaction & title sanitization
    const agy = inspectSession("11111111", opts);
    expect(agy.summary.agent).toBe("antigravity");
    expect(agy.summary.durationSec).toBe(60);
    expect(agy.summary.toolCallCount).toBe(1);
    expect(agy.summary.errorCount).toBe(1);
    expect(agy.summary.title).toContain("[REDACTED_GITHUB_TOKEN]");
    expect(agy.summary.title).not.toContain("/Users/alice");
    expect(agy.summary.filesTouched).toContain("~/app/src/auth.ts");
    expect(agy.redactions.apiKeys).toBe(1);
    expect(agy.redactions.emails).toBe(1);
    expect(agy.redactions.paths).toBeGreaterThanOrEqual(2);
    // Tool call paired with GENERIC output
    const readTool = agy.steps.find((s) => s.toolName === "read_file");
    expect(readTool?.toolOutput).toContain("[REDACTED_EMAIL]");

    // Verify Claude Code inspection + tool_result error linking
    const claude = inspectSession("22222222-cccc-dddd-eeee-222222222222", opts);
    expect(claude.summary.agent).toBe("claude");
    expect(claude.summary.model).toBe("claude-opus-4-5");
    expect(claude.summary.projectName).toBe("payments-api");
    expect(claude.summary.errorCount).toBe(1);
    expect(claude.summary.filesTouched).toContain("~/payments-api/webhook.ts");
    const editStep = claude.steps.find((s) => s.toolName === "Edit");
    expect(editStep?.isError).toBe(true);
    expect(editStep?.toolOutput).toContain("Permission denied");

    // Verify Codex inspection + patch file extraction
    const codex = inspectSession("33333333", opts);
    expect(codex.summary.agent).toBe("codex");
    expect(codex.summary.durationSec).toBe(32);
    expect(codex.summary.filesTouched).toContain("src/cli.ts");
    const patchStep = codex.steps.find((s) => s.toolName === "apply_patch");
    expect(patchStep?.toolOutput).toContain("Updated 1 file");
  });

  it("parses arbitrary custom JSONL files with OpenAI and Gemini parts formats", () => {
    const dir = makeTempDir();
    const customPath = path.join(dir, "custom-chat.jsonl");
    fs.writeFileSync(
      customPath,
      [
        JSON.stringify({
          role: "user",
          timestamp: "2026-12-04T09:00:00Z",
          content: "Check logs for bob@acme.com",
        }),
        JSON.stringify({
          role: "model",
          timestamp: "2026-12-04T09:00:05Z",
          parts: [
            { text: "Running log search now." },
            { functionCall: { name: "grep_logs", args: { path: "/home/ops/app.log" } } },
          ],
        }),
        JSON.stringify({
          role: "tool",
          tool_name: "grep_logs",
          timestamp: "2026-12-04T09:00:08Z",
          output: "Authorization: Bearer raw_token_abcdef123456",
        }),
      ].join("\n"),
      "utf8"
    );

    const parsed = parseSessionFile(customPath);
    expect(parsed.summary.agent).toBe("custom");
    expect(parsed.summary.title).toBe("Check logs for [REDACTED_EMAIL]");
    expect(parsed.summary.toolCallCount).toBe(2);
    expect(parsed.summary.filesTouched).toContain("~/app.log");
    expect(parsed.redactions.emails).toBe(1);
    expect(parsed.redactions.paths).toBeGreaterThanOrEqual(1);
    expect(parsed.redactions.tokens).toBe(1);
  });
});
