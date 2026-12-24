# Following one request across services

One id links the log lines that the Next.js app, the backend (`server/`) and the
indexer (`packages/indexer/`) write for the same request.

| Header         | Log field   | Purpose                                       |
| -------------- | ----------- | --------------------------------------------- |
| `x-request-id` | `requestId` | One id per request, the same in all services  |
| `traceparent`  | `traceId`   | W3C trace; each service adds its own `spanId` |

## Finding the logs

The backend and the indexer return the id in the `x-request-id` response
header, and so do the Next.js routes that call `withRequestId`. Sentry events
have it as the `request_id` tag. All three services write JSON lines, so filter
on the field:

```bash
docker compose logs --no-log-prefix | grep '"requestId":"3f2504e0-4f89-41d3-9a0c-0305e82c3301"'
```

In a log platform, search all three services for
`requestId = "<id>"` and sort by `timestamp`. To go the other way, search Sentry
for `request_id:<id>`.

The completed-request lines are `API route completed` (Next.js) and
`Request completed` (backend and indexer). The backend does not log `/health`;
the indexer logs `/health` and `/metrics` at `debug` level.

## Rules

- **Incoming ids are checked.** Only a UUID or ULID is reused. Anything else,
  including an oversized value, is replaced with a new UUID.
- **Headers go to our own services only.** `lib/tracePropagation.ts` allows the
  origins of `API_URL_INTERNAL`, `NEXT_PUBLIC_API_URL`,
  `INDEXER_API_URL_INTERNAL` and `NEXT_PUBLIC_INDEXER_API_URL`. Sentry's
  `tracePropagationTargets` uses the same list on the server.
- **Soroban RPC and Horizon** get no headers by default, because the usual nodes
  are public. If you host your own, add its origin to
  `TRACE_PROPAGATION_ORIGINS`.
- **No wallet addresses in log lines.** An address in a path is logged as
  `[wallet]`.

## Adding a route

Wrap the handler in `withRouteTelemetry` (`lib/telemetry.ts`). The shared
clients (`lib/httpClient.ts`, `lib/stellar.ts`) then add the headers by
themselves. For a plain `fetch` to one of our services, pass them explicitly:

```ts
await fetch(url, { headers: outboundHeaders(req, url) });
```
