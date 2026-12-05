import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { exportSessionReplay, escapeHtml } from "../src/server/exporter.js";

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
});
