import { defineRouting } from 'next-intl/routing';

export const routing = defineRouting({
  locales: ['en', 'fr', 'sw', 'ha'],
  defaultLocale: 'en',
});
