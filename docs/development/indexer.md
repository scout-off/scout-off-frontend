# Indexer

Running and monitoring the event indexer in `packages/indexer`. See [packages/indexer/README.md](../../packages/indexer/README.md) for the package itself.

## Indexer HTTP API (Issue #29)

`packages/indexer/` runs an HTTP server alongside the event poller. Two endpoints are exposed on the port configured by `PORT` (default `3001`):

| Endpoint                      | Format     | Purpose                                                                                                                                                                                                                                            |
| ----------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/health`                     | JSON       | Liveness probe. Returns `{ status, lastLedger, uptime }`. `status` flips to `"degraded"` when the poller hasn't seen a fresh ledger entry in 60s.                                                                                                  |
| `/metrics`                    | Prometheus | Pull-format counter/gauge metrics: `indexer_events_total{type=...}`, `indexer_processed_total`, `indexer_errors_total`, `indexer_error_rate_percent`, `indexer_latency_avg_ms`, `indexer_latency_p95_ms`, `indexer_ledger_lag`, `indexer_healthy`. |
| `/events`                     | JSON       | Query contract events. Supports `?type=...&limit=...&before=...`.                                                                                                                                                                                  |
| `/players/:id/events`         | JSON       | Same shape, scoped to a single player.                                                                                                                                                                                                             |
| `/validators/:address/events` | JSON       | Same shape, scoped to a single validator (filter by `validator` field on the event).                                                                                                                                                               |
| `/analytics/timeseries`       | JSON       | Server-side time-bucketed aggregates. See [Analytics endpoints](#analytics-endpoints-issue-1821).                                                                                                                                                  |
| `/analytics/totals`           | JSON       | Headline KPI totals computed in SQL. See [Analytics endpoints](#analytics-endpoints-issue-1821).                                                                                                                                                  |

### Analytics endpoints (Issue #1821)

Client-side aggregation used to page through `/events` with a hard cap of 2,000 events per type, so admin charts and totals silently went wrong once a type passed that threshold. Aggregation now happens in SQL in the indexer, for both the SQLite store and the Postgres replica path.

#### `GET /analytics/timeseries`

| Parameter | Required | Values                         | Notes                                                                 |
| --------- | -------- | ------------------------------ | --------------------------------------------------------------------- |
| `type`    | yes      | any indexed event type         | e.g. `approval`, `spend`                                              |
| `bucket`  | yes      | `day` \| `week` \| `month`     | Buckets are aligned to UTC boundaries (day = 00:00Z, week = Monday 00:00Z, month = 1st 00:00Z). |
| `from`    | no       | ISO-8601 timestamp or ledger   | Inclusive lower bound.                                                |
| `to`      | no       | ISO-8601 timestamp or ledger   | Exclusive upper bound.                                                |

Response: an array of buckets, ordered by `bucketStart` ascending:

```json
[
  { "bucketStart": "2025-01-01T00:00:00.000Z", "count": 412, "sumXlm": "18450.0000000" },
  { "bucketStart": "2025-01-02T00:00:00.000Z", "count": 388, "sumXlm": "17120.5000000" }
]
```

- `sumXlm` is only present for event types that carry an XLM amount; it is a decimal string so large sums never lose precision in JSON.
- **All bucketing is UTC.** The admin UI labels charts as UTC; do not reinterpret `bucketStart` in local time.
- Empty buckets are omitted; the client fills gaps if it needs a continuous axis.

#### `GET /analytics/totals`

Returns headline KPIs for the admin dashboard, computed in SQL over the full history (no 2,000-event cap):

```json
{
  "totalEvents": 51234,
  "totalXlm": "2048123.4500000",
  "byType": { "approval": 12000, "spend": 39234 },
  "firstLedger": 1000,
  "lastLedger": 987654
}
```

#### Caching

Both endpoints are cached in-process for ~60 seconds (keyed by the full query string). Responses include `Cache-Control: public, max-age=60`. If you need fresher numbers while debugging, wait out the window or restart the indexer.

#### Proxy allowlist

The app reaches the indexer through `app/api/indexer/[...path]/route.ts`. That route only forwards paths on an explicit allowlist — when you add an indexer endpoint, add its path prefix there too, otherwise the browser gets a 404 from the proxy even though the indexer serves it.

### Quick verification

```bash
# Start the indexer (from repo root, against your testnet deploy):
npm run start --workspace=packages/indexer

# In another terminal, hit the endpoints:
curl -s http://localhost:3001/health | jq
curl -s http://localhost:3001/metrics | head -40
```

### Wiring into a metrics dashboard

- **Prometheus:** add `packages/indexer` to your Prometheus scrape config with `scrape_interval: 15s` and a target of `http://<indexer-host>:3001/metrics`. The metric names are stable and the `indexer_healthy` gauge is the canonical "is the indexer alive in production" signal.
- **Grafana:** the labels (`type=...`) on `indexer_events_total` let you chart per-event-type throughput directly. The `indexer_ledger_lag` gauge is the one to alert on — a sustained lag above ~50 means the indexer can't keep up with ledger close times.
- **Uptime monitors:** point them at `/health`. Anything non-200 OR `status: "degraded"` should page.

## Re-indexing and backfilling (Issue #1823)

The poller starts from `START_LEDGER` (read once at boot in `packages/indexer/src/eventPoller.ts`). To re-process a ledger range after a decoder fix, a contract upgrade or a corrupted store, use the reindex CLI instead of wiping the database.

### CLI usage

```bash
npm run reindex --workspace=packages/indexer -- \
  --from <ledger> \
  --to <ledger|latest> \
  [--types approval,spend] \
  [--dry-run]
```

| Flag       | Meaning                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------- |
| `--from`   | First ledger to re-index (inclusive).                                                       |
| `--to`     | Last ledger to re-index (inclusive), or `latest` to follow the chain head.                  |
| `--types`  | Comma-separated event types to re-process. Omit to re-index every type. Use this for decoder fixes that only affect one event type. |
| `--dry-run`| Report how many ledgers/events would be processed and exit without writing.                 |

### Idempotency and resume

- Events are keyed by `(txHash, opIndex, eventIndex)` (or the RPC event id) with a unique index, and all writes are upserts. Re-indexing the same range twice leaves the store byte-for-byte identical.
- Progress is stored in the `reindex_jobs` table, committed after each ledger batch. If the process is killed mid-job, re-running the same command resumes from the last committed ledger — no gaps, no duplicates.
- A job that already completed for the same range is a no-op unless you pass a different `--types` set.

### Leader election and the live poller

Only the leader writes. The reindex job acquires the lease from `leaderElection.ts` before writing; if another instance holds it, the job waits (or exits with a clear message if `--dry-run` is not set and the lease is unavailable). While the job holds the lease the live poller is paused, so the poller and the reindexer never write concurrently. Do not run the CLI against a database that a non-leader instance is also writing to.

### Derived tables

After a range is re-indexed, derived tables (player records, approval counts) are recomputed for the affected ids as part of the job. If you interrupt a job, the recomputation for the last committed batch is re-run on resume.

### Visibility

- `/indexer/health` includes the current reindex job status (`idle`, `running`, `completed`, `failed`) with the ledger range and last committed ledger.
- `/metrics` exposes a reindex gauge (current job progress) alongside the existing poller metrics.

### RPC retention window

Soroban RPC only retains events for a bounded window. If `--from` is older than the retention window the job fails fast with an actionable error telling you the oldest ledger still available from RPC — re-indexing that range requires a different source (an archive or a snapshot), not this CLI. Check the retention window before planning a large backfill.

### Runbook

1. Confirm the range is inside RPC retention (the CLI checks this and fails fast if not).
2. Run with `--dry-run` first to see the ledger and event counts.
3. Run the real command. Watch `/indexer/health` or the reindex metric for progress.
4. If the process dies, re-run the exact same command; it resumes from the last committed ledger.
5. Verify with `/analytics/totals` (or a spot check of `/events`) that counts match expectations.
