import { fetchWithTimeout } from '@/lib/fetchWithRetry';

export interface ContactAccessLogEvent {
  id: number;
  scoutWallet: string;
  scoutName: string | null;
  organisation: string | null;
  timestamp: number;
  ledger: number;
  explorerUrl: string;
  threadId: string | null;
}

interface ContactAccessLogPage {
  events: ContactAccessLogEvent[];
  nextCursor: number | null;
}

export async function fetchContactAccessLogPage(
  playerId: string,
  before?: number,
): Promise<ContactAccessLogPage> {
  const params = new URLSearchParams({
    playerId,
    limit: '20',
    ...(before === undefined ? {} : { before: String(before) }),
  });
  const response = await fetchWithTimeout(
    `/api/contact/access-log?${params.toString()}`,
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(body?.error ?? 'Unable to load contact access history');
  }
  return response.json();
}

export async function fetchAllContactAccessLog(
  playerId: string,
): Promise<ContactAccessLogEvent[]> {
  const all: ContactAccessLogEvent[] = [];
  const seen = new Set<number>();
  let before: number | undefined;
  for (let page = 0; page < 100; page++) {
    const result = await fetchContactAccessLogPage(playerId, before);
    all.push(...result.events);
    if (result.nextCursor === null) return all;
    if (seen.has(result.nextCursor)) {
      throw new Error('Contact access history returned a repeated cursor');
    }
    seen.add(result.nextCursor);
    before = result.nextCursor;
  }
  throw new Error('Contact access history exceeds the export limit');
}
