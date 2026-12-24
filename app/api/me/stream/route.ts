/**
 * GET /api/me/stream — private server-sent events for the signed-in wallet
 * (issue #1816): `message`, `thread_read` and `notification`.
 *
 * The wallet always comes from the session cookie; no parameter can select
 * another one. The session is checked again before every event and heartbeat,
 * so a revoked or expired session stops receiving data straight away.
 *
 * Control frames:
 *   - `ready`     sent first: `{ topics, resumed }`. `topics` lists what this
 *                 deployment can push, so clients keep polling anything else.
 *   - `heartbeat` every HEARTBEAT_MS, under common 30 s proxy idle timeouts.
 *   - `reauth`    the session is no longer valid: refresh it, then reconnect.
 */
import { NextRequest } from 'next/server';
import { getSessionWallet } from '@/lib/session';
import {
  getUserEventBus,
  isValidEventId,
  type UserEvent,
  type UserEventSubscription,
  type UserEventType,
} from '@/lib/userEventBus';
import { SseConnectionLimiter, sseLimitOptionsFromEnv } from '@/lib/sseLimits';
import { createRequestLogger } from '@/lib/logger';
import { privateJson } from '@/lib/httpResponses';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const HEARTBEAT_MS = 20_000;
/** End the stream before the platform's maxDuration kills it mid-frame. */
const MAX_STREAM_MS = 280_000;
/** Unread frames after which a stalled client is disconnected. */
const MAX_QUEUED_FRAMES = 1_000;

/**
 * Chat events come from the chat backend through /api/internal/user-events,
 * which needs BACKEND_SERVICE_TOKEN. Without it nothing can publish them.
 */
function availableTopics(): UserEventType[] {
  return process.env.BACKEND_SERVICE_TOKEN
    ? ['message', 'thread_read', 'notification']
    : ['notification'];
}

// Keyed by wallet rather than IP: the route is authenticated, and many users
// can share one carrier-grade NAT address.
let limiter: SseConnectionLimiter | null = null;
function getLimiter(): SseConnectionLimiter {
  limiter ??= new SseConnectionLimiter(sseLimitOptionsFromEnv());
  return limiter;
}

export async function GET(req: NextRequest): Promise<Response> {
  const wallet = getSessionWallet(req);
  if (!wallet) return privateJson({ error: 'Unauthorized' }, { status: 401 });

  const log = createRequestLogger(req);
  const bus = getUserEventBus();
  if (!bus) {
    return privateJson({ error: 'Stream unavailable' }, { status: 503 });
  }

  const lease = getLimiter().acquire(wallet);
  if (!lease.ok) {
    return privateJson(
      { error: lease.reason },
      {
        status: lease.status,
        headers: { 'Retry-After': String(lease.retryAfterSeconds) },
      },
    );
  }

  // The query parameter covers clients that open a new EventSource to
  // reconnect; only the browser's own retry sends the header.
  const requestedId =
    req.headers.get('last-event-id') ??
    req.nextUrl.searchParams.get('lastEventId');
  const lastEventId = isValidEventId(requestedId) ? requestedId : null;

  const encoder = new TextEncoder();
  let subscription: UserEventSubscription | null = null;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let lifetime: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let controller!: ReadableStreamDefaultController<Uint8Array>;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    clearTimeout(lifetime);
    subscription?.unsubscribe();
    lease.release();
    req.signal.removeEventListener('abort', close);
  };

  function close() {
    if (closed) return;
    cleanup();
    try {
      controller.close();
    } catch {
      // Already cancelled by the client.
    }
  }

  const send = (event: string, data: unknown, id?: string) => {
    if (closed) return;
    if ((controller.desiredSize ?? 0) < -MAX_QUEUED_FRAMES) return close();
    controller.enqueue(
      encoder.encode(
        `${id ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
      ),
    );
  };

  /** Ends the stream and returns false once the session stops being valid. */
  const stillAuthorized = (): boolean => {
    let current: string | null = null;
    try {
      current = getSessionWallet(req);
    } catch {
      // Session store unavailable: fail closed.
    }
    if (current === wallet) return true;
    send('reauth', {});
    close();
    return false;
  };

  // Events can arrive while subscribe() is still resolving; hold them until the
  // `ready` frame has been sent.
  let pending: UserEvent[] | null = [];
  const forward = (event: UserEvent) => {
    if (closed || !stillAuthorized()) return;
    send(event.type, event.data, event.id);
  };

  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel: cleanup,
  });

  try {
    subscription = await bus.subscribe(wallet, lastEventId, {
      onEvent: (event) => (pending ? pending.push(event) : forward(event)),
      onError: close,
    });
  } catch (err) {
    cleanup();
    log.error('Failed to open user stream', {
      reason: err instanceof Error ? err.message : String(err),
    });
    return privateJson({ error: 'Stream unavailable' }, { status: 503 });
  }

  if (closed || req.signal.aborted) {
    subscription.unsubscribe();
    close();
    return new Response(null, { status: 499 });
  }
  req.signal.addEventListener('abort', close);

  send(
    'ready',
    { topics: availableTopics(), resumed: subscription.resumed },
    subscription.cursor,
  );
  const held = pending;
  pending = null;
  held.forEach(forward);

  heartbeat = setInterval(() => {
    if (stillAuthorized()) send('heartbeat', {});
  }, HEARTBEAT_MS);
  lifetime = setTimeout(close, MAX_STREAM_MS);

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'private, no-store, no-transform',
      Vary: 'Cookie',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
