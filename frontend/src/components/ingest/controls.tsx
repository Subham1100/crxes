import type { LogLevel } from "@/lib/types";

export const LABEL = "font-mono text-label uppercase text-muted";

/** The console's textarea style, at the height of a row control. */
export const INPUT =
  "h-8 w-full rounded-md border border-border bg-deep px-2.5 font-mono text-code text-primary placeholder:text-muted outline-none transition focus:border-[#3b82f6] focus:ring-1 focus:ring-[#3b82f6]/40 disabled:opacity-60";

// No opacity modifier: the sev colors are CSS variables, which Tailwind 3 cannot fade.
export const INVALID = "border-sev-critical focus:border-sev-critical focus:ring-sev-critical";

/** Text color for a control showing a detected value rather than one the user set. */
export const AUTO_VALUE = "text-secondary";

export function Field({
  label,
  htmlFor,
  edited,
  onReset,
  children,
  className = "",
}: {
  label: string;
  htmlFor: string;
  /** Whether the user set this value. Omit for fields with no automatic value. */
  edited?: boolean;
  /** Puts the field back on its detected value. */
  onReset?: () => void;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={htmlFor} className={`block ${LABEL}`}>
          {label}
        </label>
        {edited === false && <span className="font-mono text-label text-muted">auto</span>}
        {edited && onReset && (
          <button
            type="button"
            onClick={onReset}
            className="font-mono text-label text-agent-1 transition hover:text-primary"
            title="Go back to the detected value"
          >
            reset
          </button>
        )}
      </div>
      <div className="mt-1">{children}</div>
    </div>
  );
}

/** One line of advice under a row or panel, colored by how much it matters. */
export function Note({
  tone = "muted",
  children,
}: {
  tone?: "muted" | "warn" | "error";
  children: React.ReactNode;
}) {
  const color =
    tone === "error" ? "text-sev-critical" : tone === "warn" ? "text-sev-high" : "text-muted";
  return <p className={`font-mono text-code ${color}`}>{children}</p>;
}

const LEVEL_COLOR: Record<LogLevel, string> = {
  trace: "var(--text-muted)",
  debug: "var(--text-muted)",
  info: "var(--text-secondary)",
  warn: "var(--sev-high)",
  error: "var(--sev-critical)",
  critical: "var(--sev-critical)",
  fatal: "var(--sev-critical)",
};

export function LevelTag({ level }: { level: LogLevel }) {
  return (
    <span className="font-mono text-label uppercase" style={{ color: LEVEL_COLOR[level] }}>
      {level}
    </span>
  );
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatPercent(share: number): string {
  if (share === 0) return "0%";
  if (share < 0.01) return "<1%";
  return `${Math.round(share * 100)}%`;
}

/** "2026-08-04 14:58:11Z" — always UTC, which is what normalize resolved everything to. */
export function formatInstant(iso: string, withDate = true): string {
  const stamp = new Date(iso).toISOString();
  return `${withDate ? `${stamp.slice(0, 10)} ` : ""}${stamp.slice(11, 19)}Z`;
}

export function formatWindow(first: string | null, last: string | null): string {
  if (!first || !last) return "no timestamps";
  const sameDay = first.slice(0, 10) === last.slice(0, 10);
  return `${formatInstant(first)} → ${formatInstant(last, !sameDay)}`;
}

export function formatDuration(first: string | null, last: string | null): string | null {
  if (!first || !last) return null;
  const seconds = Math.round((Date.parse(last) - Date.parse(first)) / 1000);
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  const hours = Math.floor(seconds / 3600);
  if (hours < 48) return `${hours}h ${Math.floor((seconds % 3600) / 60)}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}
