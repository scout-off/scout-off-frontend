# CSP: Per-request nonces for scripts and styles

## Problem

Current CSP configuration (see `next.config.js` / `middleware.ts`) allows `'unsafe-inline'` for scripts, which weakens XSS protection.

## Implemented fix

1. `middleware.ts` generates a per-request nonce (`crypto.randomUUID()` base64-encoded) and builds the CSP via `buildCsp({ nonce })` in `lib/csp.ts`.
2. The nonce is forwarded to the app as `x-nonce` **and** the full `Content-Security-Policy` header is set on the forwarded request headers. Next.js only stamps its own framework/RSC inline scripts (`self.__next_f.push(...)`) with a nonce when it can read the CSP header from the request, so setting it on the request is required for a production build to work.
3. The same CSP (same nonce) is set on the response so the browser enforces it.
4. `app/layout.tsx` reads `x-nonce` and applies it to the no-flash theme bootstrap script. Sentry and Vercel Analytics inline scripts inherit the nonce from the request CSP header.
5. `script-src` uses `'self' 'nonce-<value>' 'strict-dynamic'` in production. `'unsafe-inline'` is **not** used in production; it is only present in development where Next.js requires it for HMR.

## Inline styles (`style-src`)

Production sends `style-src 'self' 'nonce-<value>'` with no `'unsafe-inline'` (issue #1817). Development stays permissive for the Next.js overlay.

### What is and isn't blocked

| How the style is set                                    | Allowed?                           |
| ------------------------------------------------------- | ---------------------------------- |
| Tailwind classes, `globals.css`                         | Yes (`'self'`)                     |
| `el.style.x = …`, `el.style.cssText = …`, `setProperty` | Yes. CSP does not cover the CSSOM  |
| React `style={{…}}` first rendered in the browser       | Yes. React uses the CSSOM          |
| React `style={{…}}` in **server-rendered** HTML         | **No.** It arrives as an attribute |
| `<style>` without the nonce, `setAttribute('style', …)` | **No**                             |

A blocked server style does not come back after hydration, because React does not re-apply attributes it thinks are already there. So anything in the first HTML response must use classes. `components/ProgressBar.tsx` and `components/ui/PullToRefresh.tsx` show how.

`next/image` also adds a `style` attribute. No page server-renders an image today; they all load after a client fetch. If you add one that does, use a plain `<img>` with classes.

### Inline styles that remain

All of these are set in the browser, so they are allowed: `Tooltip`, `OnboardingTour`, `VideoUpload`, `VirtualizedPlayerGrid`, `PullToRefresh` (only while pulling) and the `recharts` charts in `components/admin/`. The `opengraph-image.tsx` files use `style` to draw an image and never reach the browser as HTML.

### Third-party code

| Library                              | Inline styles                                                                   | Mitigation                                               |
| ------------------------------------ | ------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Turnstile                            | Inside its own iframe                                                           | None needed. The iframe has its own policy (`frame-src`) |
| WalletConnect (`universal-provider`) | Has no UI. Our QR overlay in `lib/walletConnectStellar.ts` sets `style.cssText` | None needed (CSSOM)                                      |
| Ledger (`hw-transport-webhid`)       | Has no UI                                                                       | None needed                                              |
| hls.js                               | None. It creates no `<style>` element                                           | None needed                                              |
| recharts                             | React `style` props, rendered in the browser only                               | None needed (CSSOM). Load charts with `ssr: false`       |
| `next/font`                          | Not used. If added, it ships a CSS file                                         | None needed (`'self'`)                                   |
| axe-core (`A11yDevAudit`)            | Injects `<style>`                                                               | Development only, where the policy is permissive         |
| Sentry Replay                        | Not enabled                                                                     | Test in report-only mode before enabling it              |

### Rolling it out

1. Deploy with `CSP_STYLE_SRC_REPORT_ONLY=true`. The enforced policy keeps `'unsafe-inline'`, and the strict `style-src` goes out in `Content-Security-Policy-Report-Only`.
2. For one release cycle, watch the logs for `CSP violation report received` with a `style-src` directive. Reports go to `/api/csp-report`. Browser extensions also cause reports, so check the source.
3. Unset the variable to enforce. Setting it again rolls back without a code change.

## Dynamic rendering and nonces

A per-request nonce cannot be baked into cached HTML, so any route that renders inline scripts must be rendered dynamically (or use a documented hash-based policy). The following routes are forced dynamic for this reason:

- `/` and locale-prefixed pages (`/[locale]`) — render the theme bootstrap and framework scripts.
- `/player/[id]` — previously ISR (`revalidate = 60`); now dynamic so the nonce is fresh per request.
- `/scout`, `/sponsorship` — dynamic for the same reason.

If a route must remain statically optimized/ISR, it needs a hash-based `script-src` policy instead of a nonce; that is not currently used.

## Verification

- `__tests__/lib/csp*.test.ts` cover the dev vs prod `script-src` and `style-src`, the report-only switch, and the Sentry origin resolution (`NEXT_PUBLIC_SENTRY_DSN`).
- `e2e/csp.spec.ts` runs against the production build in the existing `e2e` CI job, listens for `securitypolicyviolation` and console CSP errors on `/en`, `/en/player/<fixture>`, `/en/scout`, and `/en/sponsorship`, a populated player grid and profile, and the signed-in admin charts. It asserts that no reports were posted to `/api/csp-report` during the run and that the server HTML has no inline styles.
