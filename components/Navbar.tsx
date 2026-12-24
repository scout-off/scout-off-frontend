'use client';
import Link from 'next/link';
import { useRouter, usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import WalletButton from './WalletButton';
import AccountSwitcher from './AccountSwitcher';
import ThemeToggle from './ui/ThemeToggle';
import { useContractStatus } from '@/hooks/useContractStatus';
import { useWallet } from '@/hooks/useWallet';
import { useCurrencyPreference } from '@/hooks/useCurrencyPreference';
import { getCurrencyLabel } from '@/lib/currencies';
import NotificationBell from './NotificationBell';
import { LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE } from '@/lib/locales';
import { isQrScanningSupported } from '@/lib/qrProfileLink';
import SessionMismatchWarning from './SessionMismatchWarning';
import QRScannerModal from './ui/QRScannerModal';

const NAV_LINKS = [
  { href: '/scout', labelKey: 'nav.scout_dashboard' as const },
  { href: '/player', labelKey: 'nav.player_dashboard' as const },
];

const SPONSORSHIP_LINK = {
  href: '/sponsorship',
  labelKey: 'nav.sponsorship' as const,
};

export default function Navbar() {
  const { isPaused } = useContractStatus();
  const { xlmBalance, isLoadingBalance, isAuthenticated, sessionMismatch } =
    useWallet();
  const { currency, setCurrency, supported } = useCurrencyPreference();
  const t = useTranslations();
  const router = useRouter();
  const pathname = usePathname() ?? '/';
  const [localeOpen, setLocaleOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [currencyOpen, setCurrencyOpen] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  // Camera + BarcodeDetector availability is only known in the browser, so
  // resolve it after mount to keep SSR output stable.
  const [canScanQr, setCanScanQr] = useState(false);

  useEffect(() => {
    setCanScanQr(isQrScanningSupported());
  }, []);

  const hamburgerRef = useRef<HTMLButtonElement>(null);
  const mobileMenuRef = useRef<HTMLDivElement>(null);

  const currentLocale = pathname.split('/')[1] || 'en';
  const locales = [
    { code: 'en', label: t('language.english') },
    { code: 'fr', label: t('language.french') },
    { code: 'sw', label: t('language.swahili') },
    { code: 'ha', label: t('language.hausa') },
  ];

  const handleLanguageChange = (locale: string) => {
    const newPathname = pathname.replace(/^\/[a-z]{2}/, `/${locale}`);
    const target = pathname.startsWith(`/${currentLocale}`)
      ? newPathname
      : `/${locale}${pathname}`;
    router.push(target);
    document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=${LOCALE_COOKIE_MAX_AGE}; samesite=lax`;
    setLocaleOpen(false);
    setMenuOpen(false);
  };

  const closeMenu = () => setMenuOpen(false);

  // Return focus to hamburger button when menu closes (not on initial mount)
  const wasMenuOpen = useRef(false);
  useEffect(() => {
    if (wasMenuOpen.current && !menuOpen) {
      hamburgerRef.current?.focus();
    }
    wasMenuOpen.current = menuOpen;
  }, [menuOpen]);

  // Trap focus inside mobile menu and close on Escape
  useEffect(() => {
    if (!menuOpen) return;

    const menu = mobileMenuRef.current;
    if (!menu) return;

    // Move focus to first focusable element
    const focusable = menu.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    focusable[0]?.focus();

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        closeMenu();
        return;
      }
      if (e.key !== 'Tab') return;
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (e.shiftKey) {
        if (document.activeElement === first) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [menuOpen]);

  return (
    <>
      {sessionMismatch && <SessionMismatchWarning />}
      {isPaused && (
        <div className="bg-yellow-500 text-black text-center text-sm font-medium py-2 px-4">
          {t('nav.maintenance_warning')}
        </div>
      )}
      <nav
        aria-label={t('nav.main_navigation')}
        className="border-b border-gray-200 dark:border-gray-800 bg-brand-dark"
      >
        <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between gap-2">
          {/* Logo */}
          <Link
            href={`/${currentLocale}`}
            className="text-brand-green font-bold text-xl tracking-tight shrink-0"
          >
            {t('app_title')}
          </Link>

          {/* ── Desktop nav (sm and above) ── */}
          <div className="hidden sm:flex items-center gap-6 text-sm text-gray-700 dark:text-gray-300 min-w-0">
            {NAV_LINKS.map(({ href, labelKey }) => (
              <Link
                key={href}
                href={`/${currentLocale}${href}`}
                className="hover:text-gray-900 dark:hover:text-white transition whitespace-nowrap"
              >
                {t(labelKey)}
              </Link>
            ))}

            <Link
              href={`/${currentLocale}${SPONSORSHIP_LINK.href}`}
              className="flex items-center gap-1.5 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300 transition whitespace-nowrap"
            >
              {t(SPONSORSHIP_LINK.labelKey)}
              <span className="text-[10px] uppercase tracking-wide border border-gray-300 dark:border-gray-700 rounded-full px-1.5 py-0.5">
                {t('nav.soon')}
              </span>
            </Link>

            {/* Locale switcher */}
            <div className="relative">
              <button
                onClick={() => setLocaleOpen(!localeOpen)}
                className="hover:text-gray-900 dark:hover:text-white transition flex items-center gap-1 whitespace-nowrap"
                type="button"
                aria-haspopup="listbox"
                aria-expanded={localeOpen}
                aria-label={t('language.select_language')}
              >
                {locales.find((l) => l.code === currentLocale)?.label ||
                  t('language.select_language')}
                <span className="text-xs" aria-hidden="true">
                  ▼
                </span>
              </button>
              {localeOpen && (
                <div
                  role="listbox"
                  aria-label={t('language.select_language')}
                  className="absolute right-0 mt-2 w-40 bg-brand-dark border border-gray-200 dark:border-gray-800 rounded-lg shadow-lg z-50"
                >
                  {locales.map((locale) => (
                    <button
                      key={locale.code}
                      type="button"
                      role="option"
                      aria-selected={currentLocale === locale.code}
                      onClick={() => handleLanguageChange(locale.code)}
                      className={`w-full text-left px-4 py-2 text-sm hover:bg-brand-green hover:text-black transition ${
                        currentLocale === locale.code
                          ? 'bg-brand-green/20 text-brand-green'
                          : ''
                      }`}
                    >
                      {locale.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Currency selector */}
            <div className="relative">
              <button
                onClick={() => setCurrencyOpen(!currencyOpen)}
                className="hover:text-gray-900 dark:hover:text-white transition flex items-center gap-1 whitespace-nowrap"
                type="button"
                aria-haspopup="listbox"
                aria-expanded={currencyOpen}
                aria-label={t('nav.select_currency')}
                title={t('nav.current_currency', { currency })}
              >
                {currency}
                <span className="text-xs" aria-hidden="true">
                  ▼
                </span>
              </button>
              {currencyOpen && (
                <div
                  role="listbox"
                  aria-label={t('nav.select_currency')}
                  className="absolute right-0 mt-2 w-40 bg-brand-dark border border-gray-200 dark:border-gray-800 rounded-lg shadow-lg z-50"
                >
                  {supported.map((code) => (
                    <button
                      key={code}
                      type="button"
                      role="option"
                      aria-selected={currency === code}
                      onClick={() => {
                        setCurrency(code);
                        setCurrencyOpen(false);
                      }}
                      className={`w-full text-left px-4 py-2 text-sm hover:bg-brand-green hover:text-black transition ${
                        currency === code
                          ? 'bg-brand-green/20 text-brand-green'
                          : ''
                      }`}
                    >
                      {getCurrencyLabel(code)}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <ThemeToggle />

            {isAuthenticated && (
              <div className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400 whitespace-nowrap">
                {isLoadingBalance ? (
                  <span>{t('nav.loading')}</span>
                ) : (
                  <span>
                    {xlmBalance} {t('nav.xlm')}
                  </span>
                )}
              </div>
            )}

            <NotificationBell />

            {canScanQr && (
              <button
                type="button"
                onClick={() => setScanOpen(true)}
                aria-label={t('common.scan_qr')}
                title={t('common.scan_qr')}
                className="inline-flex items-center gap-1 text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-green rounded px-1 whitespace-nowrap"
              >
                <svg
                  aria-hidden="true"
                  focusable="false"
                  className="w-5 h-5"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M4 4h6v6H4V4zm10 0h6v6h-6V4zM4 14h6v6H4v-6zm10 3h3v3h-3v-3zm3-3h3v3h-3v-3z"
                  />
                </svg>
                <span className="hidden lg:inline">{t('common.scan_qr')}</span>
              </button>
            )}

            <AccountSwitcher />
            <WalletButton />
          </div>

          {/* ── Mobile controls (below sm) ── */}
          <div className="flex sm:hidden items-center gap-2">
            <NotificationBell />
            <button
              ref={hamburgerRef}
              type="button"
              onClick={() => setMenuOpen(!menuOpen)}
              aria-label={t('nav.navigation_menu')}
              aria-expanded={menuOpen}
              aria-controls="mobile-menu"
              className="p-2 rounded-md text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 transition"
            >
              <svg
                className="w-6 h-6"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                {menuOpen ? (
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M6 18L18 6M6 6l12 12"
                  />
                ) : (
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M4 6h16M4 12h16M4 18h16"
                  />
                )}
              </svg>
            </button>
          </div>
        </div>

        {/* ── Mobile menu ── */}
        {menuOpen && (
          <div
            id="mobile-menu"
            ref={mobileMenuRef}
            className="sm:hidden border-t border-gray-200 dark:border-gray-800 bg-brand-dark px-4 py-4 space-y-4"
          >
            <div className="flex flex-col gap-3 text-sm text-gray-700 dark:text-gray-300">
              {NAV_LINKS.map(({ href, labelKey }) => (
                <Link
                  key={href}
                  href={`/${currentLocale}${href}`}
                  onClick={closeMenu}
                  className="hover:text-gray-900 dark:hover:text-white transition"
                >
                  {t(labelKey)}
                </Link>
              ))}

              <Link
                href={`/${currentLocale}${SPONSORSHIP_LINK.href}`}
                onClick={closeMenu}
                className="flex items-center gap-1.5 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300 transition"
              >
                {t(SPONSORSHIP_LINK.labelKey)}
                <span className="text-[10px] uppercase tracking-wide border border-gray-300 dark:border-gray-700 rounded-full px-1.5 py-0.5">
                  {t('nav.soon')}
                </span>
              </Link>

              {canScanQr && (
                <button
                  type="button"
                  onClick={() => {
                    closeMenu();
                    setScanOpen(true);
                  }}
                  className="text-left hover:text-gray-900 dark:hover:text-white transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-green rounded"
                >
                  {t('common.scan_qr')}
                </button>
              )}
            </div>

            {/* Mobile locale switcher */}
            <div>
              <p className="text-xs uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-2">
                {t('language.select_language')}
              </p>
              <div className="flex flex-col gap-2">
                {locales.map((locale) => (
                  <button
                    key={locale.code}
                    type="button"
                    onClick={() => handleLanguageChange(locale.code)}
                    className={`text-left px-3 py-2 rounded-md text-sm transition ${
                      currentLocale === locale.code
                        ? 'bg-brand-green/20 text-brand-green'
                        : 'hover:bg-gray-100 dark:hover:bg-gray-800'
                    }`}
                  >
                    {locale.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Mobile currency selector */}
            <div>
              <p className="text-xs uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-2">
                {t('nav.currency')}
              </p>
              <div className="flex flex-col gap-2">
                {supported.map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => {
                      setCurrency(code);
                      closeMenu();
                    }}
                    className={`text-left px-3 py-2 rounded-md text-sm transition ${
                      currency === code
                        ? 'bg-brand-green/20 text-brand-green'
                        : 'hover:bg-gray-100 dark:hover:bg-gray-800'
                    }`}
                  >
                    {getCurrencyLabel(code)}
                  </button>
                ))}
              </div>
            </div>

            {/* Mobile theme toggle */}
            <div>
              <p className="text-xs uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-2">
                {t('nav.theme')}
              </p>
              <ThemeToggle />
            </div>

            {isAuthenticated && (
              <div className="text-xs text-gray-500 dark:text-gray-400">
                {isLoadingBalance ? (
                  <span>{t('nav.loading')}</span>
                ) : (
                  <span>
                    {xlmBalance} {t('nav.xlm')}
                  </span>
                )}
              </div>
            )}

            <div className="flex flex-col gap-2">
              <AccountSwitcher />
              <WalletButton />
            </div>
          </div>
        )}
      </nav>

      {canScanQr && (
        <QRScannerModal isOpen={scanOpen} onClose={() => setScanOpen(false)} />
      )}
    </>
  );
}
