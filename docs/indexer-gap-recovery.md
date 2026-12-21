# Indexer Ledger Gap: Detection and Recovery

**Issue:** #1827

---

## Overview

Soroban RPC nodes serve contract events only within a retention window (roughly 7 days on public providers). If the indexer is offline for longer than that window, or if `START_LEDGER` predates the oldest available ledger, the poller cannot fetch the missing events. This creates a **ledger gap** — a range of ledger sequences where on-chain activity is not reflected in the off-chain database.

---

## Detection

On every poll cycle, `eventPoller.ts` calls `getEvents`. When the requested `startLedger` is before the node's oldest retained ledger, the RPC returns an error matching one of the phrases in `isRetentionWindowError()`. The poller then:

1. Calls `recordLedgerGap(from, to)` in `ledgerTracker.ts` to persist the gap in-process.
2. Calls `metrics.recordRetentionWindowGap(from, to)` to update the `IndexerMetrics` snapshot.
3. Skips the cursor forward to `latest.sequence` and continues polling.

### Health endpoint

`GET /health` (indexer) and `GET /api/indexer/health` (Next.js proxy) now include:

```json
{
  "status": "unhealthy",
  "historyIncomplete": true,
  "gaps": [
    { "gap_start": 1000000, "gap_end": 1050000, "status": "open" }
  ]
}
```

`status` is `unhealthy` whenever any gap is `open` or `backfilling`.

### Prometheus metric

```
# HELP scoutoff_indexer_ledger_gap_size Total ledgers missing across all open gaps
# TYPE scoutoff_indexer_ledger_gap_size gauge
scoutoff_indexer_ledger_gap_size 50001
```

Alert when `scoutoff_indexer_ledger_gap_size > 0`.

---

## Impact on Features

### Contact access proofs

`lib/contactAccess.ts` calls `hasPaidForContact()`, which pages through `player_contacted` events. During a gap, those events may be absent even if the scout did pay. The check now accepts a `checkGap` callback. The contact release route (`GET /api/contact/[playerId]`) passes this and responds:

- **HTTP 503** with `code: "VERIFICATION_UNAVAILABLE"` — when no payment event is found and a gap is present.
- **HTTP 404** — only when history is complete and the payment event is genuinely absent.

The client should show a support message ("Payment verification is temporarily unavailable. Please try again later or contact support.") instead of denying access.

---

## Recovery

### Option A — Archival RPC

Configure `ARCHIVE_RPC_URL` to point to a provider with full history (e.g. a self-hosted node or a paid tier with extended retention):

```env
ARCHIVE_RPC_URL=https://soroban-archive.example.com
```

Restart the indexer. The re-index tooling will use this URL to backfill the gap. Once backfilling completes, call `closeLedgerGap(from, to)` (via the admin API or restart) to clear the open gap status.

### Option B — Galexie / History Archives

Export events from Stellar's public history archives using Galexie (see [Stellar docs](https://developers.stellar.org/docs/data/galexie)) and ingest them through the re-index script:

```bash
npm run indexer:reindex --from=<gap_start> --to=<gap_end> --archive-url=<url>
```

### Verifying Recovery

After backfill, the health endpoint should return:

```json
{ "status": "ok", "historyIncomplete": false, "gaps": [] }
```

---

## Related

- Issue #1827 — initial detection and recovery design
- `packages/indexer/src/ledgerTracker.ts` — gap registry
- `packages/indexer/src/eventPoller.ts` — gap detection and skip-forward
- `packages/indexer/src/server.ts` — health endpoint and Prometheus gauge
- `lib/contactAccess.ts` — gap-safe payment proof check
- `app/api/contact/[playerId]/route.ts` — gap-aware release endpoint
