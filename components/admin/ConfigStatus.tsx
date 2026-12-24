import React, { useEffect, useState } from 'react';
import DataTable from '@/components/ui/DataTable';
import { useTranslations } from 'next-intl';
import type { DependencyStatus } from '@/lib/healthChecks';

type ConfigEntry = {
  name: string;
  required: boolean;
  present: boolean;
  turnstile?: { configured: boolean; mismatched: boolean };
  rateLimitRedis?: {
    configured: boolean;
    partial: boolean;
    productionWithoutRedis: boolean;
  };
  pinning?: { status: DependencyStatus; error?: string };
};

const PINNING_CLASS: Record<DependencyStatus, string> = {
  ok: 'text-green-400',
  degraded: 'text-yellow-400',
  unreachable: 'text-red-400',
  not_configured: 'text-gray-400',
};

export default function ConfigStatus() {
  const t = useTranslations('admin.config');
  const tHealth = useTranslations('admin.health.status');
  const [config, setConfig] = useState<ConfigEntry[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [unauthorized, setUnauthorized] = useState(false);

  useEffect(() => {
    fetch('/api/admin/config-status')
      .then((res) => {
        if (res.status === 401 || res.status === 403) {
          setUnauthorized(true);
          return [];
        }
        return res.json();
      })
      .then((data) => {
        setConfig(Array.isArray(data) ? data : []);
        setLoading(false);
      })
      .catch(() => {
        setConfig([]);
        setLoading(false);
      });
  }, []);

  if (loading) {
    return <p className="text-sm text-gray-400">{t('loading')}</p>;
  }

  if (unauthorized) {
    return <p className="text-sm text-gray-400">{t('unauthorized')}</p>;
  }

  const turnstileMismatched = (config ?? []).some(
    (c) => c.turnstile?.mismatched
  );

  return (
    <section className="bg-brand-card border border-gray-800 rounded-xl p-6 flex flex-col gap-4">
      <h2 className="text-lg font-semibold text-white">{t('title')}</h2>
      {turnstileMismatched && (
        <p role="alert" className="text-sm text-red-400">
          {t('turnstile_mismatched_warning')}
        </p>
      )}
      <DataTable
        caption="Runtime configuration variables"
        captionHidden
        sortParam="configSort"
        className="w-full table-auto text-sm text-left"
        headerRowClassName="text-left text-gray-400"
        bodyClassName=""
        rowClassName="border-t border-gray-700"
        rows={config ?? []}
        rowKey={(c) => c.name}
        columns={[
          {
            key: 'name',
            header: t('variable'),
            sortable: true,
            headerClassName: 'pr-4',
            className: 'py-2 text-gray-300',
            render: (c) => c.name,
          },
          {
            key: 'required',
            header: t('required'),
            sortable: true,
            sortValue: (c) => (c.required ? 1 : 0),
            headerClassName: 'pr-4',
            className: 'py-2 text-gray-300',
            render: (c) => (c.required ? t('yes') : t('no')),
          },
          {
            key: 'present',
            header: t('present_header'),
            sortable: true,
            sortValue: (c) => (c.present ? 1 : 0),
            headerClassName: 'pr-4',
            className: 'py-2',
            render: (c) =>
              c.pinning ? (
                <span
                  className={`font-medium ${PINNING_CLASS[c.pinning.status]}`}
                  title={c.pinning.error}
                >
                  {tHealth(c.pinning.status)}
                </span>
              ) : c.turnstile ? (
                c.turnstile.mismatched ? (
                  <span className="text-red-400 font-medium">
                    {t('mismatched')}
                  </span>
                ) : c.turnstile.configured ? (
                  <span className="text-green-400 font-medium">
                    {t('configured')}
                  </span>
                ) : (
                  <span className="text-gray-400 font-medium">
                    {t('unconfigured')}
                  </span>
                )
              ) : c.rateLimitRedis ? (
                c.rateLimitRedis.productionWithoutRedis ? (
                  <span className="text-red-400 font-medium">
                    {t('redis_missing_in_prod')}
                  </span>
                ) : c.rateLimitRedis.partial ? (
                  <span className="text-red-400 font-medium">
                    {t('redis_partial')}
                  </span>
                ) : c.rateLimitRedis.configured ? (
                  <span className="text-green-400 font-medium">
                    {t('configured')}
                  </span>
                ) : (
                  <span className="text-gray-400 font-medium">
                    {t('unconfigured')}
                  </span>
                )
              ) : c.present ? (
                <span className="text-green-400 font-medium">
                  {t('present')}
                </span>
              ) : (
                <span className="text-red-400 font-medium">{t('missing')}</span>
              ),
          },
        ]}
      />
    </section>
  );
}
