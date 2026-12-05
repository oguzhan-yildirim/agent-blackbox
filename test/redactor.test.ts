import { describe, expect, it } from "vitest";
import { SessionRedactor, redactText } from "../src/server/redactor.js";

describe("Deterministic Secret & PII Redactor", () => {
  it("redacts all supported API key formats and counts them accurately", () => {
    // Construct synthetic test patterns at runtime so static secret scanners do not flag test fixtures
    const ghClassic = ["ghp_", "1234567890", "abcdefghijklmnop"].join("");
    const ghPat = ["github_pat_", "11ABCDEFG0123456789", "_abcdefghijklmnop"].join("");
    const openAi = ["sk-proj-", "abcdefghijklmnopqrstuvwxyz123456"].join("");
    const anthropic = ["sk-ant-", "api03-abcdefghijklmnopqrstuvwx"].join("");
    const google = ["AIza", "SyD-1234567890abcdefghijkLMNOP"].join("");
    const aws = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
    const slack = ["xoxb", "123456789012", "123456789012", "abcdefABCDEF1234567890"].join("-");
    const pemHeader = ["-----BEGIN", " RSA PRIVATE KEY-----"].join("");
    const pemFooter = ["-----END", " RSA PRIVATE KEY-----"].join("");

    const sample = [
      `GH_CLASSIC=${ghClassic}`,
      `GH_PAT=${ghPat}`,
      `OPENAI=${openAi}`,
      `ANTHROPIC=${anthropic}`,
      `GOOGLE=${google}`,
      `AWS=${aws}`,
      `SLACK=${slack}`,
      `${pemHeader}\nMIIEpAIBAAKCAQEA12345\n${pemFooter}`,
    ].join("\n");

    const res = redactText(sample);

    expect(res.text).not.toContain(ghClassic.slice(0, 8));
    expect(res.text).not.toContain(ghPat.slice(0, 13));
    expect(res.text).not.toContain(openAi.slice(0, 8));
    expect(res.text).not.toContain(anthropic.slice(0, 7));
    expect(res.text).not.toContain(google.slice(0, 7));
    expect(res.text).not.toContain(aws);
    expect(res.text).not.toContain(slack.slice(0, 9));
    expect(res.text).not.toContain("MIIEpAIBAAKCAQEA");

    expect(res.text).toContain("[REDACTED_GITHUB_TOKEN]");
    expect(res.text).toContain("[REDACTED_GITHUB_PAT]");
    expect(res.text).toContain("[REDACTED_API_KEY]");
    expect(res.text).toContain("[REDACTED_ANTHROPIC_KEY]");
    expect(res.text).toContain("[REDACTED_GOOGLE_API_KEY]");
    expect(res.text).toContain("[REDACTED_AWS_KEY]");
    expect(res.text).toContain("[REDACTED_SLACK_TOKEN]");
    expect(res.text).toContain("[REDACTED_PRIVATE_KEY]");

    expect(res.counts.apiKeys).toBe(8);
    expect(res.counts.total).toBe(8);
  });

  it("redacts JWTs, Bearer tokens, CSRF tokens, and Authorization headers without double-counting", () => {
    const jwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkFsaWNlIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    const sample = [
      `token=${jwt}`,
      "Authorization: Bearer super_secret_oauth_token_987654321",
      "Authorization: Basic dXNlcjpwYXNzd29yZA==",
      '{"x-codeium-csrf-token": "9a8b7c6d-1234-5678-90ab-cdef12345678"}',
      "x-codeium-csrf-token: raw-csrf-value-998877",
      // Should NOT count shell placeholder variables as leaked tokens
      'curl -H "x-codeium-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" http://localhost:5387',
    ].join("\n");

    const res = redactText(sample);

    expect(res.text).not.toContain("eyJhbGci");
    expect(res.text).not.toContain("super_secret_oauth_token");
    expect(res.text).not.toContain("dXNlcjpwYXNzd29yZA==");
    expect(res.text).not.toContain("9a8b7c6d-1234");
    expect(res.text).not.toContain("raw-csrf-value-998877");
    expect(res.text).toContain("${ANTIGRAVITY_CSRF_TOKEN}");

    expect(res.counts.tokens).toBe(5);
    expect(res.counts.apiKeys).toBe(0);
  });

  it("redacts emails and local home paths while keeping npm scoped packages intact", () => {
    const sample = [
      "Author: alice.dev+ops@example.co.uk and bob@corp.io",
      "Install @modelcontextprotocol/sdk@1.32.2 and @types/node",
      "Mac path: /Users/alice/projects/secret-repo/src/index.ts",
      "Linux path: /home/bob_dev/.ssh/config",
      "Claude slug: /Users/alice/.claude/projects/-Users-alice-my-app/123.jsonl",
      "Windows path: C:\\Users\\carol\\Documents\\app.ts",
    ].join("\n");

    const res = redactText(sample);

    expect(res.text).toContain("[REDACTED_EMAIL]");
    expect(res.text).not.toContain("alice.dev+ops@example.co.uk");
    expect(res.text).not.toContain("bob@corp.io");
    expect(res.text).toContain("@modelcontextprotocol/sdk@1.32.2");
    expect(res.text).toContain("~/projects/secret-repo/src/index.ts");
    expect(res.text).toContain("~/.ssh/config");
    expect(res.text).toContain("~/.claude/projects/-~-my-app/123.jsonl");
    expect(res.text).not.toContain("alice");
    expect(res.text).toContain("~\\Documents\\app.ts");

    expect(res.counts.emails).toBe(2);
    expect(res.counts.paths).toBe(5);
    expect(res.counts.total).toBe(7);
  });

  it("is strictly idempotent on already-redacted output", () => {
    const raw =
      "Email dev@test.io with key ghp_aaaaaaaaaaaaaaaaaaaaaaaa in /Users/dev/app and Authorization: Bearer tok_1234567890";
    const first = redactText(raw);
    expect(first.counts.total).toBe(4);

    const second = redactText(first.text);
    expect(second.text).toBe(first.text);
    expect(second.counts.total).toBe(0);
  });

  it("accumulates counts cleanly across multiple calls in SessionRedactor", () => {
    const redactor = new SessionRedactor();
    redactor.redact("Key sk-ant-1234567890abcdef");
    redactor.redact("Email user@domain.com in /Users/jdoe/repo");
    const snap = redactor.snapshot();
    expect(snap).toEqual({
      apiKeys: 1,
      tokens: 0,
      emails: 1,
      paths: 1,
      total: 3,
    });
  });
});
