'use client';
import { useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useTranslations, useLocale } from 'next-intl';
import { ShieldCheck, Star } from 'lucide-react';
import { useWallet } from '@/hooks/useWallet';
import { usePlayer } from '@/hooks/usePlayer';
import { usePayToContact } from '@/hooks/usePayToContact';
import { useSubscription } from '@/hooks/useSubscription';
import { useWatchlist } from '@/hooks/useWatchlist';
import { useRecentlyViewed } from '@/hooks/useRecentlyViewed';
import { PLATFORM_CONTACT_FEE_XLM, getContactFee } from '@/lib/contract';
import { formatXlm } from '@/lib/formatXlm';
import XlmFiatDisplay from '@/components/ui/XlmFiatDisplay';
import ProgressBar from '@/components/ProgressBar';
import AchievementBadges from '@/components/player/AchievementBadges';
import PlayerProfileSkeleton from '@/components/PlayerProfileSkeleton';
import PlayerStatsCard from '@/components/player/PlayerStatsCard';
import IPFSMediaGallery from '@/components/player/IPFSMediaGallery';
import TrialOfferForm from '@/components/scout/TrialOfferForm';
import ContactModal from '@/components/scout/ContactModal';
import BlockedStateMessage from '@/components/messaging/BlockedStateMessage';
import Button from '@/components/ui/Button';
import QRModal from '@/components/ui/QRModal';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import TransactionStatus from '@/components/ui/TransactionStatus';
import type { TxStatus } from '@/components/ui/TransactionStatus';
import TruncatedAddress from '@/components/ui/TruncatedAddress';
import { useToast } from '@/components/ui/Toast';
import { ARCHIVED_ENTRY_MESSAGE } from '@/lib/errors';
import type { Player } from '@/types';
import { downloadBlob } from '@/lib/download';

/**
 * Interactive player profile. Rendered by the server component in page.tsx
 * with `initialPlayer` so the first HTML already contains the profile;
 * wallet-dependent UI (contact, watchlist, trial offers) hydrates client-side.
 */
export default function PlayerProfileClient({
  initialPlayer,
}: {
  initialPlayer?: Player | null;
}) {
  const locale = useLocale();
  const { id } = useParams<{ id: string }>();
  const { publicKey } = useWallet();
  const t = useTranslations('player_profile');
  const { show: showToast } = useToast();
  const {
    player,
    loading: playerLoading,
    error: playerError,
    refetch,
  } = usePlayer(id ?? null, initialPlayer ?? undefined);
  const { unlock, loading: contacting } = usePayToContact(id ?? '');
  const watchlist = useWatchlist(publicKey ?? null);
  const { record: recordRecentlyViewed } = useRecentlyViewed();
  const [contactModalOpen, setContactModalOpen] = useState(false);
  const {
    subscription,
    isExpired,
    loading: subscriptionLoading,
  } = useSubscription();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [contactTxStatus, setContactTxStatus] = useState<TxStatus | null>(null);
  const [cvExportStatus, setCvExportStatus] = useState<
    'idle' | 'generating' | 'error'
  >('idle');
  const [liveFee, setLiveFee] = useState<number | null>(null);
  const [feeCheckStatus, setFeeCheckStatus] = useState<
    'idle' | 'checking' | 'ok' | 'error'
  >('idle');
  const shareButtonRef = useRef<HTMLButtonElement>(null);
  const milestones = player?.milestones ?? [];
  const profileUrl = typeof window !== 'undefined' ? window.location.href : '';

  // Re-check the live contact fee every time the confirmation dialog opens,
  // so a scout is never confirming against a stale, build-time constant.
  useEffect(() => {
    if (!confirmOpen) return;
    let cancelled = false;
    setLiveFee(null);
    setFeeCheckStatus('checking');
    getContactFee()
      .then((fee) => {
        if (cancelled) return;
        setLiveFee(fee);
        setFeeCheckStatus('ok');
      })
      .catch(() => {
        if (cancelled) return;
        setFeeCheckStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [confirmOpen]);

  // Record this profile visit for the scout's "recently viewed" dashboard
  // widget. Client-side only (localStorage) — no backend dependency.
  useEffect(() => {
    if (!player) return;
    recordRecentlyViewed({
      playerId: player.id,
      name: player.vitals.name,
      position: player.vitals.position,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player?.id]);

  const feeMismatch =
    feeCheckStatus === 'ok' &&
    liveFee !== null &&
    liveFee !== PLATFORM_CONTACT_FEE_XLM;
  const displayFee =
    feeCheckStatus === 'ok' && liveFee !== null
      ? liveFee
      : PLATFORM_CONTACT_FEE_XLM;

  const confirmMessage = (() => {
    if (!player) return '';
    const name = player.vitals.name;
    if (feeCheckStatus === 'checking') {
      return t('confirm_checking', { name });
    }
    if (feeMismatch) {
      return t('confirm_fee_mismatch', {
        name,
        liveFee: formatXlm(liveFee ?? 0, locale),
        initialFee: formatXlm(PLATFORM_CONTACT_FEE_XLM, locale),
      });
    }
    if (feeCheckStatus === 'error') {
      return t('confirm_fee_error', {
        name,
        fee: formatXlm(PLATFORM_CONTACT_FEE_XLM, locale),
      });
    }
    return t('confirm_fee', {
      name,
      fee: formatXlm(displayFee, locale),
    });
  })();

  async function handleConfirm() {
    setContactTxStatus('pending');
    try {
      await unlock();
      setContactTxStatus('success');
      setContactModalOpen(true);
    } catch {
      setContactTxStatus('error');
    }
    setConfirmOpen(false);
  }

  function handleDownload() {
    const payload = {
      playerId: player!.id,
      wallet: player!.wallet,
      progressLevel: player!.progressLevel,
      milestones: player!.milestones.map((m) => ({
        id: m.id,
        description: m.description,
        validator: m.validator,
        timestamp: m.timestamp,
      })),
      exportedAt: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    downloadBlob(blob, `player-${player!.id}-milestones.json`);
  }

  async function handleExportCv() {
    if (!player) return;
    setCvExportStatus('generating');
    try {
      const {
        generatePlayerCvPdf,
        requestCvVerification,
        downloadPlayerCvPdf,
        CV_EXPORT_LARGE_MILESTONE_WARNING_THRESHOLD,
      } = await import('@/lib/cvExport');
      if (
        player.milestones.length > CV_EXPORT_LARGE_MILESTONE_WARNING_THRESHOLD
      ) {
        showToast({
          message: t('cv_export_large_warning', {
            count: player.milestones.length,
          }),
          variant: 'info',
        });
      }
      const verification = await requestCvVerification(
        player,
        player.milestones,
      );
      const bytes = await generatePlayerCvPdf(
        player,
        player.milestones,
        verification,
      );
      downloadPlayerCvPdf(bytes, player.vitals.name);
      setCvExportStatus('idle');
    } catch {
      setCvExportStatus('error');
    }
  }

  const isScoutWithActiveSubscription = publicKey && subscription && !isExpired;
  const canLogTrialOffer =
    isScoutWithActiveSubscription && player && player.progressLevel < 3;

  if (playerLoading) {
    return <PlayerProfileSkeleton showContactButton={!!publicKey} />;
  }
  if (playerError === ARCHIVED_ENTRY_MESSAGE) {
    return (
      <p className="mx-auto mt-20 max-w-xl px-6 text-center text-yellow-300">
        {ARCHIVED_ENTRY_MESSAGE}
      </p>
    );
  }
  if (!player)
    return (
      <p className="text-center text-gray-400 mt-20">
        {t('not_found')}
      </p>
    );

  const isArchived = player.archived ?? false;

  return (
    <div className="print-area max-w-2xl mx-auto flex flex-col gap-6 px-4 py-8">
      {isArchived && (
        <div
          role="status"
          className="rounded-lg border border-yellow-500/40 bg-yellow-500/10 px-4 py-3 text-sm text-yellow-200"
        >
          {t('archived_notice')}
        </div>
      )}

      {player.isPrivate && (
        <div
          role="status"
          className="rounded-lg border border-gray-600 bg-gray-800/60 px-4 py-3 text-sm text-gray-200"
        >
          <p className="font-semibold">{t('private_title')}</p>
          <p className="mt-1 text-gray-400">{t('private_description')}</p>
        </div>
      )}

      <header className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">
            {player.vitals.name}
          </h1>
          <p className="text-sm text-gray-400">
            {player.vitals.position}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            ref={shareButtonRef}
            variant="secondary"
            aria-label={t('share_aria_label')}
            onClick={() => setQrOpen(true)}
          >
            {t('share')}
          </Button>
        </div>
      </header>

      <PlayerStatsCard player={player} />

      {player.media && player.media.length > 0 && (
        <IPFSMediaGallery media={player.media} />
      )}

      <section aria-label={t('milestones_aria_label')}>
        <h2 className="mb-2 text-lg font-semibold text-white">
          {t('milestones_title')}
        </h2>
        <ProgressBar value={player.progressLevel} max={3} />
        {milestones.length === 0 ? (
          <p className="mt-2 text-sm text-gray-400">
            {t('milestones_empty')}
          </p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2">
            {milestones.map((m) => (
              <li
                key={m.id}
                className="rounded-lg border border-gray-700 bg-gray-900/60 px-3 py-2 text-sm text-gray-200"
              >
                <div className="flex items-center justify-between gap-2">
                  <span>{m.description}</span>
                  <span className="text-xs text-gray-500">
                    {new Date(m.timestamp).toLocaleDateString(locale)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="secondary" onClick={handleDownload}>
            {t('download_milestones')}
          </Button>
          <Button
            variant="secondary"
            onClick={handleExportCv}
            disabled={cvExportStatus === 'generating'}
          >
            {cvExportStatus === 'generating'
              ? t('export_cv_generating')
              : t('export_cv')}
          </Button>
        </div>
        {cvExportStatus === 'error' && (
          <p className="mt-2 text-sm text-red-400">
            {t('export_cv_error')}
          </p>
        )}
      </section>

      <AchievementBadges player={player} />

      <section className="flex flex-col gap-3">
        {player.isPrivate ? (
          <p className="text-sm text-gray-400">{t('private_contact_hint')}</p>
        ) : (
          <Button
            onClick={() => setConfirmOpen(true)}
            disabled={contacting}
            aria-label={t('pay_to_contact_aria_label')}
          >
            {t('pay_to_contact')}
          </Button>
        )}
        <div className="flex items-center gap-2 text-sm text-gray-400">
          <span>{t('contact_fee_label')}</span>
          <XlmFiatDisplay amount={displayFee} />
        </div>
      </section>

      {canLogTrialOffer && (
        <section aria-label={t('trial_offer_aria_label')}>
          <h2 className="mb-2 text-lg font-semibold text-white">
            {t('log_trial_offer')}
          </h2>
          <TrialOfferForm playerId={player.id} />
        </section>
      )}

      {!isScoutWithActiveSubscription && !subscriptionLoading && (
        <p className="text-sm text-gray-400">
          {t('trial_offer_subscription_required')}
        </p>
      )}

      <BlockedStateMessage playerId={player.id} />

      <ConfirmDialog
        open={confirmOpen}
        title={t('confirm_title')}
        message={confirmMessage}
        confirmLabel={t('confirm_action')}
        cancelLabel={t('cancel')}
        onConfirm={handleConfirm}
        onCancel={() => setConfirmOpen(false)}
      />

      <ContactModal
        open={contactModalOpen}
        onClose={() => setContactModalOpen(false)}
        title={t('contact_modal_title')}
        player={player}
      />

      <QRModal
        open={qrOpen}
        onClose={() => setQrOpen(false)}
        url={profileUrl}
        title={t('share_modal_title')}
      />

      {contactTxStatus && (
        <TransactionStatus
          status={contactTxStatus}
          onDismiss={() => setContactTxStatus(null)}
        />
      )}

      <div className="flex items-center gap-2 text-xs text-gray-500">
        <ShieldCheck className="h-4 w-4" aria-hidden="true" />
        <span>{t('verified_badge')}</span>
        <Star className="h-4 w-4" aria-hidden="true" />
        <span>{t('featured_badge')}</span>
      </div>

      <TruncatedAddress address={player.wallet} />

      <Link href={`/${locale}/players`} className="text-sm text-blue-400">
        {t('back_to_players')}
      </Link>
    </div>
  );
}
