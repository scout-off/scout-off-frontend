'use client';
import { createContext, useContext, useEffect, useState } from 'react';

interface DataSaverContextValue {
  dataSaver: boolean;
  setDataSaver: (v: boolean) => void;
}

const DataSaverContext = createContext<DataSaverContextValue>({ dataSaver: false, setDataSaver: () => {} });

export function DataSaverProvider({ children, initialSaver = false }: { children: React.ReactNode; initialSaver?: boolean }) {
  const [dataSaver, setDataSaverState] = useState(initialSaver);

  useEffect(() => {
    // Restore persisted preference; auto-detect if none stored
    const stored = localStorage.getItem('data-saver');
    if (stored !== null) {
      setDataSaverState(stored === 'true');
    } else {
      const nav = navigator as any;
      const autoDetect =
        nav.connection?.saveData === true ||
        nav.connection?.effectiveType === '2g' ||
        nav.connection?.effectiveType === 'slow-2g';
      setDataSaverState(autoDetect);
    }
  }, []);

  function setDataSaver(v: boolean) {
    setDataSaverState(v);
    localStorage.setItem('data-saver', String(v));
  }

  return (
    <DataSaverContext.Provider value={{ dataSaver, setDataSaver }}>
      {children}
    </DataSaverContext.Provider>
  );
}

export function useDataSaver() {
  return useContext(DataSaverContext);
}
