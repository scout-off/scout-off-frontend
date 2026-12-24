import * as Sentry from '@sentry/nextjs';
import { createRequestLogger } from '@/lib/logger';
import { getRequestContext, runWithRequestContext } from '@/lib/requestContext';
import { parseTraceparent, TRACEPARENT_HEADER } from '@/lib/traceContext';

export type TelemetryValue = string | number | boolean;

const STELLAR_ADDRESS_RE = /\bG[A-Z2-7]{55}\b/g;
const SENSITIVE_KEY_RE =
  /wallet|address|contact|email|phone|token|secret|cookie|authorization/i;

/** Redacts identifiers before they can become Sentry span attributes. */
export function redactTelemetryValue(
  key: string,
  value: TelemetryValue,
): TelemetryValue {
  if (SENSITIVE_KEY_RE.test(key)) return '[REDACTED]';
  if (typeof value === 'string') {
    return value.replace(
      STELLAR_ADDRESS_RE,
      (address) => `${address.slice(0, 4)}...${address.slice(-4)}`,
    );
  }
  return value;
}

function statusClass(status: number): string {
  return `${Math.floor(status / 100)}xx`;
}

function safeAttributes(
  attributes: Record<string, TelemetryValue>,
): Record<string, TelemetryValue> {
  return Object.fromEntries(
    Object.entries(attributes).map(([key, value]) => [
      key,
      redactTelemetryValue(key, value),
    ]),
  );
}

/**
 * Continues the caller's W3C trace in Sentry. A `sentry-trace` header is
 * already handled by the SDK, so it takes precedence. The sampling decision is
 * left out: `tracesSampleRate` must keep deciding that here.
 */
function continueIncomingTrace<T>(request: Request, fn: () => T): T {
  const incoming = parseTraceparent(request.headers.get(TRACEPARENT_HEADER));
  if (!incoming || request.headers.get('sentry-trace')) return fn();
  return Sentry.continueTrace(
    {
      sentryTrace: `${incoming.traceId}-${incoming.parentSpanId}`,
      baggage: undefined,
    },
    fn,
  );
}

/**
 * Wraps a Next route while preserving its response and error behavior. Calls
 * the handler makes to our own services carry this request's ids (see
 * lib/requestContext.ts), so wrap every route that calls the backend or the
 * indexer.
 */
export function withRouteTelemetry<
  T extends (...args: never[]) => Response | Promise<Response>,
>(handler: T, name: string): T {
  const wrapped = ((request: Parameters<T>[0], context?: Parameters<T>[1]) => {
    const handle = () => {
      const { requestId } = getRequestContext(request);
      const log = createRequestLogger(request);
      const startedAt = performance.now();

      return Sentry.startSpan(
        {
          op: 'http.server',
          name,
          attributes: safeAttributes({
            'http.request_id': requestId,
            'http.route': name,
          }),
        },
        async (span) => {
          try {
            const response = await (
              handler as unknown as (
                ...args: unknown[]
              ) => Response | Promise<Response>
            )(request, context);
            const durationMs = Math.round(performance.now() - startedAt);
            span.setAttribute(
              'http.status_class',
              statusClass(response.status),
            );
            span.setAttribute('http.duration_ms', durationMs);
            log.info('API route completed', {
              durationMs,
              status: response.status,
              statusClass: statusClass(response.status),
            });
            return response;
          } catch (error) {
            const durationMs = Math.round(performance.now() - startedAt);
            span.setAttribute('http.status_class', '5xx');
            span.setAttribute('http.duration_ms', durationMs);
            Sentry.captureException(error, {
              tags: { route: name, request_id: requestId },
            });
            log.error('API route failed', { durationMs });
            throw error;
          }
        },
      );
    };

    return Sentry.withIsolationScope(() =>
      runWithRequestContext(request, () =>
        continueIncomingTrace(request, handle),
      ),
    ) as ReturnType<T>;
  }) as unknown as T;

  return wrapped;
}

/** Creates a child span for pinning, RPC, backend, indexer, or gateway work. */
export function withOutboundSpan<T>(
  name: string,
  attributes: Record<string, TelemetryValue>,
  operation: (span: Sentry.Span) => T | Promise<T>,
): T | Promise<T> {
  return Sentry.startSpan(
    {
      op: 'http.client',
      name,
      attributes: safeAttributes(attributes),
    },
    async (span) => {
      const startedAt = performance.now();
      try {
        const result = await operation(span);
        span.setAttribute(
          'http.duration_ms',
          Math.round(performance.now() - startedAt),
        );
        return result;
      } catch (error) {
        span.setAttribute('error', true);
        span.setAttribute(
          'http.duration_ms',
          Math.round(performance.now() - startedAt),
        );
        throw error;
      }
    },
  );
}

export function telemetryFetch(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  name: string,
  attributes: Record<string, TelemetryValue> = {},
): Promise<Response> {
  return withOutboundSpan(
    name,
    { ...attributes, 'http.method': init?.method ?? 'GET' },
    () => fetch(input, init),
  ) as Promise<Response>;
}
