# Adding a locale

This checklist comes from adding Hausa (`ha`) in issue #1812. Work through every item, because a locale that is half wired in crashes routes or quietly falls back to English.

## 1. Config (single source of truth)

- [ ] `lib/locales.ts`: add the code to `SUPPORTED_LOCALES`.
- [ ] `i18n/routing.ts` and `i18n.ts`: add the code to the `locales` arrays.
- [ ] `global.d.ts`: add it to the next-intl `Locale` union.
- [ ] `lib/playerSitemapPaths.js`: add it to `LOCALES` (used by `next-sitemap.config.js`).
- [ ] `lib/localeFormat.ts`: map it to an Intl region tag, for example `ha` → `ha-NG`.
- [ ] `lib/negotiateLocale.ts`: no change needed. Region tags such as `ha-NG;q=0.9` resolve to the base language through `resolveSupportedLocale`.

## 2. Content

- [ ] `messages/<code>.json`: it must contain every key in `messages/en.json`. `node scripts/check-locale-keys.js` enforces key and ICU-placeholder parity.
- [ ] Any value still in English must be listed as `placeholder_en` under the locale in `i18n/review-status.json`. Mark translated values `machine` until a native speaker reviews them, then mark them `reviewed`.
- [ ] Add a `language.<name>` label to every messages file, and add the option to the Navbar switcher (`components/Navbar.tsx`).
- [ ] `lib/rootErrorCopy.ts`: add root error and not-found copy. It renders outside the next-intl provider.
- [ ] `worker/sw.ts`: add push copy to `LOCALIZED_PUSH_MESSAGES`. The push payload's `locale` field selects it, and English is the fallback.
- [ ] `content/` legal and changelog pages, plus `app/[locale]/privacy` and `terms`: until they are professionally translated, show the English text with a disclaimer.

## 3. Glyph coverage

- [ ] OG images (`app/[locale]/opengraph-image.tsx`, `player/[id]/opengraph-image.tsx`) and the PDF CV (`lib/cvExport.ts`) must embed a font that covers the script.
  - Hausa needs ɓ, ɗ, ƙ and ƴ (U+0253, U+0257, U+0199 and U+01B4).
  - Check with a snapshot that renders those characters.

## 4. Tests and CI

- [ ] Tests must derive locale expectations from `lib/locales.ts`. Never hard-code a count (see `__tests__/middleware.test.ts`).
- [ ] Add the code to the Playwright locale loops in `e2e/`.

## Hausa status

- Done:
  - config, routing, sitemap, Intl tag and negotiation;
  - Navbar option;
  - root error copy;
  - push copy;
  - core `common`, `nav`, `language`, `not_found` and `captions` strings.
- The remaining keys are English placeholders, tracked as `placeholder_en` in `i18n/review-status.json`. They need native-speaker review, not machine translation alone.
- Follow-ups:
  - OG and PDF font coverage for the hooked letters;
  - a disclaimer on the legal pages.
