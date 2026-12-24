/**
 * lib/csp.ts — per-request nonce-based Content-Security-Policy builder.
 *
 * The policy is generated in middleware.ts (per request, so the nonce is
 * fresh every time) and consumed in app/layout.tsx (to stamp the nonce on
 * the no-flash theme script and the x-nonce request header so Next.js can
 * inject it on its own inline scripts automatically).
 *
 * Origins are sourced from env so they stay correct across staging/prod
 * without code changes.
 *
 * Scaling note: horizontal scaling of the indexer would require Redis
 * pub/sub for SSE fan-out; a single instance is assumed here.
 */

export interface CspOptions {
  nonce: string;
  /** Override env look-ups in unit tests */
  env?: Partial<CspEnv>;
  /**
   * Route pathname the policy is being built for (e.g. `/upload`).
   * Used to scope route-specific relaxations (e.g. wasm-unsafe-eval for the
   * client-side video transcoder) instead of weakening the global policy.
   */
  pathname?: string;
}

interface CspEnv {
  NEXT_PUBLIC_SOROBAN_RPC: string | undefined;
  NEXT_PUBLIC_HORIZON_URL: string | undefined;
  NEXT_PUBLIC_API_URL: string | undefined;
  NEXT_PUBLIC_INDEXER_API_URL: string | undefined;
  NEXT_PUBLIC_IPFS_GATEWAY: string | undefined;
  SENTRY_DSN: string | undefined;
  NEXT_PUBLIC_SENTRY_DSN: string | undefined;
  CSP_STYLE_SRC_REPORT_ONLY: string | undefined;
  NODE_ENV: string | undefined;
}

function readEnv(): CspEnv {
  return {
    NEXT_PUBLIC_SOROBAN_RPC: process.env.NEXT_PUBLIC_SOROBAN_RPC,
    NEXT_PUBLIC_HORIZON_URL: process.env.NEXT_PUBLIC_HORIZON_URL,
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
    NEXT_PUBLIC_INDEXER_API_URL: process.env.NEXT_PUBLIC_INDEXER_API_URL,
    NEXT_PUBLIC_IPFS_GATEWAY: process.env.NEXT_PUBLIC_IPFS_GATEWAY,
    SENTRY_DSN: process.env.SENTRY_DSN,
    NEXT_PUBLIC_SENTRY_DSN: process.env.NEXT_PUBLIC_SENTRY_DSN,
    CSP_STYLE_SRC_REPORT_ONLY: process.env.CSP_STYLE_SRC_REPORT_ONLY,
    NODE_ENV: process.env.NODE_ENV,
  };
}

/** Returns the origin (scheme + host + port) from a URL string, or null on parse failure. */
export function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** Returns the host for a Sentry DSN (`ingest.sentry.io` style). */
function sentryOrigin(dsn: string | undefined): string | null {
  const origin = originOf(dsn);
  if (!origin) return null;
  // Sentry uses https://o<org>.ingest.sentry.io — we want the whole origin.
  return origin;
}

/**
 * Resolves the Sentry origin from either the server-side `SENTRY_DSN` or the
 * client-side `NEXT_PUBLIC_SENTRY_DSN` (used by sentry.client.config.ts).
 * A self-hosted Sentry origin must be present in connect-src, so prefer the
 * public DSN the browser actually talks to and fall back to the server one.
 */
export function resolveSentryOrigin(env: Partial<CspEnv>): string | null {
  return (
    sentryOrigin(env.NEXT_PUBLIC_SENTRY_DSN) ?? sentryOrigin(env.SENTRY_DSN)
  );
}

const REPORTING = ['report-uri /api/csp-report', 'report-to csp-endpoint'];

/**
 * Strict style-src (issue #1817). It blocks `style="…"` attributes in server
 * HTML and `<style>` tags without the nonce. Styles set from JavaScript
 * (`el.style`, which is what React uses in the browser) are not affected. See
 * docs/csp-nonce-plan.md before adding inline styles.
 */
const strictStyleSrc = (nonce: string) => `style-src 'self' 'nonce-${nonce}'`;

const isStyleReportOnly = (env: CspEnv) =>
  env.NODE_ENV !== 'development' && env.CSP_STYLE_SRC_REPORT_ONLY === 'true';

/**
 * Value for the Content-Security-Policy-Report-Only header, or null when there
 * is nothing to trial. Set CSP_STYLE_SRC_REPORT_ONLY=true to have browsers
 * report strict style-src violations without blocking anything.
 */
export function buildReportOnlyCsp(opts: CspOptions): string | null {
  if (!isStyleReportOnly({ ...readEnv(), ...opts.env })) return null;
  return [strictStyleSrc(opts.nonce), ...REPORTING].join('; ');
}

/**
 * Routes that host the client-side highlight video transcoder (issue #1822).
 * Only these routes get the extra worker/wasm allowances; every other route
 * keeps the strict policy.
 */
const TRANSCODER_ROUTE_PREFIXES = ['/upload', '/highlights/new', '/highlights/upload'];

/** True when the given pathname is one of the upload routes that may transcode. */
export function isTranscoderRoute(pathname: string | undefined): boolean {
  if (!pathname) return false;
  const path = pathname.split('?')[0].split('#')[0];
  return TRANSCODER_ROUTE_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

/**
 * Builds the CSP header value for a single request.
 *
 * Production: strict-dynamic + nonce, no unsafe-inline/unsafe-eval in
 * script-src, and no unsafe-inline in style-src (unless it is being trialled,
 * see buildReportOnlyCsp).
 * Development: adds unsafe-inline + unsafe-eval so Next.js dev overlay works.
 *
 * On upload routes only, `'wasm-unsafe-eval'` is added to script-src so the
 * lazy-loaded ffmpeg.wasm fallback can instantiate WebAssembly, and
 * `blob:` is allowed in worker-src for the transcoder worker. Neither
 * relaxation is applied to any other route.
 */
export function buildCsp(opts: CspOptions): string {
  const { nonce } = opts;
  const env: CspEnv = { ...readEnv(), ...opts.env };
  const isDev = env.NODE_ENV === 'development';
  const transcoderRoute = isTranscoderRoute(opts.pathname);

  const soroban =
    originOf(env.NEXT_PUBLIC_SOROBAN_RPC) ??
    'https://soroban-testnet.stellar.org';
  const horizon =
    originOf(env.NEXT_PUBLIC_HORIZON_URL) ??
    'https://horizon-testnet.stellar.org';
  const api = originOf(env.NEXT_PUBLIC_API_URL) ?? '';
  const indexer = originOf(env.NEXT_PUBLIC_INDEXER_API_URL) ?? '';
  const ipfsGateway =
    originOf(env.NEXT_PUBLIC_IPFS_GATEWAY) ?? 'https://gateway.pinata.cloud';
  const sentry = resolveSentryOrigin(env) ?? '';

  // All known IPFS gateways used by lib/ipfs.ts (primary + fallbacks).
  const ipfsSrcs = [
    ipfsGateway,
    'https://gateway.pinata.cloud',
    'https://ipfs.io',
    'https://cloudflare-ipfs.com',
    'https://dweb.link',
  ]
    .filter(Boolean)
    // deduplicate
    .filter((v, i, a) => a.indexOf(v) === i)
    .join(' ');

  // connect-src: self + Stellar RPC + backend + indexer + Sentry + Vercel Analytics.
  // CoinGecko is intentionally omitted: app/api/rates/xlm/route.ts proxies it
  // server-side, so clients never contact api.coingecko.com directly.
  const connectSrcs = [
    "'self'",
    soroban,
    horizon,
    api,
    indexer,
    sentry,
    'https://vitals.vercel-insights.com',
    // Sentry envelope endpoint (used by newer Sentry SDK)
    'https://*.ingest.sentry.io',
  ]
    .filter(Boolean)
    .filter((v, i, a) => a.indexOf(v) === i)
    .join(' ');

  // 'wasm-unsafe-eval' is only needed (and only granted) on upload routes,
  // where the lazy-loaded ffmpeg.wasm fallback may run. It does not enable
  // JS eval and keeps strict-dynamic/nonce intact in production.
  const wasmSrc = transcoderRoute ? " 'wasm-unsafe-eval'" : '';

  const scriptSrc = isDev
    ? `script-src 'self' 'nonce-${nonce}' 'unsafe-inline' 'unsafe-eval' 'strict-dynamic'${wasmSrc}`
    : `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${wasmSrc}`;

  // The transcoder runs in a dedicated Web Worker. On upload routes the worker
  // may be bootstrapped from a blob: URL (bundler worker shim), so allow it
  // there only; all other routes keep worker-src 'self'.
  const workerSrc = transcoderRoute
    ? "worker-src 'self' blob:"
    : "worker-src 'self'";

  // A nonce would make browsers ignore 'unsafe-inline', so never send both.
  const styleSrc =
    isDev || isStyleReportOnly(env)
      ? "style-src 'self' 'unsafe-inline'"
      : strictStyleSrc(nonce);

  const directives: string[] = [
    "default-src 'self'",
    scriptSrc,
    `img-src 'self' data: ${ipfsSrcs} https://scoutoff.app`,
    `connect-src ${connectSrcs}`,
    styleSrc,
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    // Turnstile renders an iframe from challenges.cloudflare.com
    'frame-src https://challenges.cloudflare.com',
    // PWA service worker
    "worker-src 'self'",
    ...REPORTING,
  ];

  return directives.join('; ');
}
