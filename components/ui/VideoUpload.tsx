'use client';

import { useState, useEffect, useRef, ChangeEvent } from 'react';
import { useTranslations } from 'next-intl';
import { useChunkedUpload } from '@/hooks/useChunkedUpload';
import { getChunkedUploadStatus } from '@/lib/ipfs';
import { validateFileSignature } from '@/lib/fileSignature';
import Spinner from '@/components/ui/Spinner';

/** Accepted MIME types for client-side validation */
export const ACCEPTED_MIME_TYPES = [
  'video/mp4',
  'video/quicktime',
  'image/jpeg',
  'image/png',
] as const;

/** Accepted file extensions label shown to users */
export const ACCEPTED_TYPES_LABEL = 'MP4, MOV, JPEG, PNG';

/** Maximum file size enforced on the client: 50 MB */
export const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024;
export const MAX_FILE_SIZE_LABEL = '50 MB';

/**
 * Validate a File against accepted types and size limit.
 * Returns an error string, or null when the file is valid.
 */
export function validateFile(file: File): string | null {
  if (!(ACCEPTED_MIME_TYPES as readonly string[]).includes(file.type)) {
    return `File type "${file.type || 'unknown'}" is not supported. Please upload ${ACCEPTED_TYPES_LABEL}.`;
  }
  if (file.size > MAX_FILE_SIZE_BYTES) {
    const sizeMB = (file.size / 1024 / 1024).toFixed(1);
    return `File is too large (${sizeMB} MB). Maximum size is ${MAX_FILE_SIZE_LABEL}.`;
  }
  return null;
}

/** Video MIME types eligible for client-side transcoding (issue #1822) */
const TRANSCODABLE_MIME_TYPES = ['video/mp4', 'video/quicktime'] as const;

/** Shape of the lazily-loaded transcoder module (see lib/videoTranscode.ts) */
interface TranscodeResult {
  file: File;
  originalSize: number;
  compressedSize: number;
  skipped: boolean;
}
type TranscodeFn = (
  file: File,
  onProgress?: (percent: number) => void,
) => Promise<TranscodeResult>;

/**
 * Lazily load the browser transcoder. Returns null when the module cannot be
 * loaded or the browser lacks the required capabilities — callers then fall
 * back silently to uploading the original file.
 */
async function loadTranscoder(): Promise<TranscodeFn | null> {
  try {
    const mod = await import('@/lib/videoTranscode');
    if (typeof mod.isTranscodeSupported === 'function' && !mod.isTranscodeSupported()) {
      return null;
    }
    return typeof mod.transcodeVideo === 'function' ? mod.transcodeVideo : null;
  } catch {
    return null;
  }
}

/** Format a byte count as a short human-readable string */
function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

interface VideoUploadProps {
  onUpload: (cid: string) => void;
  /** Propagate a validation or upload error from outside (e.g. parent state) */
  error?: string;
  /** Called whenever client-side file validation produces an error (or null to clear) */
  onValidationError?: (error: string | null) => void;
  /**
   * Called the instant a new upload begins (a file has passed client-side
   * validation and is about to start uploading, or a resume is kicked off) —
   * fires *before* `onUpload`. Callers use this to immediately invalidate
   * any previously-accepted CID they're holding in form state, so a
   * still-in-flight replacement upload can never be shadowed by a stale CID
   * from an earlier, already-completed upload (see issue #1184).
   */
  onUploadStart?: () => void;
  /**
   * Mirrors this component's internal "an upload is currently in flight"
   * state to the parent, so a submit/continue button can be disabled for
   * the entire duration of an upload — not just while `onUpload` hasn't
   * fired yet, but from the very first byte.
   */
  onUploadingChange?: (uploading: boolean) => void;
}

export default function VideoUpload({
  onUpload,
  error,
  onValidationError,
  onUploadStart,
  onUploadingChange,
}: VideoUploadProps) {
  const t = useTranslations('upload');
  const [fileName, setFileName] = useState<string>('');
  const [localError, setLocalError] = useState<string | null>(null);
  const {
    progress,
    phase,
    uploading: isUploading,
    canResume,
    upload,
    resume,
    persistedSession,
    promptResume,
  } = useChunkedUpload();
  const isProcessing = isUploading && phase === 'processing';
  const lastAnnouncedProgressRef = useRef<number | null>(null);
  const [progressAnnouncement, setProgressAnnouncement] = useState('');

  // ── Client-side transcode state (issue #1822) ──────────────────────────────
  const [uploadOriginal, setUploadOriginal] = useState(false);
  const [transcoding, setTranscoding] = useState(false);
  const [transcodeProgress, setTranscodeProgress] = useState(0);
  const [dataSaving, setDataSaving] = useState<{
    originalSize: number;
    compressedSize: number;
  } | null>(null);
  const [posterFrameFile, setPosterFrameFile] = useState<File | null>(null);
  const isBusy = isUploading || transcoding;

  // After a reload, an interrupted upload persisted by useChunkedUpload can be
  // resumed by re-selecting the same file (see #1003). Show how far it got.
  const [resumedChunks, setResumedChunks] = useState<number | null>(null);
  const persistedSessionId = persistedSession?.sessionId;
  useEffect(() => {
    setResumedChunks(null);
    if (!persistedSessionId) return;
    let cancelled = false;
    getChunkedUploadStatus(persistedSessionId)
      .then((status) => {
        if (!cancelled) setResumedChunks(status.receivedChunks.length);
      })
      .catch(() => {
        // Expired or unreachable — promptResume reports it on re-selection.
      });
    return () => {
      cancelled = true;
    };
  }, [persistedSessionId]);

  useEffect(() => {
    onUploadingChange?.(isBusy);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isBusy]);

  useEffect(() => {
    if (!isUploading) {
      lastAnnouncedProgressRef.current = null;
      setProgressAnnouncement('');
      return;
    }
    if (isProcessing) {
      setProgressAnnouncement('Processing upload…');
      return;
    }
    const milestone = progress >= 100 ? 100 : Math.floor(progress / 10) * 10;
    if (milestone > 0 && milestone !== lastAnnouncedProgressRef.current) {
      lastAnnouncedProgressRef.current = milestone;
      setProgressAnnouncement(`Upload progress: ${milestone} percent.`);
    }
  }, [isUploading, isProcessing, progress]);

  const displayError = error ?? localError;
  const errorId = displayError ? 'video-upload-error' : undefined;

  const handleUploadResult = (
    cid: string | null,
    uploadError: string | null,
  ) => {
    if (cid) {
      setLocalError(null);
      onValidationError?.(null);
      onUpload(cid);
      return;
    }
    const message = uploadError ?? 'Upload failed. Please try again.';
    setLocalError(message);
    onValidationError?.(message);
  };

  /**
   * Compress a video before upload when possible. Returns the file that should
   * actually be uploaded (the compressed output, or the original on any
   * fallback). Never throws: unsupported browsers fall back silently.
   */
  const maybeCompress = async (file: File): Promise<File> => {
    const isVideo = (TRANSCODABLE_MIME_TYPES as readonly string[]).includes(
      file.type,
    );
    if (uploadOriginal || !isVideo) return file;

    const transcode = await loadTranscoder();
    if (!transcode) return file;

    setTranscoding(true);
    setTranscodeProgress(0);
    try {
      const result = await transcode(file, (percent) => {
        setTranscodeProgress(Math.max(0, Math.min(100, Math.round(percent))));
      });
      if (result.skipped || result.compressedSize >= result.originalSize) {
        return file;
      }
      setDataSaving({
        originalSize: result.originalSize,
        compressedSize: result.compressedSize,
      });
      return result.file;
    } catch {
      // Any transcode failure falls back to the original upload.
      return file;
    } finally {
      setTranscoding(false);
      setTranscodeProgress(0);
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // ── Client-side validation ────────────────────────────────────────────────
    const validationError = validateFile(file);
    if (validationError) {
      setLocalError(validationError);
      onValidationError?.(validationError);
      // Reset so the user can pick again
      e.target.value = '';
      return;
    }

    // Clear any previous error
    setLocalError(null);
    onValidationError?.(null);
    setFileName(file.name);
    setDataSaving(null);
    setPosterFrameFile(null);
    onUploadStart?.();

    // ── Optional client-side transcode (issue #1822) ──────────────────────────
    const uploadFile = await maybeCompress(file);

    // Signature check runs on the file that is actually uploaded.
    const signatureError = await validateFileSignature(uploadFile);
    if (signatureError) {
      setLocalError(signatureError);
      onValidationError?.(signatureError);
      e.target.value = '';
      return;
    }

    // Poster-frame extraction runs on the compressed output.
    setPosterFrameFile(uploadFile);

    const matchesPersisted =
      persistedSession &&
      !canResume &&
      uploadFile.name === persistedSession.filename &&
      uploadFile.size === persistedSession.fileSize;
    const outcome = matchesPersisted
      ? await promptResume(uploadFile)
      : await upload(uploadFile);
    handleUploadResult(outcome.cid, outcome.error);
  };
>>>> REPLACE

<<<<<<< SEARCH
      <div className="relative">
        <input
          id="video-upload-input"
          type="file"
          accept={ACCEPTED_MIME_TYPES.join(',')}
          onChange={handleFileChange}
          disabled={isUploading}
          aria-describedby={
            [errorId, 'video-upload-hint'].filter(Boolean).join(' ') ||
            undefined
          }
          aria-invalid={displayError ? true : undefined}
          className={`w-full bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 text-gray-900 dark:text-white text-sm rounded-lg px-3 py-2 focus:outline-none focus:border-brand-green transition file:mr-4 file:py-1 file:px-4 file:rounded-lg file:border-0 file:bg-brand-green file:text-black file:font-medium hover:file:opacity-90 disabled:opacity-50 ${
            displayError ? 'border-red-500' : ''
          }`}
        />
        {isUploading && (
          <div className="absolute inset-0 bg-white/80 dark:bg-gray-900/80 flex items-center justify-center rounded-lg">
            <div className="flex items-center gap-2 text-brand-green">
              <Spinner size="sm" />
              <span className="text-sm">
                {isProcessing ? 'Processing…' : `Uploading... ${Math.round(progress)}%`}
              </span>
            </div>
          </div>
        )}
      </div>
=======
      <div className="relative">
        <input
          id="video-upload-input"
          type="file"
          accept={ACCEPTED_MIME_TYPES.join(',')}
          onChange={handleFileChange}
          disabled={isBusy}
          aria-describedby={
            [errorId, 'video-upload-hint'].filter(Boolean).join(' ') ||
            undefined
          }
          aria-invalid={displayError ? true : undefined}
          className={`w-full bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 text-gray-900 dark:text-white text-sm rounded-lg px-3 py-2 focus:outline-none focus:border-brand-green transition file:mr-4 file:py-1 file:px-4 file:rounded-lg file:border-0 file:bg-brand-green file:text-black file:font-medium hover:file:opacity-90 disabled:opacity-50 ${
            displayError ? 'border-red-500' : ''
          }`}
        />
        {(isUploading || transcoding) && (
          <div className="absolute inset-0 bg-white/80 dark:bg-gray-900/80 flex items-center justify-center rounded-lg">
            <div className="flex items-center gap-2 text-brand-green">
              <Spinner size="sm" />
              <span className="text-sm">
                {transcoding
                  ? `Compressing… ${transcodeProgress}%`
                  : isProcessing
                    ? 'Processing…'
                    : `Uploading... ${Math.round(progress)}%`}
              </span>
            </div>
          </div>
        )}
      </div>
      <label className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400">
        <input
          type="checkbox"
          checked={uploadOriginal}
          onChange={(e) => setUploadOriginal(e.target.checked)}
          disabled={isBusy}
          className="rounded border-gray-300 dark:border-gray-700"
        />
        Upload original (skip compression)
      </label>
      {dataSaving && (
        <p role="status" className="text-xs text-brand-green">
          Compressed {formatBytes(dataSaving.originalSize)} →{' '}
          {formatBytes(dataSaving.compressedSize)} (saved{' '}
          {Math.round(
            (1 - dataSaving.compressedSize / dataSaving.originalSize) * 100,
          )}
          %)
        </p>
      )}
      {posterFrameFile && (
        <p className="sr-only" data-poster-source={posterFrameFile.name}>
          Poster frame will be extracted from the uploaded file.
        </p>
      )}

  const handleResume = async () => {
    onUploadStart?.();
    const outcome = await resume();
    handleUploadResult(outcome.cid, outcome.error);
  };

  return (
    <div className="space-y-1">
      <label
        htmlFor="video-upload-input"
        className="block text-sm font-medium text-gray-700 dark:text-gray-300"
      >
        {t('highlight_reel')}
      </label>
      <p
        id="video-upload-hint"
        className="text-xs text-gray-500 dark:text-gray-400"
      >
        {t('accepted_formats', {
          formats: ACCEPTED_TYPES_LABEL,
          maxSize: MAX_FILE_SIZE_LABEL,
        })}
      </p>
      {persistedSession && !canResume && !isBusy && (
        <p role="status" className="text-xs text-yellow-500">
          {resumedChunks !== null
            ? t('resume_upload_progress', {
                uploaded: resumedChunks,
                total: persistedSession.totalChunks,
                filename: persistedSession.filename,
              })
            : t('resume_upload', { filename: persistedSession.filename })}
        </p>
      )}
      <div className="relative">
        <input
          id="video-upload-input"
          type="file"
          accept={ACCEPTED_MIME_TYPES.join(',')}
          onChange={handleFileChange}
          disabled={isUploading}
          aria-describedby={
            [errorId, 'video-upload-hint'].filter(Boolean).join(' ') ||
            undefined
          }
          aria-invalid={displayError ? true : undefined}
          className={`w-full bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 text-gray-900 dark:text-white text-sm rounded-lg px-3 py-2 focus:outline-none focus:border-brand-green transition file:mr-4 file:py-1 file:px-4 file:rounded-lg file:border-0 file:bg-brand-green file:text-black file:font-medium hover:file:opacity-90 disabled:opacity-50 ${
            displayError ? 'border-red-500' : ''
          }`}
        />
        {isUploading && (
          <div className="absolute inset-0 bg-white/80 dark:bg-gray-900/80 flex items-center justify-center rounded-lg">
            <div className="flex items-center gap-2 text-brand-green">
              <Spinner size="sm" />
              <span className="text-sm">
                {isProcessing ? 'Processing…' : `Uploading... ${Math.round(progress)}%`}
              </span>
            </div>
          </div>
        )}
      </div>
      {displayError && (
        <p id={errorId} role="alert" className="text-xs text-red-500">
          {displayError}
        </p>
      )}
      {canResume && !isBusy && (
        <button
          type="button"
          onClick={handleResume}
          className="text-xs text-brand-green underline"
        >
          Resume upload
        </button>
      )}
      {fileName && !displayError && (
        <p className="text-xs text-gray-500 dark:text-gray-400">
          Uploaded: {fileName}
        </p>
      )}
      <span className="sr-only" aria-live="polite">
        {progressAnnouncement}
      </span>
    </div>
  );
}
