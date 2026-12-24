const crypto = require('crypto');

/**
 * Request-scoped structured logging for the off-chain backend (issue #707).
 * Mirrors the Next.js app's lib/logger.ts JSON line shape
 * (timestamp/level/requestId/route/message/...fields) so log lines from
 * either service read the same way in whatever log aggregator ends up
 * consuming them, without either service depending on the other.
 *
 * Extended by issue #1478 to propagate W3C Trace Context (`traceparent`).
 * Each log line now also carries `traceId` and `spanId` for cross-service
 * correlation. The middleware (requestLogger.js) echoes the traceparent back
 * on the response so an upstream proxy can confirm it was received.
 */

const REQUEST_ID_HEADER = 'x-request-id';
const TRACEPARENT_HEADER = 'traceparent';

// W3C traceparent format: 00-<32hex>-<16hex>-<2hex>
const TRACEPARENT_RE =
  /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i;

// Only UUIDs and ULIDs are accepted from callers (issue #1819): anything else
// could inject text into logs or make them grow without limit. Same rule as
// lib/tracePropagation.ts and packages/indexer/src/logger.ts.
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/i;

const STELLAR_ADDRESS_RE = /\bG[A-Z2-7]{55}\b/g;

const SENSITIVE_KEY_PATTERN =
  /secret|password|token|signed[-_]?xdr|xdr|signature|authorization|cookie|contact|email|phone/i;

const REDACTED = '[REDACTED]';

function redactFields(fields) {
  if (!fields) return undefined;
  const redacted = {};
  for (const [key, value] of Object.entries(fields)) {
    redacted[key] = SENSITIVE_KEY_PATTERN.test(key) ? REDACTED : value;
  }
  return redacted;
}

function generateHex(bytes) {
  return crypto.randomBytes(bytes).toString('hex');
}

/**
 * Parses an incoming `traceparent` header. Returns { traceId, parentSpanId,
 * sampled } on success, or null when the value is absent or malformed.
 */
function parseTraceparent(value) {
  if (!value) return null;
  const m = TRACEPARENT_RE.exec(value.trim());
  if (!m) return null;
  const [, , traceId, parentSpanId, flags] = m;
  // All-zeros values are forbidden by the spec.
  if (/^0+$/.test(traceId) || /^0+$/.test(parentSpanId)) return null;
  return {
    traceId: traceId.toLowerCase(),
    parentSpanId: parentSpanId.toLowerCase(),
    sampled: (parseInt(flags, 16) & 0x01) === 1,
  };
}

/** Builds a child traceparent: same traceId, fresh spanId. */
function makeChildTraceparent(ctx) {
  const childSpanId = generateHex(8);
  const flags = ctx.sampled ? '01' : '00';
  return `00-${ctx.traceId}-${childSpanId}-${flags}`;
}

function isValidRequestId(value) {
  return (
    typeof value === 'string' && (UUID_RE.test(value) || ULID_RE.test(value))
  );
}

/** The caller's request id when it is a UUID or ULID, else a fresh one. */
function getOrCreateRequestId(req) {
  const incoming = req.headers[REQUEST_ID_HEADER];
  return isValidRequestId(incoming) ? incoming : crypto.randomUUID();
}

/**
 * Resolves a W3C trace context from the incoming request headers, or mints a
 * fresh root context when the `traceparent` header is absent/malformed.
 */
function getOrCreateTraceContext(req) {
  const incoming = parseTraceparent(req.headers[TRACEPARENT_HEADER]);
  if (incoming) return incoming;
  return {
    traceId: generateHex(16),
    parentSpanId: generateHex(8),
    sampled: true,
  };
}

function emit(level, requestId, traceId, spanId, route, message, fields) {
  const line = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    requestId,
    traceId,
    spanId,
    route,
    message,
    ...redactFields(fields),
  });

  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

function createRequestLogger(req) {
  const requestId = getOrCreateRequestId(req);
  const traceCtx = getOrCreateTraceContext(req);
  const path = req.originalUrl ? req.originalUrl.split('?')[0] : req.path;
  // Some paths carry a wallet address, which must not be logged.
  const route = path?.replace(STELLAR_ADDRESS_RE, '[wallet]');

  return {
    requestId,
    traceId: traceCtx.traceId,
    spanId: traceCtx.parentSpanId,
    /** Returns a child traceparent for forwarding to downstream services. */
    outboundTraceparent: () => makeChildTraceparent(traceCtx),
    info: (message, fields) =>
      emit(
        'info',
        requestId,
        traceCtx.traceId,
        traceCtx.parentSpanId,
        route,
        message,
        fields,
      ),
    warn: (message, fields) =>
      emit(
        'warn',
        requestId,
        traceCtx.traceId,
        traceCtx.parentSpanId,
        route,
        message,
        fields,
      ),
    error: (message, fields) =>
      emit(
        'error',
        requestId,
        traceCtx.traceId,
        traceCtx.parentSpanId,
        route,
        message,
        fields,
      ),
  };
}

/**
 * Logger for code that runs outside a request (startup, background clients)
 * (#1781). Same JSON shape and redaction as request logs; the request fields
 * are null.
 */
const systemLogger = {
  info: (message, fields) =>
    emit('info', null, null, null, null, message, fields),
  warn: (message, fields) =>
    emit('warn', null, null, null, null, message, fields),
  error: (message, fields) =>
    emit('error', null, null, null, null, message, fields),
};

/** JSON-safe description of a thrown value: its name and message only. */
function errorFields(err) {
  return err instanceof Error
    ? { error: err.message, errorName: err.name }
    : { error: String(err) };
}

module.exports = {
  REQUEST_ID_HEADER,
  systemLogger,
  errorFields,
  TRACEPARENT_HEADER,
  getOrCreateRequestId,
  getOrCreateTraceContext,
  makeChildTraceparent,
  createRequestLogger,
};
