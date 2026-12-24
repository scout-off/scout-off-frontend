/**
 * Request ids and trace headers for outbound calls (issue #1819).
 *
 * No Node imports: clients shared by the browser and the server
 * (lib/httpClient.ts, lib/stellar.ts) use this module. The request context
 * itself lives in lib/requestContext.ts, which is server-only.
 */

export const REQUEST_ID_HEADER = 'x-request-id';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/i;

/**
 * Only UUIDs and ULIDs are accepted from callers. Anything else could be used
 * to inject text into logs or make them grow without limit. The backend
 * (server/src/logger.js) and the indexer (packages/indexer/src/logger.ts)
 * apply the same rule.
 */
export function isValidRequestId(
  value: string | null | undefined,
): value is string {
  return !!value && (UUID_RE.test(value) || ULID_RE.test(value));
}

function originOf(url: string | undefined): string | null {
  try {
    return url ? new URL(url.trim()).origin : null;
  } catch {
    return null;
  }
}

/**
 * Origins that may receive our request id and trace headers: the backend, the
 * indexer, and anything listed in TRACE_PROPAGATION_ORIGINS (for example a
 * self-hosted Soroban RPC node). Third parties are never included by default.
 */
export function ownServiceOrigins(): string[] {
  const urls = [
    process.env.API_URL_INTERNAL,
    process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000',
    process.env.INDEXER_API_URL_INTERNAL,
    process.env.NEXT_PUBLIC_INDEXER_API_URL ?? 'http://localhost:3001',
    ...(process.env.TRACE_PROPAGATION_ORIGINS ?? '').split(','),
  ];
  return [
    ...new Set(urls.map(originOf).filter((o): o is string => o !== null)),
  ];
}

export function isOwnService(url: string): boolean {
  const origin = originOf(url);
  return origin !== null && ownServiceOrigins().includes(origin);
}

/** `tracePropagationTargets` for Sentry: the same origins, matched exactly. */
export function sentryPropagationTargets(): RegExp[] {
  return ownServiceOrigins().map(
    (origin) =>
      new RegExp(
        `^${origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[/?#]|$)`,
      ),
  );
}

/**
 * Where lib/requestContext.ts publishes the active request's headers. It goes
 * through globalThis so this module can stay free of Node imports, and so
 * separately bundled copies of a route's dependencies share one context.
 */
export const REQUEST_CONTEXT_KEY = Symbol.for('scoutoff.requestContext');

type HeaderSource = () => Record<string, string>;

/**
 * Headers linking an outbound call to the request being handled. Empty in the
 * browser, outside a request, and for any host that is not ours.
 */
export function currentTraceHeaders(url: string): Record<string, string> {
  const source = (
    globalThis as unknown as Record<symbol, HeaderSource | undefined>
  )[REQUEST_CONTEXT_KEY];
  return source && isOwnService(url) ? source() : {};
}
