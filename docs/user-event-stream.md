# User event stream

`GET /api/me/stream` is a server-sent events (SSE) connection that pushes private updates to the signed-in wallet. It replaces the 4-second chat poll and the 60-second notification poll. Polling still exists, but only as a fallback.

## Events

| Event          | Data                                            | Published by                                                               |
| -------------- | ----------------------------------------------- | -------------------------------------------------------------------------- |
| `message`      | `ChatMessage`                                   | Chat backend, through `POST /api/internal/user-events`                     |
| `thread_read`  | `{ threadId, readerId }`                        | Chat backend, through `POST /api/internal/user-events`                     |
| `notification` | `{ kind: 'read', ids }` or `{ kind: 'alerts' }` | `POST /api/notifications/read` and the saved-search alert job              |
| `ready`        | `{ topics, resumed }`                           | First frame. `topics` lists the events this deployment can push            |
| `heartbeat`    | `{}`                                            | Every 20 seconds, below the usual 30-second proxy idle timeout             |
| `reauth`       | `{}`                                            | The session expired or was revoked. The client refreshes it and reconnects |

The wallet always comes from the session cookie. The session is checked again before every event, so a revoked session gets no more data.

## Fan-out between instances

`lib/userEventBus.ts` writes each event to a Redis stream, `user-events:<wallet>`. Each instance runs one `XREAD` every 500 ms that covers all the wallets connected to it, and none when nobody is connected. The number of Redis commands therefore depends on the number of instances, not on the number of users: about 170,000 a day for an instance that always has a connection.

A wallet's stream keeps its last 500 events and expires an hour after the last one. Message text is part of the event, so it stays in Redis for that long.

Without Upstash Redis, local development uses an in-memory bus. In production the route returns `503` instead, because events published on another instance would be lost. Clients then poll.

## Reconnecting

The server ends each connection after 280 seconds, before the 300-second function limit. The client reconnects with the last event id, and the server replays only what was missed. If the id is too old, `ready` has `resumed: false` and the client reloads over REST.

One tab per wallet holds the connection and shares events with the others. A tab that has been hidden for 30 seconds closes its connection.

## Fallback to polling

`useUserStream().shouldPoll(topic)` is true, and the old polling runs, when:

- the stream failed three times in a row, or no `ready` frame came within 10 seconds (a proxy that buffers SSE looks like this);
- the browser has no `EventSource`;
- `ready` did not list the topic. Chat topics need `BACKEND_SERVICE_TOKEN`.

The client keeps retrying in the background, up to 5 minutes apart, and stops polling once the stream is back.

## Limits

`SSE_MAX_CONNECTIONS_PER_IP` (default 5) applies per wallet on this route, since many users can share one mobile IP address. `SSE_MAX_CONNECTIONS_GLOBAL` (default 500) applies per instance.
