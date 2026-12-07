"use client";

import { useState } from "react";

import {
  AUTO_VALUE,
  Field,
  INPUT,
  INVALID,
  LABEL,
  Note,
  formatBytes,
  formatPercent,
  formatWindow,
} from "@/components/ingest/controls";
import {
  type FileDraft,
  TIME_ZONES,
  formatOffset,
  guessRole,
  isValidZone,
  parseOffset,
} from "@/lib/ingest";
import type { IngestFileReport, IngestOptions, LogFormat, ServiceRole } from "@/lib/types";

/** Below this, detection is a guess worth a second look. */
const LOW_CONFIDENCE = 0.6;

function FormatChip({
  id,
  draft,
  report,
  formats,
  disabled,
  onChange,
}: {
  id: string;
  draft: FileDraft;
  report: IngestFileReport | null;
  formats: LogFormat[];
  disabled: boolean;
  onChange: (format: LogFormat | "") => void;
}) {
  const detected = report && !report.format_overridden ? report : null;
  const unsure = detected !== null && detected.format_confidence < LOW_CONFIDENCE;
  // The "" option is the detection itself, so the field reads as a value, not a prompt.
  const autoLabel = detected
    ? `${detected.format}${detected.flavor ? ` · ${detected.flavor}` : ""} (${formatPercent(
        detected.format_confidence,
      )})`
    : draft.format
      ? "detect automatically"
      : "detecting…";

  return (
    <select
      id={id}
      value={draft.format}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as LogFormat | "")}
      className={`${INPUT} ${draft.format ? "" : AUTO_VALUE} ${
        unsure ? "border-sev-high text-sev-high" : ""
      }`}
    >
      <option value="">{autoLabel}</option>
      {formats
        .filter((format) => draft.format || format !== detected?.format)
        .map((format) => (
          <option key={format} value={format}>
            {format}
          </option>
        ))}
    </select>
  );
}

/** An auto-filled value is selected on focus, so typing replaces it rather than appending. */
function selectIfAuto(auto: boolean) {
  return (e: React.FocusEvent<HTMLInputElement>) => {
    if (auto) e.target.select();
  };
}

/** Typed as `-1h30m` or seconds; committed on blur or Enter so half-typed values don't preview. */
function OffsetInput({
  id,
  seconds,
  disabled,
  onChange,
}: {
  id: string;
  seconds: number;
  disabled: boolean;
  onChange: (seconds: number) => void;
}) {
  const [text, setText] = useState(formatOffset(seconds));
  const parsed = parseOffset(text);

  function commit() {
    if (parsed === null) return;
    setText(formatOffset(parsed));
    if (parsed !== seconds) onChange(parsed);
  }

  return (
    <input
      id={id}
      value={text}
      disabled={disabled}
      placeholder="0"
      spellCheck={false}
      title="Shift this file's clock, e.g. -90s, +5m, -1h30m (±24h)"
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        }
      }}
      aria-invalid={parsed === null}
      className={`${INPUT} ${seconds === 0 ? AUTO_VALUE : ""} ${parsed === null ? INVALID : ""}`}
    />
  );
}

export function FileRow({
  draft,
  report,
  stale,
  options,
  disabled,
  pasted,
  onChange,
  onRemove,
}: {
  draft: FileDraft;
  /** What ingest made of this file, or null until a preview covers it. */
  report: IngestFileReport | null;
  /** True while a newer preview is in flight. */
  stale: boolean;
  options: IngestOptions;
  disabled: boolean;
  /** The paste box's pseudo-file — no name to show, nothing to remove. */
  pasted?: boolean;
  onChange: (patch: Partial<FileDraft>) => void;
  onRemove?: () => void;
}) {
  const id = (field: string) => `${draft.key}-${field}`;
  const zoneValid = isValidZone(draft.timezone);
  const services = report?.services ?? [];
  // One service means the file is that service. Several means it interleaves
  // them, and filling one in would stamp it on every line, so it stays empty.
  const autoService = services.length === 1 ? services[0] : null;
  const servicePlaceholder = !report
    ? "detecting…"
    : services.length > 1
      ? `per line: ${services.slice(0, 2).join(", ")}${services.length > 2 ? ", …" : ""}`
      : "per line";
  const lowConfidence =
    report !== null && !report.format_overridden && report.format_confidence < LOW_CONFIDENCE;

  return (
    <li className="rounded-xl border border-border bg-surface">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 pt-3">
        <p className="min-w-0 truncate">
          <span className="font-mono text-title text-primary">
            {pasted ? "Pasted text" : draft.name}
          </span>
          <span className="ml-3 font-mono text-code text-muted">
            {formatBytes(draft.bytes)}
            {report &&
              ` · ${report.line_count.toLocaleString()} lines → ${report.entry_count.toLocaleString()} entries`}
          </span>
        </p>
        {onRemove && (
          <button
            type="button"
            onClick={onRemove}
            disabled={disabled}
            className={`${LABEL} underline underline-offset-4 transition hover:text-secondary disabled:opacity-50`}
            aria-label={`Remove ${draft.name}`}
          >
            Remove
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3 px-4 pb-3 pt-3 md:grid-cols-[1.3fr_1fr_1fr_1.3fr_0.8fr]">
        <Field
          label="Format"
          htmlFor={id("format")}
          edited={draft.format !== ""}
          onReset={() => onChange({ format: "" })}
        >
          <FormatChip
            id={id("format")}
            draft={draft}
            report={report}
            formats={options.formats}
            disabled={disabled}
            onChange={(format) => onChange({ format })}
          />
        </Field>
        <Field
          label="Service"
          htmlFor={id("service")}
          edited={draft.service !== null}
          onReset={() => onChange({ service: null })}
        >
          <input
            id={id("service")}
            value={draft.service ?? autoService ?? ""}
            disabled={disabled}
            spellCheck={false}
            maxLength={128}
            placeholder={servicePlaceholder}
            title={
              services.length > 1
                ? `Read per line: ${services.join(", ")}. Naming one service applies it to every line.`
                : undefined
            }
            onFocus={selectIfAuto(draft.service === null)}
            onChange={(e) => onChange({ service: e.target.value })}
            className={`${INPUT} ${draft.service === null ? AUTO_VALUE : ""}`}
          />
        </Field>
        <Field
          label="Role"
          htmlFor={id("role")}
          edited={draft.roleChosen}
          onReset={() => onChange({ role: guessRole(draft.name), roleChosen: false })}
        >
          <select
            id={id("role")}
            value={draft.role}
            disabled={disabled}
            onChange={(e) => onChange({ role: e.target.value as ServiceRole, roleChosen: true })}
            className={`${INPUT} ${draft.roleChosen ? "" : AUTO_VALUE} ${
              draft.role === "unknown" ? "text-muted" : ""
            }`}
          >
            {options.roles.map((role) => (
              <option key={role} value={role}>
                {role}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label="Timezone"
          htmlFor={id("timezone")}
          edited={draft.timezone !== null}
          onReset={() => onChange({ timezone: null })}
        >
          <input
            id={id("timezone")}
            // Shown, not sent: an untouched UTC stays "assumed", which the
            // timeline flags, rather than becoming a declaration.
            value={draft.timezone ?? "UTC"}
            disabled={disabled}
            spellCheck={false}
            list="ingest-time-zones"
            title="For timestamps that carry no UTC offset"
            onFocus={selectIfAuto(draft.timezone === null)}
            onChange={(e) => onChange({ timezone: e.target.value })}
            aria-invalid={!zoneValid}
            className={`${INPUT} ${draft.timezone === null ? AUTO_VALUE : ""} ${
              zoneValid ? "" : INVALID
            }`}
          />
        </Field>
        <Field
          label="Clock offset"
          htmlFor={id("offset")}
          edited={draft.offsetSeconds !== 0}
          onReset={() => onChange({ offsetSeconds: 0 })}
        >
          <OffsetInput
            // Remount when the value changes from outside, e.g. a reset.
            key={draft.offsetSeconds}
            id={id("offset")}
            seconds={draft.offsetSeconds}
            disabled={disabled}
            onChange={(offsetSeconds) => onChange({ offsetSeconds })}
          />
        </Field>
      </div>

      {report && (
        <div
          className={`space-y-1 border-t border-border px-4 py-2.5 transition-opacity ${
            stale ? "opacity-50" : ""
          }`}
        >
          <Note>
            {formatWindow(report.first_timestamp, report.last_timestamp)} ·{" "}
            {formatPercent(report.entry_count ? report.with_trace_id / report.entry_count : 0)}{" "}
            trace IDs ·{" "}
            {formatPercent(
              report.entry_count ? report.with_correlation_key / report.entry_count : 0,
            )}{" "}
            join keys
            {report.applied_offset_seconds !== 0 &&
              ` · shifted ${formatOffset(report.applied_offset_seconds)}`}
          </Note>
          {!zoneValid && <Note tone="error">Unknown timezone — it will be ignored.</Note>}
          {lowConfidence && (
            <Note tone="warn">
              Not sure this is {report.format} — pick the format if the entries below look wrong.
            </Note>
          )}
          {report.skew_warning && (
            <Note tone="warn">
              {report.skew_warning.charAt(0).toUpperCase() + report.skew_warning.slice(1)}
            </Note>
          )}
          {report.unresolved_timestamps > 0 && (
            <Note>
              {report.unresolved_timestamps.toLocaleString()}{" "}
              {report.unresolved_timestamps === 1 ? "timestamp was" : "timestamps were"} assumed
              or carried from the line above
              {draft.timezone !== null ? "" : " — set a timezone if these logs aren't in UTC"}.
            </Note>
          )}
          {report.dropped_lines > 0 && (
            <Note tone="warn">
              {report.dropped_lines.toLocaleString()} lines past the line cap were dropped.
            </Note>
          )}
        </div>
      )}
    </li>
  );
}

/** One shared list for every row's timezone input. */
export function TimeZoneList() {
  return (
    <datalist id="ingest-time-zones">
      {TIME_ZONES.map((zone) => (
        <option key={zone} value={zone} />
      ))}
    </datalist>
  );
}
