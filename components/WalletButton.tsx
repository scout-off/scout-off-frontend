'use client';
import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useWallet } from '@/hooks/useWallet';
import {
  WALLET_PROVIDERS,
  WALLET_INSTALL_URLS,
  isWalletInstalled,
} from '@/context/WalletContext';
import Modal from '@/components/ui/Modal';
import Spinner from '@/components/ui/Spinner';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { useToast } from '@/components/ui/Toast';
import type { WalletProvider } from '@/context/WalletContext';
import { Copy, Check } from 'lucide-react';

async function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return true;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  try {
    textarea.select();
    return document.execCommand('copy');
  } finally {
    document.body.removeChild(textarea);
  }
}

function CopyButton({ text }: { text: string }) {
  const t = useTranslations('wallet');
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(async () => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  }, [text]);

  return (
    <button
      type="button"
      onClick={handleCopy}
      title={copied ? t('copied') : t('copyAddress')}
      aria-label={copied ? t('addressCopied') : t('copyWalletAddress')}
      className="p-1 rounded hover:bg-brand-green/20 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-green"
    >
      {copied ? (
        <Check className="w-4 h-4" aria-hidden="true" />
      ) : (
        <Copy className="w-4 h-4" aria-hidden="true" />
      )}
    </button>
  );
}

export default function WalletButton({
  hideBalance = false,
}: {
  hideBalance?: boolean;
}) {
  const t = useTranslations('wallet');
  const { show: showToast } = useToast();
  const {
    publicKey,
    connect,
    disconnect,
    isConnecting,
    connectingProvider,
    xlmBalance,
    balanceError,
    isLoadingBalance,
    walletProviderInfo,
    showWalletModal,
    closeWalletModal,
    connectWithProvider,
  } = useWallet();

  // ── Remember me state ────────────────────────────────────────────────────
  const [rememberMe, setRememberMe] = useState(false);

  // ── Wallet install detection ─────────────────────────────────────────────
  const [installedMap, setInstalledMap] = useState<
    Partial<Record<WalletProvider, boolean>>
  >({});

  useEffect(() => {
    if (!showWalletModal) return;
    let cancelled = false;
    Promise.all(
      WALLET_PROVIDERS.filter((wp) => !wp.comingSoon).map(async (wp) => {
        const provider = wp.provider as WalletProvider;
        return [provider, await isWalletInstalled(provider)] as const;
      }),
    )
      .then((results) => {
        if (cancelled) return;
        setInstalledMap(Object.fromEntries(results));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [showWalletModal]);

  const availableProviders = WALLET_PROVIDERS.filter((wp) => !wp.comingSoon);
  const allChecked = availableProviders.every(
    (wp) => installedMap[wp.provider as WalletProvider] !== undefined,
  );
  const noneInstalled =
    allChecked &&
    availableProviders.every(
      (wp) => installedMap[wp.provider as WalletProvider] === false,
    );

  // ── Disconnect confirmation state ────────────────────────────────────────
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [isDisconnecting, setIsDisconnecting] = useState(false);

  const handleDisconnectConfirm = useCallback(async () => {
    setIsDisconnecting(true);
    try {
      await disconnect();
    } finally {
      setIsDisconnecting(false);
      setDisconnectOpen(false);
    }
  }, [disconnect]);

  // ── Provider connection ──────────────────────────────────────────────────
  async function handleConnectWithProvider(provider: WalletProvider) {
    try {
      await connectWithProvider(provider, rememberMe);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : t('connectFailed');
      showToast({ variant: 'error', message });
    }
  }

  if (publicKey) {
    return (
      <>
        <div
          className="flex items-center gap-1 text-sm bg-brand-card border border-brand-green text-brand-green px-3 py-2 rounded-lg"
          data-tour="wallet-button"
        >
          <button
            onClick={() => setDisconnectOpen(true)}
            title={t('disconnect')}
            aria-label={`${t('disconnect')} — ${publicKey.slice(0, 4)}…${publicKey.slice(-4)}`}
            className="flex items-center gap-2 hover:opacity-80 transition"
          >
            {walletProviderInfo && (
              <span className="text-base" aria-hidden="true">
                {walletProviderInfo.icon}
              </span>
            )}
            <span>
              {publicKey.slice(0, 4)}…{publicKey.slice(-4)}
            </span>
          </button>

          <CopyButton text={publicKey} />

          <span className="border-l border-current pl-2 opacity-80">
            {isLoadingBalance ? (
              <Spinner size="sm" />
            ) : balanceError ? (
              <span
                className="text-yellow-400"
                title={t('lowXlmBalance')}
                aria-label={t('lowXlmBalance')}
              >
                ⚠ XLM
              </span>
            ) : (
              <span>{xlmBalance ?? '0.00'} XLM</span>
            )}
          </span>
        </div>

        <ConfirmDialog
          isOpen={disconnectOpen}
          title={t('disconnectConfirmTitle')}
          message={t('disconnectConfirmMessage')}
          confirmLabel={t('disconnect')}
          cancelLabel={t('cancel')}
          loading={isDisconnecting}
          onConfirm={handleDisconnectConfirm}
          onCancel={() => setDisconnectOpen(false)}
        />
      </>
    );
  }

  return (
    <>
      <button
        onClick={connect}
        disabled={isConnecting}
        aria-pressed={false}
        aria-label={isConnecting ? t('connecting') : t('connect')}
        data-tour="wallet-button"
        className="text-sm bg-brand-green text-black font-semibold px-4 py-2 rounded-lg hover:opacity-90 transition disabled:opacity-50"
      >
        {isConnecting ? t('connecting') : t('connect')}
      </button>

      {/* Wallet Selection Modal */}
      <Modal isOpen={showWalletModal} onClose={closeWalletModal}>
        <div className="flex flex-col gap-4">
          <h2 className="text-lg font-semibold text-white">
            {t('selectProvider')}
          </h2>
          <p className="text-sm text-gray-400">{t('selectProviderHint')}</p>
          {noneInstalled && (
            <div
              role="status"
              className="rounded-lg border border-yellow-700 bg-yellow-950 px-4 py-3 text-sm text-yellow-300"
            >
              {t('noWalletInstalledBanner')}
            </div>
          )}
          <div className="flex flex-col gap-2">
            {WALLET_PROVIDERS.length === 0 ? (
              <p className="text-sm text-gray-400">{t('noWalletDetected')}</p>
            ) : (
              WALLET_PROVIDERS.map((wp) => {
                const isThisConnecting = connectingProvider === wp.provider;
                const isOtherConnecting =
                  isConnecting && connectingProvider !== wp.provider;
                return (
                  <button
                    key={wp.provider}
                    type="button"
                    onClick={
                      wp.comingSoon
                        ? undefined
                        : () =>
                            handleConnectWithProvider(
                              wp.provider as WalletProvider,
                            )
                    }
                    disabled={wp.comingSoon || isConnecting}
                    className="flex items-center justify-between gap-3 rounded-lg border border-gray-700 px-4 py-3 text-left text-sm text-white hover:border-brand-green transition disabled:opacity-50"
                  >
                    <span className="flex items-center gap-2">
                      <span className="text-base" aria-hidden="true">
                        {wp.icon}
                      </span>
                      <span>{wp.name}</span>
                    </span>
                    {wp.comingSoon ? (
                      <span className="text-xs text-gray-400">
                        {t('comingSoon')}
                      </span>
                    ) : isThisConnecting ? (
                      <Spinner size="sm" />
                    ) : isOtherConnecting ? null : installedMap[
                        wp.provider as WalletProvider
                      ] === false ? (
                      <a
                        href={WALLET_INSTALL_URLS[wp.provider as WalletProvider]}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="text-xs text-brand-green underline"
                      >
                        {t('install')}
                      </a>
                    ) : null}
                  </button>
                );
              })
            )}
          </div>
          <label className="flex items-center gap-2 text-sm text-gray-300">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
              className="accent-brand-green"
            />
            {t('rememberMe')}
          </label>
          <p className="text-xs text-gray-500">{t('noOtherRememberedAccounts')}</p>
        </div>
      </Modal>
    </>
  );
}
