/**
 * lib/userEventBus.ts — per-wallet fan-out for the private event stream
 * (issue #1816).
 *
 * Any instance can publish an event for a wallet; the instance holding that
 * wallet's SSE connection delivers it. Two implementations:
 *
 *   - Redis streams (production): `XADD` to `user-events:<wallet>`, read by one
 *     `XREAD` poller per instance that covers every wallet connected to that
 *     instance. The command rate is therefore bounded by the number of
 *     instances with live connections, not by the number of connections.
 *   - In-memory (local dev/tests): a single process is the only instance.
 *
 * Event ids use the Redis stream format `<ms>-<seq>` in both cases. They only
 * have meaning within one wallet's stream, and a subscriber can only ever name
 * its own wallet, so a forged Last-Event-ID can't reach another user's events.
 */
import { Redis } from '@upstash/redis';

export const USER_EVENT_TYPES = [
  'message',
  'thread_read',
  'notification',
] as const;

export type UserEventType = (typeof USER_EVENT_TYPES)[number];

export interface UserEvent {
  id: string;
  type: UserEventType;
  data: Record<string, unknown>;
}

export interface UserEventSubscriber {
  onEvent(event: UserEvent): void;
  /** The bus can no longer serve this subscription; the connection must end. */
  onError(): void;
}

export interface UserEventSubscription {
  /** Resume position to hand to the client before any event arrives. */
  cursor: string;
  /** False when `lastEventId` was absent or too old, so events may be missing. */
  resumed: boolean;
  unsubscribe(): void;
}

export interface UserEventBus {
  publish(
    wallet: string,
    type: UserEventType,
    data: Record<string, unknown>,
  ): Promise<string>;
  subscribe(
    wallet: string,
    lastEventId: string | null,
    subscriber: UserEventSubscriber,
  ): Promise<UserEventSubscription>;
}

/** Events kept per wallet for resume. Older ones are trimmed. */
export const MAX_EVENTS_PER_WALLET = 500;
/** How long after a disconnect a client can still resume. */
export const RETENTION_MS = 60 * 60 * 1000;
/** Redis read cadence. Two reads fit inside the 1 s delivery target. */
export const REDIS_POLL_MS = 500;
/** Consecutive failed reads after which subscribers are dropped. */
export const REDIS_MAX_READ_FAILURES = 5;
const REDIS_READ_COUNT = 100;
/**
 * A fresh cursor starts slightly in the past so that clock skew between this
 * instance and Redis (which assigns the ids) can't skip an event. Clients
 * apply events idempotently, so a replayed one is harmless.
 */
const FRESH_CURSOR_OVERLAP_MS = 10_000;

const EVENT_ID_RE = /^\d{1,16}-\d{1,16}$/;

export function isValidEventId(id: string | null | undefined): id is string {
  return typeof id === 'string' && EVENT_ID_RE.test(id);
}

/** Orders two `<ms>-<seq>` ids; negative when `a` is older than `b`. */
export function compareEventIds(a: string, b: string): number {
  const [aMs, aSeq] = a.split('-').map(Number);
  const [bMs, bSeq] = b.split('-').map(Number);
  return aMs - bMs || aSeq - bSeq;
}

function freshCursor(): string {
  return `${Math.max(0, Date.now() - FRESH_CURSOR_OVERLAP_MS)}-0`;
}

/** Whether every event after `id` is still in a stream with this shape. */
function canResume(
  id: string | null,
  oldestId: string | null,
  length: number,
): id is string {
  if (!isValidEventId(id)) return false;
  if (Date.now() - Number(id.split('-')[0]) > RETENTION_MS) return false;
  const mayHaveTrimmed = length >= MAX_EVENTS_PER_WALLET;
  return !(mayHaveTrimmed && oldestId && compareEventIds(id, oldestId) < 0);
}

function deliver(subscriber: UserEventSubscriber, event: UserEvent): void {
  try {
    subscriber.onEvent(event);
  } catch {
    subscriber.onError();
  }
}

// ── In-memory bus (single process) ───────────────────────────────────────────

export class InMemoryUserEventBus implements UserEventBus {
  private readonly events = new Map<string, UserEvent[]>();
  private readonly subscribers = new Map<string, Set<UserEventSubscriber>>();
  private lastMs = 0;
  private seq = 0;

  private nextId(): string {
    const now = Math.max(Date.now(), this.lastMs);
    this.seq = now === this.lastMs ? this.seq + 1 : 0;
    this.lastMs = now;
    return `${now}-${this.seq}`;
  }

  async publish(
    wallet: string,
    type: UserEventType,
    data: Record<string, unknown>,
  ): Promise<string> {
    const event: UserEvent = { id: this.nextId(), type, data };
    const log = this.events.get(wallet) ?? [];
    log.push(event);
    if (log.length > MAX_EVENTS_PER_WALLET) log.shift();
    this.events.set(wallet, log);
    for (const subscriber of [...(this.subscribers.get(wallet) ?? [])]) {
      deliver(subscriber, event);
    }
    return event.id;
  }

  async subscribe(
    wallet: string,
    lastEventId: string | null,
    subscriber: UserEventSubscriber,
  ): Promise<UserEventSubscription> {
    const log = this.events.get(wallet) ?? [];
    const resumed = canResume(lastEventId, log[0]?.id ?? null, log.length);
    const cursor = resumed ? lastEventId : freshCursor();

    const set = this.subscribers.get(wallet) ?? new Set();
    set.add(subscriber);
    this.subscribers.set(wallet, set);

    // Replay after the caller has had a chance to send its opening frame.
    const replay = log.filter((e) => compareEventIds(e.id, cursor) > 0);
    if (replay.length > 0) {
      queueMicrotask(() => {
        for (const event of replay) {
          if (set.has(subscriber)) deliver(subscriber, event);
        }
      });
    }

    return {
      cursor,
      resumed,
      unsubscribe: () => {
        set.delete(subscriber);
        if (set.size === 0 && this.subscribers.get(wallet) === set) {
          this.subscribers.delete(wallet);
        }
      },
    };
  }
}

// ── Redis bus (shared across instances) ──────────────────────────────────────

interface RedisSubscription {
  wallet: string;
  cursor: string;
  subscriber: UserEventSubscriber;
}

/** `[[key, [[id, [field, value, ...]], ...]], ...]`, or null when idle. */
type XReadReply = [string, [string, unknown[]][]][] | null;

const streamKey = (wallet: string) => `user-events:${wallet}`;

function parseEntry(id: string, fields: unknown[]): UserEvent | null {
  const record: Record<string, unknown> = {};
  for (let i = 0; i + 1 < fields.length; i += 2) {
    record[String(fields[i])] = fields[i + 1];
  }
  const type = record.type as UserEventType;
  if (!USER_EVENT_TYPES.includes(type)) return null;
  try {
    // The SDK may already have parsed the JSON value.
    const data =
      typeof record.data === 'string' ? JSON.parse(record.data) : record.data;
    if (!data || typeof data !== 'object') return null;
    return { id, type, data: data as Record<string, unknown> };
  } catch {
    return null;
  }
}

export class RedisUserEventBus implements UserEventBus {
  private readonly subscriptions = new Set<RedisSubscription>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private polling = false;
  private failures = 0;

  constructor(private readonly redis: Redis) {}

  async publish(
    wallet: string,
    type: UserEventType,
    data: Record<string, unknown>,
  ): Promise<string> {
    const key = streamKey(wallet);
    const pipeline = this.redis.multi();
    pipeline.xadd(
      key,
      '*',
      { type, data: JSON.stringify(data) },
      {
        trim: {
          type: 'MAXLEN',
          comparison: '=',
          threshold: MAX_EVENTS_PER_WALLET,
        },
      },
    );
    pipeline.pexpire(key, RETENTION_MS);
    const [id] = await pipeline.exec<[string, number]>();
    return id;
  }

  async subscribe(
    wallet: string,
    lastEventId: string | null,
    subscriber: UserEventSubscriber,
  ): Promise<UserEventSubscription> {
    let resumed = false;
    if (isValidEventId(lastEventId)) {
      const key = streamKey(wallet);
      const [oldest, length] = await Promise.all([
        this.redis.xrange(key, '-', '+', 1),
        this.redis.xlen(key),
      ]);
      const oldestId = Object.keys(oldest ?? {})[0] ?? null;
      resumed = canResume(lastEventId, oldestId, length);
    }
    const cursor = resumed ? (lastEventId as string) : freshCursor();
    const subscription: RedisSubscription = { wallet, cursor, subscriber };
    this.subscriptions.add(subscription);
    this.schedule(0);
    return {
      cursor,
      resumed,
      unsubscribe: () => {
        this.subscriptions.delete(subscription);
        if (this.subscriptions.size === 0 && this.timer) {
          clearTimeout(this.timer);
          this.timer = null;
        }
      },
    };
  }

  private schedule(delayMs: number): void {
    if (this.polling || this.timer || this.subscriptions.size === 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.poll();
    }, delayMs);
  }

  private async poll(): Promise<void> {
    // One read position per wallet: the oldest among its subscribers. Each
    // subscriber then skips what it has already seen.
    const cursors = new Map<string, string>();
    for (const { wallet, cursor } of this.subscriptions) {
      const current = cursors.get(wallet);
      if (!current || compareEventIds(cursor, current) < 0) {
        cursors.set(wallet, cursor);
      }
    }
    if (cursors.size === 0) return;

    this.polling = true;
    try {
      const reply = (await this.redis.xread(
        [...cursors.keys()].map(streamKey),
        [...cursors.values()],
        { count: REDIS_READ_COUNT },
      )) as XReadReply;
      this.failures = 0;
      for (const [key, entries] of reply ?? []) this.dispatch(key, entries);
    } catch {
      this.failures += 1;
      if (this.failures >= REDIS_MAX_READ_FAILURES) {
        // End the connections so clients fall back to polling.
        this.failures = 0;
        const dropped = [...this.subscriptions];
        this.subscriptions.clear();
        for (const { subscriber } of dropped) subscriber.onError();
      }
    } finally {
      this.polling = false;
      this.schedule(REDIS_POLL_MS);
    }
  }

  private dispatch(key: string, entries: [string, unknown[]][]): void {
    for (const subscription of [...this.subscriptions]) {
      if (streamKey(subscription.wallet) !== key) continue;
      for (const [id, fields] of entries) {
        if (!this.subscriptions.has(subscription)) break;
        if (compareEventIds(id, subscription.cursor) <= 0) continue;
        subscription.cursor = id;
        const event = parseEntry(id, fields);
        if (event) deliver(subscription.subscriber, event);
      }
    }
  }
}

// ── Bus selection ────────────────────────────────────────────────────────────

// Next.js bundles each route separately, so a module-level singleton would give
// the publishing route and the stream route different in-memory buses.
const globalForBus = globalThis as unknown as {
  __userEventBus?: UserEventBus;
};

/**
 * The shared bus, or null when there is none that is safe to use: in
 * production without Redis, an event published on another instance would be
 * silently lost, so callers must report the stream as unavailable and let
 * clients poll.
 */
export function getUserEventBus(): UserEventBus | null {
  if (globalForBus.__userEventBus) return globalForBus.__userEventBus;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) {
    globalForBus.__userEventBus = new RedisUserEventBus(
      // One quick retry: the poller and the callers handle longer outages.
      new Redis({ url, token, retry: { retries: 1, backoff: () => 100 } }),
    );
  } else if (process.env.NODE_ENV !== 'production') {
    globalForBus.__userEventBus = new InMemoryUserEventBus();
  }
  return globalForBus.__userEventBus ?? null;
}

/** Test-only: swaps (or clears) the shared bus. */
export function _setUserEventBusForTests(bus: UserEventBus | null): void {
  globalForBus.__userEventBus = bus ?? undefined;
}

/**
 * Publishes without ever failing the caller: the write that triggered the event
 * has already succeeded, and the client re-syncs over REST when it next
 * reconnects. Returns whether the event was published.
 */
export async function publishUserEvent(
  wallet: string,
  type: UserEventType,
  data: Record<string, unknown>,
): Promise<boolean> {
  const bus = getUserEventBus();
  if (!bus) return false;
  try {
    await bus.publish(wallet, type, data);
    return true;
  } catch (err) {
    // No request to scope lib/logger.ts to, so emit the same line shape here.
    // eslint-disable-next-line no-console
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'error',
        route: 'userEventBus',
        message: 'Failed to publish user event',
        eventType: type,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return false;
  }
}
