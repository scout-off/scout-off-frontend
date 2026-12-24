/** @jest-environment node */
import { Redis } from '@upstash/redis';
import {
  InMemoryUserEventBus,
  MAX_EVENTS_PER_WALLET,
  REDIS_MAX_READ_FAILURES,
  REDIS_POLL_MS,
  RETENTION_MS,
  RedisUserEventBus,
  _setUserEventBusForTests,
  compareEventIds,
  getUserEventBus,
  isValidEventId,
  publishUserEvent,
  type UserEvent,
  type UserEventBus,
} from '@/lib/userEventBus';

/** Upstash base64-encodes every string in a reply; the SDK decodes them. */
const encode = (value: unknown): unknown =>
  typeof value === 'string'
    ? Buffer.from(value).toString('base64')
    : Array.isArray(value)
      ? value.map(encode)
      : value;

/**
 * Answers the real SDK's HTTP requests with the reply shapes Redis documents
 * for the few stream commands the bus uses.
 */
class FakeUpstash {
  streams = new Map<string, [string, string[]][]>();
  commands: string[] = [];
  down = false;
  private seq = 0;

  private run(cmd: (string | number)[]): unknown {
    const [name, ...args] = cmd.map(String);
    this.commands.push(name.toUpperCase());
    switch (name.toUpperCase()) {
      case 'XADD': {
        const key = args[0];
        const star = args.indexOf('*');
        const id = `${Date.now()}-${this.seq++}`;
        const log = this.streams.get(key) ?? [];
        log.push([id, args.slice(star + 1)]);
        const maxlen = args.findIndex((a) => a.toUpperCase() === 'MAXLEN');
        if (maxlen >= 0) {
          log.splice(0, Math.max(0, log.length - Number(args[maxlen + 2])));
        }
        this.streams.set(key, log);
        return id;
      }
      case 'PEXPIRE':
        return 1;
      case 'XLEN':
        return this.streams.get(args[0])?.length ?? 0;
      case 'XRANGE':
        return (this.streams.get(args[0]) ?? []).slice(0, 1);
      case 'XREAD': {
        const rest = args.slice(
          args.findIndex((a) => a.toUpperCase() === 'STREAMS') + 1,
        );
        const half = rest.length / 2;
        const reply = rest
          .slice(0, half)
          .map((key, i) => [
            key,
            (this.streams.get(key) ?? []).filter(
              ([id]) => compareEventIds(id, rest[half + i]) > 0,
            ),
          ])
          .filter(([, entries]) => entries.length > 0);
        return reply.length > 0 ? reply : null;
      }
      default:
        throw new Error(`Unexpected command ${name}`);
    }
  }

  fetch = async (url: string | URL | Request, init?: RequestInit) => {
    if (this.down) return new Response('{"error":"down"}', { status: 400 });
    const body = JSON.parse(String(init?.body));
    const isBatch = /\/(pipeline|multi-exec)$/.test(String(url));
    return Response.json(
      isBatch
        ? body.map((cmd: string[]) => ({ result: encode(this.run(cmd)) }))
        : { result: encode(this.run(body)) },
    );
  };
}

const settle = () => new Promise((r) => setTimeout(r, REDIS_POLL_MS + 100));

function collect(bus: UserEventBus, wallet: string, lastId: string | null) {
  const events: UserEvent[] = [];
  const onError = jest.fn();
  return bus
    .subscribe(wallet, lastId, { onEvent: (e) => events.push(e), onError })
    .then((subscription) => ({ events, onError, ...subscription }));
}

let upstash: FakeUpstash;
const realFetch = global.fetch;

beforeEach(() => {
  upstash = new FakeUpstash();
  global.fetch = upstash.fetch as typeof fetch;
});
afterEach(() => {
  global.fetch = realFetch;
  _setUserEventBusForTests(null);
});

describe.each<[string, () => UserEventBus]>([
  ['InMemoryUserEventBus', () => new InMemoryUserEventBus()],
  [
    'RedisUserEventBus',
    () =>
      new RedisUserEventBus(
        new Redis({ url: 'https://redis.test', token: 't', retry: false }),
      ),
  ],
])('%s', (_name, create) => {
  it('delivers events to every subscriber of the wallet and nobody else', async () => {
    const bus = create();
    const phone = await collect(bus, 'ALICE', null);
    const laptop = await collect(bus, 'ALICE', null);
    const bob = await collect(bus, 'BOB', null);

    await bus.publish('ALICE', 'message', { body: 'hi', n: 1 });
    await settle();

    const expected = [
      expect.objectContaining({
        type: 'message',
        data: { body: 'hi', n: 1 },
      }),
    ];
    expect(phone.events).toEqual(expected);
    expect(laptop.events).toEqual(expected);
    expect(bob.events).toEqual([]);
    [phone, laptop, bob].forEach((s) => s.unsubscribe());
  });

  it('resumes after the last seen event, without gaps or duplicates', async () => {
    const bus = create();
    const before = await collect(bus, 'ALICE', null);
    const seen = await bus.publish('ALICE', 'message', { n: 1 });
    await settle();
    before.unsubscribe();

    await bus.publish('ALICE', 'message', { n: 2 });
    await bus.publish('BOB', 'message', { n: 99 });
    await bus.publish('ALICE', 'message', { n: 3 });

    const after = await collect(bus, 'ALICE', seen);
    await bus.publish('ALICE', 'message', { n: 4 });
    await settle();

    expect(after.resumed).toBe(true);
    expect(after.events.map((e) => e.data.n)).toEqual([2, 3, 4]);
    expect(before.events.map((e) => e.data.n)).toEqual([1]);
    after.unsubscribe();
  });

  it('reports a gap when the id is too old or its successors were trimmed', async () => {
    const bus = create();
    const old = `${Date.now() - RETENTION_MS - 1}-0`;
    const expired = await collect(bus, 'ALICE', old);
    expect(expired.resumed).toBe(false);

    const recent = `${Date.now() - 1000}-0`;
    for (let i = 0; i <= MAX_EVENTS_PER_WALLET; i++) {
      await bus.publish('CAROL', 'notification', { i });
    }
    const trimmed = await collect(bus, 'CAROL', recent);
    expect(trimmed.resumed).toBe(false);
    [expired, trimmed].forEach((s) => s.unsubscribe());
  });

  it('stops delivering after unsubscribe', async () => {
    const bus = create();
    const sub = await collect(bus, 'ALICE', null);
    sub.unsubscribe();
    await bus.publish('ALICE', 'notification', {});
    await settle();
    expect(sub.events).toEqual([]);
  });
});

describe('RedisUserEventBus polling', () => {
  const create = () =>
    new RedisUserEventBus(
      new Redis({ url: 'https://redis.test', token: 't', retry: false }),
    );

  it('reads all connected wallets with one command per tick', async () => {
    const bus = create();
    const subs = await Promise.all(
      Array.from({ length: 50 }, (_, i) => collect(bus, `W${i}`, null)),
    );
    await settle();
    const reads = upstash.commands.filter((c) => c === 'XREAD').length;
    expect(reads).toBeGreaterThan(0);
    expect(reads).toBeLessThanOrEqual(3);

    subs.forEach((s) => s.unsubscribe());
    await settle();
    const after = upstash.commands.length;
    await settle();
    expect(upstash.commands).toHaveLength(after); // idle: no reads at all
  });

  it('drops subscribers when Redis keeps failing', async () => {
    const bus = create();
    const sub = await collect(bus, 'ALICE', null);
    upstash.down = true;
    await new Promise((r) =>
      setTimeout(r, REDIS_POLL_MS * (REDIS_MAX_READ_FAILURES + 1)),
    );
    expect(sub.onError).toHaveBeenCalledTimes(1);
  });
});

describe('getUserEventBus', () => {
  const env = process.env;
  afterEach(() => {
    process.env = env;
  });

  it('is unavailable in production without Redis', async () => {
    process.env = {
      ...env,
      NODE_ENV: 'production',
      UPSTASH_REDIS_REST_URL: '',
    };
    expect(getUserEventBus()).toBeNull();
    await expect(publishUserEvent('A', 'message', {})).resolves.toBe(false);
  });

  it('publishUserEvent never throws', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    _setUserEventBusForTests({
      publish: () => Promise.reject(new Error('down')),
      subscribe: jest.fn(),
    });
    await expect(publishUserEvent('A', 'message', {})).resolves.toBe(false);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

it('isValidEventId only accepts Redis stream ids', () => {
  expect(isValidEventId('1700000000000-0')).toBe(true);
  for (const bad of ['', '$', '1', '1-0\r\nx: y', '-', 'a-b', null]) {
    expect(isValidEventId(bad)).toBe(false);
  }
});
