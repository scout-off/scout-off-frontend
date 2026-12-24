import { AsyncLocalStorage } from 'async_hooks';
import { randomUUID } from 'crypto';
import {
  getOrCreateTraceContext,
  outboundTraceparent,
  TRACEPARENT_HEADER,
  type TraceContext,
} from './traceContext';
import {
  isOwnService,
  isValidRequestId,
  REQUEST_CONTEXT_KEY,
  REQUEST_ID_HEADER,
} from './tracePropagation';

/**
 * Server-only: the request id and trace context of the request being handled
 * (issue #1819).
 */
export interface RequestContext {
  requestId: string;
  trace: TraceContext;
}

// One context per request object, so every logger and outbound call made while
// handling it agrees on the ids even when the caller sent none.
const contexts = new WeakMap<Request, RequestContext>();

export function getRequestContext(request: Request): RequestContext {
  let context = contexts.get(request);
  if (!context) {
    const incoming = request.headers.get(REQUEST_ID_HEADER);
    context = {
      requestId: isValidRequestId(incoming) ? incoming : randomUUID(),
      trace: getOrCreateTraceContext(request.headers),
    };
    contexts.set(request, context);
  }
  return context;
}

function headersFor(context: RequestContext): Record<string, string> {
  return {
    [REQUEST_ID_HEADER]: context.requestId,
    [TRACEPARENT_HEADER]: outboundTraceparent(context.trace),
  };
}

/**
 * Headers to add to a call made to `url` while handling `req`: the request id
 * and a child `traceparent`. Empty when `url` is not one of our services, so
 * the ids never reach a third party.
 */
export function outboundHeaders(
  req: Request,
  url: string,
): Record<string, string> {
  return isOwnService(url) ? headersFor(getRequestContext(req)) : {};
}

// Kept on globalThis because Next.js may load this module more than once.
const STORAGE_KEY = Symbol.for('scoutoff.requestContextStorage');
const globals = globalThis as unknown as Record<symbol, unknown>;
const storage = (globals[STORAGE_KEY] ??=
  new AsyncLocalStorage<RequestContext>()) as AsyncLocalStorage<RequestContext>;

globals[REQUEST_CONTEXT_KEY] = (): Record<string, string> => {
  const context = storage.getStore();
  return context ? headersFor(context) : {};
};

/**
 * Runs `fn` with `req` as the current request, so shared clients that never
 * see it (lib/httpClient.ts, lib/stellar.ts) can still add its headers.
 */
export function runWithRequestContext<T>(req: Request, fn: () => T): T {
  return storage.run(getRequestContext(req), fn);
}
