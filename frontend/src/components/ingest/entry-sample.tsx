import { LABEL, LevelTag, formatInstant } from "@/components/ingest/controls";
import type { IngestPreview, TimeSource } from "@/lib/types";

/** Times that weren't read off the line itself get flagged — they're not measurements. */
const TIME_HINT: Partial<Record<TimeSource, string>> = {
  assumed: "No offset on the line; read as UTC",
  carried: "No timestamp on the line; carried from the entry above",
  none: "No timestamp",
};

/**
 * The first entries of the merged, time-ordered stream — the quickest way to
 * see whether a format was read correctly: a wrong parser shows up as whole
 * lines landing in `message` with level "info".
 */
export function EntrySample({ preview, stale }: { preview: IngestPreview; stale: boolean }) {
  const names = new Map(preview.files.map((f) => [f.file_id, f.name]));

  return (
    <details
      className={`rounded-xl border border-border bg-surface transition-opacity ${
        stale ? "opacity-50" : ""
      }`}
    >
      <summary className={`cursor-pointer px-5 py-3 ${LABEL} transition hover:text-secondary`}>
        Parsed entries · first {preview.sample.length.toLocaleString()} of{" "}
        {preview.entry_count.toLocaleString()}
      </summary>

      <div className="max-h-[28rem] overflow-auto border-t border-border">
        <table className="w-full min-w-[40rem] border-collapse text-left">
          <thead className="sticky top-0 bg-surface">
            <tr className="border-b border-border">
              {["Time (UTC)", "Service", "Level", "Message"].map((heading) => (
                <th key={heading} className={`px-3 py-2 font-normal first:pl-5 ${LABEL}`}>
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border font-mono text-code">
            {preview.sample.map((entry) => {
              const hint = TIME_HINT[entry.time_source];
              return (
                <tr key={`${entry.file_id}:${entry.line_no}`} className="align-top">
                  <td
                    className={`whitespace-nowrap py-1.5 pl-5 pr-3 ${hint ? "text-muted" : "text-secondary"}`}
                    title={hint}
                  >
                    {entry.timestamp ? formatInstant(entry.timestamp, false) : "—"}
                    {hint && entry.timestamp && "~"}
                  </td>
                  <td
                    className="whitespace-nowrap px-3 py-1.5 text-secondary"
                    title={`${names.get(entry.file_id) ?? entry.file_id}:${entry.line_no} · ${entry.role}`}
                  >
                    {entry.service}
                    {entry.trace_id && (
                      <span className="ml-1.5 text-agent-1" title={`trace ${entry.trace_id}`}>
                        ●
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-1.5">
                    <LevelTag level={entry.level} />
                  </td>
                  <td className="break-all py-1.5 pl-3 pr-5 text-primary">
                    {entry.message.split("\n")[0]}
                    {entry.message.includes("\n") && (
                      <span className="ml-1.5 text-muted">
                        +{entry.message.split("\n").length - 1} lines
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="border-t border-border px-5 py-2.5 font-mono text-label text-muted">
        ● real trace ID · ~ time inferred, not read off the line
      </p>
    </details>
  );
}
