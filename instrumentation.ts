import * as Sentry from '@sentry/nextjs';
import { isValidRequestId, REQUEST_ID_HEADER } from './lib/tracePropagation';

/**
 * Next.js calls this once per server runtime. The Sentry SDK does not load the
 * server and edge configs by itself.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    await import('./sentry.server.config');
  } else if (process.env.NEXT_RUNTIME === 'edge') {
    await import('./sentry.edge.config');
  }
}

/** Reports errors no route handled, tagged with the request id (#1819). */
export const onRequestError: typeof Sentry.captureRequestError = (
  error,
  request,
  context,
) => {
  const { tags } = Sentry.getIsolationScope().getScopeData();
  const header = request.headers[REQUEST_ID_HEADER];
  const incoming = Array.isArray(header) ? header[0] : header;
  const requestId = isValidRequestId(incoming)
    ? incoming
    : // Without one, use the id already logged for this request (lib/logger.ts).
      (tags.request_id ?? crypto.randomUUID());

  Sentry.withScope((scope) => {
    scope.setTag('request_id', requestId);
    Sentry.captureRequestError(error, request, context);
  });
};
