"use client";

import { useEffect, useMemo, useState } from "react";

import { AnalysisReport } from "@/components/analysis-report";
import { CostEstimatePanel } from "@/components/cost-estimate";
import { LABEL, Note, formatBytes } from "@/components/ingest/controls";
import { EntrySample } from "@/components/ingest/entry-sample";
import { FileDrop } from "@/components/ingest/file-drop";
import { FileRow, TimeZoneList } from "@/components/ingest/file-row";
import { IngestSummary } from "@/components/ingest/ingest-summary";
import { RedactionPanel } from "@/components/ingest/redaction-panel";
import { API_URL, errorMessage } from "@/lib/api";
import {
  type DraftSet,
  type FileDraft,
  FORMAT_ROLE,
  MAX_FILES,
  MAX_FILE_BYTES,
  newDraft,
  runBody,
  useCostEstimate,
  useIngestOptions,
  useIngestPreview,
} from "@/lib/ingest";
import {
  AGENTS,
  type AnalysisDetail,
  type IngestFileReport,
  type RedactionOptions,
  type ServiceRole,
} from "@/lib/types";

const AGENT_COLORS = ["var(--agent-1)", "var(--agent-2)", "var(--agent-3)", "var(--agent-4)"];

/** The API's defaults, spelled out so the rule toggles have something to flip. */
const DEFAULT_REDACTION: RedactionOptions = {
  enabled: true,
  redact_ips: false,
  redact_cards: true,
  disabled_rules: [],
};

const SAMPLE = `2026-08-04T14:58:11.004Z INFO  [api.gateway] request complete path=/checkout status=200 duration=142ms
2026-08-04T14:58:12.881Z WARN  [db.pool] pool at 18/20 connections, wait_queue=3
2026-08-04T14:58:14.220Z INFO  [api.gateway] request complete path=/checkout status=200 duration=489ms
2026-08-04T14:58:19.507Z WARN  [db.pool] pool at 20/20 connections, wait_queue=11
2026-08-04T14:58:21.113Z ERROR [db.pool] connection acquire timeout after 5000ms
    at Pool.acquire (/app/node_modules/pg-pool/index.js:212)
    at CheckoutService.reserve (/app/src/checkout.ts:88)
2026-08-04T14:58:21.115Z ERROR [api.gateway] request failed path=/checkout status=503 duration=5012ms
2026-08-04T14:58:22.640Z INFO  [checkout.retry] scheduling retry attempt=1 order=8831
2026-08-04T14:58:24.902Z WARN  [db.pool] pool at 20/20 connections, wait_queue=27
2026-08-04T14:58:25.001Z ERROR [db.pool] connection acquire timeout after 5000ms
2026-08-04T14:58:25.330Z INFO  [checkout.retry] scheduling retry attempt=2 order=8831
2026-08-04T14:58:27.744Z INFO  [checkout.retry] scheduling retry attempt=1 order=8832
2026-08-04T14:58:29.118Z WARN  [db.pool] pool at 20/20 connections, wait_queue=44
2026-08-04T14:58:31.560Z ERROR [db.pool] connection acquire timeout after 5000ms
2026-08-04T14:58:31.902Z INFO  [checkout.retry] scheduling retry attempt=3 order=8831
2026-08-04T14:58:33.007Z INFO  [metrics] heap_used=1.71GB heap_limit=2.00GB gc_pause=180ms`;

/**
 * The same incident seen from three tiers, in three formats — enough to show
 * detection, role guessing, join keys and redaction all doing something.
 */
const SAMPLE_FILES: [string, string][] = [
  [
    "nginx-access.log",
    `10.0.0.4 - - [04/Aug/2026:14:58:11 +0000] "POST /checkout HTTP/1.1" 200 4213 "-" "Mozilla/5.0" request_id=r-8829
10.0.0.4 - - [04/Aug/2026:14:58:14 +0000] "POST /checkout HTTP/1.1" 200 4190 "-" "Mozilla/5.0" request_id=r-8830
10.0.0.7 - - [04/Aug/2026:14:58:21 +0000] "POST /checkout HTTP/1.1" 503 91 "-" "Mozilla/5.0" request_id=r-8831
10.0.0.9 - - [04/Aug/2026:14:58:25 +0000] "POST /checkout HTTP/1.1" 503 91 "-" "Mozilla/5.0" request_id=r-8832
10.0.0.4 - - [04/Aug/2026:14:58:31 +0000] "POST /checkout HTTP/1.1" 503 91 "-" "Mozilla/5.0" request_id=r-8833
`,
  ],
  [
    "checkout-api.log",
    `2026-08-04T14:58:09.310Z INFO  [db.pool] connecting to postgres://checkout:Wint3r-Harbor-77@db-primary:5432/shop
${SAMPLE}
2026-08-04T14:58:33.410Z WARN  [checkout.notify] order=8831 receipt bounced for jordan.lee@example.com
`,
  ],
  [
    "postgres.log",
    `2026-08-04 14:58:16.402 UTC [4121] checkout@shop LOG:  duration: 4210.331 ms  statement: SELECT * FROM inventory WHERE sku = 'A-113' FOR UPDATE
2026-08-04 14:58:21.100 UTC [4121] checkout@shop ERROR:  canceling statement due to statement timeout
2026-08-04 14:58:21.100 UTC [4121] checkout@shop STATEMENT:  UPDATE inventory SET reserved = reserved + 1 WHERE sku = 'A-113'
2026-08-04 14:58:24.988 UTC [4133] checkout@shop ERROR:  canceling statement due to statement timeout
2026-08-04 14:58:31.502 UTC [4140] checkout@shop LOG:  could not obtain lock on row in relation "inventory"
`,
  ],
];

type Mode = "paste" | "files";

function RunningState() {
  return (
    <div className="rounded-xl border border-border bg-surface p-6">
      <p className="font-mono text-label uppercase text-muted">Running</p>
      <p className="mt-2 text-secondary">
        Four agents run in sequence against your sample. This takes a minute or two — the page is
        waiting on the API, so leave it open.
      </p>
      <ol className="mt-5 space-y-2.5">
        {AGENTS.map((agent, i) => (
          <li key={agent.key} className="flex items-center gap-3">
            <span
              className="h-[7px] w-[7px] shrink-0 animate-pulse rounded-[2px]"
              style={{ backgroundColor: AGENT_COLORS[i], animationDelay: `${i * 180}ms` }}
              aria-hidden="true"
            />
            <span className="text-secondary">{agent.name}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function ModeTab({
  mode,
  current,
  disabled,
  onSelect,
  children,
}: {
  mode: Mode;
  current: Mode;
  disabled: boolean;
  onSelect: (mode: Mode) => void;
  children: React.ReactNode;
}) {
  const active = mode === current;
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      disabled={disabled}
      onClick={() => onSelect(mode)}
      className={`border-b-2 pb-1.5 font-mono text-label uppercase transition disabled:opacity-50 ${
        active
          ? "border-[#3b82f6] text-primary"
          : "border-transparent text-muted hover:text-secondary"
      }`}
    >
      {children}
    </button>
  );
}

function ErrorBox({ children }: { children: React.ReactNode }) {
  return (
    <p
      role="alert"
      className="rounded-lg border px-3 py-2.5"
      style={{
        borderColor: "var(--sev-critical)",
        backgroundColor: "rgba(239,68,68,0.08)",
        color: "var(--sev-critical)",
      }}
    >
      {children}
    </p>
  );
}

export function AnalyzeConsole() {
  const [mode, setMode] = useState<Mode>("paste");
  const [paste, setPaste] = useState<FileDraft>(() => newDraft("pasted", ""));
  const [files, setFiles] = useState<FileDraft[]>([]);
  const [redaction, setRedaction] = useState<RedactionOptions>(DEFAULT_REDACTION);
  const [rejected, setRejected] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisDetail | null>(null);
  const options = useIngestOptions();

  const drafts = useMemo(
    () => (mode === "paste" ? (paste.content.trim() ? [paste] : []) : files),
    [mode, paste, files],
  );
  const request = useMemo<DraftSet | null>(
    () => (drafts.length ? { drafts, redaction } : null),
    [drafts, redaction],
  );

  const preview = useIngestPreview(request);
  const { data: estimate, pending: estimating } = useCostEstimate(request);
  const current = preview.dataFor === request;
  const stale = preview.pending || !current;

  // Rows show the report from whichever preview last landed, matched by key,
  // so editing one row doesn't blank the others while the next one runs.
  const reports = useMemo(() => {
    const byKey = new Map<string, IngestFileReport>();
    preview.dataFor?.drafts.forEach((draft, i) => {
      const report = preview.data?.files[i];
      if (report) byKey.set(draft.key, report);
    });
    return byKey;
  }, [preview.data, preview.dataFor]);

  // A file whose name said nothing about its role often says it through its
  // format — a CLF log is a proxy, a Postgres log is the database. Applied
  // once, and never over a role the user picked.
  useEffect(() => {
    if (!preview.data || !preview.dataFor) return;
    const guesses = new Map<string, ServiceRole>();
    preview.dataFor.drafts.forEach((draft, i) => {
      const format = preview.data?.files[i]?.format;
      const role = format && FORMAT_ROLE[format];
      if (role && !draft.roleChosen && draft.role === "unknown") guesses.set(draft.key, role);
    });
    if (!guesses.size) return;
    setFiles((current) =>
      current.map((f) => {
        const role = guesses.get(f.key);
        return role && !f.roleChosen && f.role === "unknown" ? { ...f, role } : f;
      }),
    );
  }, [preview.data, preview.dataFor]);

  async function addFiles(incoming: File[]) {
    const problems: string[] = [];
    const room = MAX_FILES - files.length;
    const fitting = incoming.filter((file) => {
      if (file.size <= MAX_FILE_BYTES) return true;
      problems.push(`${file.name} is over ${formatBytes(MAX_FILE_BYTES)}.`);
      return false;
    });
    if (fitting.length > room) {
      problems.push(`Only ${MAX_FILES} files fit — ${fitting.length - room} left out.`);
    }

    const added = await Promise.all(
      fitting.slice(0, Math.max(room, 0)).map(async (file) => newDraft(file.name, await file.text())),
    );
    setFiles((current) => [
      ...current,
      // The same file dropped twice is a slip, not two sources.
      ...added.filter((d) => !current.some((c) => c.name === d.name && c.content === d.content)),
    ]);
    setRejected(problems.length ? problems.join(" ") : null);
  }

  function updateFile(key: string, patch: Partial<FileDraft>) {
    setFiles((current) => current.map((f) => (f.key === key ? { ...f, ...patch } : f)));
  }

  function loadSample() {
    if (mode === "paste") {
      setPaste((p) => ({ ...newDraft("pasted", SAMPLE), key: p.key }));
    } else {
      setFiles(SAMPLE_FILES.map(([name, content]) => newDraft(name, content)));
      setRejected(null);
    }
  }

  async function onRun() {
    if (!request) return;
    setError(null);
    setAnalysis(null);
    setPending(true);

    try {
      const res = await fetch(`${API_URL}/api/analyses`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(runBody(request)),
      });

      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(errorMessage(body, `Request failed (HTTP ${res.status})`));
        return;
      }
      setAnalysis(body as AnalysisDetail);
    } catch {
      setError("Can't reach the API. Is the backend running on port 8002?");
    } finally {
      setPending(false);
    }
  }

  const ready = drafts.length > 0 && current && preview.data !== null && !preview.pending;

  return (
    <div className="space-y-6">
      <TimeZoneList />

      <div>
        <div className="flex items-end justify-between gap-4 border-b border-border">
          <div role="tablist" aria-label="Log input" className="flex gap-5">
            <ModeTab mode="paste" current={mode} disabled={pending} onSelect={setMode}>
              Paste logs
            </ModeTab>
            <ModeTab mode="files" current={mode} disabled={pending} onSelect={setMode}>
              Upload files{files.length > 0 && ` · ${files.length}`}
            </ModeTab>
          </div>
          <button
            type="button"
            onClick={loadSample}
            disabled={pending}
            className={`mb-1.5 ${LABEL} underline underline-offset-4 transition hover:text-secondary disabled:opacity-50`}
          >
            {mode === "paste" ? "Load a sample" : "Load sample files"}
          </button>
        </div>

        <div className="mt-4">
          {mode === "paste" ? (
            <textarea
              id="logs"
              aria-label="Paste logs"
              value={paste.content}
              onChange={(e) =>
                setPaste((p) => ({
                  ...p,
                  content: e.target.value,
                  bytes: new TextEncoder().encode(e.target.value).length,
                }))
              }
              onDrop={(e) => {
                // Files dropped on the paste box are meant as uploads.
                if (e.dataTransfer.files.length === 0) return;
                e.preventDefault();
                setMode("files");
                void addFiles(Array.from(e.dataTransfer.files));
              }}
              disabled={pending}
              rows={12}
              spellCheck={false}
              placeholder={"2026-08-04T14:58:21.113Z ERROR [db.pool] connection acquire timeout…"}
              className="w-full resize-y rounded-lg border border-border bg-deep px-3.5 py-3 font-mono text-code text-primary placeholder:text-muted outline-none transition focus:border-[#3b82f6] focus:ring-1 focus:ring-[#3b82f6]/40 disabled:opacity-60"
            />
          ) : (
            <FileDrop count={files.length} disabled={pending} onFiles={(f) => void addFiles(f)} />
          )}
        </div>

        {mode === "files" && rejected && (
          <div className="mt-2">
            <Note tone="warn">{rejected}</Note>
          </div>
        )}
      </div>

      {drafts.length > 0 && (
        <ul className="space-y-3" aria-label="Files">
          {drafts.map((draft) => (
            <FileRow
              key={draft.key}
              draft={draft}
              report={reports.get(draft.key) ?? null}
              stale={stale}
              options={options}
              disabled={pending}
              pasted={mode === "paste"}
              onChange={(patch) =>
                mode === "paste"
                  ? setPaste((p) => ({ ...p, ...patch }))
                  : updateFile(draft.key, patch)
              }
              onRemove={
                mode === "files"
                  ? () => setFiles((current) => current.filter((f) => f.key !== draft.key))
                  : undefined
              }
            />
          ))}
        </ul>
      )}

      {preview.error && current && <ErrorBox>{preview.error}</ErrorBox>}

      {preview.data && drafts.length > 0 && (
        <>
          <IngestSummary preview={preview.data} stale={stale} />
          <RedactionPanel
            summary={preview.data.redaction}
            options={redaction}
            rules={options.redaction_rules}
            drafts={preview.dataFor?.drafts ?? []}
            stale={stale}
            disabled={pending}
            onChange={setRedaction}
          />
          <EntrySample preview={preview.data} stale={stale} />
        </>
      )}

      {estimate && drafts.length > 0 && <CostEstimatePanel estimate={estimate} stale={estimating} />}

      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className={LABEL}>
          {drafts.length === 0
            ? "Nothing to analyze yet"
            : preview.data
              ? `${preview.data.entry_count.toLocaleString()} entries · redaction ${
                  redaction.enabled ? "on" : "off"
                }`
              : "Reading…"}
        </p>
        <button
          type="button"
          onClick={onRun}
          disabled={pending || !ready}
          className="rounded-lg bg-[#e2e8f0] px-5 py-2.5 font-medium text-[#0b1120] transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-60"
        >
          {pending ? "Analyzing…" : "Run analysis"}
        </button>
      </div>

      {error && <ErrorBox>{error}</ErrorBox>}

      {pending && <RunningState />}
      {analysis && <AnalysisReport analysis={analysis} />}
    </div>
  );
}
