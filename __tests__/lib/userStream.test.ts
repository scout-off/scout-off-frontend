/**
 * lib/userStream.ts — connection handling, fallback, resume and session
 * refresh. jsdom has no EventSource, BroadcastChannel or Web Locks.
 */
import {
  FALLBACK_AFTER_FAILURES,
  HIDDEN_GRACE_MS,
  READY_TIMEOUT_MS,
  SILENCE_TIMEOUT_MS,
  getUserStreamState,
  needsPolling,
  onUserEvent,
  openUserStream,
} from '@/lib/userStream';
import { getServerSession, refreshSession } from '@/lib/sessionClient';

jest.mock('@/lib/sessionClient', () => ({
  getServerSession: jest.fn(),
  refreshSession: jest.fn(),
}));

const W = 'GALICE';
const ID = (n: number) => `${1000 + n}-0`;

class FakeEventSource {
  static all: FakeEventSource[] = [];
  static get last() {
    return FakeEventSource.all[FakeEventSource.all.length - 1];
  }
  onerror: (() => void) | null = null;
  closed = false;
  private listeners = new Map<string, (e: unknown) => void>();
  constructor(public url: string) {
    FakeEventSource.all.push(this);
  }
  addEventListener(type: string, fn: (e: unknown) => void) {
    this.listeners.set(type, fn);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data: unknown = {}, lastEventId = '') {
    this.listeners.get(type)?.({ data: JSON.stringify(data), lastEventId });
  }
  ready(resumed = false, id = ID(0)) {
    this.emit('ready', { topics: ['message', 'notification'], resumed }, id);
  }
}

let closers: (() => void)[] = [];
const open = (wallet = W) => {
  const close = openUserStream(wallet, () => {});
  closers.push(close);
  return close;
};
const listen = (type: Parameters<typeof onUserEvent>[1], wallet = W) => {
  const handler = jest.fn();
  closers.push(onUserEvent(wallet, type, handler));
  return handler;
};
const advance = (ms: number) => jest.advanceTimersByTimeAsync(ms);

function setVisibility(value: DocumentVisibilityState) {
  jest.spyOn(document, 'visibilityState', 'get').mockReturnValue(value);
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  jest.useFakeTimers();
  closers = [];
  FakeEventSource.all = [];
  (globalThis as Record<string, unknown>).EventSource = FakeEventSource;
  (getServerSession as jest.Mock).mockResolvedValue({ authenticated: true });
  (refreshSession as jest.Mock).mockResolvedValue({ authenticated: true });
});

afterEach(() => {
  closers.forEach((close) => close());
  jest.restoreAllMocks();
  jest.clearAllMocks();
  jest.useRealTimers();
  delete (globalThis as Record<string, unknown>).EventSource;
});

it('falls back to polling when EventSource is not supported', () => {
  delete (globalThis as Record<string, unknown>).EventSource;
  open();
  expect(needsPolling(getUserStreamState(W), 'message')).toBe(true);
});

it('polls only topics the live stream does not carry', () => {
  expect(needsPolling(getUserStreamState(W), 'message')).toBe(true); // idle
  open();
  expect(needsPolling(getUserStreamState(W), 'message')).toBe(false);
  FakeEventSource.last.emit('ready', { topics: ['notification'] }, ID(0));
  expect(needsPolling(getUserStreamState(W), 'notification')).toBe(false);
  expect(needsPolling(getUserStreamState(W), 'message')).toBe(true);
});

it('shares one connection per wallet and closes it with the last user', () => {
  const a = open();
  const b = open();
  expect(FakeEventSource.all).toHaveLength(1);
  a();
  expect(FakeEventSource.last.closed).toBe(false);
  b();
  expect(FakeEventSource.last.closed).toBe(true);
  expect(getUserStreamState(W).status).toBe('idle');
});

it('delivers each event once and keeps wallets apart', () => {
  open();
  const mine = listen('message');
  const other = listen('message', 'GBOB');
  FakeEventSource.last.ready();
  FakeEventSource.last.emit('message', { id: 'm1' }, ID(1));
  FakeEventSource.last.emit('message', { id: 'm1' }, ID(1));
  expect(mine).toHaveBeenCalledTimes(1);
  expect(mine).toHaveBeenCalledWith({ type: 'message', data: { id: 'm1' } });
  expect(other).not.toHaveBeenCalled();
});

it('resumes from the last event and resyncs only after a gap', async () => {
  open();
  const resync = listen('resync');
  FakeEventSource.last.ready();
  expect(resync).toHaveBeenCalledTimes(1); // first connection
  FakeEventSource.last.emit('message', {}, ID(5));

  FakeEventSource.last.onerror?.();
  await advance(5_000);
  expect(FakeEventSource.last.url).toBe(`/api/me/stream?lastEventId=${ID(5)}`);
  FakeEventSource.last.ready(true, ID(5));
  expect(resync).toHaveBeenCalledTimes(1);

  FakeEventSource.last.onerror?.();
  await advance(5_000);
  FakeEventSource.last.ready(false, ID(9));
  expect(resync).toHaveBeenCalledTimes(2);
});

it('falls back after repeated failures and recovers later', async () => {
  open();
  for (let i = 0; i < FALLBACK_AFTER_FAILURES; i++) {
    expect(getUserStreamState(W).status).toBe('connecting');
    FakeEventSource.last.onerror?.();
    if (i < FALLBACK_AFTER_FAILURES - 1) await advance(10_000);
  }
  expect(getUserStreamState(W).status).toBe('fallback');

  await advance(10_000);
  FakeEventSource.last.ready();
  expect(getUserStreamState(W).status).toBe('live');
});

it('falls back at once when a proxy accepts but buffers the stream', async () => {
  open();
  await advance(READY_TIMEOUT_MS);
  expect(getUserStreamState(W).status).toBe('fallback');
  expect(FakeEventSource.all[0].closed).toBe(true);
});

it('reconnects when the stream goes silent', async () => {
  open();
  FakeEventSource.last.ready();
  await advance(SILENCE_TIMEOUT_MS - 1);
  FakeEventSource.last.emit('heartbeat');
  await advance(SILENCE_TIMEOUT_MS - 1);
  expect(FakeEventSource.all).toHaveLength(1);
  await advance(10_000);
  expect(FakeEventSource.all).toHaveLength(2);
  expect(getUserStreamState(W).status).toBe('live');
});

it('refreshes an expired session, then reconnects', async () => {
  (getServerSession as jest.Mock).mockResolvedValue({ authenticated: false });
  open();
  FakeEventSource.last.ready();
  FakeEventSource.last.emit('reauth');
  await advance(2_000);
  expect(refreshSession).toHaveBeenCalledTimes(1);
  expect(FakeEventSource.all).toHaveLength(2);
  expect(getUserStreamState(W).status).toBe('live');
});

it('stops hammering the server when the session cannot be refreshed', async () => {
  (getServerSession as jest.Mock).mockResolvedValue({ authenticated: false });
  (refreshSession as jest.Mock).mockResolvedValue({ authenticated: false });
  open();
  FakeEventSource.last.onerror?.();
  await advance(60_000);
  expect(getUserStreamState(W).status).toBe('fallback');
  expect(FakeEventSource.all).toHaveLength(1);
});

it('disconnects in a hidden tab and resumes when it is shown again', async () => {
  open();
  FakeEventSource.last.ready();
  setVisibility('hidden');
  await advance(HIDDEN_GRACE_MS);
  expect(FakeEventSource.last.closed).toBe(true);
  setVisibility('visible');
  expect(FakeEventSource.all).toHaveLength(2);
  expect(FakeEventSource.last.url).toContain(ID(0));
});

describe('across tabs', () => {
  class FakeChannel {
    static all: FakeChannel[] = [];
    private fn: ((e: unknown) => void) | null = null;
    constructor(public name: string) {
      FakeChannel.all.push(this);
    }
    addEventListener(_t: string, fn: (e: unknown) => void) {
      this.fn = fn;
    }
    postMessage(data: unknown) {
      for (const c of FakeChannel.all) {
        if (c !== this && c.name === this.name) c.fn?.({ data });
      }
    }
    close() {
      FakeChannel.all = FakeChannel.all.filter((c) => c !== this);
    }
  }

  let grant: (() => Promise<void> | undefined) | null;

  beforeEach(() => {
    grant = null;
    (globalThis as Record<string, unknown>).BroadcastChannel = FakeChannel;
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: (_n: string, _o: unknown, cb: () => Promise<void>) => {
          grant = cb;
          return new Promise(() => {});
        },
      },
    });
  });
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).BroadcastChannel;
    delete (navigator as unknown as Record<string, unknown>).locks;
  });

  it('follows the leader, then takes over from its position', () => {
    open();
    const onMessage = listen('message');
    expect(FakeEventSource.all).toHaveLength(0); // no lock, no connection

    const leader = new FakeChannel(`scoutoff:user:${W}`);
    leader.postMessage({
      kind: 'state',
      state: { status: 'live', topics: ['message'] },
      cursor: ID(1),
    });
    expect(getUserStreamState(W).status).toBe('live');
    const event = { type: 'message', data: { id: 'm' } };
    leader.postMessage({ kind: 'event', id: ID(2), event });
    leader.postMessage({ kind: 'event', id: ID(2), event });
    expect(onMessage).toHaveBeenCalledTimes(1);

    void grant?.();
    expect(FakeEventSource.last.url).toContain(ID(2));
  });
});
