/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/me/stream/route';
import { POST as publishPOST } from '@/app/api/internal/user-events/route';
import { POST as markReadPOST } from '@/app/api/notifications/read/route';
import { NotificationReadStore } from '@/lib/notificationReadStore';
import { createSessionToken } from '@/lib/session';
import { SessionStore } from '@/lib/sessionStore';
import {
  InMemoryUserEventBus,
  _setUserEventBusForTests,
} from '@/lib/userEventBus';

const ALICE = `G${'A'.repeat(55)}`;
const BOB = `G${'B'.repeat(55)}`;
const TOKEN = 'service-token';

const env = process.env;
let aborts: AbortController[] = [];
let sidCount = 0;

beforeEach(() => {
  process.env = {
    ...env,
    SESSION_SECRET: 'test-secret',
    SESSIONS_DB_PATH: ':memory:',
    NOTIFICATION_READS_DB_PATH: ':memory:',
    BACKEND_SERVICE_TOKEN: TOKEN,
  };
  SessionStore.resetInstance();
  NotificationReadStore.resetInstance();
  _setUserEventBusForTests(new InMemoryUserEventBus());
  aborts = [];
});

afterEach(() => {
  aborts.forEach((a) => a.abort());
  jest.useRealTimers();
  SessionStore.resetInstance();
  NotificationReadStore.resetInstance();
  _setUserEventBusForTests(null);
  process.env = env;
});

function signIn(wallet: string, ttlSec = 600) {
  const sid = `sid-${sidCount++}`;
  SessionStore.getInstance().create(sid, wallet, Date.now() + 3_600_000);
  return {
    sid,
    cookie: `session=${createSessionToken(wallet, 'access', ttlSec, { sid })}`,
  };
}

interface Frame {
  id?: string;
  event?: string;
  data: Record<string, unknown>;
}

/** Opens a stream and records its frames as they are sent. */
async function open(cookie: string | null, lastEventId?: string, query = '') {
  const abort = new AbortController();
  aborts.push(abort);
  const res = await GET(
    new NextRequest(`http://localhost/api/me/stream${query}`, {
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(lastEventId ? { 'last-event-id': lastEventId } : {}),
      },
      signal: abort.signal,
    }),
  );
  const frames: Frame[] = [];
  const state = { ended: false };
  if (res.ok && res.body) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    void (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const block of decoder.decode(value).split('\n\n')) {
          if (!block) continue;
          const fields = Object.fromEntries(
            block.split('\n').map((l) => {
              const at = l.indexOf(': ');
              return [l.slice(0, at), l.slice(at + 2)];
            }),
          );
          frames.push({ ...fields, data: JSON.parse(fields.data) });
        }
      }
      state.ended = true;
    })();
  }
  return { res, frames, state, abort };
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

function publish(body: unknown, token: string | null = TOKEN) {
  return publishPOST(
    new NextRequest('http://localhost/api/internal/user-events', {
      method: 'POST',
      headers: token ? { authorization: `Bearer ${token}` } : {},
      body: JSON.stringify(body),
    }),
  );
}

const message = (id: string, body = 'hello') => ({
  id,
  threadId: 't1',
  senderId: BOB,
  body,
  createdAt: '2026-08-01T00:00:00.000Z',
  status: 'sent',
});

describe('GET /api/me/stream', () => {
  it('rejects unauthenticated requests', async () => {
    expect((await open(null)).res.status).toBe(401);
  });

  it('returns 503 when no shared bus is available', async () => {
    _setUserEventBusForTests(null);
    process.env = {
      ...process.env,
      NODE_ENV: 'production',
      UPSTASH_REDIS_REST_URL: '',
    };
    expect((await open(signIn(ALICE).cookie)).res.status).toBe(503);
  });

  it('sends uncacheable, unbuffered SSE starting with a ready frame', async () => {
    const { res, frames } = await open(signIn(ALICE).cookie);
    await flush();
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('cache-control')).toContain('no-transform');
    expect(frames[0]).toMatchObject({
      event: 'ready',
      id: expect.stringMatching(/^\d+-\d+$/),
      data: {
        topics: ['message', 'thread_read', 'notification'],
        resumed: false,
      },
    });
  });

  it('does not offer chat topics when nothing can publish them', async () => {
    delete process.env.BACKEND_SERVICE_TOKEN;
    const { frames } = await open(signIn(ALICE).cookie);
    await flush();
    expect(frames[0].data.topics).toEqual(['notification']);
  });

  it('never delivers another wallet’s events', async () => {
    const alice = await open(signIn(ALICE).cookie);
    // Asking for someone else's stream has no effect: only the session counts.
    const bob = await open(signIn(BOB).cookie, undefined, `?wallet=${ALICE}`);

    const res = await publish({
      wallets: [ALICE],
      type: 'message',
      data: message('m1', 'secret'),
    });
    expect(res.status).toBe(202);
    await flush();

    expect(alice.frames.map((f) => f.event)).toEqual(['ready', 'message']);
    expect(alice.frames[1].data).toEqual(message('m1', 'secret'));
    expect(bob.frames.map((f) => f.event)).toEqual(['ready']);

    // Nor by replaying from an id seen on the other wallet's stream.
    const replay = await open(signIn(BOB).cookie, alice.frames[0].id);
    await flush();
    expect(replay.frames.map((f) => f.event)).toEqual(['ready']);
  });

  it.each(['header', 'query'])(
    'replays only missed events when resuming by %s',
    async (via) => {
      const { cookie } = signIn(ALICE);
      const first = await open(cookie);
      await publish({
        wallets: [ALICE],
        type: 'message',
        data: message('m1'),
      });
      await flush();
      const lastId = first.frames[1].id!;
      first.abort.abort();

      for (const id of ['m2', 'm3']) {
        await publish({ wallets: [ALICE], type: 'message', data: message(id) });
      }
      const second =
        via === 'header'
          ? await open(cookie, lastId)
          : await open(cookie, undefined, `?lastEventId=${lastId}`);
      await publish({ wallets: [ALICE], type: 'message', data: message('m4') });
      await flush();

      expect(second.frames[0].data.resumed).toBe(true);
      expect(second.frames.slice(1).map((f) => f.data.id)).toEqual([
        'm2',
        'm3',
        'm4',
      ]);
      expect(first.frames).toHaveLength(2);
    },
  );

  it('ends with reauth, not the event, once the session is revoked', async () => {
    const { sid, cookie } = signIn(ALICE);
    const { frames, state } = await open(cookie);
    SessionStore.getInstance().revoke(sid);
    await publish({ wallets: [ALICE], type: 'message', data: message('m1') });
    await flush();
    expect(frames.map((f) => f.event)).toEqual(['ready', 'reauth']);
    expect(state.ended).toBe(true);
  });

  it('heartbeats under 30 s and asks for reauth when the token expires', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] });
    const { frames, state } = await open(signIn(ALICE, 30).cookie);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(frames.at(-1)?.event).toBe('heartbeat');
    await jest.advanceTimersByTimeAsync(20_000);
    expect(frames.at(-1)?.event).toBe('reauth');
    expect(state.ended).toBe(true);
  });

  it('closes before the platform time limit', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] });
    const { state } = await open(signIn(ALICE).cookie);
    await jest.advanceTimersByTimeAsync(290_000);
    expect(state.ended).toBe(true);
  });

  it('caps connections per wallet and frees slots on disconnect', async () => {
    const wallet = `G${'C'.repeat(55)}`;
    const { cookie } = signIn(wallet);
    const streams = [];
    for (let i = 0; i < 5; i++) streams.push(await open(cookie));
    expect((await open(cookie)).res.status).toBe(429);
    streams[0].abort.abort();
    expect((await open(cookie)).res.status).toBe(200);
  });

  it('pushes read state to the wallet’s other connections', async () => {
    const { cookie } = signIn(ALICE);
    const { frames } = await open(cookie);
    await markReadPOST(
      new NextRequest('http://localhost/api/notifications/read', {
        method: 'POST',
        headers: { cookie },
        body: JSON.stringify({ ids: [4, 5] }),
      }),
    );
    await flush();
    expect(frames[1]).toMatchObject({
      event: 'notification',
      data: { kind: 'read', ids: [4, 5] },
    });
  });
});

describe('POST /api/internal/user-events', () => {
  const valid = { wallets: [ALICE], type: 'message', data: message('m1') };

  it('requires the service token', async () => {
    expect((await publish(valid, null)).status).toBe(401);
    expect((await publish(valid, 'wrong')).status).toBe(401);
    delete process.env.BACKEND_SERVICE_TOKEN;
    expect((await publish(valid, 'undefined')).status).toBe(503);
  });

  it.each([
    ['no wallets', { ...valid, wallets: [] }],
    ['a malformed wallet', { ...valid, wallets: ['nope'] }],
    ['too many wallets', { ...valid, wallets: Array(21).fill(ALICE) }],
    ['an unknown type', { ...valid, type: 'ready' }],
    ['a message without a body', { ...valid, data: { id: 'm1' } }],
    ['a thread_read without a reader', { ...valid, type: 'thread_read' }],
    ['a non-object', null],
  ])('rejects %s', async (_name, body) => {
    expect((await publish(body)).status).toBe(400);
  });

  it('rejects oversized bodies and drops undocumented fields', async () => {
    const huge = message('m1', 'x'.repeat(70_000));
    expect((await publish({ ...valid, data: huge })).status).toBe(413);

    const { frames } = await open(signIn(ALICE).cookie);
    await publish({ ...valid, data: { ...message('m1'), secret: 1 } });
    await flush();
    expect(frames[1].data).toEqual(message('m1'));
  });
});
