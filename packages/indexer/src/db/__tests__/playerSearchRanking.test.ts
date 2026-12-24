/** @jest-environment node */
import * as http from 'http';
import { EventStore } from '../eventStore';
import { server } from '../../server';
import type { DecodedEvent } from '../../eventPoller';

let seq = 1;

function makeReg(opts: {
  id: string;
  name: string;
  region: string;
  position: string;
  ledger?: number;
  level?: number;
}): DecodedEvent[] {
  const ledger = opts.ledger ?? 1000 + seq++;
  const events: DecodedEvent[] = [
    {
      type: 'player_registered',
      contractVersion: 1,
      ledger,
      timestamp: 1_700_000_000 + ledger,
      eventId: `reg-${opts.id}-${ledger}`,
      data: {
        player_id: opts.id,
        wallet: 'G' + 'A'.repeat(55),
        ipfs_hash: '',
        vitals: {
          name: opts.name,
          age: 20,
          position: opts.position,
          region: opts.region,
          nationality: 'Senegal',
        },
      },
    },
  ];
  if (opts.level && opts.level > 0) {
    events.push({
      type: 'milestone_approved',
      contractVersion: 1,
      ledger: ledger + 10_000,
      timestamp: 1_700_100_000 + ledger,
      eventId: `ms-${opts.id}-${ledger}`,
      data: {
        player_id: opts.id,
        milestone_id: `m-${opts.id}`,
        new_level: opts.level,
      },
    });
  }
  return events;
}

describe('Server-side player search ranking & diacritics (issue #1832)', () => {
  let store: EventStore;

  beforeAll(() => {
    EventStore.resetInstance();
    store = EventStore.getInstance(':memory:');
    const corpus = [
      {
        id: 'p-kamar',
        name: 'Kamar Diallo',
        region: 'West Africa',
        position: 'ST',
        level: 2,
      },
      {
        id: 'p-samar',
        name: 'Samar Traoré',
        region: 'West Africa',
        position: 'CM',
        level: 1,
      },
      {
        id: 'p-amara',
        name: 'Amara Diallo',
        region: 'West Africa',
        position: 'ST',
        level: 2,
      },
      {
        id: 'p-ngolo',
        name: "N'Golo Kanté",
        region: 'West Africa',
        position: 'CM',
        level: 3,
      },
      {
        id: 'p-jeanluc',
        name: 'Jean-Luc Édouard',
        region: 'Central Africa',
        position: 'CB',
        level: 2,
      },
      {
        id: 'p-olawale',
        name: 'Ọláwálé Adéyẹmí',
        region: 'West Africa',
        position: 'LW',
        level: 1,
      },
      {
        id: 'p-samatta',
        name: 'Mbwana Samatta',
        region: 'East Africa',
        position: 'ST',
        level: 3,
      },
      {
        id: 'p-oconnor',
        name: "Félicien O'Connor",
        region: 'East Africa',
        position: 'GK',
        level: 1,
      },
    ];

    store.transaction(() => {
      for (const entry of corpus) {
        for (const ev of makeReg(entry)) store.insertEvent(ev);
      }
    });
  });

  afterAll(() => {
    EventStore.resetInstance();
  });

  it.each(['amara', 'Amára', 'AMARA', 'amar'])(
    'returns Amara Diallo ranked first for query %j',
    (q) => {
      const res = store.getPlayers({ q, limit: 10 });
      expect(res.players.length).toBeGreaterThan(0);
      expect(res.players[0].id).toBe('p-amara');
      expect(res.players[0].name).toBe('Amara Diallo');
    },
  );

  it('matches French and Swahili names with accents, apostrophes, hyphens, and typos', () => {
    expect(store.getPlayers({ q: 'kante' }).players[0]?.id).toBe('p-ngolo');
    expect(store.getPlayers({ q: 'ngolo' }).players[0]?.id).toBe('p-ngolo');
    expect(store.getPlayers({ q: 'jean luc' }).players[0]?.id).toBe(
      'p-jeanluc',
    );
    expect(store.getPlayers({ q: 'edouard' }).players[0]?.id).toBe('p-jeanluc');
    expect(store.getPlayers({ q: 'olawale' }).players[0]?.id).toBe('p-olawale');
    expect(store.getPlayers({ q: 'oconnor' }).players[0]?.id).toBe('p-oconnor');
    // Typo-tolerant fallback: single-char deletion "samata" -> "Mbwana Samatta"
    expect(store.getPlayers({ q: 'samata' }).players[0]?.id).toBe('p-samatta');
  });

  it('combines q with region, position, minLevel filters and paginates ranked results', () => {
    const filtered = store.getPlayers({
      q: 'Diallo',
      region: 'West Africa',
      position: 'ST',
      minLevel: 2,
      limit: 1,
    });
    expect(filtered.total).toBe(2);
    expect(filtered.players).toHaveLength(1);
    expect(filtered.nextCursor).not.toBeNull();

    const page2 = store.getPlayers({
      q: 'Diallo',
      region: 'West Africa',
      position: 'ST',
      minLevel: 2,
      limit: 1,
      cursor: filtered.nextCursor!,
    });
    expect(page2.players).toHaveLength(1);
    expect(page2.players[0].id).not.toBe(filtered.players[0].id);
    expect(page2.nextCursor).toBeNull();
  });

  it('serves GET /players?q=... over HTTP and rejects overly long q', async () => {
    const port = await new Promise<number>((resolve) => {
      server.listen(0, () => {
        const addr = server.address();
        resolve(typeof addr === 'object' && addr ? addr.port : 0);
      });
    });

    const get = (path: string) =>
      new Promise<{ status: number; body: any }>((resolve, reject) => {
        http
          .get(`http://127.0.0.1:${port}${path}`, (res) => {
            let raw = '';
            res.on('data', (c) => (raw += c));
            res.on('end', () =>
              resolve({ status: res.statusCode ?? 0, body: JSON.parse(raw) }),
            );
          })
          .on('error', reject);
      });

    try {
      const ok = await get(
        `/players?q=${encodeURIComponent('Amára')}&region=${encodeURIComponent('West Africa')}`,
      );
      expect(ok.status).toBe(200);
      expect(ok.body.players[0].vitals.name).toBe('Amara Diallo');

      const tooLong = await get(`/players?q=${'a'.repeat(101)}`);
      expect(tooLong.status).toBe(400);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('Server-side search latency at 10,000 players (issue #1832)', () => {
  let store: EventStore;

  beforeAll(() => {
    EventStore.resetInstance();
    store = EventStore.getInstance(':memory:');
    store.transaction(() => {
      for (let i = 0; i < 10_000; i++) {
        const name =
          i === 4242
            ? 'Amara Diallo'
            : i % 500 === 0
              ? `N'Golo Kanté ${i}`
              : `Scout Player ${i}`;
        store.insertEvent({
          type: 'player_registered',
          contractVersion: 1,
          ledger: 1_000_000 + i,
          timestamp: 1_700_000_000 + i,
          eventId: `perf-search-${i}`,
          data: {
            player_id: `p-10k-${i}`,
            wallet: 'G' + 'A'.repeat(55),
            ipfs_hash: '',
            vitals: {
              name,
              age: 18 + (i % 10),
              position: i % 2 === 0 ? 'ST' : 'CM',
              region: i % 3 === 0 ? 'West Africa' : 'East Africa',
              nationality: 'Senegal',
            },
          },
        });
      }
    });
  }, 60_000);

  afterAll(() => {
    EventStore.resetInstance();
  });

  it('keeps p95 latency well under 100ms across 10k players', () => {
    const queries = ['amara', 'Amára', 'AMARA', 'amar', 'kante', 'Player 42'];
    const durations: number[] = [];

    for (let i = 0; i < 30; i++) {
      const q = queries[i % queries.length];
      const t0 = performance.now();
      const res = store.getPlayers({ q, limit: 20 });
      durations.push(performance.now() - t0);
      if (q.toLowerCase().startsWith('amar')) {
        expect(res.players[0]?.name).toBe('Amara Diallo');
      }
    }

    durations.sort((a, b) => a - b);
    const p95 = durations[Math.floor(durations.length * 0.95)];
    expect(p95).toBeLessThan(100);
  });
});
