'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import TruncatedAddress from '@/components/ui/TruncatedAddress';
import { fromStroops, formatXlm } from '@/lib/formatXlm';
import {
  simulateTransaction,
  type TransactionPreviewDetails,
} from '@/lib/transactionSimulation';
import {
  CONTRACT_ERROR_MESSAGES,
  extractContractErrorKey,
} from '@/lib/contractErrorMessage';

function isStellarAddress(value: string): boolean {
  return /^G[A-Z2-7]{55}$/.test(value);
}

export default function TransactionPreview({
  transactionXdr,
  description,
  affectedState,
  warnings = [],
  highRisk = false,
  onApprove,
  onCancel,
}: {
  transactionXdr: string;
  description: string;
  affectedState: string[];
  warnings?: string[];
  highRisk?: boolean;
  onApprove: (preview: TransactionPreviewDetails) => Promise<void>;
  onCancel: () => void;
}) {
  const t = useTranslations('admin.transaction_preview');
  const locale = useLocale();
  const [preview, setPreview] = useState<TransactionPreviewDetails | null>(
    null,
  );
  const [failed, setFailed] = useState(false);
  const [simulationError, setSimulationError] = useState<string | null>(null);
  const [submissionFailed, setSubmissionFailed] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    simulateTransaction(transactionXdr)
      .then((result) => {
        if (active) setPreview(result);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setFailed(true);
        const raw =
          error instanceof Error ? error.message : String(error ?? '');
        const key = extractContractErrorKey(error);
        setSimulationError(
          key === 'unknown' ? raw : CONTRACT_ERROR_MESSAGES[key],
        );
      });
    return () => {
      active = false;
    };
  }, [transactionXdr]);

  async function approve() {
    if (!preview || failed || (highRisk && !reviewed)) return;
    setSubmitting(true);
    try {
      await onApprove(preview);
    } catch {
      setSubmissionFailed(true);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="presentation"
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="transaction-preview-title"
        className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl border border-gray-700 bg-gray-900 p-6 text-white shadow-xl"
      >
        <h2 id="transaction-preview-title" className="text-xl font-semibold">
          {t('title')}
        </h2>
        <p className="mt-2 text-sm text-gray-300">{description}</p>

        {failed ? (
          <div role="alert" className="mt-4 text-sm text-red-300">
            <p>{t('simulation_failed')}</p>
            {simulationError && (
              <p className="mt-1 font-mono text-xs">{simulationError}</p>
            )}
          </div>
        ) : !preview ? (
          <p role="status" className="mt-4 text-sm text-gray-300">
            {t('simulating')}
          </p>
        ) : (
          <div className="mt-4 space-y-4">
            <section aria-labelledby="preview-args-heading">
              <h3 id="preview-args-heading" className="font-medium">
                {t('arguments')}
              </h3>
              <p className="mt-1 text-xs text-gray-400">
                {t('method')}: <code>{preview.method}</code>
              </p>
              {preview.arguments.length === 0 && (
                <p className="mt-2 text-sm text-gray-400">
                  {t('no_arguments')}
                </p>
              )}
              <dl className="mt-2 space-y-2 text-sm">
                {preview.arguments.map((argument, index) => (
                  <div
                    key={`${argument.label}-${index}`}
                    className="flex justify-between gap-4"
                  >
                    <dt className="text-gray-400">{argument.label}</dt>
                    <dd className="max-w-[65%] break-all text-right">
                      {isStellarAddress(argument.value) ? (
                        <TruncatedAddress address={argument.value} />
                      ) : (
                        argument.value || t('empty_argument')
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>

            <section aria-labelledby="preview-state-heading">
              <h3 id="preview-state-heading" className="font-medium">
                {t('affected_state')}
              </h3>
              <ul className="mt-2 list-inside list-disc text-sm text-gray-300">
                {affectedState.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
              <p className="mt-2 text-sm text-gray-400">
                {t('simulated_changes', {
                  count: preview.stateChanges.length,
                })}
              </p>
              {preview.stateChanges.length > 0 && (
                <ul className="mt-1 list-inside list-disc text-sm text-gray-300">
                  {preview.stateChanges.map((change, index) => (
                    <li
                      key={`${change.resource}-${index}`}
                      className="space-y-1"
                    >
                      <p>
                        {t(`changes.${change.change}`, {
                          resource: change.resource,
                        })}
                      </p>
                      {(change.before !== null || change.after !== null) && (
                        <dl className="ml-4 grid grid-cols-[auto_1fr] gap-x-3 text-xs">
                          {change.before !== null && (
                            <>
                              <dt className="text-gray-400">{t('before')}</dt>
                              <dd className="break-all">
                                <code>{change.before}</code>
                              </dd>
                            </>
                          )}
                          {change.after !== null && (
                            <>
                              <dt className="text-gray-400">{t('after')}</dt>
                              <dd className="break-all">
                                <code>{change.after}</code>
                              </dd>
                            </>
                          )}
                        </dl>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-labelledby="preview-fees-heading">
              <h3 id="preview-fees-heading" className="font-medium">
                {t('fees')}
              </h3>
              <dl className="mt-2 space-y-1 text-sm">
                <div className="flex justify-between gap-3">
                  <dt className="text-gray-400">{t('resource_fee')}</dt>
                  <dd>
                    {formatXlm(
                      fromStroops(preview.resourceFeeStroops),
                      locale,
                      { precision: 'full' },
                    )}{' '}
                    XLM
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-gray-400">{t('inclusion_fee')}</dt>
                  <dd>
                    {formatXlm(
                      fromStroops(preview.inclusionFeeStroops),
                      locale,
                      { precision: 'full' },
                    )}{' '}
                    XLM
                  </dd>
                </div>
                <div className="flex justify-between gap-3 font-semibold">
                  <dt>{t('total_fee')}</dt>
                  <dd>
                    {formatXlm(fromStroops(preview.totalFeeStroops), locale, {
                      precision: 'full',
                    })}{' '}
                    XLM
                  </dd>
                </div>
              </dl>
            </section>
          </div>
        )}

        {warnings.length > 0 && (
          <ul className="mt-4 space-y-1 text-sm text-amber-200">
            {warnings.map((warning) => (
              <li key={warning} role="note">
                {warning}
              </li>
            ))}
          </ul>
        )}
        {submissionFailed && (
          <p role="alert" className="mt-4 text-sm text-red-300">
            {t('submission_failed')}
          </p>
        )}

        {highRisk && !failed && (
          <label className="mt-4 flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={reviewed}
              onChange={(event) => setReviewed(event.target.checked)}
              className="mt-1"
            />
            <span>{t('review_confirmation')}</span>
          </label>
        )}

        <div className="mt-6 flex justify-end gap-3">
          <button
            type="button"
            onClick={onCancel}
            disabled={submitting}
            className="rounded-md border border-gray-600 px-4 py-2 text-sm"
          >
            {t('cancel')}
          </button>
          <button
            type="button"
            onClick={() => void approve()}
            disabled={
              !preview || failed || submitting || (highRisk && !reviewed)
            }
            className="rounded-md bg-brand-green px-4 py-2 text-sm font-semibold text-black disabled:opacity-50"
          >
            {submitting ? t('signing') : t('sign')}
          </button>
        </div>
      </section>
    </div>
  );
}
