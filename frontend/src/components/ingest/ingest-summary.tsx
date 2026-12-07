import {
  LABEL,
  Note,
  formatDuration,
  formatPercent,
  formatWindow,
} from "@/components/ingest/controls";
import type { IngestPreview } from "@/lib/types";

function Meter({ label, share, hint }: { label: string; share: number; hint: string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <p className={LABEL}>{label}</p>
        <p className="font-mono text-code text-primary">{formatPercent(share)}</p>
      </div>
      <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-elevated">
        <div
          className="h-full rounded-full bg-agent-1"
          style={{ width: `${Math.max(share * 100, share > 0 ? 2 : 0)}%` }}
        />
      </div>
      <p className="mt-1 font-mono text-label text-muted">{hint}</p>
    </div>
  );
}

/**
 * What coverage means for the stages after ingest. Trace coverage is the
 * single number that decides whether flows are read off the logs or have to
 * be inferred, so it is said in words, not left as a percentage.
 */
function coverageVerdict(preview: IngestPreview): { tone: "muted" | "warn"; text: string } {
  if (preview.trace_coverage >= 0.9) {
    return { tone: "muted", text: "Real trace context on nearly every entry — flows can be read directly." };
  }
  if (preview.trace_coverage > 0) {
    return {
      tone: "muted",
      text: "Partial trace context. Entries without a trace ID will be joined on request IDs and other keys.",
    };
  }
  if (preview.correlation_coverage > 0) {
    return {
      tone: "muted",
      text: "No trace IDs. Flows will be joined on request IDs, PIDs and similar keys, each with a confidence.",
    };
  }
  return {
    tone: "warn",
    text: "No trace IDs or join keys — every cross-service link will be inferred from timing, with low confidence.",
  };
}

export function IngestSummary({ preview, stale }: { preview: IngestPreview; stale: boolean }) {
  const verdict = coverageVerdict(preview);
  const duration = formatDuration(preview.first_timestamp, preview.last_timestamp);

  return (
    <section
      aria-label="Ingest summary"
      className={`rounded-xl border border-border bg-surface transition-opacity ${
        stale ? "opacity-50" : ""
      }`}
    >
      <div className="grid gap-x-8 gap-y-4 px-5 py-4 sm:grid-cols-[auto_1fr_1fr]">
        <div>
          <p className={LABEL}>Entries</p>
          <p className="mt-1 font-mono text-stat text-primary">
            {preview.entry_count.toLocaleString()}
          </p>
          <p className="mt-0.5 font-mono text-label text-muted">
            {preview.files.length} {preview.files.length === 1 ? "file" : "files"}
            {duration && ` · ${duration}`}
          </p>
        </div>
        <Meter
          label="Trace IDs"
          share={preview.trace_coverage}
          hint="Entries carrying real trace context"
        />
        <Meter
          label="Join keys"
          share={preview.correlation_coverage}
          hint="Request IDs, PIDs, session IDs"
        />
      </div>

      <div className="space-y-1 border-t border-border px-5 py-3">
        <Note>{formatWindow(preview.first_timestamp, preview.last_timestamp)}</Note>
        <Note tone={verdict.tone}>{verdict.text}</Note>
        {preview.skew_suspected && (
          <Note tone="warn">
            Some files don&rsquo;t overlap the others in time — see the warnings on those files.
            Skew is reported, never corrected for you.
          </Note>
        )}
        {preview.dropped_lines > 0 && (
          <Note tone="warn">
            {preview.dropped_lines.toLocaleString()} lines past the cap were dropped and won&rsquo;t
            be analyzed.
          </Note>
        )}
      </div>
    </section>
  );
}
