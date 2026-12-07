"""Generate sample log files for exercising the ingest UI.

One incident, seen from every tier in a different format: at 14:56 UTC a
long-running inventory transaction holds a row lock, checkout's DB pool drains
waiting on it, and the edge starts returning 503s. Every request carries the
same trace ID and request ID through each tier that would realistically log
it, so the files join up the way real ones do.

    python samples/generate_ingest_logs.py            # samples/ingest/
    python samples/generate_ingest_logs.py --large    # plus a 200k-line file

Deterministic: same seed, same bytes. Every secret in here is fake.
"""

import argparse
import json
import random
from datetime import datetime, timedelta, timezone
from pathlib import Path

OUT = Path(__file__).resolve().parent / "ingest"
START = datetime(2026, 8, 4, 14, 50, tzinfo=timezone.utc)
INCIDENT = datetime(2026, 8, 4, 14, 56, tzinfo=timezone.utc)
END = datetime(2026, 8, 4, 15, 0, tzinfo=timezone.utc)

rng = random.Random(8831)


def hexid(n: int) -> str:
    return "".join(rng.choice("0123456789abcdef") for _ in range(n))


def iso(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:%M:%S.") + f"{t.microsecond // 1000:03d}Z"


class Request:
    def __init__(self, n: int, at: datetime) -> None:
        self.n = n
        self.at = at
        self.trace = hexid(32)
        self.request_id = f"r-{8000 + n}"
        self.session = f"s-{hexid(8)}"
        self.order = 8800 + n
        self.sku = rng.choice(["A-113", "A-113", "B-207", "C-019"])
        self.ip = f"10.0.{rng.randint(0, 3)}.{rng.randint(2, 250)}"
        # After the incident starts, most checkouts touching A-113 hang on the lock.
        self.failed = at >= INCIDENT and (self.sku == "A-113" or rng.random() < 0.4)
        self.duration_ms = 5012 if self.failed else rng.randint(80, 600 if at < INCIDENT else 2400)


def requests() -> list[Request]:
    out, t, n = [], START, 0
    while t < END:
        out.append(Request(n, t))
        n += 1
        t += timedelta(milliseconds=rng.randint(700, 1900))
    return out


# --- 1. frontend: pino JSON, with user emails for redaction ------------------


def frontend(reqs: list[Request]) -> str:
    lines = []
    for r in reqs:
        t = r.at - timedelta(milliseconds=40)
        lines.append(json.dumps({
            "level": 30, "time": int(t.timestamp() * 1000), "service": "web",
            "msg": "checkout submitted", "trace_id": r.trace, "session_id": r.session,
            "user": {"email": f"customer{r.n % 37}@example.com"}, "order": r.order,
        }))
        if r.failed:
            lines.append(json.dumps({
                "level": 50, "time": int((t + timedelta(milliseconds=r.duration_ms + 80)).timestamp() * 1000),
                "service": "web", "msg": "checkout failed, showing retry banner",
                "trace_id": r.trace, "session_id": r.session, "status": 503,
            }))
    return "\n".join(lines) + "\n"


# --- 2. nginx: combined log format with $request_id -------------------------


def nginx(reqs: list[Request]) -> str:
    lines = []
    for r in reqs:
        t = r.at + timedelta(milliseconds=r.duration_ms)
        status, size = (503, 91) if r.failed else (200, rng.randint(3900, 4400))
        lines.append(
            f'{r.ip} - - [{t.strftime("%d/%b/%Y:%H:%M:%S +0000")}] "POST /api/checkout HTTP/1.1" '
            f'{status} {size} "https://shop.example.com/cart" "Mozilla/5.0" '
            f"request_id={r.request_id} rt={r.duration_ms / 1000:.3f}"
        )
    return "\n".join(lines) + "\n"


# --- 3. gateway: OTLP JSON envelopes, real trace + span IDs ------------------


def _otlp_attr(key: str, value) -> dict:
    kind = "intValue" if isinstance(value, int) else "stringValue"
    return {"key": key, "value": {kind: str(value) if kind == "intValue" else value}}


def gateway(reqs: list[Request]) -> str:
    lines = []
    # One envelope per batch of ten records, as a collector's file exporter writes them.
    for i in range(0, len(reqs), 10):
        records = []
        for r in reqs[i : i + 10]:
            t = r.at + timedelta(milliseconds=3)
            sev, num = ("ERROR", 17) if r.failed else ("INFO", 9)
            records.append({
                "timeUnixNano": str(int(t.timestamp()) * 10**9 + t.microsecond * 1000),
                "severityNumber": num, "severityText": sev,
                "body": {"stringValue": "upstream checkout-api returned 503" if r.failed
                         else "proxied POST /api/checkout"},
                "traceId": r.trace, "spanId": hexid(16),
                "attributes": [_otlp_attr("http.status_code", 503 if r.failed else 200),
                               _otlp_attr("request_id", r.request_id),
                               _otlp_attr("duration_ms", r.duration_ms)],
            })
        lines.append(json.dumps({"resourceLogs": [{
            "resource": {"attributes": [_otlp_attr("service.name", "api-gateway")]},
            "scopeLogs": [{"scope": {"name": "gateway.http"}, "logRecords": records}],
        }]}))
    return "\n".join(lines) + "\n"


# --- 4. checkout-api: plain text, stack traces, a handful of leaked secrets --

SECRETS = [
    "INFO  [db.pool] connecting to postgres://checkout:Wint3r-Harbor-77@db-primary:5432/shop",
    "DEBUG [http.client] POST https://api.stripe.example/v1/charges Authorization: Bearer "
    "sk_live_51Hx9fakefakefakefake2b7Q",
    "DEBUG [auth] verified session token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1LTQ0MSJ9.c2lnbmF0dXJlZmFrZQ",
    "WARN  [config] AWS_ACCESS_KEY_ID=AKIAFAKEFAKEFAKE1234 loaded from environment, prefer IAM role",
    "INFO  [payments] card on file 4242 4242 4242 4242 charged for order=8801",
]


def checkout_api(reqs: list[Request]) -> str:
    lines = [f"{iso(START - timedelta(seconds=30 - i))} {s}" for i, s in enumerate(SECRETS)]
    pool_waiting = 0
    for r in reqs:
        t = r.at + timedelta(milliseconds=6)
        tail = f"trace_id={r.trace} request_id={r.request_id} order={r.order}"
        lines.append(f"{iso(t)} INFO  [checkout.handler] reserving sku={r.sku} {tail}")
        if r.at >= INCIDENT:
            pool_waiting = min(pool_waiting + rng.randint(0, 3), 60)
            lines.append(
                f"{iso(t + timedelta(milliseconds=2))} WARN  [db.pool] pool at 20/20 connections, "
                f"wait_queue={pool_waiting}"
            )
        if r.failed:
            lines.append(
                f"{iso(t + timedelta(milliseconds=5000))} ERROR [db.pool] connection acquire "
                f"timeout after 5000ms {tail}\n"
                "    at Pool.acquire (/app/node_modules/pg-pool/index.js:212)\n"
                "    at InventoryClient.reserve (/app/src/inventory.ts:41)\n"
                "    at CheckoutService.reserve (/app/src/checkout.ts:88)"
            )
        else:
            lines.append(
                f"{iso(t + timedelta(milliseconds=r.duration_ms - 10))} INFO  [checkout.handler] "
                f"order confirmed duration={r.duration_ms}ms {tail}"
            )
    lines.sort(key=lambda line: line[:24])
    return "\n".join(lines) + "\n"


# --- 5. inventory: logfmt ----------------------------------------------------


def inventory(reqs: list[Request]) -> str:
    lines = []
    for r in reqs:
        t = r.at + timedelta(milliseconds=12)
        level, msg = ("error", "reserve timed out waiting for row lock") if r.failed and r.sku == "A-113" \
            else ("info", "stock reserved")
        lines.append(
            f'ts={iso(t)} level={level} service=inventory msg="{msg}" sku={r.sku} '
            f"trace_id={r.trace} request_id={r.request_id} lock_wait_ms="
            f"{4800 if level == 'error' else rng.randint(1, 30)}"
        )
    return "\n".join(lines) + "\n"


# --- 6. postgres: the root cause ---------------------------------------------


def postgres() -> str:
    def pg(t: datetime, pid: int, level: str, msg: str) -> str:
        return f"{t.strftime('%Y-%m-%d %H:%M:%S.')}{t.microsecond // 1000:03d} UTC [{pid}] checkout@shop {level}:  {msg}"

    lines = [
        pg(INCIDENT - timedelta(seconds=4), 4121, "LOG", "statement: BEGIN"),
        pg(INCIDENT - timedelta(seconds=4), 4121, "LOG",
           "statement: SELECT * FROM inventory WHERE sku = 'A-113' FOR UPDATE"),
        pg(INCIDENT - timedelta(seconds=3), 4121, "LOG",
           "statement: UPDATE inventory_audit SET checked_at = now()  -- batch job, 2.1M rows"),
    ]
    t, pid = INCIDENT + timedelta(seconds=2), 4130
    while t < END:
        lines.append(pg(t, pid, "LOG", f"process {pid} still waiting for ShareLock on transaction 99812 "
                                       f"after 1000.112 ms"))
        lines.append(pg(t, pid, "DETAIL", "Process holding the lock: 4121. Wait queue: " +
                        ", ".join(str(p) for p in range(4130, pid + 1))))
        lines.append(pg(t + timedelta(seconds=4), pid, "ERROR", "canceling statement due to statement timeout"))
        lines.append(pg(t + timedelta(seconds=4), pid, "STATEMENT",
                        "UPDATE inventory SET reserved = reserved + 1 WHERE sku = 'A-113'"))
        t += timedelta(seconds=rng.randint(6, 14))
        pid += 1
    lines.append(pg(END - timedelta(seconds=1), 4121, "LOG", "duration: 243118.004 ms  statement: COMMIT"))
    return "\n".join(lines) + "\n"


# --- 7. worker: RFC 3164 syslog — no year, so it borrows one from the batch ---


def worker(reqs: list[Request]) -> str:
    lines = []
    for r in reqs:
        if r.failed:
            t = r.at + timedelta(seconds=30)
            lines.append(
                f"<30>{t.strftime('%b %e %H:%M:%S')} worker-2 checkout-retry[812]: "
                f"scheduling retry attempt=1 order={r.order} request_id={r.request_id}"
            )
    t = START
    while t < END:
        lines.append(f"<30>{t.strftime('%b %e %H:%M:%S')} worker-2 checkout-retry[812]: heartbeat queue_depth="
                     f"{0 if t < INCIDENT else rng.randint(20, 90)}")
        t += timedelta(seconds=30)
    lines.sort(key=lambda line: datetime.strptime("2026 " + line[4:19], "%Y %b %d %H:%M:%S"))
    return "\n".join(lines) + "\n"


# --- 8. redis: RFC 5424 syslog with structured data -------------------------


def redis(reqs: list[Request]) -> str:
    lines = []
    for r in reqs[::3]:
        t = r.at + timedelta(milliseconds=8)
        lines.append(
            f'<134>1 {iso(t)} cache-1 redis 1 SESSION [req@32473 request_id="{r.request_id}"] '
            f"GET session:{r.session} hit"
        )
    lines.append(f"<132>1 {iso(INCIDENT + timedelta(seconds=90))} cache-1 redis 1 MEMORY - "
                 "used_memory=1.71GB maxmemory=2.00GB evicted_keys=1204")
    lines.sort(key=lambda line: line.split()[1])
    return "\n".join(lines) + "\n"


# --- 9. payments: Kubernetes CRI log wrapping JSON --------------------------


def payments(reqs: list[Request]) -> str:
    lines = []
    for r in reqs:
        if r.failed:
            continue
        t = r.at + timedelta(milliseconds=r.duration_ms - 30)
        stamp = t.strftime("%Y-%m-%dT%H:%M:%S.") + f"{t.microsecond:06d}000Z"
        payload = json.dumps({"level": "info", "msg": "charge captured", "service": "payments",
                              "trace_id": r.trace, "request_id": r.request_id, "amount_cents": rng.randint(900, 25000)})
        lines.append(f"{stamp} stdout F {payload}")
    return "\n".join(lines) + "\n"


# --- Edge cases --------------------------------------------------------------


def billing_skewed(reqs: list[Request]) -> str:
    """This host's clock is 2h fast. Expect a skew warning; fix with offset `-2h`."""
    lines = []
    for r in reqs[::4]:
        t = r.at + timedelta(hours=2, milliseconds=200)
        lines.append(f"{iso(t)} INFO  [billing.invoice] invoice drafted order={r.order} "
                     f"request_id={r.request_id}")
    return "\n".join(lines) + "\n"


def legacy_local_time(reqs: list[Request]) -> str:
    """Naive timestamps in IST. Read as UTC they land 5h30m late; set timezone `Asia/Kolkata`."""
    ist = timezone(timedelta(hours=5, minutes=30))
    lines = []
    for r in reqs[::5]:
        t = (r.at + timedelta(milliseconds=150)).astimezone(ist)
        level = "ERROR" if r.failed else "INFO"
        lines.append(f"{t.strftime('%Y-%m-%d %H:%M:%S')},{t.microsecond // 1000:03d} {level} "
                     f"[fulfilment.sync] order={r.order} pushed to warehouse status="
                     f"{'deferred' if r.failed else 'ok'}")
    return "\n".join(lines) + "\n"


def mystery() -> str:
    """No timestamps, no structure. Expect low-confidence `plain`."""
    return "\n".join([
        "=== nightly reconciliation ===",
        "loaded 12044 orders",
        "mismatch: order 8831 reserved twice",
        "mismatch: order 8840 reserved twice",
        "skipped 3 orders with no sku",
        "done in 41s",
    ]) + "\n"


def large(lines_wanted: int = 200_000) -> str:
    """Past the 20k-line run cap: previews in full, but the estimate reports dropped lines."""
    out, t = [], START
    step = (END - START) / lines_wanted
    for i in range(lines_wanted):
        level = "WARN" if i % 50 == 0 else "INFO"
        out.append(f"{iso(t)} {level}  [checkout.handler] heartbeat seq={i} trace_id={hexid(32)} "
                   f"latency_ms={rng.randint(5, 900)}")
        t += step
    return "\n".join(out) + "\n"


FILES = {
    "web-frontend.jsonl": frontend,
    "nginx-access.log": nginx,
    "api-gateway.otlp.json": gateway,
    "checkout-api.log": checkout_api,
    "inventory.logfmt": inventory,
    "postgres.log": lambda _: postgres(),
    "worker.syslog": worker,
    "redis.syslog": redis,
    "payments-k8s.log": payments,
}

EDGE_CASES = {
    "edge-cases/billing-clock-2h-fast.log": billing_skewed,
    "edge-cases/fulfilment-ist-no-offset.log": legacy_local_time,
    "edge-cases/reconciliation-notes.txt": lambda _: mystery(),
}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--large", action="store_true", help="also write a 200k-line file (~30MB)")
    args = parser.parse_args()

    reqs = requests()
    jobs = {**FILES, **EDGE_CASES}
    if args.large:
        jobs["large/checkout-api-200k-lines.log"] = lambda _: large()

    for name, build in jobs.items():
        path = OUT / name
        path.parent.mkdir(parents=True, exist_ok=True)
        text = build(reqs)
        path.write_text(text)
        print(f"{path.relative_to(OUT.parent.parent)}  {text.count(chr(10)):>7,} lines  "
              f"{len(text.encode()) / 1024:>8.1f} KB")


if __name__ == "__main__":
    main()
