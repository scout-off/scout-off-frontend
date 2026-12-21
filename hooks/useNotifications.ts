'use client';
import { useEffect, useRef, useState } from 'react';
import api from '@/lib/api';
import { useDataSaver } from '@/context/DataSaverContext';

export function useNotifications() {
  const [notifications, setNotifications] = useState<unknown[]>([]);
  const { dataSaver } = useDataSaver();
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    const interval = dataSaver ? 300_000 : 60_000; // 5 min vs 1 min

    async function fetchNotifications() {
      try {
        const { data } = await api.get('/notifications');
        setNotifications(data?.data ?? []);
      } catch { /* ignore */ }
    }

    fetchNotifications();
    intervalRef.current = setInterval(fetchNotifications, interval);
    return () => { if (intervalRef.current) clearInterval(intervalRef.current); };
  }, [dataSaver]);

  return notifications;
}
