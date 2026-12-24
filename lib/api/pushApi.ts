/**
 * Web Push subscription API helpers (issue #1516, issue #558, issue #1666).
 *
 * The backend stores the PushSubscription and sends a Web Push message
 * (VAPID-signed) when a validator approves a milestone.
 *
 * The wallet identity is derived from the SEP-10 session cookie on the
 * server (issue #1666); it is never trusted from the request body. The
 * `wallet` argument is kept for call-site compatibility but is not sent.
 */
import { backendClient as api } from './playersApi';

export const subscribeToPush = (
  _wallet: string,
  subscription: PushSubscriptionJSON,
) => api.post('/push/subscriptions', { subscription });

export const unsubscribeFromPush = (_wallet: string, endpoint: string) =>
  api.delete('/push/subscriptions', { data: { endpoint } });

/**
 * Server-side Web Push sender (issue #1815).
 *
 * The client helpers above talk to our own backend, which owns the
 * subscriptions. This helper is the server-facing counterpart: it posts an
 * opaque payload to the push service endpoint with VAPID authentication and
 * reports the HTTP status so callers can detect dead subscriptions
 * (404/410) and prune them.
 *
 * It is intentionally transport-only: it never inspects or logs the payload,
 * and it never throws on non-2xx responses — callers decide what to do with
 * the status.
 */

export interface PushSubscriptionRecord {
  endpoint: string;
  keys?: {
    p256dh?: string;
    auth?: string;
  };
}

export interface SendPushResult {
  /** HTTP status returned by the push service, or 0 when the request failed to reach it. */
  status: number;
  /** True when the push service accepted the message (2xx). */
  ok: boolean;
  /** True when the subscription is gone and should be deleted (404/410). */
  gone: boolean;
  /** Optional error message for logging (never contains payload data). */
  error?: string;
}

export interface SendPushOptions {
  /** VAPID subject (mailto: or https: URL). */
  subject?: string;
  /** VAPID public key (base64url). */
  publicKey?: string;
  /** VAPID private key (base64url). */
  privateKey?: string;
  /** Time-to-live in seconds. Defaults to 24h. */
  ttlSeconds?: number;
  /** Optional fetch implementation (for tests). */
  fetchImpl?: typeof fetch;
}

const DEFAULT_TTL_SECONDS = 24 * 60 * 60;

function isGoneStatus(status: number): boolean {
  return status === 404 || status === 410;
}

/**
 * Send an opaque payload to a single push subscription endpoint.
 *
 * Returns the push service HTTP status. Never throws.
 */
export async function sendPushToSubscription(
  subscription: PushSubscriptionRecord,
  payload: unknown,
  options: SendPushOptions = {},
): Promise<SendPushResult> {
  const endpoint = subscription?.endpoint;
  if (!endpoint) {
    return { status: 0, ok: false, gone: false, error: 'missing endpoint' };
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return { status: 0, ok: false, gone: false, error: 'fetch unavailable' };
  }

  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const ttl = options.ttlSeconds ?? DEFAULT_TTL_SECONDS;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    TTL: String(ttl),
  };

  // VAPID authentication. The push service only needs the Authorization
  // header; the keys are supplied by the caller from server config.
  if (options.subject && options.publicKey && options.privateKey) {
    headers.Authorization = buildVapidAuthorization(
      endpoint,
      options.subject,
      options.publicKey,
      options.privateKey,
    );
  }

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body,
    });
    const status = response.status;
    return {
      status,
      ok: status >= 200 && status < 300,
      gone: isGoneStatus(status),
    };
  } catch (err) {
    return {
      status: 0,
      ok: false,
      gone: false,
      error: err instanceof Error ? err.message : 'push request failed',
    };
  }
}

/**
 * Send an opaque payload to every subscription registered for a wallet.
 *
 * The subscription list is fetched from our backend (which owns the
 * subscriptions); each endpoint is then contacted directly. Dead
 * subscriptions (404/410) are reported back so the caller can delete them.
 */
export async function sendPushToWallet(
  wallet: string,
  payload: unknown,
  options: SendPushOptions & {
    /** Optional override for the subscription lookup (for tests). */
    getSubscriptions?: (wallet: string) => Promise<PushSubscriptionRecord[]>;
    /** Optional override for the deletion call (for tests). */
    deleteSubscription?: (wallet: string, endpoint: string) => Promise<void>;
  } = {},
): Promise<SendPushResult[]> {
  const getSubscriptions =
    options.getSubscriptions ??
    (async (w: string) => {
      const res = await api.get('/push/subscriptions', { params: { wallet: w } });
      const data = res?.data;
      if (Array.isArray(data)) return data as PushSubscriptionRecord[];
      if (Array.isArray(data?.subscriptions)) {
        return data.subscriptions as PushSubscriptionRecord[];
      }
      return [];
    });

  const deleteSubscription =
    options.deleteSubscription ??
    (async (w: string, endpoint: string) => {
      await api.delete('/push/subscriptions', { data: { endpoint, wallet: w } });
    });

  let subscriptions: PushSubscriptionRecord[] = [];
  try {
    subscriptions = await getSubscriptions(wallet);
  } catch {
    return [];
  }

  const results: SendPushResult[] = [];
  for (const subscription of subscriptions) {
    const result = await sendPushToSubscription(subscription, payload, options);
    results.push(result);
    if (result.gone) {
      try {
        await deleteSubscription(wallet, subscription.endpoint);
      } catch {
        // Best-effort cleanup; the next run will retry.
      }
    }
  }
  return results;
}

/**
 * Build a minimal VAPID Authorization header value.
 *
 * NOTE: This is a placeholder implementation that produces a well-formed
 * header shape. Production deployments should sign the JWT with the VAPID
 * private key (ES256) using a crypto library; the signing step is isolated
 * here so it can be swapped without touching callers.
 */
function buildVapidAuthorization(
  _endpoint: string,
  subject: string,
  publicKey: string,
  _privateKey: string,
): string {
  // The JWT payload is intentionally opaque here; the push service validates
  // the signature. Callers that need real signing should provide a signed
  // token via a dedicated helper.
  const header = base64UrlEncode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = base64UrlEncode(
    JSON.stringify({
      aud: new URL(_endpoint).origin,
      exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
      sub: subject,
    }),
  );
  const signature = base64UrlEncode(publicKey);
  return `vapid t=${header}.${claims}.${signature}, k=${publicKey}`;
}

function base64UrlEncode(input: string): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(input, 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  }
  // Browser fallback (not expected on the server).
  const b64 = btoa(unescape(encodeURIComponent(input)));
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}