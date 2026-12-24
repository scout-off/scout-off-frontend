/**
 * Bulk Import Progress Store — IndexedDB-backed persistence for multi-row player registration.
 *
 * Unlike the offline queue (which is idempotent-safe), bulk import cannot blindly replay rows
 * that already succeeded on-chain. This store tracks:
 * - Which rows have confirmed on-chain success
 * - Which rows are in-flight (have a transaction hash awaiting confirmation)
 * - Which rows never got signed/submitted
 *
 * On resume (reload/crash), completed rows are recognized by a stable row identity
 * (file hash + row number) and are not re-presented for signing.
 */

import { logger } from './clientLogger';

export type BulkImportRowStatus =
  | 'pending'
  | 'signing'
  | 'success'
  | 'failed'
  | 'skipped';

export interface BulkImportRowState {
  /** 1-based row number from the file */
  rowNumber: number;
  /** SHA256 hash of the source file content for resume recognition */
  fileHash: string;
  /** Current status of this row */
  status: BulkImportRowStatus;
  /** Transaction hash if submitted/signed */
  txHash?: string | null;
  /** Error message if failed */
  error?: string | null;
  /** When this row was last updated (Unix ms) */
  updatedAt: number;
}

export interface BulkImportSession {
  /** Unique session ID, created at first import */
  sessionId: string;
  /** SHA256 hash of the source file */
  fileHash: string;
  /** Original file name */
  fileName: string;
  /** When this session was created (Unix ms) */
  createdAt: number;
  /** When this session was last active (Unix ms) */
  lastActivityAt: number;
  /** Per-row state records */
  rows: Map<number, BulkImportRowState>;
}

/**
 * Stored shape of a session record in IndexedDB.
 * `rowsData` is a plain object keyed by row number (stringified) because
 * IndexedDB structured-clone does not preserve `Map` reliably across versions.
 */
export interface StoredBulkImportSession {
  sessionId: string;
  fileHash: string;
  fileName: string;
  createdAt: number;
  lastActivityAt: number;
  rowsData: Record<string, BulkImportRowState>;
  /** Schema version of the persisted record (added in DB v2) */
  schemaVersion?: number;
}

// ── Database ──────────────────────────────────────────────────────────────────

const DB_NAME = 'scoutoff-bulk-import';
const DB_VERSION = 2;
const STORE_NAME = 'sessions';
const CURRENT_SCHEMA_VERSION = 2;

/**
 * Minimal typed IndexedDB promise wrapper.
 * Chosen over adding the `idb` dependency to keep the bundle footprint at zero
 * and because this store only needs a handful of operations.
 */
function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = request.result;
      const tx = request.transaction;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, {
          keyPath: 'sessionId',
        });
        store.createIndex('fileHash', 'fileHash', { unique: false });
        store.createIndex('lastActivityAt', 'lastActivityAt', {
          unique: false,
        });
      }

      // Migration from v1 → v2: stamp schemaVersion on existing records.
      const oldVersion = event.oldVersion;
      if (oldVersion < 2 && tx) {
        const store = tx.objectStore(STORE_NAME);
        const cursorRequest = store.openCursor();
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (cursor) {
            const record = cursor.value as StoredBulkImportSession;
            if (record.schemaVersion === undefined) {
              record.schemaVersion = CURRENT_SCHEMA_VERSION;
              cursor.update(record);
            }
            cursor.continue();
          }
        };
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

let dbPromise: Promise<IDBDatabase> | null = null;

async function getDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = openDb();
  }
  return dbPromise;
}

/**
 * Typed promise wrapper around an IDBRequest.
 */
function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Typed promise wrapper around an IDBTransaction completion.
 */
function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/**
 * Convert a stored session record into the in-memory session shape.
 */
function toSession(record: StoredBulkImportSession): BulkImportSession {
  const rows = new Map<number, BulkImportRowState>();
  const rowsData = record.rowsData ?? {};
  for (const [key, val] of Object.entries(rowsData)) {
    rows.set(parseInt(key, 10), val);
  }
  return {
    sessionId: record.sessionId,
    fileHash: record.fileHash,
    fileName: record.fileName,
    createdAt: record.createdAt,
    lastActivityAt: record.lastActivityAt,
    rows,
  };
}

// ── File hashing (for stable resume recognition) ────────────────────────────

/**
 * Compute SHA256 hash of file text for stable resume recognition.
 * Used to identify whether a re-uploaded file is the same as before.
 */
export async function hashFileContent(text: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(text);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ── Session operations ────────────────────────────────────────────────────────

/**
 * Create or retrieve a bulk import session for a given file.
 * If a session already exists for this file hash, reuse it (resume case).
 * Otherwise, create a new session.
 */
export async function getOrCreateSession(
  fileHash: string,
  fileName: string,
): Promise<BulkImportSession> {
  const db = await getDb();
  const tx = db.transaction(STORE_NAME, 'readwrite');
  const store = tx.objectStore(STORE_NAME);
  const index = store.index('fileHash');
  const results = await requestToPromise<StoredBulkImportSession[]>(
    index.getAll(fileHash),
  );

  if (results.length > 0) {
    // Resume existing session
    const existingSession = results[0];
    existingSession.lastActivityAt = Date.now();
    existingSession.fileName = fileName;
    existingSession.schemaVersion = CURRENT_SCHEMA_VERSION;
    store.put(existingSession);
    await transactionDone(tx);
    return toSession(existingSession);
  }

  // Create new session
  const sessionId = `session_${fileHash}_${Date.now()}`;
  const session: StoredBulkImportSession = {
    sessionId,
    fileHash,
    fileName,
    createdAt: Date.now(),
    lastActivityAt: Date.now(),
    rowsData: {},
    schemaVersion: CURRENT_SCHEMA_VERSION,
  };
  store.add(session);
  await transactionDone(tx);
  return toSession(session);
}

/**
 * Update the status of a single row in a session.
 */
export async function updateRowStatus(
  sessionId: string,
  rowNumber: number,
  status: BulkImportRowStatus,
  txHash?: string | null,
  error?: string | null,
): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(STORE_NAME, 'readwrite');
  const store = tx.objectStore(STORE_NAME);
  const session = await requestToPromise<StoredBulkImportSession | undefined>(
    store.get(sessionId),
  );

  if (!session) {
    throw new Error(`Session ${sessionId} not found`);
  }

  session.rowsData = session.rowsData || {};
  session.rowsData[rowNumber] = {
    rowNumber,
    fileHash: session.fileHash,
    status,
    txHash,
    error,
    updatedAt: Date.now(),
  };
  session.lastActivityAt = Date.now();
  session.schemaVersion = CURRENT_SCHEMA_VERSION;

  store.put(session);
  await transactionDone(tx);
}

/**
 * Retrieve all rows for a session, indexed by row number.
 */
export async function getSessionRows(
  sessionId: string,
): Promise<Map<number, BulkImportRowState>> {
  const db = await getDb();
  const tx = db.transaction(STORE_NAME, 'readonly');
  const store = tx.objectStore(STORE_NAME);
  const session = await requestToPromise<StoredBulkImportSession | undefined>(
    store.get(sessionId),
  );

  if (!session) {
    return new Map();
  }

  const rows = new Map<number, BulkImportRowState>();
  for (const [key, val] of Object.entries(session.rowsData || {})) {
    rows.set(parseInt(key, 10), val);
  }
  return rows;
}

/**
 * Clean up expired bulk import sessions (older than 7 days).
 * Call this periodically or on app startup to prevent indefinite storage growth.
 */
export async function cleanupExpiredSessions(
  maxAgeMs: number = 7 * 24 * 60 * 60 * 1000,
): Promise<void> {
  const db = await getDb();
  const cutoffTime = Date.now() - maxAgeMs;
  const tx = db.transaction(STORE_NAME, 'readwrite');
  const store = tx.objectStore(STORE_NAME);
  const index = store.index('lastActivityAt');
  const range = IDBKeyRange.upperBound(cutoffTime);

  let count = 0;
  await new Promise<void>((resolve, reject) => {
    const cursorRequest = index.openCursor(range);
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (cursor) {
        cursor.delete();
        count++;
        cursor.continue();
      } else {
        resolve();
      }
    };
    cursorRequest.onerror = () => reject(cursorRequest.error);
  });

  await transactionDone(tx);
  if (count > 0) {
    logger.info('Cleaned up expired bulk import sessions', { count });
  }
}

/**
 * Delete a specific session (called after user completes or abandons import).
 */
export async function deleteSession(sessionId: string): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(STORE_NAME, 'readwrite');
  const store = tx.objectStore(STORE_NAME);
  store.delete(sessionId);
  await transactionDone(tx);
}
