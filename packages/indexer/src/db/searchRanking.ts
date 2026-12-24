/**
 * Server-side player name normalisation and ranking (issue #1832).
 *
 * Mirrors `lib/fuzzyMatch.ts`'s NFKD diacritic-stripping rules so every
 * search entry point shares one canonical normalisation and ranking order:
 * exact > prefix > token-exact > token-prefix > substring > fuzzy.
 */

const MAX_CANDIDATE_LENGTH = 100;

export const MIN_SEARCH_SCORE = 0.4;

/**
 * Normalises text for search: NFKD decomposition, strips combining diacritics
 * ("Amára" -> "amara", "Kanté" -> "kante", "Ọlá" -> "ola"), lowercases, drops
 * apostrophes ("N'Golo" -> "ngolo", "O'Connor" -> "oconnor"), turns hyphens
 * and other punctuation into spaces, and collapses whitespace.
 */
export function normalizeForSearch(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['\u2019`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prevRow = Array.from({ length: n + 1 }, (_, j) => j);
  let currRow = new Array<number>(n + 1).fill(0);

  for (let i = 1; i <= m; i++) {
    currRow[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      currRow[j] = Math.min(
        prevRow[j] + 1,
        currRow[j - 1] + 1,
        prevRow[j - 1] + cost,
      );
    }
    [prevRow, currRow] = [currRow, prevRow];
  }

  return prevRow[n];
}

function tokenSimilarity(q: string, c: string): number {
  if (q === c) return 1;
  if (c.startsWith(q)) return 0.95;
  if (c.includes(q)) return 0.9;
  const maxLen = Math.max(q.length, c.length);
  if (Math.abs(q.length - c.length) > maxLen / 2) return 0;
  return 1 - levenshteinDistance(q, c) / maxLen;
}

/**
 * Scores a normalised candidate name against a normalised query in `[0, 1]`:
 *   - 1.00: exact whole-name match
 *   - 0.96: whole-name prefix match (e.g. "amar" -> "amara diallo")
 *   - 0.94: first-token exact match (e.g. "amara" -> "amara diallo")
 *   - 0.92: any-token exact match (e.g. "diallo" -> "amara diallo")
 *   - 0.88: any-token prefix match (e.g. "diall" -> "amara diallo")
 *   - 0.84: whole-name substring match
 *   - 0..0.82: token-level fuzzy Levenshtein match (with in-order bonus)
 */
export function scorePlayerName(
  normalizedQuery: string,
  normalizedCandidate: string,
): number {
  const q = normalizedQuery;
  const c = normalizedCandidate.slice(0, MAX_CANDIDATE_LENGTH);
  if (!q || !c) return 0;
  if (c === q) return 1.0;

  const qTokens = q.split(' ');
  const cTokens = c.split(' ');

  if (qTokens.length === 1) {
    if (cTokens[0] === q) return 0.98;
    if (c.startsWith(q)) return 0.96;
    if (cTokens.some((ct) => ct === q)) return 0.92;
    if (cTokens.some((ct) => ct.startsWith(q))) return 0.88;
    if (c.includes(q)) return 0.84;
  } else {
    if (c.startsWith(q)) return 0.96;
    if (c.includes(q)) return 0.9;
  }

  let total = 0;
  let lastIndex = -1;
  let inOrder = true;
  for (const qt of qTokens) {
    let best = 0;
    let bestIndex = -1;
    cTokens.forEach((ct, i) => {
      const score = tokenSimilarity(qt, ct);
      if (score > best) {
        best = score;
        bestIndex = i;
      }
    });
    total += best;
    if (bestIndex <= lastIndex) inOrder = false;
    lastIndex = bestIndex;
  }

  const average = total / qTokens.length;
  return average * 0.82 + (inOrder && qTokens.length > 1 ? 0.04 : 0);
}
