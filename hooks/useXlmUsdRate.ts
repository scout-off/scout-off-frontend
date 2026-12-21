'use client';
import { useEffect, useRef, useState } from 'react';
import { useDataSaver } from '@/context/DataSaverContext';

export function useXlmUsdRate() {
  const [rate, setRate] = useState<number | null>(null);
  const { dataSaver } = useDataSaver();
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    const interval = dataSaver ? 300_000 : 30_000; // 5 min vs 30s

    async function fetchRate() {
      try {
        const res = await fetch('https://api.stellar.expert/explorer/public/xlm-price');
        const data = await res.json();
        setRate(data?.price ?? null);
      } catch { /* ignore */ }
    }

    fetchRate();
    intervalRef.current = setInterval(fetchRate, interval);
    return () => { if (intervalRef.current) clearInterval(intervalRef.current); };
  }, [dataSaver]);

  return rate;
}
