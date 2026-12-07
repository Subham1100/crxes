"use client";

import { useMemo, useState } from "react";

import { LABEL, Note } from "@/components/ingest/controls";
import {
  type FileDraft,
  type Segment,
  alignRedaction,
  lineStarts,
  sliceLines,
} from "@/lib/ingest";
import type { NormalizedLogEntry, RedactionOptions, RedactionSummary } from "@/lib/types";

const RULE_LABEL: Record<string, string> = {
  private_key: "private keys",
  jwt: "JWTs",
  aws_key: "AWS keys",
  github_token: "GitHub tokens",
  slack_token: "Slack tokens",
  stripe_key: "Stripe keys",
  url_credentials: "URL credentials",
  secret_kv: "secrets (password=…)",
  bearer: "bearer tokens",
  email: "emails",
  card: "card numbers",
  ip: "IP addresses",
};

/** Examples shown before "show all". */
const COLLAPSED_EXAMPLES = 4;

/**
 * Whether a rule is on. Two rules have their own policy switch rather than a
 * place in `disabled_rules`: IPs are opt-in, and cards have a named toggle.
 */
function ruleActive(rule: string, options: RedactionOptions): boolean {
  if (rule === "ip") return options.redact_ips ?? false;
  if (rule === "card") return options.redact_cards ?? true;
  return !(options.disabled_rules ?? []).includes(rule);
}

function toggleRule(rule: string, options: RedactionOptions): RedactionOptions {
  if (rule === "ip") return { ...options, redact_ips: !(options.redact_ips ?? false) };
  if (rule === "card") return { ...options, redact_cards: !(options.redact_cards ?? true) };
  const disabled = options.disabled_rules ?? [];
  return {
    ...options,
    disabled_rules: disabled.includes(rule)
      ? disabled.filter((r) => r !== rule)
      : [...disabled, rule],
  };
}

function Segments({ segments, tone }: { segments: Segment[]; tone: "removed" | "marker" }) {
  return (
    <>
      {segments.map((segment, i) =>
        segment.changed ? (
          <mark
            key={i}
            className={
              tone === "removed"
                ? "bg-transparent text-sev-critical line-through"
                : "bg-transparent text-agent-4"
            }
          >
            {segment.text}
          </mark>
        ) : (
          <span key={i}>{segment.text}</span>
        ),
      )}
    </>
  );
}

function Example({
  entry,
  original,
  fileName,
}: {
  entry: NormalizedLogEntry;
  original: string | null;
  fileName: string;
}) {
  const aligned = original === null ? null : alignRedaction(original, entry.raw);

  return (
    <li className="px-5 py-3">
      <p className={LABEL}>
        {fileName} · line {entry.line_no} · {entry.service}
      </p>
      <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap break-all font-mono text-code">
        {aligned ? (
          <>
            <span className="select-none text-sev-critical">− </span>
            <span className="text-secondary">
              <Segments segments={aligned.before} tone="removed" />
            </span>
            {"\n"}
            <span className="select-none text-agent-4">+ </span>
            <span className="text-primary">
              <Segments segments={aligned.after} tone="marker" />
            </span>
          </>
        ) : (
          <span className="text-primary">{entry.raw}</span>
        )}
      </pre>
    </li>
  );
}

export function RedactionPanel({
  summary,
  options,
  rules,
  drafts,
  stale,
  disabled,
  onChange,
}: {
  /** From the current preview; null before the first one lands. */
  summary: RedactionSummary | null;
  options: RedactionOptions;
  rules: string[];
  /** The drafts `summary` was computed from — `file_id` "f{i}" indexes them. */
  drafts: FileDraft[];
  stale: boolean;
  disabled: boolean;
  onChange: (options: RedactionOptions) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const enabled = options.enabled ?? true;
  const examples = summary?.examples ?? [];

  // Split each file into lines once, and only the files an example points into.
  const originals = useMemo(() => {
    const starts = new Map<string, number[]>();
    return examples.map((entry) => {
      const draft = drafts[Number(entry.file_id.slice(1))];
      if (!draft) return null;
      let index = starts.get(draft.key);
      if (!index) {
        index = lineStarts(draft.content);
        starts.set(draft.key, index);
      }
      return sliceLines(draft.content, index, entry.line_no, entry.raw.split("\n").length);
    });
  }, [examples, drafts]);

  const shown = expanded ? examples : examples.slice(0, COLLAPSED_EXAMPLES);

  return (
    <section aria-label="Redaction" className="rounded-xl border border-border bg-surface">
      <div className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
        <div>
          <p className={LABEL}>Redaction · before anything leaves</p>
          <p
            className={`mt-1 font-mono text-stat transition-opacity ${
              enabled ? "text-primary" : "text-sev-high"
            } ${stale ? "opacity-50" : ""}`}
          >
            {!enabled
              ? "Off"
              : summary
                ? `${summary.total.toLocaleString()} removed`
                : "—"}
          </p>
          {enabled && summary && (
            <p className="mt-0.5 font-mono text-label text-muted">
              from {summary.entries_affected.toLocaleString()}{" "}
              {summary.entries_affected === 1 ? "entry" : "entries"}
            </p>
          )}
        </div>
        <label className="flex cursor-pointer items-center gap-2 font-mono text-code text-secondary">
          <input
            type="checkbox"
            checked={enabled}
            disabled={disabled}
            onChange={(e) => onChange({ ...options, enabled: e.target.checked })}
            className="accent-[#3b82f6]"
          />
          Redact secrets and personal data
        </label>
      </div>

      {enabled ? (
        <div className="flex flex-wrap gap-2 border-t border-border px-5 py-3">
          {rules.map((rule) => {
            const active = ruleActive(rule, options);
            const count = summary?.counts[rule] ?? 0;
            return (
              <button
                key={rule}
                type="button"
                aria-pressed={active}
                disabled={disabled}
                onClick={() => onChange(toggleRule(rule, options))}
                className={`rounded-md border px-2 py-1 font-mono text-code transition disabled:opacity-50 ${
                  active
                    ? "border-border bg-elevated text-primary hover:border-muted"
                    : "border-dashed border-border text-muted line-through hover:text-secondary"
                }`}
                title={active ? "Click to keep these values" : "Click to redact these values"}
              >
                {RULE_LABEL[rule] ?? rule.replace(/_/g, " ")}
                {active && count > 0 && <span className="ml-1.5 text-agent-4">{count}</span>}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="border-t border-border px-5 py-3">
          <Note tone="warn">
            Logs will be sent to the model exactly as written, secrets included.
          </Note>
        </div>
      )}

      {enabled && examples.length > 0 && (
        <div className={`border-t border-border transition-opacity ${stale ? "opacity-50" : ""}`}>
          <ul className="divide-y divide-border">
            {shown.map((entry, i) => (
              <Example
                key={`${entry.file_id}:${entry.line_no}`}
                entry={entry}
                original={originals[i]}
                fileName={drafts[Number(entry.file_id.slice(1))]?.name ?? entry.file_id}
              />
            ))}
          </ul>
          {examples.length > COLLAPSED_EXAMPLES && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className={`w-full border-t border-border px-5 py-2.5 text-left ${LABEL} transition hover:text-secondary`}
            >
              {expanded
                ? "Show fewer"
                : `Show all ${examples.length}${
                    summary && summary.entries_affected > examples.length
                      ? ` of ${summary.entries_affected.toLocaleString()}`
                      : ""
                  } changed entries`}
            </button>
          )}
        </div>
      )}

      {enabled && summary && summary.total === 0 && !stale && (
        <div className="border-t border-border px-5 py-3">
          <Note>Nothing matched the active rules.</Note>
        </div>
      )}
    </section>
  );
}
