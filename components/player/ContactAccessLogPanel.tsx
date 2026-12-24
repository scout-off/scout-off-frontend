'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useContactAccessLog } from '@/hooks/useContactAccessLog';
import { useBlockedUsers } from '@/hooks/useBlockedUsers';
import { blockUser, reportUser, unblockUser } from '@/lib/messaging/moderation';
import { formatDate } from '@/lib/localeFormat';
import type { Locale } from '@/lib/locales';
import type { ContactAccessLogEntry } from '@/lib/contactAccessLog';
import EmptyState from '@/components/ui/EmptyState';

function truncateWallet(wallet: string): string {
  if (wallet.length <= 12) return wallet;
  return `${wallet.slice(0, 6)}…${wallet.slice(-4)}`;
}

interface ScoutAccessRowProps {
  entry: ContactAccessLogEntry;
  playerId: string;
  locale: Locale;
  isBlocked: boolean;
  onBlockedChange: () => void;
}

function ScoutAccessRow({
  entry,
  playerId,
  locale,
  isBlocked,
  onBlockedChange,
}: ScoutAccessRowProps) {
  const t = useTranslations('player_dashboard.contact_access');
  const [optimisticBlocked, setOptimisticBlocked] = useState<boolean | null>(
    null,
  );
  const blocked = optimisticBlocked ?? isBlocked;

  const [reporting, setReporting] = useState(false);
  const [reason, setReason] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const primaryLabel = entry.scoutName ?? truncateWallet(entry.scoutWallet);
  const formattedDate = formatDate(new Date(entry.unlockedAt * 1000), locale);

  const handleToggleBlock = async () => {
    const next = !blocked;
    setOptimisticBlocked(next);
    setActionError(null);
    setStatusMessage(null);
    setBusy(true);
    try {
      if (next) {
        await blockUser(entry.scoutWallet);
        setStatusMessage(t('blocked_success'));
      } else {
        await unblockUser(entry.scoutWallet);
        setStatusMessage(t('unblocked_success'));
      }
      onBlockedChange();
    } catch {
      setOptimisticBlocked(!next);
      setActionError(next ? t('block_error') : t('unblock_error'));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitReport = async () => {
    const trimmed = reason.trim();
    if (!trimmed) return;
    setActionError(null);
    setStatusMessage(null);
    setBusy(true);
    try {
      const threadId = `contact-access:${playerId}:${entry.scoutWallet}`;
      await reportUser(threadId, entry.scoutWallet, trimmed);
      setReporting(false);
      setReason('');
      setStatusMessage(t('report_success'));
    } catch {
      setActionError(t('report_error'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="border border-gray-800 rounded-lg p-4 flex flex-col gap-2 bg-gray-900/40">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-white">{primaryLabel}</span>
            {entry.scoutOrganisation && (
              <span className="text-xs text-gray-400">
                {entry.scoutOrganisation}
              </span>
            )}
            {blocked && (
              <span className="rounded-full border border-red-700/60 bg-red-950/40 px-2 py-0.5 text-xs text-red-300">
                {t('blocked_badge')}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 mt-1 text-xs text-gray-400">
            <span
              className="font-mono"
              title={entry.scoutWallet}
              aria-label={t('wallet_label', { wallet: entry.scoutWallet })}
            >
              {truncateWallet(entry.scoutWallet)}
            </span>
            <span>{t('unlocked_on', { date: formattedDate })}</span>
            <a
              href={entry.explorerUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-brand-green hover:underline"
            >
              {t('view_tx')}
            </a>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={() => setReporting((v) => !v)}
            className="text-xs px-2.5 py-1.5 rounded border border-gray-700 text-gray-300 hover:border-gray-500 transition disabled:opacity-50"
          >
            {t('report')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleToggleBlock()}
            className="text-xs px-2.5 py-1.5 rounded border border-gray-700 text-gray-300 hover:border-red-500 hover:text-red-300 transition disabled:opacity-50"
          >
            {blocked ? t('unblock') : t('block')}
          </button>
        </div>
      </div>

      {reporting && (
        <div className="flex flex-col gap-2 pt-2 border-t border-gray-800">
          <label className="text-xs text-gray-400 flex flex-col gap-1">
            {t('report_reason_label')}
            <textarea
              className="input text-sm"
              rows={2}
              placeholder={t('report_placeholder')}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy || !reason.trim()}
              onClick={() => void handleSubmitReport()}
              className="text-xs px-3 py-1.5 rounded bg-red-600 text-white hover:bg-red-500 transition disabled:opacity-50"
            >
              {t('submit_report')}
            </button>
            <button
              type="button"
              onClick={() => {
                setReporting(false);
                setReason('');
              }}
              className="text-xs px-3 py-1.5 rounded border border-gray-700 text-gray-300 hover:border-gray-500 transition"
            >
              {t('cancel')}
            </button>
          </div>
        </div>
      )}

      {statusMessage && (
        <p role="status" className="text-xs text-emerald-400">
          {statusMessage}
        </p>
      )}
      {actionError && (
        <p role="alert" className="text-xs text-red-400">
          {actionError}
        </p>
      )}
    </li>
  );
}

/**
 * "Who has my contact details" transparency panel on the player dashboard
 * (issue #1830). Lists scouts who unlocked the player's contact details
 * (newest first, paginated) with Stellar explorer links and Block / Report
 * controls backed by the existing moderation pipeline.
 */
export default function ContactAccessLogPanel({
  playerId,
}: {
  playerId: string;
}) {
  const t = useTranslations('player_dashboard.contact_access');
  const locale = useLocale() as Locale;
  const {
    entries,
    nextCursor,
    loading,
    loadingMore,
    error,
    loadMore,
    refetch,
  } = useContactAccessLog(playerId);
  const { isBlocked, refetch: refetchBlocked } = useBlockedUsers();

  return (
    <section
      aria-labelledby="contact-access-log-heading"
      className="bg-brand-card border border-gray-800 rounded-xl p-6 flex flex-col gap-4"
    >
      <div>
        <h3
          id="contact-access-log-heading"
          className="font-semibold text-white"
        >
          {t('title')}
        </h3>
        <p className="text-sm text-gray-400 mt-1">{t('description')}</p>
      </div>

      {loading ? (
        <p className="text-sm text-gray-400">{t('loading')}</p>
      ) : error && entries.length === 0 ? (
        <div className="flex items-center justify-between gap-3">
          <p role="alert" className="text-sm text-red-400">
            {t('load_failed')}
          </p>
          <button
            type="button"
            onClick={() => void refetch()}
            className="text-xs px-3 py-1.5 rounded border border-gray-700 text-gray-300 hover:border-brand-green transition"
          >
            {t('retry')}
          </button>
        </div>
      ) : entries.length === 0 ? (
        <EmptyState
          title={t('empty_title')}
          description={t('empty_description')}
        />
      ) : (
        <>
          <ul className="flex flex-col gap-3">
            {entries.map((entry) => (
              <ScoutAccessRow
                key={`${entry.id}-${entry.scoutWallet}`}
                entry={entry}
                playerId={playerId}
                locale={locale}
                isBlocked={isBlocked(entry.scoutWallet)}
                onBlockedChange={refetchBlocked}
              />
            ))}
          </ul>

          {error && (
            <p role="alert" className="text-xs text-red-400">
              {t('load_failed')}
            </p>
          )}

          {nextCursor !== null && (
            <button
              type="button"
              disabled={loadingMore}
              onClick={() => void loadMore()}
              className="self-start text-sm px-4 py-2 rounded-lg border border-gray-700 text-gray-200 hover:border-brand-green transition disabled:opacity-50"
            >
              {loadingMore ? t('loading_more') : t('load_more')}
            </button>
          )}
        </>
      )}
    </section>
  );
}
