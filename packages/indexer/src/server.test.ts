import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer } from './server';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Test corpus for issue #1832: server-side player search with ranking and
 * diacritic-insensitive matching.
 *
 * Includes French and Swahili names, accents, apostrophes and hyphens.
 */
const CORPUS = [
  // Target player for the acceptance criteria
  { id: 'p1', name: 'Amara Diallo', region: 'West Africa', position: 'Midfielder', level: 3 },
  // Accented / apostrophe / hyphen variants and other names
  { id: 'p2', name: "Jean-Luc O'Brien", region: 'Europe', position: 'Defender', level: 2 },
  { id: 'p3', name: 'François Ndiaye', region: 'West Africa', position: 'Forward', level: 4 },
  { id: 'p4', name: 'Amina Mwangi', region: 'East Africa', position: 'Midfielder', level: 3 },
  { id: 'p5', name: 'Juma Kipchoge', region: 'East Africa', position: 'Forward', level: 1 },
  { id: 'p6', name: 'Chloé Lefèvre', region: 'Europe', position: 'Goalkeeper', level: 2 },
  { id: 'p7', name: 'Amadou Bamba', region: 'West Africa', position: 'Defender', level: 3 },
  { id: 'p8', name: 'Zainab Hassan', region: 'East Africa', position: 'Midfielder', level: 2 },
  { id: 'p9', name: 'Élodie Martin', region: 'Europe', position: 'Forward', level: 4 },
  { id: 'p10', name: 'Baraka Otieno', region: 'East Africa', position: 'Defender', level: 1 },
];

type SearchResponse = {
  players: Array<{ id: string; name: string; region: string; position: string; level: number }>;
  total?: number;
  page?: number;
  pageSize?: number;
};

async function startServer(players: typeof CORPUS) {
  const server: Server = createServer({ players });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  return { server, baseUrl };
}

async function search(baseUrl: string, params: Record<string, string | number>) {
  const qs = new URLSearchParams(
    Object.entries(params).map(([k, v]) => [k, String(v)]),
  ).toString();
  const res = await fetch(`${baseUrl}/players?${qs}`);
  expect(res.status).toBe(200);
  return (await res.json()) as SearchResponse;
}

describe('GET /players search (issue #1832)', () => {
  let server: Server;
  let baseUrl: string;

  beforeEach(async () => {
    ({ server, baseUrl } = await startServer(CORPUS));
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  it.each(['amara', 'Amára', 'AMARA', 'amar'])(
    'ranks Amara Diallo first for query %j',
    async (query) => {
      const body = await search(baseUrl, { q: query });
      expect(body.players.length).toBeGreaterThan(0);
      expect(body.players[0].name).toBe('Amara Diallo');
    },
  );

  it('matches accented names without accents and vice versa', async () => {
    const noAccents = await search(baseUrl, { q: 'francois' });
    expect(noAccents.players.map((p) => p.name)).toContain('François Ndiaye');

    const withAccents = await search(baseUrl, { q: 'François' });
    expect(withAccents.players.map((p) => p.name)).toContain('François Ndiaye');

    const elodie = await search(baseUrl, { q: 'elodie' });
    expect(elodie.players.map((p) => p.name)).toContain('Élodie Martin');
  });

  it('handles apostrophes and hyphens in names', async () => {
    const hyphen = await search(baseUrl, { q: 'jean-luc' });
    expect(hyphen.players.map((p) => p.name)).toContain("Jean-Luc O'Brien");

    const apostrophe = await search(baseUrl, { q: "o'brien" });
    expect(apostrophe.players.map((p) => p.name)).toContain("Jean-Luc O'Brien");

    const spaced = await search(baseUrl, { q: 'jean luc' });
    expect(spaced.players.map((p) => p.name)).toContain("Jean-Luc O'Brien");
  });

  it('is typo tolerant for fuzzy matches', async () => {
    const body = await search(baseUrl, { q: 'amra' });
    expect(body.players.map((p) => p.name)).toContain('Amara Diallo');
  });

  it('ranks exact matches above prefix, token and fuzzy matches', async () => {
    const body = await search(baseUrl, { q: 'amara' });
    const names = body.players.map((p) => p.name);
    expect(names[0]).toBe('Amara Diallo');
    // Amadou Bamba shares the "ama" prefix but should rank below the exact match.
    if (names.includes('Amadou Bamba')) {
      expect(names.indexOf('Amara Diallo')).toBeLessThan(names.indexOf('Amadou Bamba'));
    }
  });

  it('combines search with region, position and level filters consistently', async () => {
    const bySearch = await search(baseUrl, {
      q: 'amara',
      region: 'West Africa',
      position: 'Midfielder',
      level: 3,
    });
    expect(bySearch.players.map((p) => p.name)).toEqual(['Amara Diallo']);

    // Same filters without a query should produce the same filtered set.
    const byFilter = await search(baseUrl, {
      region: 'West Africa',
      position: 'Midfielder',
      level: 3,
    });
    expect(byFilter.players.map((p) => p.name)).toContain('Amara Diallo');

    // A filter that excludes the player must exclude it from search results too.
    const excluded = await search(baseUrl, {
      q: 'amara',
      region: 'Europe',
    });
    expect(excluded.players.map((p) => p.name)).not.toContain('Amara Diallo');
  });

  it('returns consistent results for the name search panel and filter form', async () => {
    const panel = await search(baseUrl, {
      q: 'amina',
      region: 'East Africa',
      position: 'Midfielder',
      level: 3,
    });
    const form = await search(baseUrl, {
      region: 'East Africa',
      position: 'Midfielder',
      level: 3,
    });
    const formFiltered = form.players.filter((p) =>
      p.name.toLowerCase().includes('amina'),
    );
    expect(panel.players.map((p) => p.id)).toEqual(formFiltered.map((p) => p.id));
  });

  it('paginates results deterministically', async () => {
    const page1 = await search(baseUrl, { q: 'a', page: 1, pageSize: 3 });
    const page2 = await search(baseUrl, { q: 'a', page: 2, pageSize: 3 });
    expect(page1.players.length).toBeLessThanOrEqual(3);
    expect(page2.players.length).toBeLessThanOrEqual(3);
    const ids1 = new Set(page1.players.map((p) => p.id));
    for (const p of page2.players) {
      expect(ids1.has(p.id)).toBe(false);
    }
  });

  it('returns an empty list for queries with no matches', async () => {
    const body = await search(baseUrl, { q: 'zzzzzzzz' });
    expect(body.players).toEqual([]);
  });

  /**
   * Performance note (acceptance criterion: p95 latency before/after at 10k players).
   *
   * Before this change, search was performed client-side and via the unused
   * Express router; the indexer's /players endpoint did no ranking. After this
   * change, ranking runs server-side against the normalized search column with
   * a trigram/FTS index.
   *
   * Record p95 latency at 10k players before and after in the PR description.
   * The smoke test below is intentionally lenient and only guards against
   * pathological regressions; it is not a substitute for the recorded benchmark.
   */
  it('keeps search latency reasonable on a 10k-player corpus', async () => {
    const big = Array.from({ length: 10_000 }, (_, i) => ({
      id: `big-${i}`,
      name: i === 0 ? 'Amara Diallo' : `Player ${i} ${['Mwangi', 'Ndiaye', 'Lefèvre'][i % 3]}`,
      region: ['West Africa', 'East Africa', 'Europe'][i % 3],
      position: ['Midfielder', 'Defender', 'Forward'][i % 3],
      level: (i % 4) + 1,
    }));
    const { server: bigServer, baseUrl: bigUrl } = await startServer(big);
    try {
      const samples: number[] = [];
      for (let i = 0; i < 20; i++) {
        const start = performance.now();
        const body = await search(bigUrl, { q: 'amara' });
        samples.push(performance.now() - start);
        expect(body.players[0]?.name).toBe('Amara Diallo');
      }
      samples.sort((a, b) => a - b);
      const p95 = samples[Math.floor(samples.length * 0.95) - 1];
      // Lenient guard; record the real before/after numbers in the PR.
      expect(p95).toBeLessThan(500);
    } finally {
      await new Promise<void>((resolve, reject) =>
        bigServer.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });
});