'use client';
import { useDataSaver } from '@/context/DataSaverContext';
import { useTranslations } from 'next-intl';

export default function SettingsPage() {
  const { dataSaver, setDataSaver } = useDataSaver();
  const t = useTranslations('settings');

  return (
    <main className="max-w-2xl mx-auto px-4 py-8">
      <h1 className="text-2xl font-bold text-white mb-6">{t('title')}</h1>

      <section className="bg-brand-card border border-gray-800 rounded-xl p-6 mb-4">
        <h2 className="text-lg font-semibold text-white mb-4">{t('data_saver_title')}</h2>
        <p className="text-sm text-gray-400 mb-4">{t('data_saver_desc')}</p>

        <label className="flex items-center gap-3 cursor-pointer" htmlFor="data-saver-toggle">
          <div className="relative">
            <input
              id="data-saver-toggle"
              type="checkbox"
              className="sr-only"
              checked={dataSaver}
              onChange={(e) => setDataSaver(e.target.checked)}
              aria-describedby="data-saver-hint"
            />
            <div className={`w-10 h-6 rounded-full transition-colors ${dataSaver ? 'bg-green-500' : 'bg-gray-600'}`} />
            <div className={`absolute top-1 left-1 w-4 h-4 bg-white rounded-full transition-transform ${dataSaver ? 'translate-x-4' : 'translate-x-0'}`} />
          </div>
          <span className="text-white text-sm font-medium">{t('data_saver_label')}</span>
        </label>
        <p id="data-saver-hint" className="text-xs text-gray-500 mt-2">{t('data_saver_hint')}</p>
      </section>
    </main>
  );
}
