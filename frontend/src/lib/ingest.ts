import { useEffect, useRef, useState } from "react";

import { API_URL, errorMessage } from "@/lib/api";
import type {
  CostEstimate,
  IngestFileIn,
  IngestOptions,
  IngestPreview,
  LogFormat,
  RedactionOptions,
  ServiceRole,
} from "@/lib/types";

/** Mirrors backend/ingest/limits.py — checked here so a too-big file fails before upload. */
export const MAX_FILES = 32;
export const MAX_FILE_BYTES = 64_000_000;

/** Short enough to feel live while editing a row, long enough not to fire per keystroke. */
const PREVIEW_DEBOUNCE_MS = 400;

/** Entries returned for the parsed-sample table. */
const SAMPLE_LIMIT = 100;

/** Used until `/api/ingest/formats` answers, or if it never does. */
export const FALLBACK_OPTIONS: IngestOptions = {
  formats: ["plain", "json", "logfmt", "clf", "syslog", "syslog5424", "postgres", "cri"],
  roles: [
    "frontend",
    "proxy",
    "gateway",
    "backend",
    "worker",
    "queue",
    "cache",
    "db",
    "external",
    "unknown",
  ],
  redaction_rules: [
    "private_key",
    "jwt",
    "aws_key",
    "github_token",
    "slack_token",
    "stripe_key",
    "url_credentials",
    "secret_kv",
    "bearer",
    "email",
    "card",
    "ip",
  ],
};

/** One file as the user has labelled it — the editable half of a file row. */
export interface FileDraft {
  /** Stable across edits and reorders; React key and preview alignment. */
  key: string;
  name: string;
  content: string;
  bytes: number;
  /**
   * null until the user types one: the row shows what ingest detected, but
   * nothing is declared, so a file interleaving several services keeps them.
   */
  service: string | null;
  role: ServiceRole;
  /** Set once the user picks a role, so a format-based guess never overrides them. */
  roleChosen: boolean;
  /** "" means detect. */
  format: LogFormat | "";
  /** IANA zone for timestamps without an offset; null shows UTC, assumed rather than declared. */
  timezone: string | null;
  offsetSeconds: number;
}

let draftSeq = 0;

export function newDraft(name: string, content: string): FileDraft {
  draftSeq += 1;
  const role = guessRole(name);
  return {
    key: `d${draftSeq}`,
    name,
    content,
    bytes: new TextEncoder().encode(content).length,
    service: null,
    role,
    roleChosen: false,
    format: "",
    timezone: null,
    offsetSeconds: 0,
  };
}

/** Whole filename tokens, so `webhook.log` is not read as a frontend. */
const ROLE_HINTS: [RegExp, ServiceRole][] = [
  [/^(nginx|haproxy|envoy|traefik|caddy|proxy|ingress|access|lb)$/, "proxy"],
  [/^(gateway|gw|apigw)$/, "gateway"],
  [/^(postgres|postgresql|pg|pgbouncer|mysql|mariadb|mongo|mongodb|db|database)$/, "db"],
  [/^(redis|memcached|memcache|cache)$/, "cache"],
  [/^(kafka|rabbitmq|rabbit|sqs|nats|queue|mq)$/, "queue"],
  [/^(worker|workers|jobs|job|cron|celery|sidekiq)$/, "worker"],
  [/^(frontend|web|ui|browser|client|spa)$/, "frontend"],
  [/^(api|server|backend|app|service|svc)$/, "backend"],
];

export function guessRole(name: string): ServiceRole {
  const tokens = name.toLowerCase().split(/[^a-z0-9]+/);
  for (const [pattern, role] of ROLE_HINTS) {
    if (tokens.some((t) => pattern.test(t))) return role;
  }
  return "unknown";
}

/** A detected format that says what sits behind it, for files the name told us nothing about. */
export const FORMAT_ROLE: Partial<Record<LogFormat, ServiceRole>> = {
  postgres: "db",
  clf: "proxy",
};

/** The backend silently falls back to UTC for a zone it cannot load, so catch it here. */
export function isValidZone(zone: string | null): boolean {
  if (!zone?.trim()) return true;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone.trim() });
    return true;
  } catch {
    return false;
  }
}

export const TIME_ZONES: string[] =
  typeof Intl.supportedValuesOf === "function" ? ["UTC", ...Intl.supportedValuesOf("timeZone")] : [];

export function toFileIn(draft: FileDraft): IngestFileIn {
  const zone = draft.timezone?.trim() ?? "";
  return {
    name: draft.name,
    content: draft.content,
    service: draft.service?.trim() || null,
    role: draft.role,
    format: draft.format || null,
    timezone: zone && isValidZone(zone) ? zone : null,
    offset_seconds: draft.offsetSeconds,
  };
}

const MAX_OFFSET_SECONDS = 86_400;

/**
 * Reads a clock offset as a person would type it: `90`, `-90s`, `+5m`,
 * `-1h30m`. Returns null for anything else, or past the API's ±24h bound.
 */
export function parseOffset(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const match = /^([+-])?\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?\s*(?:(\d+)\s*s?)?$/i.exec(trimmed);
  if (!match || !(match[2] || match[3] || match[4])) return null;
  const seconds =
    Number(match[2] ?? 0) * 3600 + Number(match[3] ?? 0) * 60 + Number(match[4] ?? 0);
  if (seconds > MAX_OFFSET_SECONDS) return null;
  return match[1] === "-" ? -seconds : seconds;
}

export function formatOffset(seconds: number): string {
  if (seconds === 0) return "0";
  const abs = Math.abs(seconds);
  const parts = (
    [
      [Math.floor(abs / 3600), "h"],
      [Math.floor((abs % 3600) / 60), "m"],
      [abs % 60, "s"],
    ] as [number, string][]
  )
    .filter(([n]) => n)
    .map(([n, unit]) => `${n}${unit}`);
  return `${seconds < 0 ? "-" : "+"}${parts.join("")}`;
}

export interface DraftSet {
  drafts: FileDraft[];
  redaction: RedactionOptions;
}

export interface Fetched<Req, Res> {
  data: Res | null;
  /** The request `data` answers — lets a caller tell a current result from a stale one. */
  dataFor: Req | null;
  error: string | null;
  pending: boolean;
}

/**
 * POSTs `toBody(request)` a beat after `request` last changed, cancelling
 * whatever is in flight. Keyed on `request` identity rather than its JSON:
 * serialising tens of megabytes of log text on every render to compare it
 * would cost more than the request.
 */
function useDebouncedPost<Req, Res>(
  path: string,
  request: Req | null,
  toBody: (request: Req) => unknown,
): Fetched<Req, Res> {
  const [state, setState] = useState<Fetched<Req, Res>>({
    data: null,
    dataFor: null,
    error: null,
    pending: false,
  });
  const inFlight = useRef<AbortController | null>(null);

  useEffect(() => {
    if (request === null) {
      inFlight.current?.abort();
      setState({ data: null, dataFor: null, error: null, pending: false });
      return;
    }

    setState((s) => ({ ...s, pending: true }));
    const timer = setTimeout(async () => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;

      try {
        const res = await fetch(`${API_URL}${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify(toBody(request)),
          signal: controller.signal,
        });
        const body = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        setState(
          res.ok
            ? { data: body as Res, dataFor: request, error: null, pending: false }
            : {
                data: null,
                dataFor: request,
                error: errorMessage(body, `Request failed (HTTP ${res.status})`),
                pending: false,
              },
        );
      } catch {
        if (controller.signal.aborted) return;
        setState({
          data: null,
          dataFor: request,
          error: "Can't reach the API. Is the backend running on port 8002?",
          pending: false,
        });
      }
    }, PREVIEW_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [path, request, toBody]);

  return state;
}

function previewBody({ drafts, redaction }: DraftSet) {
  return { files: drafts.map(toFileIn), redaction, sample_limit: SAMPLE_LIMIT };
}

export function runBody({ drafts, redaction }: DraftSet) {
  return { files: drafts.map(toFileIn), redaction };
}

/** Detect, parse, normalize, redact — nothing persisted, no model called. */
export function useIngestPreview(request: DraftSet | null) {
  return useDebouncedPost<DraftSet, IngestPreview>("/api/ingest/preview", request, previewBody);
}

/** Advisory: a failure leaves no estimate rather than an error the user cannot act on. */
export function useCostEstimate(request: DraftSet | null) {
  return useDebouncedPost<DraftSet, CostEstimate>("/api/analyses/estimate", request, runBody);
}

export function useIngestOptions(): IngestOptions {
  const [options, setOptions] = useState<IngestOptions>(FALLBACK_OPTIONS);
  useEffect(() => {
    let live = true;
    fetch(`${API_URL}/api/ingest/formats`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body: IngestOptions | null) => {
        if (live && body?.formats?.length) setOptions({ ...FALLBACK_OPTIONS, ...body });
      })
      .catch(() => {
        // The fallback lists are a complete picker; nothing to tell the user.
      });
    return () => {
      live = false;
    };
  }, []);
  return options;
}

/** Offsets of each line start, so a redaction example finds its original lines without a rescan. */
export function lineStarts(content: string): number[] {
  const starts = [0];
  for (let i = content.indexOf("\n"); i !== -1; i = content.indexOf("\n", i + 1)) {
    starts.push(i + 1);
  }
  return starts;
}

/** `count` lines from 1-based `lineNo`, carriage returns dropped. */
export function sliceLines(content: string, starts: number[], lineNo: number, count: number) {
  const from = starts[lineNo - 1];
  if (from === undefined) return null;
  const to = starts[lineNo - 1 + count];
  return content
    .slice(from, to === undefined ? undefined : to - 1)
    .replace(/\r(?=\n|$)/g, "");
}

export interface Segment {
  text: string;
  /** Removed (before) or a redaction marker (after). */
  changed: boolean;
}

const MARKER = /\[REDACTED(?::[a-z_]+)?\]/g;

/**
 * Splits a before/after pair into the spans redaction removed and the markers
 * it left. The text between markers survives verbatim, so each removed span
 * is whatever lies between one surviving literal and the next. Falls back to
 * highlighting the markers alone when the two do not line up — an OTLP
 * envelope's `raw` is truncated, so it need not.
 */
export function alignRedaction(before: string, after: string): { before: Segment[]; after: Segment[] } {
  const literals = after.split(MARKER);
  const markers = after.match(MARKER) ?? [];

  const afterSegments: Segment[] = [];
  literals.forEach((text, i) => {
    if (text) afterSegments.push({ text, changed: false });
    if (i < markers.length) afterSegments.push({ text: markers[i], changed: true });
  });

  const fallback = { before: [{ text: before, changed: false }], after: afterSegments };
  if (!before.startsWith(literals[0])) return fallback;

  const beforeSegments: Segment[] = [];
  if (literals[0]) beforeSegments.push({ text: literals[0], changed: false });
  let cursor = literals[0].length;

  for (let i = 1; i < literals.length; i++) {
    const literal = literals[i];
    const last = i === literals.length - 1;
    // The final literal must close the string; a middle one takes its first
    // occurrence, which keeps each removed span as short as the text allows.
    const at = last ? before.length - literal.length : before.indexOf(literal, cursor);
    if (at < cursor || (last && !before.endsWith(literal))) return fallback;
    beforeSegments.push({ text: before.slice(cursor, at), changed: true });
    if (literal) beforeSegments.push({ text: literal, changed: false });
    cursor = at + literal.length;
  }
  return { before: beforeSegments, after: afterSegments };
}
