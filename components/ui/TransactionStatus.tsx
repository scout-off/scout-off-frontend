'use client';

import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import Spinner from '@/components/ui/Spinner';
import { parseContractError } from '@/lib/contractErrorMessage';
import { getExplorerTxUrl } from '@/lib/network';

/**
 * Transaction lifecycle for validator approvals and other flows.
 * Kept backward-compatible: `pending` / `success` / `error` still work.
 * Finer states (`confirming`, `failed`, `timeout`, `event_lag`) support the
 * submit → confirm → reconcile machine used by milestone approvals.
 */
export type TxStatus =
  | 'pending'
  | 'confirming'
  | 'success'
  | 'error'
  | 'failed'
  | 'timeout'
  | 'event_lag'
  | 'stuck';

export interface TransactionStatusProps {
  status: TxStatus | null;
  txHash?: string | null;
  error?: string | null;
  /** XLM amount deducted by this transaction, e.g. "5.00". Shown on success. */
  feePaid?: string;
  /** Milliseconds before success/event_lag state auto-hides. Defaults to 8000. */
  autoHideMs?: number;
  onHide?: () => void;
  /**
   * Extra XLM the fee-bump would cost over the original inclusion fee,
   * derived from the p90 fee estimate. Shown in the `stuck` prompt.
   */
  speedUpFeeDeltaXlm?: string | null;
  /**
   * Called when the user confirms the speed-up. Should build and submit a
   * fee-bump transaction around the original inner transaction.
   */
  onSpeedUp?: () => void | Promise<void>;
  /** Called when the user dismisses the speed-up prompt. */
  onCancelSpeedUp?: () => void;
  /** True while the fee-bump is being signed/submitted. Disables actions. */
  speedUpPending?: boolean;
  /**
   * When true, the connected wallet cannot sign fee-bump transactions, so the
   * speed-up option is hidden and an explanation is shown instead.
   */
  speedUpUnsupported?: boolean;
}

function explorerUrl(hash: string): string {
  return getExplorerTxUrl(hash);
}

function ExplorerLink({ txHash }: { txHash: string }) {
  const t = useTranslations('common');
  const tTx = useTranslations('tx_status');
  return (
    <a
      href={explorerUrl(txHash)}
      target="_blank"
      rel="noopener noreferrer"
      className="ml-auto text-brand-green underline hover:opacity-80 transition shrink-0"
      aria-label={t('view_on_stellar_expert')}
    >
      {tTx('view_on_stellar_expert')}
    </a>
  );
}

export default function TransactionStatus({
  status,
  txHash,
  error,
  feePaid,
  autoHideMs = 8000,
  onHide,
  speedUpFeeDeltaXlm,
  onSpeedUp,
  onCancelSpeedUp,
  speedUpPending = false,
  speedUpUnsupported = false,
}: TransactionStatusProps) {
  const t = useTranslations('tx_status');
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (status === 'success' || status === 'event_lag') {
      timerRef.current = setTimeout(() => {
        onHide?.();
      }, autoHideMs);
    }
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [status, autoHideMs, onHide]);

  if (!status) return null;

  if (status === 'pending') {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex items-center gap-3 rounded-xl border border-gray-300 dark:border-gray-700 bg-brand-card px-4 py-3 text-sm text-gray-700 dark:text-gray-300"
      >
        <Spinner size="sm" />
        <span>{t('submitting')}</span>
      </div>
    );
  }

  if (status === 'confirming') {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex items-center gap-3 rounded-xl border border-yellow-500/60 bg-brand-card px-4 py-3 text-sm text-gray-700 dark:text-gray-300"
      >
        <Spinner size="sm" className="text-yellow-400" />
        <span>{t('confirming')}</span>
        {txHash && <ExplorerLink txHash={txHash} />}
      </div>
    );
  }

  if (status === 'success') {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex items-center gap-3 rounded-xl border border-brand-green bg-brand-card px-4 py-3 text-sm"
      >
        <span className="text-brand-green" aria-hidden="true">
          ✓
        </span>
        <span className="text-gray-700 dark:text-gray-200">
          {t('confirmed')}
        </span>
        {feePaid && (
          <span className="text-gray-500 dark:text-gray-400">
            {t('fee_paid')}{' '}
            <span className="text-gray-900 dark:text-white font-medium">
              {feePaid} XLM
            </span>
          </span>
        )}
        {txHash && <ExplorerLink txHash={txHash} />}
      </div>
    );
  }

  if (status === 'stuck') {
    const delta = speedUpFeeDeltaXlm ?? null;
    return (
      <div
        role="alert"
        aria-live="assertive"
        className="flex flex-col gap-3 rounded-xl border border-amber-500 bg-brand-card px-4 py-3 text-sm"
      >
        <div className="flex items-start gap-3">
          <span className="text-amber-400 mt-0.5" aria-hidden="true">
            !
          </span>
          <span className="text-gray-700 dark:text-gray-200">
            {speedUpUnsupported
              ? t('speed_up_unsupported')
              : delta
                ? t('stuck_prompt', { amount: delta })
                : t('stuck_prompt_no_estimate')}
          </span>
          {txHash && <ExplorerLink txHash={txHash} />}
        </div>
        {!speedUpUnsupported && onSpeedUp && (
          <div className="flex items-center gap-2 pl-6">
            <button
              type="button"
              onClick={() => void onSpeedUp()}
              disabled={speedUpPending}
              className="rounded-lg bg-brand-green px-3 py-1.5 text-sm font-medium text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {speedUpPending ? t('speed_up_submitting') : t('speed_up_confirm')}
            </button>
            <button
              type="button"
              onClick={() => onCancelSpeedUp?.()}
              disabled={speedUpPending}
              className="rounded-lg border border-gray-300 dark:border-gray-700 px-3 py-1.5 text-sm font-medium text-gray-700 dark:text-gray-300 transition hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {t('speed_up_cancel')}
            </button>
          </div>
        )}
      </div>
    );
  }

  if (status === 'event_lag') {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex items-center gap-3 rounded-xl border border-amber-500 bg-brand-card px-4 py-3 text-sm"
      >
        <span className="text-amber-400" aria-hidden="true">
          ✓
        </span>
        <span className="text-gray-700 dark:text-gray-200">
          {error ?? t('event_lag')}
        </span>
        {txHash && <ExplorerLink txHash={txHash} />}
      </div>
    );
  }

  // error | failed | timeout — contract-error parsing only for generic `error`
  // (submit/network). Ledger failure/timeout messages are already user-facing.
  const displayError =
    status === 'error'
      ? error
        ? parseContractError(error)
        : null
      : (error ?? null);
  const fallback =
    status === 'timeout'
      ? t('timeout')
      : status === 'failed'
        ? t('failed')
        : t('error');

  return (
    <div
      role="alert"
      aria-live="assertive"
      className="flex items-start gap-3 rounded-xl border border-red-500 bg-brand-card px-4 py-3 text-sm"
    >
      <span className="text-red-500 mt-0.5" aria-hidden="true">
        ✕
      </span>
      <span className="text-red-700 dark:text-red-300">
        {displayError ?? fallback}
      </span>
      {txHash && (status === 'failed' || status === 'timeout') && (
        <ExplorerLink txHash={txHash} />
      )}
    </div>
  );
}
