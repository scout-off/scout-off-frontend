'use client';
import { useState, useRef, useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { sanitize } from '@/lib/sanitize';
import { useWallet } from '@/hooks/useWallet';
import useIsPaused from '@/hooks/useIsPaused';
import { useValidator } from '@/hooks/useValidator';
import { getPlayer } from '@/lib/contract';
import { endorseMilestone } from '@/lib/api';
import { getErrorMessage } from '@/lib/getErrorMessage';
import { clientLogger } from '@/lib/clientLogger';
import {
  isOnChainApproved,
  submitAndConfirmApproval,
  type ApprovalPhase,
} from '@/lib/confirmApprovalSubmission';
import { reconcilePlayerCache } from '@/hooks/useCacheReconciler';
import type { Player } from '@/types';
import TransactionStatus, { TxStatus } from '@/components/ui/TransactionStatus';
import Input from '@/components/ui/Input';
import Textarea from '@/components/ui/Textarea';

interface ApproveFormProps {
  onSuccess: () => void;
}

function phaseToTxStatus(phase: ApprovalPhase): TxStatus | null {
  switch (phase) {
    case 'idle':
      return null;
    case 'signing':
      return 'pending';
    case 'submitted':
    case 'confirming':
      return 'confirming';
    case 'success':
      return 'success';
    case 'event_lag':
      return 'event_lag';
    case 'failed':
      return 'failed';
    case 'timeout':
      return 'timeout';
    case 'error':
      return 'error';
    default:
      return 'error';
  }
}

export default function ApproveForm({ onSuccess }: ApproveFormProps) {
  const { publicKey, signAndSubmit } = useWallet();
  const { isValidator, checking, approveMilestone } = useValidator(publicKey);
  const isPaused = useIsPaused();
  const tContractStatus = useTranslations('contract_status');
  const tLevels = useTranslations('progress_levels');
  const [playerId, setPlayerId] = useState('');
  const [description, setDescription] = useState('');
  const [evidenceUrl, setEvidenceUrl] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [player, setPlayer] = useState<Player | null>(null);
  const [playerLoading, setPlayerLoading] = useState(false);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [txStatus, setTxStatus] = useState<TxStatus | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitAttempted, setSubmitAttempted] = useState(false);

  const playerIdRef = useRef<HTMLInputElement>(null);
  const evidenceUrlRef = useRef<HTMLInputElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (submitError) {
      summaryRef.current?.focus();
    }
  }, [submitError]);

  function validateUrl(url: string): boolean {
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }

  function handleUrlChange(value: string) {
    setEvidenceUrl(value);
    if (value && !validateUrl(value)) {
      setUrlError('Evidence URL must be a valid http/https URL');
    } else {
      setUrlError(null);
    }
  }

  async function handlePlayerSearch() {
    if (!playerId.trim()) return;
    setPlayerLoading(true);
    setPlayerError(null);
    try {
      const result = await getPlayer(playerId.trim());
      setPlayer(result as Player);
    } catch (e: unknown) {
      setPlayerError(getErrorMessage(e, 'Failed to load player.'));
      setPlayer(null);
    } finally {
      setPlayerLoading(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitAttempted(true);
    if (!publicKey || !isValidator) return;
    if (evidenceUrl && !validateUrl(evidenceUrl)) {
      evidenceUrlRef.current?.focus();
      return;
    }

    if (isPaused) {
      setSubmitError('Transactions are currently disabled');
      return;
    }

    setSubmitting(true);
    setTxStatus('pending');
    setTxHash(null);
    setSubmitError(null);
    try {
      const sanitizedDescription = sanitize(description);
      const result = await submitAndConfirmApproval({
        buildXdr: () => approveMilestone(playerId.trim(), sanitizedDescription),
        signAndSubmit,
        playerId: playerId.trim(),
        validatorAddress: publicKey,
        onPhase: (phase, meta) => {
          setTxStatus(phaseToTxStatus(phase));
          if (meta.hash) setTxHash(meta.hash);
          if (
            phase === 'failed' ||
            phase === 'timeout' ||
            phase === 'error' ||
            phase === 'event_lag'
          ) {
            setSubmitError(meta.message ?? null);
          }
        },
      });

      setTxHash(result.hash);
      setTxStatus(phaseToTxStatus(result.phase));
      if (!isOnChainApproved(result.phase)) {
        setSubmitError(result.message);
        return;
      }
      if (result.phase === 'event_lag') {
        setSubmitError(result.message);
      } else {
        setSubmitError(null);
      }

      // Invalidate the SWR caches for this player so ProgressBar and
      // PlayerCard update without a manual page reload.
      reconcilePlayerCache(playerId.trim()).catch((err: unknown) => {
        clientLogger.warn('Failed to reconcile player cache after approval', err);
      });

      onSuccess();

      // Auto-record this approving validator's own endorsement (issue
      // #1185) — the first signer's own approval always counts toward
      // their academy's quorum, without a separate manual step. Best-effort
      // and fire-and-forget: a failure here must never surface as an
      // approval error, since the on-chain approval has already succeeded.
      // Re-fetches the player rather than trusting a locally-known
      // milestone id, since approve_milestone assigns the id server-side —
      // ApproveForm never receives it directly from submitAndConfirmApproval.
      (async () => {
        try {
          const p: Player | null = await getPlayer(playerId.trim());
          if (!p) {
            clientLogger.warn(
              'Player not found when auto-recording endorsement',
              playerId.trim(),
            );
            return;
          }
          const lastMilestone = p.milestones?.[p.milestones.length - 1];
          if (lastMilestone && lastMilestone.validator === publicKey) {
            await endorseMilestone(playerId.trim(), lastMilestone.id);
          }
        } catch {
          // Best-effort — see comment above.
        }
      })();
    } catch (e: unknown) {
      setTxStatus('error');
      setSubmitError(getErrorMessage(e, 'Approval failed'));
    } finally {
      setSubmitting(false);
    }
  }

  if (!publicKey) {
    return (
      <p className="text-center text-gray-400 mt-20">
        Connect your wallet to approve milestones.
      </p>
    );
  }

  if (checking) {
    return (
      <p className="text-center text-gray-400 mt-20">
        Checking validator status&hellip;
      </p>
    );
  }

  if (!isValidator) {
    return (
      <div className="bg-brand-card border border-gray-800 rounded-xl p-6 text-center">
        <p className="text-gray-400">Not a validator</p>
        <p className="text-gray-400 text-sm mt-1">
          Your wallet is not registered as a validator on this contract.
        </p>
      </div>
    );
  }

  const submitLabel =
    txStatus === 'confirming'
      ? 'Confirming on-chain\u2026'
      : submitting
        ? 'Submitting\u2026'
        : 'Approve Milestone';

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-brand-card border border-gray-800 rounded-xl p-6 flex flex-col gap-4"
    >
      <h2 className="text-xl font-semibold text-white">Approve Milestone</h2>

      {submitAttempted &&
        submitError &&
        txStatus !== 'event_lag' &&
        txStatus !== 'success' && (
          <div
            ref={summaryRef}
            role="alert"
            aria-label="Form submission error"
            tabIndex={-1}
            className="rounded-md border border-red-500 bg-red-950/30 p-3 outline-none"
          >
            <p className="text-sm text-red-400 font-medium">
              Submission failed. Please review the error and try again.
            </p>
          </div>
        )}

      <div>
        <label htmlFor="player-id" className="block text-sm text-gray-400 mb-1">
          Player ID
        </label>
        <div className="flex gap-2">
          <Input
            id="player-id"
            ref={playerIdRef}
            value={playerId}
            onChange={(e) => setPlayerId(e.target.value)}
            placeholder="G..."
            disabled={submitting}
          />
          <button
            type="button"
            onClick={handlePlayerSearch}
            disabled={playerLoading || !playerId.trim()}
            className="px-4 py-2 rounded-md bg-brand-primary text-white text-sm font-medium disabled:opacity-50"
          >
            {playerLoading ? 'Loading\u2026' : 'Look up'}
          </button>
        </div>
        {playerError && (
          <p className="text-sm text-red-400 mt-1">{playerError}</p>
        )}
        {player && (
          <p className="text-sm text-gray-400 mt-1">
            {player.name ?? player.id}
          </p>
        )}
      </div>

      <div>
        <label htmlFor="description" className="block text-sm text-gray-400 mb-1">
          Description
        </label>
        <Textarea
          id="description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          disabled={submitting}
        />
      </div>

      <div>
        <label htmlFor="evidence-url" className="block text-sm text-gray-400 mb-1">
          Evidence URL
        </label>
        <Input
          id="evidence-url"
          ref={evidenceUrlRef}
          value={evidenceUrl}
          onChange={(e) => handleUrlChange(e.target.value)}
          placeholder="https://..."
          disabled={submitting}
        />
        {urlError && <p className="text-sm text-red-400 mt-1">{urlError}</p>}
      </div>

      {txStatus && <TransactionStatus status={txStatus} hash={txHash} />}

      <button
        type="submit"
        disabled={submitting || !playerId.trim()}
        className="px-4 py-2 rounded-md bg-brand-primary text-white font-medium disabled:opacity-50"
      >
        {submitLabel}
      </button>
    </form>
  );
}
