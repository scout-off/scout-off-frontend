'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';

const STORAGE_KEY = 'data-saver';

interface DataSaverContextValue {
  dataSaver: boolean;
  setDataSaver: (value: boolean) => void;
}

const DataSaverContext = createContext<DataSaverContextValue>({
  dataSaver: false,
  setDataSaver: () => {},
});

/** True when the browser reports Save-Data or a 2g connection. */
function detectSlowConnection(): boolean {
  const connection = (
    navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }
  ).connection;
  return (
    connection?.saveData === true ||
    connection?.effectiveType === '2g' ||
    connection?.effectiveType === 'slow-2g'
  );
}

export function DataSaverProvider({
  children,
  initialSaver = false,
}: {
  children: React.ReactNode;
  /** Server-side default, from the `Save-Data` request header. */
  initialSaver?: boolean;
}) {
  const [dataSaver, setDataSaverState] = useState(initialSaver);

  useEffect(() => {
    // A stored preference wins; otherwise detect from the connection.
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(STORAGE_KEY);
    } catch {
      // Storage can be blocked; fall through to detection.
    }
    setDataSaverState(
      stored !== null
        ? stored === 'true'
        : initialSaver || detectSlowConnection(),
    );
  }, [initialSaver]);

  const setDataSaver = useCallback((value: boolean) => {
    setDataSaverState(value);
    try {
      localStorage.setItem(STORAGE_KEY, String(value));
    } catch {
      // The preference still applies until the page is reloaded.
    }
  }, []);

  const value = useMemo(
    () => ({ dataSaver, setDataSaver }),
    [dataSaver, setDataSaver],
  );

  return (
    <DataSaverContext.Provider value={value}>
      {children}
    </DataSaverContext.Provider>
  );
}

export function useDataSaver() {
  return useContext(DataSaverContext);
}
