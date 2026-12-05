import type { RedactionCounts } from "../shared/types.js";

export function emptyRedactionCounts(): RedactionCounts {
  return {
    apiKeys: 0,
    tokens: 0,
    emails: 0,
    paths: 0,
    total: 0,
  };
}

export function mergeRedactionCounts(
  target: RedactionCounts,
  delta: RedactionCounts
): RedactionCounts {
  target.apiKeys += delta.apiKeys;
  target.tokens += delta.tokens;
  target.emails += delta.emails;
  target.paths += delta.paths;
  target.total = target.apiKeys + target.tokens + target.emails + target.paths;
  return target;
}

export interface RedactResult {
  text: string;
  counts: RedactionCounts;
}

const PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const API_KEY_PATTERNS: Array<{ re: RegExp; placeholder: string }> = [
  { re: /\bgithub_pat_[A-Za-z0-9_]{16,}\b/g, placeholder: "[REDACTED_GITHUB_PAT]" },
  { re: /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g, placeholder: "[REDACTED_GITHUB_TOKEN]" },
  { re: /\bsk-ant-[A-Za-z0-9_-]{12,}\b/g, placeholder: "[REDACTED_ANTHROPIC_KEY]" },
  {
    re: /\bsk-(?:proj-|svcacct-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g,
    placeholder: "[REDACTED_API_KEY]",
  },
  { re: /\bAIza[0-9A-Za-z_-]{16,}\b/g, placeholder: "[REDACTED_GOOGLE_API_KEY]" },
  { re: /\bA(?:K|S)IA[0-9A-Z]{16}\b/g, placeholder: "[REDACTED_AWS_KEY]" },
  { re: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g, placeholder: "[REDACTED_SLACK_TOKEN]" },
  { re: /\bnpm_[A-Za-z0-9]{16,}\b/g, placeholder: "[REDACTED_NPM_TOKEN]" },
  { re: /\bhf_[A-Za-z0-9]{16,}\b/g, placeholder: "[REDACTED_HF_TOKEN]" },
];

const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{6,})?\b/g;

const CSRF_OR_API_HEADER_RE =
  /(\b(?:x-codeium-csrf-token|x-api-key)["']?\s*[:=]\s*["']?)([^\s"',;}\])]+)/gi;

const BEARER_RE = /(\bBearer\s+)([A-Za-z0-9._~+/=-]{8,})/gi;

const AUTH_HEADER_RE = /(\bAuthorization["']?\s*:\s*["']?)([^\r\n"',;}\]]+)/gi;

const EMAIL_RE =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![A-Za-z0-9._%+-])/g;

const UNIX_HOME_PATH_RE =
  /(?<![A-Za-z0-9_])\/(?:Users|home)\/[A-Za-z0-9._-]+(?=\/|["'\s:,;)\]}]|$)/g;

const CLAUDE_SLUG_HOME_RE =
  /(?<=\/\.claude\/projects\/)-(?:Users|home)-[A-Za-z0-9._]+(?=-|\/|$)/g;

const WIN_HOME_PATH_RE =
  /(?<![A-Za-z0-9_])[A-Za-z]:\\{1,2}Users\\{1,2}[A-Za-z0-9._-]+(?=\\|\/|["'\s:,;)\]}]|$)/g;

function isPlaceholderOrShellVar(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith("[REDACTED_")) return true;
  if (/^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/.test(trimmed)) return true;
  if (/^<[A-Za-z0-9_-]+>$/.test(trimmed)) return true;
  return false;
}

/**
 * Deterministically scrubs secrets, tokens, emails, and local user home paths
 * from a string, returning both the sanitized string and exact per-category counts.
 * Idempotent: running twice on the output produces zero additional redactions.
 */
export function redactText(input: string): RedactResult {
  const counts = emptyRedactionCounts();
  if (!input) {
    return { text: input, counts };
  }

  let out = input;

  // 1. Private key PEM blocks
  out = out.replace(PRIVATE_KEY_RE, () => {
    counts.apiKeys += 1;
    return "[REDACTED_PRIVATE_KEY]";
  });

  // 2. Provider API keys & personal access tokens
  for (const { re, placeholder } of API_KEY_PATTERNS) {
    out = out.replace(re, () => {
      counts.apiKeys += 1;
      return placeholder;
    });
  }

  // 3. JWTs
  out = out.replace(JWT_RE, () => {
    counts.tokens += 1;
    return "[REDACTED_JWT]";
  });

  // 4. x-codeium-csrf-token / x-api-key headers and key=value pairs
  out = out.replace(CSRF_OR_API_HEADER_RE, (full, prefix: string, value: string) => {
    if (isPlaceholderOrShellVar(value)) return full;
    counts.tokens += 1;
    return `${prefix}[REDACTED_TOKEN]`;
  });

  // 5. Bearer tokens
  out = out.replace(BEARER_RE, (full, prefix: string, value: string) => {
    if (isPlaceholderOrShellVar(value)) return full;
    counts.tokens += 1;
    return `${prefix}[REDACTED_TOKEN]`;
  });

  // 6. Authorization: headers (Basic, Digest, Token, ApiKey, or raw credentials)
  out = out.replace(AUTH_HEADER_RE, (full, prefix: string, rawVal: string) => {
    const trimmed = rawVal.trim();
    if (!trimmed) return full;

    const schemeMatch = /^(Bearer|Basic|Digest|Token|ApiKey)\s+(.+)$/i.exec(trimmed);
    if (schemeMatch) {
      const scheme = schemeMatch[1];
      const secret = schemeMatch[2].trim();
      if (isPlaceholderOrShellVar(secret)) return full;
      counts.tokens += 1;
      return `${prefix}${scheme} [REDACTED_TOKEN]`;
    }

    if (isPlaceholderOrShellVar(trimmed)) return full;
    counts.tokens += 1;
    return `${prefix}[REDACTED_TOKEN]`;
  });

  // 7. Email addresses
  out = out.replace(EMAIL_RE, () => {
    counts.emails += 1;
    return "[REDACTED_EMAIL]";
  });

  // 8. Local user home paths (/Users/<user>/..., /home/<user>/..., Claude project slugs, C:\Users\<user>\...)
  out = out.replace(UNIX_HOME_PATH_RE, () => {
    counts.paths += 1;
    return "~";
  });

  out = out.replace(CLAUDE_SLUG_HOME_RE, () => {
    counts.paths += 1;
    return "-~";
  });

  out = out.replace(WIN_HOME_PATH_RE, () => {
    counts.paths += 1;
    return "~";
  });

  counts.total = counts.apiKeys + counts.tokens + counts.emails + counts.paths;
  return { text: out, counts };
}

/**
 * Stateful redactor accumulator for an entire session inspection/export run.
 */
export class SessionRedactor {
  readonly counts: RedactionCounts = emptyRedactionCounts();

  redact(input: string): string {
    if (!input) return input;
    const res = redactText(input);
    mergeRedactionCounts(this.counts, res.counts);
    return res.text;
  }

  redactOptional(input: string | undefined): string | undefined {
    if (input === undefined) return undefined;
    return this.redact(input);
  }

  snapshot(): RedactionCounts {
    return { ...this.counts };
  }
}

/**
 * Redacts a local filesystem path for display without mutating counters.
 */
export function redactDisplayPath(filePath: string): string {
  return redactText(filePath).text;
}
