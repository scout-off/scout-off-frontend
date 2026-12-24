/**
 * lib/userStream.ts — browser side of the private event stream
 * (GET /api/me/stream, issue #1816). Use it through hooks/useUserStream.ts.
 *
 * One tab per wallet holds the EventSource (Web Locks leader election) and
 * relays events to the others over a BroadcastChannel, as lib/eventStream.ts
 * does for public events. Every tab tracks the last event id, so whichever tab
 * takes over resumes without gaps or duplicates.
 *
 * After FALLBACK_AFTER_FAILURES failed attempts the status becomes `fallback`
 * and consumers go back to polling, while the stream keeps retrying slowly.
 */
import { createEventRegistry } from '@/lib/eventStream';
import { getServerSession, refreshSession } from '@/lib/sessionClient';

const STREAM_URL = '/api/me/stream';
const EVENT_TYPES = ['message', 'thread_read', 'notification'] as const;

/** Consecutive failures before consumers return to polling. */
export const FALLBACK_AFTER_FAILURES = 3;
/** A proxy that buffers SSE never delivers `ready`; give up after this. */
export const READY_TIMEOUT_MS = 10_000;
/** The server sends a heartbeat every 20 s; tolerate one missing. */
export const SILENCE_TIMEOUT_MS = 45_000;
/** Close the connection once the tab has been hidden this long. */
export const HIDDEN_GRACE_MS = 30_000;
const BASE_RETRY_MS = 1_000;
const MAX_RETRY_MS = 5 * 60_000;
/** A stream that lasted this long ended normally rather than failed. */
const STABLE_AFTER_MS = 30_000;

export type UserStreamTopic = (typeof EVENT_TYPES)[number];

export type UserStreamStatus = 'idle' | 'connecting' | 'live' | 'fallback';

export interface UserStreamState {
  status: UserStreamStatus;
  /** Event types this deployment pushes; anything else must be polled. */
  topics: readonly string[];
}

export interface UserStreamEvent {
  /** `resync` means events may have been missed: refetch over REST. */
  type: UserStreamTopic | 'resync';
  data: Record<string, unknown>;
}

const IDLE: UserStreamState = { status: 'idle', topics: [] };
const CONNECTING: UserStreamState = { status: 'connecting', topics: [] };
const FALLBACK: UserStreamState = { status: 'fallback', topics: [] };

type ChannelMessage =
  | { kind: 'event'; id: string | null; event: UserStreamEvent }
  | { kind: 'state'; state: UserStreamState; cursor: string | null }
  | { kind: 'hello' };

const registry = createEventRegistry<UserStreamEvent>('userStream');
const registryKey = (wallet: string, type: string) => `${wallet}:${type}`;

function isNewer(id: string, than: string | null): boolean {
  if (!than) return true;
  const [ms, seq] = id.split('-').map(Number);
  const [thanMs, thanSeq] = than.split('-').map(Number);
  return ms > thanMs || (ms === thanMs && seq > thanSeq);
}

class UserStreamConnection {
  state: UserStreamState = CONNECTING;
  readonly listeners = new Set<() => void>();

  private source: EventSource | null = null;
  private channel: BroadcastChannel | null = null;
  private lockAbort: AbortController | null = null;
  private releaseLock: (() => void) | null = null;
  private cursor: string | null = null;
  private failures = 0;
  private running = false;
  private isLeader = false;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private watchdog: ReturnType<typeof setTimeout> | undefined;
  private hiddenTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly wallet: string) {}

  open(): void {
    if (typeof EventSource === 'undefined') {
      this.setState(FALLBACK);
      return;
    }
    // Without Web Locks every tab opens its own stream, so relaying between
    // tabs would deliver each event twice.
    if ('locks' in navigator && typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(`scoutoff:user:${this.wallet}`);
      this.channel.addEventListener('message', this.onChannelMessage);
      this.post({ kind: 'hello' });
    }
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    if (document.visibilityState === 'hidden') this.onVisibilityChange();
    this.start();
  }

  dispose(): void {
    this.stop();
    clearTimeout(this.hiddenTimer);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.channel?.close();
    this.channel = null;
  }

  private start(): void {
    if (this.running) return;
    this.running = true;
    if (!this.channel) {
      this.connect();
      return;
    }
    this.lockAbort = new AbortController();
    navigator.locks
      .request(
        `scoutoff:user-stream:${this.wallet}`,
        { signal: this.lockAbort.signal },
        () => {
          if (!this.running) return undefined;
          this.isLeader = true;
          return new Promise<void>((resolve) => {
            this.releaseLock = resolve;
            this.connect();
          });
        },
      )
      .catch(() => {
        // Aborted by stop() while waiting for the lock.
      });
  }

  /** Closes the connection and lets another tab become leader. */
  private stop(): void {
    this.running = false;
    this.isLeader = false;
    this.closeSource();
    clearTimeout(this.retryTimer);
    this.lockAbort?.abort();
    this.lockAbort = null;
    this.releaseLock?.();
    this.releaseLock = null;
  }

  private closeSource(): void {
    clearTimeout(this.watchdog);
    this.source?.close();
    this.source = null;
  }

  private connect(): void {
    if (!this.running) return;
    this.closeSource();
    const source = new EventSource(
      this.cursor
        ? `${STREAM_URL}?lastEventId=${encodeURIComponent(this.cursor)}`
        : STREAM_URL,
    );
    this.source = source;
    let readyAt = 0;

    const parse = (e: Event): Record<string, unknown> => {
      try {
        const data = JSON.parse((e as MessageEvent).data);
        return data && typeof data === 'object' ? data : {};
      } catch {
        return {};
      }
    };
    const watch = (ms: number, onTimeout: () => void) => {
      clearTimeout(this.watchdog);
      this.watchdog = setTimeout(onTimeout, ms);
    };
    const onFailure = (blocked = false) => {
      if (this.source !== source) return;
      this.closeSource();
      const stable = readyAt > 0 && Date.now() - readyAt >= STABLE_AFTER_MS;
      this.failures = stable ? 0 : this.failures + 1;
      if (blocked) {
        this.failures = Math.max(this.failures, FALLBACK_AFTER_FAILURES);
      }
      void this.recover(readyAt === 0 && !blocked);
    };
    const onSilence = () => onFailure();

    watch(READY_TIMEOUT_MS, () => onFailure(true));
    source.onerror = () => onFailure();

    source.addEventListener('ready', (e) => {
      readyAt = Date.now();
      watch(SILENCE_TIMEOUT_MS, onSilence);
      const { topics, resumed } = parse(e);
      const id = (e as MessageEvent).lastEventId;
      if (id) this.cursor = id;
      this.setState({
        status: 'live',
        topics: Array.isArray(topics) ? topics.map(String) : [],
      });
      if (resumed !== true) this.emit({ type: 'resync', data: {} }, null);
    });
    source.addEventListener('heartbeat', () =>
      watch(SILENCE_TIMEOUT_MS, onSilence),
    );
    source.addEventListener('reauth', () => {
      if (this.source !== source) return;
      this.closeSource();
      void this.recover(true);
    });
    for (const type of EVENT_TYPES) {
      source.addEventListener(type, (e) => {
        watch(SILENCE_TIMEOUT_MS, onSilence);
        const id = (e as MessageEvent).lastEventId || null;
        if (id && !isNewer(id, this.cursor)) return;
        if (id) this.cursor = id;
        this.emit({ type, data: parse(e) }, id);
      });
    }
  }

  /**
   * Schedules the next attempt. EventSource hides the response status, so when
   * the session may be the cause it is checked, and refreshed if it lapsed.
   */
  private async recover(checkSession: boolean): Promise<void> {
    if (this.failures >= FALLBACK_AFTER_FAILURES) this.setState(FALLBACK);
    let signedOut = false;
    if (checkSession) {
      const session = await getServerSession();
      if (session && !session.authenticated) {
        signedOut = !(await refreshSession()).authenticated;
      }
    }
    if (!this.running) return;
    if (signedOut) this.setState(FALLBACK);
    const ceiling = signedOut
      ? MAX_RETRY_MS
      : Math.min(BASE_RETRY_MS * 2 ** this.failures, MAX_RETRY_MS);
    clearTimeout(this.retryTimer);
    // Jitter, so clients don't all return at once after a deploy.
    this.retryTimer = setTimeout(
      () => this.connect(),
      ceiling * (0.5 + Math.random() / 2),
    );
  }

  private emit(event: UserStreamEvent, id: string | null): void {
    registry.emit(registryKey(this.wallet, event.type), event);
    if (this.isLeader) this.post({ kind: 'event', id, event });
  }

  private setState(state: UserStreamState): void {
    this.state = state;
    if (this.isLeader) this.post({ kind: 'state', state, cursor: this.cursor });
    for (const listener of this.listeners) listener();
  }

  private post(message: ChannelMessage): void {
    this.channel?.postMessage(message);
  }

  private onChannelMessage = (e: MessageEvent<ChannelMessage>): void => {
    const message = e.data;
    if (message.kind === 'hello') {
      if (this.isLeader) {
        this.post({ kind: 'state', state: this.state, cursor: this.cursor });
      }
      return;
    }
    if (this.isLeader) return;
    if (message.kind === 'state') {
      if (message.cursor && isNewer(message.cursor, this.cursor)) {
        this.cursor = message.cursor;
      }
      this.setState(message.state);
      return;
    }
    if (message.id && !isNewer(message.id, this.cursor)) return;
    if (message.id) this.cursor = message.id;
    this.emit(message.event, message.id);
  };

  private onVisibilityChange = (): void => {
    clearTimeout(this.hiddenTimer);
    if (document.visibilityState === 'hidden') {
      this.hiddenTimer = setTimeout(() => this.stop(), HIDDEN_GRACE_MS);
    } else {
      this.start();
    }
  };
}

const connections = new Map<string, UserStreamConnection>();

/**
 * Keeps the wallet's stream open until the returned function is called.
 * `onStateChange` runs whenever getUserStreamState() changes.
 */
export function openUserStream(
  wallet: string,
  onStateChange: () => void,
): () => void {
  let connection = connections.get(wallet);
  if (!connection) {
    connection = new UserStreamConnection(wallet);
    connections.set(wallet, connection);
    connection.open();
  }
  const opened = connection;
  opened.listeners.add(onStateChange);
  return () => {
    opened.listeners.delete(onStateChange);
    if (opened.listeners.size === 0 && connections.get(wallet) === opened) {
      connections.delete(wallet);
      opened.dispose();
    }
  };
}

export function getUserStreamState(wallet: string | null): UserStreamState {
  return (wallet && connections.get(wallet)?.state) || IDLE;
}

export function onUserEvent(
  wallet: string,
  type: UserStreamEvent['type'],
  handler: (event: UserStreamEvent) => void,
): () => void {
  return registry.on(registryKey(wallet, type), handler);
}

/** Whether consumers must poll `topic` themselves right now. */
export function needsPolling(
  { status, topics }: UserStreamState,
  topic: UserStreamTopic,
): boolean {
  if (status === 'connecting') return false;
  return status !== 'live' || !topics.includes(topic);
}
