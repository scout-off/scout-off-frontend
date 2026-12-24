'use client';
import { useState, useCallback, useEffect, useMemo } from 'react';
import type React from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useRequireWallet } from '@/hooks/useRequireWallet';
import { usePlayer } from '@/hooks/usePlayer';
import { useMilestoneHistory } from '@/hooks/useMilestoneHistory';
import { useMilestoneDisputes } from '@/hooks/useMilestoneDisputes';
import { useOnboardingTour } from '@/hooks/useOnboardingTour';
import { isFeatureEnabled } from '@/lib/featureFlags';
import { buildExportPayload, downloadExportPayload } from '@/lib/dataExport';
import { useOfflineQueue } from '@/hooks/useOfflineQueue';
import ProgressBar from '@/components/ProgressBar';
import AchievementBadges from '@/components/player/AchievementBadges';
import PlayerProfileForm from '@/components/player/PlayerProfileForm';
import UpdateProfileForm from '@/components/player/UpdateProfileForm';
import MilestoneTimeline from '@/components/player/MilestoneTimeline';
import DisputeMilestoneModal from '@/components/player/DisputeMilestoneModal';
import ArchiveProfileModal from '@/components/player/ArchiveProfileModal';
import BackupWalletModal from '@/components/player/BackupWalletModal';
import OfflineQueueBanner from '@/components/player/OfflineQueueBanner';
import OnboardingTour from '@/components/ui/OnboardingTour';
import ErrorBoundary from '@/components/ui/ErrorBoundary';
import { getTourSteps, PLAYER_TOUR_ID } from '@/lib/tourSteps';
import { useIsMobile } from '@/hooks/useIsMobile';
import { getEarnedBadgeIds, BADGE_DEFINITIONS } from '@/lib/badges';
import type { Milestone, Player, PlayerVitals } from '@/types';
import PullToRefresh from '@/components/ui/PullToRefresh';
import Spinner from '@/components/ui/Spinner';
import { useToast } from '@/components/ui/Toast';
import { ARCHIVED_ENTRY_MESSAGE } from '@/lib/errors';
import ContactAccessLogPanel from '@/components/player/ContactAccessLogPanel';
import { fetchAllContactAccessLog } from '@/lib/contactAccessLog';
import { downloadBlob } from '@/lib/download';
import { fetchWithTimeout } from '@/lib/fetchWithRetry';

const SEEN_BADGES_STORAGE_PREFIX = 'scoutoff_seen_badges_';

type TabId = 'register' | 'profile';

const TABS: { id: TabId; labelKey: 'tab_register' | 'tab_profile' }[] = [
  { id: 'register', labelKey: 'tab_register' },
  { id: 'profile', labelKey: 'tab_profile' },
] as const;

function PlayerDashboardContent() {
  const { walletAddress: publicKey } = useRequireWallet();
  const { player, loading, error, isValidating, refetch, optimisticUpdate } =
    usePlayer(publicKey);
  const { milestones } = useMilestoneHistory(player?.id ?? null);
  const { disputes, file: fileDispute } = useMilestoneDisputes(publicKey);
  const [disputeTarget, setDisputeTarget] = useState<Milestone | null>(null);
  const t = useTranslations('player_dashboard');
  const router = useRouter();
  const { show: showToast } = useToast();

  const offlineQueue = useOfflineQueue();

  const isMobile = useIsMobile();
  const tourSteps = useMemo(
    () => getTourSteps('player', { isMobile }),
    [isMobile],
  );
  const tour = useOnboardingTour(
    PLAYER_TOUR_ID,
    tourSteps,
    publicKey ?? undefined,
  );

  const [successPlayerId, setSuccessPlayerId] = useState<string | null>(null);
  const [redirectCountdown, setRedirectCountdown] = useState(3);
  const [copyFeedback, setCopyFeedback] = useState<string>('');

  /** True while we're waiting for on-chain confirmation of a just-registered profile */
  const [isPendingConfirmation, setIsPendingConfirmation] = useState(false);
  const [showArchiveModal, setShowArchiveModal] = useState(false);
  const [showBackupWalletModal, setShowBackupWalletModal] = useState(false);
  const [showDataExportSuccess, setShowDataExportSuccess] = useState(false);
  const [cvExportStatus, setCvExportStatus] = useState<
    'idle' | 'generating' | 'error'
  >('idle');
  const [vcConsent, setVcConsent] = useState(false);
  const [vcExportStatus, setVcExportStatus] = useState<
    'idle' | 'generating' | 'error'
  >('idle');

  const isRegistered = !!player;
  const dataExportEnabled = isFeatureEnabled('DATA_EXPORT');

  const [activeTab, setActiveTab] = useState<TabId>(
    isRegistered ? 'profile' : 'register',
  );

  const handleDownloadData = useCallback(async () => {
    if (!player) return;

    try {
      const contactAccessHistory = await fetchAllContactAccessLog(player.id);
      const payload = buildExportPayload(
        player,
        milestones,
        contactAccessHistory,
      );
      downloadExportPayload(payload);
      setShowDataExportSuccess(true);
      window.setTimeout(() => setShowDataExportSuccess(false), 3000);
    } catch {
      showToast({
        message: t('download_data_error'),
        variant: 'error',
      });
    }
  }, [player, milestones, showToast, t]);

  const handleExportVerifiableCredentials = useCallback(async () => {
    if (!player || !vcConsent) return;
    setVcExportStatus('generating');
    try {
      const response = await fetchWithTimeout('/api/cv/vc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ playerId: player.id, consent: true }),
      });
      const result = (await response.json()) as {
        credentials?: unknown[];
        error?: string;
      };
      if (!response.ok || !Array.isArray(result.credentials)) {
        throw new Error(result.error ?? 'Credential export failed');
      }
      const blob = new Blob([JSON.stringify(result.credentials, null, 2)], {
        type: 'application/ld+json',
      });
      downloadBlob(blob, `scoutoff-${player.id}-milestone-credentials.json`);
      setVcExportStatus('idle');
    } catch {
      setVcExportStatus('error');
    }
  }, [player, vcConsent]);

  const handleExportCv = useCallback(async () => {
    if (!player) return;

    setCvExportStatus('generating');
    try {
      const {
        generatePlayerCvPdf,
        requestCvVerification,
        downloadPlayerCvPdf,
        CV_EXPORT_LARGE_MILESTONE_WARNING_THRESHOLD,
      } = await import('@/lib/cvExport');
      if (milestones.length > CV_EXPORT_LARGE_MILESTONE_WARNING_THRESHOLD) {
        showToast({
          message: `Your CV includes ${milestones.length} milestones and may take a moment to generate.`,
          variant: 'info',
        });
      }
      const verification = await requestCvVerification(player, milestones);
      const bytes = await generatePlayerCvPdf(player, milestones, verification);
      downloadPlayerCvPdf(bytes, player.vitals.name);
      setCvExportStatus('idle');
    } catch {
      setCvExportStatus('error');
      window.setTimeout(() => setCvExportStatus('idle'), 3000);
    }
  }, [player, milestones, showToast]);

  useEffect(() => {
    if (!loading) {
      setActiveTab(isRegistered ? 'profile' : 'register');
    }
  }, [loading, isRegistered]);

  /**
   * Toasts newly-earned achievement badges on the player's own dashboard.
   * The first time a wallet is seen, its currently-earned badges are
   * recorded silently (no toast) so returning players aren't flooded with
   * toasts for milestones they earned long before this feature shipped —
   * only badges earned after that baseline trigger a toast.
   */
  useEffect(() => {
    if (!player || !publicKey) return;

    const storageKey = `${SEEN_BADGES_STORAGE_PREFIX}${publicKey}`;
    const earnedIds = getEarnedBadgeIds(player);

    let seenIds: string[] = [];
    let hasStoredState = false;
    try {
      const stored = localStorage.getItem(storageKey);
      if (stored) {
        hasStoredState = true;
        seenIds = JSON.parse(stored);
      }
    } catch {
      return; // localStorage unavailable (e.g. private browsing) — skip
    }

    const newlyEarned = hasStoredState
      ? earnedIds.filter((id) => !seenIds.includes(id))
      : [];

    newlyEarned.forEach((id) => {
      showToast({
        message: `New badge earned: ${BADGE_DEFINITIONS[id].label}`,
        variant: 'success',
      });
    });

    if (!hasStoredState || newlyEarned.length > 0) {
      try {
        localStorage.setItem(storageKey, JSON.stringify(earnedIds));
      } catch {
        // ignore write failures
      }
    }
  }, [player, publicKey, showToast]);

  useEffect(() => {
    if (!successPlayerId) return;

    setRedirectCountdown(3);
    const intervalId = window.setInterval(() => {
      setRedirectCountdown((current) => current - 1);
    }, 1000);
    const timerId = window.setTimeout(() => {
      router.push(`/player/${successPlayerId}`);
    }, 3000);

    return () => {
      window.clearInterval(intervalId);
      window.clearTimeout(timerId);
    };
  }, [router, successPlayerId]);

  const handleCopyPlayerId = useCallback(async () => {
    if (!successPlayerId) return;

    try {
      await navigator.clipboard.writeText(successPlayerId);
      setCopyFeedback('Copied');
      window.setTimeout(() => setCopyFeedback(''), 1500);
    } catch {
      setCopyFeedback('Unable to copy');
    }
  }, [successPlayerId]);

  const handleViewProfile = useCallback(() => {
    if (!successPlayerId) return;
    router.push(`/player/${successPlayerId}`);
  }, [router, successPlayerId]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const idx = TABS.findIndex((t) => t.id === activeTab);
      let nextIndex = idx;
      if (e.key === 'ArrowRight') {
        nextIndex = (idx + 1) % TABS.length;
      } else if (e.key === 'ArrowLeft') {
        nextIndex = (idx - 1 + TABS.length) % TABS.length;
      } else if (e.key === 'Home') {
        nextIndex = 0;
      } else if (e.key === 'End') {
        nextIndex = TABS.length - 1;
      } else {
        return;
      }
      e.preventDefault();
      setActiveTab(TABS[nextIndex].id);
    },
    [activeTab],
  );

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <Spinner size="lg" />
          <p className="text-sm text-gray-500">Loading…</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <div className="max-w-md rounded-lg border border-red-200 bg-red-50 p-6 text-center">
          <h2 className="mb-2 text-lg font-semibold text-red-800">
            Unable to load your profile
          </h2>
          <p className="mb-4 text-sm text-red-700">{error}</p>
          <button
            type="button"
            onClick={() => refetch()}
            className="rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (isPendingConfirmation) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <Spinner size="lg" />
          <p className="text-sm text-gray-500">
            Confirming on-chain… This may take a few seconds.
          </p>
        </div>
      </div>
    );
  }

  return (
    <ErrorBoundary>
      <div className="min-h-screen bg-gray-50">
        {offlineQueue.pendingCount > 0 && (
          <OfflineQueueBanner
            pendingCount={offlineQueue.pendingCount}
            onRetry={offlineQueue.flush}
          />
        )}

        <div className="mx-auto max-w-4xl px-4 py-8">
          <div className="mb-6 flex items-center justify-between">
            <h1 className="text-2xl font-bold text-gray-900">
              {isRegistered ? 'Player Dashboard' : 'Player Registration'}
            </h1>
            {isValidating && <Spinner size="sm" />}
          </div>

          {successPlayerId && (
            <div className="mb-6 rounded-lg border border-green-200 bg-green-50 p-4">
              <p className="mb-2 text-sm font-medium text-green-800">
                Registration successful! Redirecting in {redirectCountdown}s…
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleCopyPlayerId}
                  className="rounded-md border border-green-300 bg-white px-3 py-1.5 text-sm font-medium text-green-800 hover:bg-green-100"
                >
                  {copyFeedback || 'Copy Player ID'}
                </button>
                <button
                  type="button"
                  onClick={handleViewProfile}
                  className="rounded-md bg-green-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-green-700"
                >
                  View Profile
                </button>
              </div>
            </div>
          )}

          <div
            role="tablist"
            aria-label="Player sections"
            onKeyDown={handleKeyDown}
            className="mb-6 flex gap-2 border-b border-gray-200"
          >
            {TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                tabIndex={activeTab === tab.id ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
                className={`px-4 py-2 text-sm font-medium ${
                  activeTab === tab.id
                    ? 'border-b-2 border-blue-600 text-blue-600'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                {t(tab.labelKey)}
              </button>
            ))}
          </div>

          {activeTab === 'register' && !isRegistered && (
            <PlayerProfileForm
              onSuccess={(playerId) => setSuccessPlayerId(playerId)}
              onPendingConfirmation={() => setIsPendingConfirmation(true)}
            />
          )}

          {activeTab === 'profile' && player && (
            <div className="space-y-6">
              <UpdateProfileForm
                player={player}
                onUpdated={() => refetch()}
              />

              <AchievementBadges player={player} />

              <MilestoneTimeline
                milestones={milestones}
                onDispute={(milestone) => setDisputeTarget(milestone)}
              />

              <ContactAccessLogPanel playerId={player.id} />

              <div className="flex flex-wrap gap-2">
                {dataExportEnabled && (
                  <button
                    type="button"
                    onClick={handleDownloadData}
                    className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
                  >
                    Download my data
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleExportCv}
                  disabled={cvExportStatus === 'generating'}
                  className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                >
                  {cvExportStatus === 'generating'
                    ? 'Generating CV…'
                    : cvExportStatus === 'error'
                      ? 'CV export failed — try again'
                      : 'Export CV as PDF'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowBackupWalletModal(true)}
                  className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
                >
                  Backup wallet
                </button>
                <button
                  type="button"
                  onClick={() => setShowArchiveModal(true)}
                  className="rounded-md border border-red-300 bg-white px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50"
                >
                  Archive profile
                </button>
              </div>
              <section className="max-w-2xl rounded-lg border border-gray-200 bg-white p-4">
                <h2 className="font-semibold text-gray-900">
                  {t('verified_credentials.title')}
                </h2>
                <label className="mt-3 flex items-start gap-2 text-sm text-gray-700">
                  <input
                    type="checkbox"
                    checked={vcConsent}
                    onChange={(event) => setVcConsent(event.target.checked)}
                    className="mt-1"
                  />
                  <span>{t('verified_credentials.consent')}</span>
                </label>
                <button
                  type="button"
                  onClick={() => void handleExportVerifiableCredentials()}
                  disabled={
                    !vcConsent ||
                    vcExportStatus === 'generating' ||
                    milestones.length === 0
                  }
                  className="mt-3 rounded-md bg-blue-700 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
                >
                  {vcExportStatus === 'generating'
                    ? t('verified_credentials.exporting')
                    : t('verified_credentials.export')}
                </button>
                {vcExportStatus === 'error' && (
                  <p role="alert" className="mt-2 text-sm text-red-700">
                    {t('verified_credentials.error')}
                  </p>
                )}
              </section>

              {showDataExportSuccess && (
                <p className="text-sm text-green-700">
                  Your data export has been downloaded.
                </p>
              )}
            </div>
          )}
        </div>

        {disputeTarget && (
          <DisputeMilestoneModal
            milestone={disputeTarget}
            onClose={() => setDisputeTarget(null)}
            onSubmit={async (reason) => {
              await fileDispute(disputeTarget.id, reason);
              setDisputeTarget(null);
            }}
          />
        )}

        {showArchiveModal && player && (
          <ArchiveProfileModal
            player={player}
            onClose={() => setShowArchiveModal(false)}
            onArchived={() => {
              setShowArchiveModal(false);
              showToast({ message: ARCHIVED_ENTRY_MESSAGE, variant: 'info' });
              router.push('/');
            }}
          />
        )}

        {showBackupWalletModal && (
          <BackupWalletModal onClose={() => setShowBackupWalletModal(false)} />
        )}

        <OnboardingTour tour={tour} />
      </div>
    </ErrorBoundary>
  );
}

export default function PlayerPage() {
  return (
    <PullToRefresh>
      <PlayerDashboardContent />
    </PullToRefresh>
  );
}
