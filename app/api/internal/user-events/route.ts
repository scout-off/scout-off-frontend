/**
 * POST /api/internal/user-events — lets the chat backend push an event to
 * wallets connected to GET /api/me/stream (issue #1816).
 *
 * Service-to-service only: `Authorization: Bearer $BACKEND_SERVICE_TOKEN`, the
 * same credential the Next server presents to the backend. The body names the
 * recipients, so the caller is responsible for listing only the thread's
 * participants. See server/README.md for the contract.
 */
import { NextRequest } from 'next/server';
import { safeEqual } from '@/lib/cronAuth';
import { createRequestLogger } from '@/lib/logger';
import { privateJson } from '@/lib/httpResponses';
import { getUserEventBus } from '@/lib/userEventBus';

export const runtime = 'nodejs';

const STELLAR_ADDRESS_RE = /^G[A-Z2-7]{55}$/;
/** A thread has two participants; leave room for academy co-signers. */
const MAX_RECIPIENTS = 20;
const MAX_BODY_BYTES = 64 * 1024;
const MESSAGE_STATUSES = ['sent', 'delivered', 'read'];

const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

/** Returns only the documented fields, or null when any is missing or invalid. */
function parseData(
  type: unknown,
  raw: unknown,
): { type: 'message' | 'thread_read'; data: Record<string, unknown> } | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Record<string, unknown>;
  if (type === 'message') {
    const { id, threadId, senderId, body, createdAt, status } = d;
    if (![id, threadId, senderId, body, createdAt].every(isText)) return null;
    if (!MESSAGE_STATUSES.includes(status as string)) return null;
    return {
      type,
      data: { id, threadId, senderId, body, createdAt, status },
    };
  }
  if (type === 'thread_read') {
    const { threadId, readerId } = d;
    if (!isText(threadId) || !isText(readerId)) return null;
    return { type, data: { threadId, readerId } };
  }
  return null;
}

export async function POST(req: NextRequest) {
  const token = process.env.BACKEND_SERVICE_TOKEN;
  if (!token) {
    return privateJson(
      { error: 'Service auth is not configured' },
      { status: 503 },
    );
  }
  if (!safeEqual(req.headers.get('authorization') ?? '', `Bearer ${token}`)) {
    return privateJson({ error: 'Unauthorized' }, { status: 401 });
  }

  const raw = await req.text();
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES) {
    return privateJson({ error: 'Request body too large' }, { status: 413 });
  }
  let body: Record<string, unknown> | null = null;
  try {
    body = JSON.parse(raw) as Record<string, unknown> | null;
  } catch {
    // Reported below.
  }
  const wallets = body?.wallets;
  if (
    !Array.isArray(wallets) ||
    wallets.length === 0 ||
    wallets.length > MAX_RECIPIENTS ||
    !wallets.every((w) => typeof w === 'string' && STELLAR_ADDRESS_RE.test(w))
  ) {
    return privateJson(
      { error: `wallets must list 1-${MAX_RECIPIENTS} Stellar public keys` },
      { status: 400 },
    );
  }
  const event = parseData(body?.type, body?.data);
  if (!event) {
    return privateJson({ error: 'Invalid type or data' }, { status: 400 });
  }

  const bus = getUserEventBus();
  if (!bus) {
    return privateJson({ error: 'Stream unavailable' }, { status: 503 });
  }
  try {
    await Promise.all(
      [...new Set(wallets as string[])].map((wallet) =>
        bus.publish(wallet, event.type, event.data),
      ),
    );
  } catch (err) {
    createRequestLogger(req).error('Failed to publish user event', {
      reason: err instanceof Error ? err.message : String(err),
    });
    return privateJson({ error: 'Failed to publish event' }, { status: 502 });
  }
  return privateJson({ ok: true }, { status: 202 });
}
