import React from "react";
import { ShieldCheck } from "lucide-react";
import type { RedactionCounts } from "../../shared/types.js";

interface RedactionBadgeProps {
  redactions: RedactionCounts;
  compact?: boolean;
}

export const RedactionBadge: React.FC<RedactionBadgeProps> = ({
  redactions,
  compact = false,
}) => {
  const chips: Array<{ label: string; count: number }> = [
    { label: "API keys", count: redactions.apiKeys },
    { label: "Tokens", count: redactions.tokens },
    { label: "Emails", count: redactions.emails },
    { label: "Paths", count: redactions.paths },
  ];

  if (compact) {
    return (
      <span
        className="abx-shield-pill"
        title={`API keys: ${redactions.apiKeys}, Tokens: ${redactions.tokens}, Emails: ${redactions.emails}, Paths: ${redactions.paths}`}
      >
        <ShieldCheck size={13} />
        <span>
          {redactions.total > 0
            ? `${redactions.total} redacted`
            : "Verified clean"}
        </span>
      </span>
    );
  }

  return (
    <div className="abx-shield-banner" role="status">
      <div className="abx-shield-title">
        <ShieldCheck size={16} />
        <span>
          Redaction Shield Active &middot;{" "}
          <strong>
            {redactions.total > 0
              ? `${redactions.total.toLocaleString()} item${redactions.total === 1 ? "" : "s"} scrubbed`
              : "0 secrets detected"}
          </strong>
        </span>
      </div>
      <div className="abx-shield-chips">
        {chips.map((c) => (
          <span
            key={c.label}
            className={`abx-shield-chip ${c.count > 0 ? "is-active" : ""}`}
          >
            <strong>{c.count}</strong> {c.label}
          </span>
        ))}
      </div>
    </div>
  );
};
