'use client';
import { useState, useCallback, useEffect, useRef } from 'react';
import axios from 'axios';
import { useTranslations } from 'next-intl';
import { REFERRAL_LIMIT_REACHED } from '@/lib/referralCode';
import {
  generateReferralCode,
  getReferralStats,
  listReferralCodes,
} from '@/lib/api';
import { useWallet } from '@/hooks/useWallet';
import type { ReferralCode, ReferralStats } from '@/types';
import { Copy, Check } from 'lucide-react';
import { buildReferralCodesCsv } from '@/lib/referralCsv';
import { useToast } from '@/components/ui/Toast';
import Spinner from '@/components/ui/Spinner';
import Turnstile from '@/components/ui/Turnstile';
import { downloadCsv } from '@/lib/download';
import { clientLogger } from '@/lib/clientLogger';

const COPIED_RESET_MS = 2000;
const PAGE_SIZE = 5;

// Unset in local dev/tests to skip the challenge entirely — mirrors the
// project's "leave blank to disable" convention for optional integrations.
// This is only safe when the server's TURNSTILE_SECRET_KEY is *also* unset;
// if the server has a secret configured but this client key is missing, the
// widget never renders (so no token can ever be produced) and the server
// will reject every submission — surface that misconfiguration loudly in
// non-production instead of leaving the widget silently absent.
const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
const TURNSTILE_MISCONFIGURED = !TURNSTILE_SITE_KEY;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

async function copyToClipboard(text: string): Promise<boolean> {
  if (!navigator.clipboard) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Clipboard API unavailable/denied — silent fail, matches
    // TruncatedAddress's copy-to-clipboard convention.
    return false;
  }
}

export default function ReferralPanel({ scoutId }: { scoutId?: string } = {}) {
  const { publicKey } = useWallet();
  const effectivePublicKey = scoutId ?? publicKey;
  const { show } = useToast();
  const t = useTranslations('scout.referralPanel');
  const [codes, setCodes] = useState<ReferralCode[]>([]);
  const [codesLoading, setCodesLoading] = useState(true);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [stats, setStats] = useState<ReferralStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileKey, setTurnstileKey] = useState(0);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const copyResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const misconfigLogged = useRef(false);

  useEffect(() => {
    if (TURNSTILE_MISCONFIGURED && !misconfigLogged.current) {
      misconfigLogged.current = true;
      clientLogger.warn(
        'NEXT_PUBLIC_TURNSTILE_SITE_KEY is not set, so the bot-protection challenge cannot render. If TURNSTILE_SECRET_KEY is set on the server, every submission will be rejected — set both or neither.',
      );
    }
  }, []);

  useEffect(
    () => () => {
      if (copyResetTimer.current !== null) clearTimeout(copyResetTimer.current);
    },
    [],
  );

  const handleCopy = useCallback(async (index: number, inviteUrl: string) => {
    const copied = await copyToClipboard(inviteUrl);
    if (!copied) return;
    setCopiedIndex(index);
    if (copyResetTimer.current !== null) clearTimeout(copyResetTimer.current);
    copyResetTimer.current = setTimeout(
      () => setCopiedIndex(null),
      COPIED_RESET_MS,
    );
  }, []);

  const loadStats = useCallback(async () => {
    if (!effectivePublicKey) return;
    setLoading(true);
    try {
      const [s] = await Promise.all([getReferralStats(effectivePublicKey)]);
      setStats(s);
    } catch {
      show({ message: t('statsError'), variant: 'error' });
    } finally {
      setLoading(false);
    }
  }, [effectivePublicKey, show, t]);

  const loadCodes = useCallback(async () => {
    if (!effectivePublicKey) return;
    setCodesLoading(true);
    try {
      const list = await listReferralCodes(effectivePublicKey);
      setCodes(list);
    } catch {
      // silently fail — the "generate" flow still works without history
    } finally {
      setCodesLoading(false);
    }
  }, [effectivePublicKey]);

  useEffect(() => {
    loadStats();
    loadCodes();
  }, [loadStats, loadCodes]);

  const handleGenerate = useCallback(async () => {
    if (!publicKey) return;
    if (TURNSTILE_SITE_KEY && !turnstileToken) return;

    setGenerating(true);
    setGenerateError(null);
    try {
      const referral = await generateReferralCode(
        publicKey,
        turnstileToken ?? undefined,
      );
      setCodes((prev) => [referral, ...prev]);
      await loadStats();
    } catch (err) {
      const data = axios.isAxiosError(err)
        ? (err.response?.data as
            | { error?: string; code?: string; limit?: number }
            | undefined)
        : undefined;
      // #1774: the wallet already holds the maximum number of unused codes.
      if (data?.code === REFERRAL_LIMIT_REACHED) {
        setGenerateError(t('limitReached', { limit: data.limit ?? 0 }));
      } else {
        setGenerateError(data?.error ?? t('generateError'));
      }
    } finally {
      setGenerating(false);
      // Turnstile tokens are single-use — force a fresh widget/token for
      // the next attempt regardless of outcome.
      setTurnstileToken(null);
      setTurnstileKey((k) => k + 1);
    }
  }, [publicKey, loadStats, show, turnstileToken, t]);

  const handleShowMore = useCallback(() => {
    setVisibleCount((count) => count + PAGE_SIZE);
  }, []);

  const baseUrl =
    typeof window !== 'undefined'
      ? `${window.location.protocol}//${window.location.host}`
      : '';

  const handleExportCsv = useCallback(() => {
    if (codes.length === 0) return;

    const csvContent = buildReferralCodesCsv(codes, baseUrl);
    downloadCsv(csvContent, 'referral-codes.csv');
  }, [baseUrl, codes]);

  return (
    <div className="bg-brand-card border border-gray-800 rounded-xl p-5 flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-white">{t('title')}</h2>
        <span
          className="text-sm text-gray-400"
          {...(loading ? { 'aria-label': t('loadingStats') } : {})}
        >
          {loading
            ? '…'
            : t('referralCount', {
                count: stats?.successfulReferrals ?? 0,
              })}
        </span>
      </div>

      <p className="text-sm text-gray-400">{t('description')}</p>

      {TURNSTILE_SITE_KEY && (
        <Turnstile
          key={turnstileKey}
          siteKey={TURNSTILE_SITE_KEY}
          onVerify={setTurnstileToken}
          onExpire={() => setTurnstileToken(null)}
          onError={() => setTurnstileToken(null)}
        />
      )}

      {TURNSTILE_MISCONFIGURED &&
        (IS_PRODUCTION ? (
          <p role="alert" className="text-sm text-yellow-400">
            {t('unavailable')}
          </p>
        ) : (
          <p role="alert" className="text-sm text-yellow-400">
            NEXT_PUBLIC_TURNSTILE_SITE_KEY is not set, so the bot-protection
            challenge cannot render. If TURNSTILE_SECRET_KEY is set on the
            server, every submission below will be rejected — set both or
            neither.
          </p>
        ))}

      {generateError && (
        <p role="alert" className="text-sm text-red-400">
          {generateError}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={handleGenerate}
          disabled={
            generating ||
            !publicKey ||
            TURNSTILE_MISCONFIGURED ||
            (!!TURNSTILE_SITE_KEY && !turnstileToken)
          }
          className="self-start px-4 py-2 rounded-lg bg-brand-green text-black font-medium transition hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2 text-sm"
        >
          {generating && <Spinner size="sm" />}
          {generating ? t('generating') : t('generate')}
        </button>

        <button
          onClick={handleExportCsv}
          disabled={codesLoading || codes.length === 0 || !effectivePublicKey}
          className="self-start px-4 py-2 rounded-lg border border-gray-700 bg-gray-900 text-sm font-medium text-gray-200 transition hover:bg-gray-800 disabled:opacity-50 disabled:cursor-not-allowed"

/* … truncated 1962 chars — edit only what you need near the top … */
