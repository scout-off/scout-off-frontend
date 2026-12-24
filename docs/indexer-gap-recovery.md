# Indexer Retention-Window Gap Detection & Recovery Runbook

Soroban RPC nodes only retain contract events for a rolling retention window (~7 days on public providers). If the ScoutOff indexer is offline longer than the RPC provider's retention window—or is booted with a `START_LEDGER` older than the node's oldest retained ledger—standard `getEvents` polling cannot fetch the missed ledgers.

This runbook documents how ScoutOff detects retention gaps, surfaces alerts, protects payment-proof verification while a gap is open, and recovers missing events from an archival source.

---

## 1. How Gaps Are Detected

On every poll cycle (`packages/indexer/src/eventPoller.ts`):

1. **Proactive check:** If `getLatestLedger()` or `getEvents()` reports `oldestLedger` and the poller's `cursor < oldestLedger`, the missed range `[cursor, oldestLedger]` is recorded immediately.
2. **Error check:** If `getEvents()` throws a Soroban RPC retention-window error (e.g. `start is before oldest ledger`, `startLedger must be within the ledger retention window`, JSON-RPC `-32600`), the poller extracts any reported `oldestLedger` (falling back to `latest.sequence`) and records `[cursor, skipTo]`.
3. **Durable persistence:** Every gap is written to:
   - In-memory tracker (`packages/indexer/src/ledgerTracker.ts`)
   - Durable `ledger_gaps` table (`EventStore` in SQLite and `PgEventStore` in PostgreSQL) with lifecycle `open` → `backfilling` → `closed` so gaps survive process restarts and multi-replica leader failovers.
   - `IndexerMetrics.recordRetentionWindowGap(from, to)`.

---

## 2. Health Signals & Alerting

While any gap has status `open` or `backfilling`:

| Signal | Endpoint / Metric | Value During Open Gap |
|---|---|---|
| Indexer health | `GET /health` (indexer) | HTTP `503`, `status: "unhealthy"`, `reason`, `gaps`, `ledgerGapSize > 0`, `historyIncomplete: true` |
| Public freshness probe | `GET /api/indexer/health` | HTTP `503`, `status: "unhealthy"`, `reason`, `gaps`, `ledgerGapSize`, `historyIncomplete: true` |
| Admin System Health | `GET /api/admin/health` | `indexer.status: "unhealthy"` with `detail.reason`, `detail.gaps`, `detail.ledgerGapSize`, `detail.historyIncomplete: true` |
| Prometheus gauge | `GET /metrics` → `indexer_ledger_gap_size` | Total ledgers spanned by unresolved (`open`/`backfilling`) gaps (`0` when healthy) |

### Recommended Prometheus Alert Rule

```yaml
- alert: ScoutOffIndexerRetentionGap
  expr: indexer_ledger_gap_size > 0
  for: 1m
  labels:
    severity: critical
  annotations:
    summary: "ScoutOff indexer has an unrecovered Soroban RPC retention gap"
    description: "{{ $value }} ledger(s) are outside the primary RPC retention window. Configure ARCHIVE_RPC_URL or run backfillGaps.ts to recover missing events."
```

---

## 3. Fail-Safe Behavior While a Gap Is Open

Features that rely on event completeness—specifically contact-detail payment proofs (`lib/contactAccess.ts` and `GET /api/contact/[playerId]`)—never treat an open gap as "unpaid":

- If a `player_contacted` event **is** already present in the indexer for `(scout, player)`, access is granted immediately (`200 OK`).
- If no `player_contacted` event is found **and** `/health` reports `historyIncomplete: true` / open gaps / `ledgerGapSize > 0`, `GET /api/contact/[playerId]` returns HTTP **`503`** with:
  - `code: "VERIFICATION_UNAVAILABLE"`
  - `error: "Payment verification unavailable"`
  - `supportMessage` advising the scout that their on-chain payment is safe and to retry shortly or contact support
  - `retryable: true` and `gaps`
- It does **not** return `403` ("not paid") or `404` ("not available"), avoiding false denials for scouts who paid during the missed ledgers.

---

## 4. Recovery Procedures

### Option A: Automatic Recovery with `ARCHIVE_RPC_URL` (Recommended)

Configure a full-history Soroban RPC provider (e.g., an archival RPC node or commercial provider with extended event retention) in the indexer environment:

```bash
export ARCHIVE_RPC_URL="https://<your-archival-soroban-rpc>"
```

When `ARCHIVE_RPC_URL` is set:
- On startup (leader election) and whenever a retention gap is detected during `pollOnce`, `packages/indexer/src/gapBackfill.ts` automatically transitions each open gap `open` → `backfilling`, replays all contract events in `[gap_start, gap_end]` idempotently (deduplicated via unique `event_id`), and marks the gap `closed`.
- Once all gaps are `closed`, `indexer_ledger_gap_size` returns to `0`, `historyIncomplete` returns to `false`, and `/health` returns `200 ok`.

### Option B: Manual Operator Backfill CLI

If the gap occurred before `ARCHIVE_RPC_URL` was configured, run the backfill script directly against the shared database (`INDEXER_DB_PATH` for SQLite or `INDEXER_DATABASE_URL` for PostgreSQL):

```bash
ARCHIVE_RPC_URL="https://<your-archival-soroban-rpc>" \
SOROBAN_RPC_URL="https://soroban-testnet.stellar.org" \
CONTRACT_ID="<scoutoff-contract-id>" \
npx tsx packages/indexer/src/scripts/backfillGaps.ts
```

To explicitly record and replay a specific ledger range:

```bash
ARCHIVE_RPC_URL="https://<your-archival-soroban-rpc>" \
SOROBAN_RPC_URL="https://soroban-testnet.stellar.org" \
CONTRACT_ID="<scoutoff-contract-id>" \
npx tsx packages/indexer/src/scripts/backfillGaps.ts --from=100000 --to=150000
```

Because `EventStore.insertBatch` / `PgEventStore.insertBatch` deduplicate on `event_id` (`ON CONFLICT DO NOTHING`), re-running a backfill over overlapping ledgers is completely safe and idempotent.

### Option C: History Archives / Galexie Data Lake

If no archival Soroban RPC endpoint covers the missed range (e.g., outage > archival RPC retention):

1. Export the affected ledger range `[gap_start, gap_end]` for `CONTRACT_ID` from Stellar History Archives or a Galexie data lake into a local archival RPC replay instance (or re-ingestion pipeline calling `decodeEvent` + `store.insertBatch`).
2. Verify all events for `[gap_start, gap_end]` are persisted in `events` (and materialized `players` projections updated).
3. Mark the gap `closed` via `store.updateGapStatus(gapStart, gapEnd, 'closed')` (or rerun `backfillGaps.ts` against the local replay RPC).

---

## 5. Post-Recovery Verification Checklist

1. Query `GET /health` on the indexer: confirm HTTP `200`, `status: "ok"`, `historyIncomplete: false`, `ledgerGapSize: 0`, and every gap in `gaps` has `status: "closed"`.
2. Query `GET /metrics`: confirm `indexer_ledger_gap_size 0` and `scoutoff_indexer_healthy 1`.
3. Query `GET /api/indexer/health` and `GET /api/admin/health`: confirm `status: "ok"` and `historyIncomplete: false`.
4. Spot-check a previously affected scout's `GET /api/contact/[playerId]` request to confirm `200 OK` is restored.
