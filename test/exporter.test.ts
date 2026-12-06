import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildStepSelectionSlug,
  exportSessionReplay,
  escapeHtml,
  formatStepSelectionLabel,
  parseStepSelection,
} from "../src/server/exporter.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "abx-export-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Standalone Interactive HTML Flight Replay Exporter", () => {
  it("escapes all HTML special characters cleanly", () => {
    const raw = `<script>alert("xss")</script> & 'quoted'`;
    expect(escapeHtml(raw)).toBe(
      "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; &#39;quoted&#39;"
    );
  });

  it("exports a self-contained, redacted, XSS-safe standalone HTML file", () => {
    const dir = makeTempDir();
    const transcript = path.join(dir, "xss-and-secrets.jsonl");
    fs.writeFileSync(
      transcript,
      [
        JSON.stringify({
          role: "user",
          timestamp: "2026-12-05T10:00:00Z",
          content: `Audit <script>alert("pwn")</script> with sk-ant-secretkey1234567890 for dev@corp.org`,
        }),
        JSON.stringify({
          role: "assistant",
          timestamp: "2026-12-05T10:00:12Z",
          content: `Checked <img src=x onerror="alert(1)"> in /Users/tester/repo/app.ts`,
          tool_calls: [
            {
              name: "run_shell",
              args: {
                command: "echo </script><svg onload=alert(2)>",
                path: "/Users/tester/repo/app.ts",
              },
            },
          ],
        }),
      ].join("\n"),
      "utf8"
    );

    const outPath = path.join(dir, "out", "my-replay.html");
    const result = exportSessionReplay(transcript, {
      outputPath: outPath,
    });

    expect(fs.existsSync(result.outputPath)).toBe(true);
    expect(result.outputPath).toBe(outPath);
    expect(result.redactions.apiKeys).toBe(1);
    expect(result.redactions.emails).toBe(1);
    expect(result.redactions.paths).toBeGreaterThanOrEqual(2);

    const html = fs.readFileSync(result.outputPath, "utf8");
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("Redaction Shield Active");
    expect(html).toContain('id="theme-toggle"');
    expect(html).toContain('id="search-box"');
    expect(html).toContain('data-filter="tool"');
    expect(html).toContain('data-filter="error"');
    expect(html).toContain("~/repo/app.ts");

    // Zero raw secrets leaked into HTML
    expect(html).not.toContain("sk-ant-secretkey");
    expect(html).not.toContain("dev@corp.org");
    expect(html).not.toContain("/Users/tester");

    // Zero raw XSS payloads unescaped
    expect(html).not.toContain('<script>alert("pwn")</script>');
    expect(html).not.toContain('<img src=x onerror="alert(1)">');
    expect(html).not.toContain("<svg onload=alert(2)>");
    expect(html).toContain("&lt;script&gt;alert(&quot;pwn&quot;)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).toContain("&lt;/script&gt;&lt;svg onload=alert(2)&gt;");
  });

  it("parses and formats step range selections cleanly", () => {
    expect(parseStepSelection("12-15")).toEqual([12, 13, 14, 15]);
    expect(parseStepSelection("3, 12-14, 20")).toEqual([3, 12, 13, 14, 20]);
    expect(parseStepSelection("15-12")).toEqual([12, 13, 14, 15]);
    expect(parseStepSelection("-3", 10)).toEqual([1, 2, 3]);
    expect(parseStepSelection("8-", 10)).toEqual([8, 9, 10]);
    expect(() => parseStepSelection("abc")).toThrow(/Invalid step number/i);
    expect(() => parseStepSelection("1-2-3")).toThrow(/Invalid step range/i);

    expect(formatStepSelectionLabel([5])).toBe("Step 5");
    expect(formatStepSelectionLabel([12, 13, 14, 15])).toBe("Steps 12–15");
    expect(formatStepSelectionLabel([3, 12, 13, 14, 22])).toBe("Steps 3, 12–14, 22");

    expect(buildStepSelectionSlug([5])).toBe("5");
    expect(buildStepSelectionSlug([2, 4])).toBe("2_4");
    expect(buildStepSelectionSlug([2, 3, 4])).toBe("2-4");
    expect(buildStepSelectionSlug([3, 12, 13, 14, 22])).toBe("3_12-14_22");
    // Very long disjoint selections get a deterministic hash suffix without colliding
    const manyA = Array.from({ length: 20 }, (_, i) => i * 2 + 1);
    const manyB = [...manyA.slice(0, -1), 99];
    expect(buildStepSelectionSlug(manyA)).not.toBe(buildStepSelectionSlug(manyB));
    expect(buildStepSelectionSlug(manyA).length).toBeLessThanOrEqual(36);
  });

  it("does not overwrite disjoint excerpt (2,4) when exporting contiguous range (2-4)", () => {
    const dir = makeTempDir();
    const dataDir = path.join(dir, "data");
    const transcript = path.join(dir, "collision-check.jsonl");
    fs.writeFileSync(
      transcript,
      [
        JSON.stringify({ role: "user", timestamp: "2026-12-06T10:00:00Z", content: "STEP_ONE_MSG" }),
        JSON.stringify({ role: "assistant", timestamp: "2026-12-06T10:00:05Z", content: "STEP_TWO_MSG" }),
        JSON.stringify({ role: "tool", timestamp: "2026-12-06T10:00:10Z", tool_name: "bash", content: "STEP_THREE_MIDDLE_ONLY" }),
        JSON.stringify({ role: "assistant", timestamp: "2026-12-06T10:00:15Z", content: "STEP_FOUR_MSG" }),
      ].join("\n"),
      "utf8"
    );

    const disjoint = exportSessionReplay(transcript, { dataDir, steps: "2,4" });
    const contiguous = exportSessionReplay(transcript, { dataDir, steps: "2-4" });

    expect(disjoint.outputPath).toContain("-steps-2_4-replay.html");
    expect(contiguous.outputPath).toContain("-steps-2-4-replay.html");
    expect(disjoint.outputPath).not.toBe(contiguous.outputPath);

    // Both files survive intact on disk
    const disjointHtml = fs.readFileSync(disjoint.outputPath, "utf8");
    const contiguousHtml = fs.readFileSync(contiguous.outputPath, "utf8");

    expect(disjointHtml).toContain("STEP_TWO_MSG");
    expect(disjointHtml).toContain("STEP_FOUR_MSG");
    expect(disjointHtml).not.toContain("STEP_THREE_MIDDLE_ONLY");

    expect(contiguousHtml).toContain("STEP_TWO_MSG");
    expect(contiguousHtml).toContain("STEP_THREE_MIDDLE_ONLY");
    expect(contiguousHtml).toContain("STEP_FOUR_MSG");
  });

  it("exports only selected steps for focused PR attachments, omitting unrelated tool output", () => {
    const dir = makeTempDir();
    const transcript = path.join(dir, "pr-excerpt.jsonl");
    fs.writeFileSync(
      transcript,
      [
        JSON.stringify({
          role: "user",
          timestamp: "2026-12-06T09:00:00Z",
          content: "Fix failing database migration",
        }),
        JSON.stringify({
          role: "tool",
          timestamp: "2026-12-06T09:00:05Z",
          tool_name: "list_dir",
          content: "UNRELATED_EARLY_TOOL_NOISE_XYZ",
        }),
        JSON.stringify({
          role: "assistant",
          timestamp: "2026-12-06T09:00:10Z",
          content: "Running failing migration check",
        }),
        JSON.stringify({
          role: "tool",
          timestamp: "2026-12-06T09:00:14Z",
          tool_name: "run_sql",
          is_error: true,
          content: "CRITICAL_FAILURE_TRACE_12345: column user_id missing",
        }),
        JSON.stringify({
          role: "assistant",
          timestamp: "2026-12-06T09:00:30Z",
          content: "UNRELATED_LATE_CLEANUP_OUTPUT_999",
        }),
      ].join("\n"),
      "utf8"
    );

    const result = exportSessionReplay(transcript, {
      dataDir: path.join(dir, "data"),
      steps: "3-4",
    });

    expect(result.stepCount).toBe(2);
    expect(result.totalSessionSteps).toBe(5);
    expect(result.selectedSteps).toEqual([3, 4]);
    expect(result.stepSelectionLabel).toBe("Steps 3–4");
    expect(result.outputPath).toContain("-steps-3-4-replay.html");

    const html = fs.readFileSync(result.outputPath, "utf8");
    expect(html).toContain("EXCERPT · Steps 3–4");
    expect(html).toContain("Focused PR excerpt:");
    expect(html).toContain("Running failing migration check");
    expect(html).toContain("CRITICAL_FAILURE_TRACE_12345");
    expect(html).toContain('<span class="step-index">#03</span>');
    expect(html).toContain('<span class="step-index">#04</span>');
    expect(html).not.toContain('<span class="step-index">#01</span>');
    expect(html).not.toContain('<span class="step-index">#02</span>');
    expect(html).not.toContain("UNRELATED_EARLY_TOOL_NOISE_XYZ");
    expect(html).not.toContain("UNRELATED_LATE_CLEANUP_OUTPUT_999");
  });
});
