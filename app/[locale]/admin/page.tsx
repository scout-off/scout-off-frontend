'use client';
import { useState, useEffect, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { useWallet } from '@/hooks/useWallet';
import { useToast } from '@/components/ui/Toast';
import EmptyState from '@/components/ui/EmptyState';
import { recordAuditEntry } from '@/lib/adminAuditClient';
import { buildPauseContract, buildUnpauseContract } from '@/lib/contract';
import {
  fetchActivityEvents,
  type ActivityEvent,
  type ActivityEventType,
} from '@/lib/api';
import TruncatedAddress from '@/components/ui/TruncatedAddress';
import ConfigStatus from '@/components/admin/ConfigStatus';
import FraudFlagsStalenessBadge from '@/components/admin/FraudFlagsStalenessBadge';
import AdminLoadError from '@/components/admin/AdminLoadError';
import { useAdminConfirm } from '@/components/admin/useAdminConfirm';
import { useAdminContractState } from '@/hooks/useAdminContractState';
import { useLocale, useTranslations } from 'next-intl';
import { formatDateTime } from '@/lib/localeFormat';
import type { Locale } from '@/lib/locales';
import TransactionPreview from '@/components/admin/TransactionPreview';
import type { TransactionPreviewDetails } from '@/lib/transactionSimulation';

// Admin-only components lazy-loaded to avoid bundling into shared chunks
// for the much larger player/scout user base (issue #967).
const AdminDashboardSkeleton = dynamic(
  () => import('@/components/admin/AdminDashboardSkeleton'),
  {
    ssr: false,
    loading: () => (
      <div className="bg-brand-card border border-gray-800 rounded-xl p-6 h-64 motion-safe:animate-pulse" />
    ),
  },
);
const PlatformAnalyticsCharts = dynamic(
  () => import('@/components/admin/PlatformAnalyticsCharts'),
  {
    ssr: false,
    loading: () => (
      <div className="bg-brand-card border border-gray-800 rounded-xl p-6 animate-pulse h-64" />
    ),
  },
);

const CONTRACT_ID = process.env.NEXT_PUBLIC_CONTRACT_ID ?? '';
const ACTIVITY_PAGE_SIZE = 20;
const COPIED_RESET_MS = 2000;

function copyToClipboard(text: string) {
  if (navigator.clipboard) {
    navigator.clipboard.writeText(text);
  }
}

/**
 * /admin — overview: contract info, circuit breaker, runtime config,
 * activity and platform analytics. Each other admin area has its own route
 * (see components/admin/AdminNav.tsx); the admin guard lives in the layout.
 */
export default function AdminOverviewPage() {
  const locale = useLocale() as Locale;
  const t = useTranslations('admin');
  const eventLabel = (type: ActivityEventType) => t(`overview.events.${type}`);
  const { publicKey, signAndSubmit } = useWallet();
  const { show } = useToast();
  const { paused, setPaused, loading, fetchError, reload } =
    useAdminContractState();
  const { confirm, dialog } = useAdminConfirm();

  const [activity, setActivity] = useState<ActivityEvent[]>([]);
  const [activityTotal, setActivityTotal] = useState(0);
  const [activityPage, setActivityPage] = useState(1);
  const [activityLoading, setActivityLoading] = useState(false);
  const [pendingContractAction, setPendingContractAction] = useState<{
    xdr: string;
    action: 'pause' | 'unpause';
  } | null>(null);

  const [contractIdCopied, setContractIdCopied] = useState(false);
  const copyResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copyResetTimer.current !== null) clearTimeout(copyResetTimer.current);
    },
    [],
  );

  const handleCopyContractId = useCallback(() => {
    copyToClipboard(CONTRACT_ID);
    setContractIdCopied(true);
    if (copyResetTimer.current !== null) clearTimeout(copyResetTimer.current);
    copyResetTimer.current = setTimeout(
      () => setContractIdCopied(false),
      COPIED_RESET_MS,
    );
  }, []);

  useEffect(() => {
    setActivityLoading(true);
    fetchActivityEvents(activityPage, ACTIVITY_PAGE_SIZE)
      .then(({ events, total }) => {
        setActivity(events);
        setActivityTotal(total);
      })
      .catch(() =>
        show({ message: t('overview.load_activity_failed'), variant: 'error' }),
      )
      .finally(() => setActivityLoading(false));
  }, [activityPage, show, t]);

  function togglePause() {
    if (!publicKey) return;
    if (paused) {
      confirm({
        label: t('unpause_contract'),
        message: t('unpause_confirm'),
        run: async () => {
          setPendingContractAction({
            xdr: await buildUnpauseContract(publicKey),
            action: 'unpause',
          });
        },
      });
    } else {
      confirm({
        label: t('pause_contract'),
        message: t('pause_confirm'),
        run: async () => {
          setPendingContractAction({
            xdr: await buildPauseContract(publicKey),
            action: 'pause',
          });
        },
      });
    }
  }

  async function submitContractAction(preview: TransactionPreviewDetails) {
    if (!pendingContractAction) return;
    const { xdr, action } = pendingContractAction;
    const txHash = await signAndSubmit(xdr);
    recordAuditEntry({
      actionType: action,
      txHash,
      status: 'submitted',
      data: { preview },
    }).catch(() => {});
    setPaused(action === 'pause');
    show({
      message:
        action === 'pause'
          ? t('overview.contract_paused')
          : t('overview.contract_unpaused'),
      variant: action === 'pause' ? 'warning' : 'success',
    });
    setPendingContractAction(null);
  }

  if (loading) return <AdminDashboardSkeleton />;
  if (fetchError) return <AdminLoadError onRetry={reload} />;

  const activityTotalPages = Math.ceil(activityTotal / ACTIVITY_PAGE_SIZE);

  return (
    <div className="max-w-3xl flex flex-col gap-8">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h1 className="text-3xl font-bold text-white">{t('title')}</h1>
        <FraudFlagsStalenessBadge />
      </div>

      {/* Contract Info */}
      <section className="bg-brand-card border border-gray-800 rounded-xl p-6 flex flex-col gap-4">
        <h2 className="text-lg font-semibold text-white">{t('contract')}</h2>
        <div className="flex items-center gap-2">
          <code className="flex-1 text-sm text-gray-300 truncate">
            {CONTRACT_ID}
          </code>
          <button
            type="button"
            onClick={handleCopyContractId}
            aria-label={t('copy_contract_id')}
            className="shrink-0 rounded px-2 py-1 text-xs font-medium transition bg-gray-700 text-gray-300 hover:bg-gray-600"
          >
            {contractIdCopied ? t('copied') : t('copy')}
          </button>
        </div>
      </section>

      {/* Circuit Breaker */}
      <section className="bg-brand-card border border-gray-800 rounded-xl p-6 flex flex-col gap-4">
        <h2 className="text-lg font-semibold text-white">
          {t('circuit_breaker')}
        </h2>
        <p className="text-sm text-gray-400">
          {t('overview.status')}{' '}
          <span
            className={
              paused
                ? 'text-red-400 font-medium'
                : 'text-brand-green font-medium'
            }
          >
            {paused ? t('paused') : t('active')}
          </span>
        </p>
        <button
          type="button"
          onClick={togglePause}
          className={`w-fit px-5 py-2 rounded-lg font-semibold transition ${paused ? 'bg-brand-green text-black hover:opacity-90' : 'bg-red-600 text-white hover:bg-red-700'}`}
        >
          {paused ? t('unpause_contract') : t('pause_contract')}
        </button>
      </section>

      {/* Runtime Configuration Status */}
      <ConfigStatus />

      {/* Activity Feed */}
      <section className="bg-brand-card border border-gray-800 rounded-xl p-6 flex flex-col gap-4">
        <h2 className="text-lg font-semibold text-white">{t('activity')}</h2>
        {activityLoading ? (
          <p className="text-sm text-gray-400">{t('loading')}</p>
        ) : activity.length === 0 ? (
          <EmptyState
            title={t('no_activity_title')}
            description={t('no_activity_description')}
          />
        ) : (
          <>
            <ul className="flex flex-col divide-y divide-gray-800">
              {activity.map((event) => (
                <li
                  key={event.id}
                  className="flex items-center gap-4 py-3 text-sm first:pt-0 last:pb-0"
                >
                  <span className="text-gray-200 shrink-0">
                    {eventLabel(event.type)}
                  </span>
                  <span className="font-mono text-gray-400 truncate">
                    <TruncatedAddress
                      address={event.actor}
                      className="text-gray-400"
                    />
                  </span>
                  {event.subjectId && (
                    <span className="font-mono text-gray-400 truncate">
                      <TruncatedAddress
                        address={event.subjectId}
                        className="text-gray-400"
                      />
                    </span>
                  )}
                  <span className="text-gray-400 shrink-0 ml-auto">
                    {formatDateTime(event.timestamp * 1000, locale)}
                  </span>
                </li>
              ))}
            </ul>
            {activityTotal > ACTIVITY_PAGE_SIZE && (
              <div className="flex items-center gap-4">
                <button
                  onClick={() => setActivityPage((p) => Math.max(1, p - 1))}
                  disabled={activityPage <= 1}
                  className="px-4 py-2 rounded-lg border border-gray-700 text-gray-300 disabled:opacity-40 hover:border-brand-green transition"
                >
                  {t('previous')}
                </button>
                <span className="text-sm text-gray-400">
                  {t('page_of', {
                    page: activityPage,
                    total: activityTotalPages,
                  })}
                </span>
                <button
                  onClick={() =>
                    setActivityPage((p) => Math.min(activityTotalPages, p + 1))
                  }
                  disabled={activityPage >= activityTotalPages}
                  className="px-4 py-2 rounded-lg border border-gray-700 text-gray-300 disabled:opacity-40 hover:border-brand-green transition"
                >
                  {t('next')}
                </button>
              </div>
            )}
          </>
        )}
      </section>

      <PlatformAnalyticsCharts />

      {pendingContractAction && (
        <TransactionPreview
          transactionXdr={pendingContractAction.xdr}
          description={t(
            pendingContractAction.action === 'pause'
              ? 'transaction_preview.pause_description'
              : 'transaction_preview.unpause_description',
          )}
          affectedState={[
            t(
              pendingContractAction.action === 'pause'
                ? 'transaction_preview.pause_state'
                : 'transaction_preview.unpause_state',
            ),
          ]}
          warnings={
            pendingContractAction.action === 'pause'
              ? [t('transaction_preview.pause_warning')]
              : []
          }
          highRisk={pendingContractAction.action === 'pause'}
          onApprove={submitContractAction}
          onCancel={() => setPendingContractAction(null)}
        />
      )}
      {dialog}
    </div>
  );
}
