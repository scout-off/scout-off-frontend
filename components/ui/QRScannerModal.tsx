'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import Modal from './Modal';
import { parsePlayerProfileQr } from '@/lib/qrProfileLink';

interface QRScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type ScanState = 'starting' | 'scanning' | 'error';

/** Minimal shape of the native BarcodeDetector we rely on. */
interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<Array<{ rawValue: string }>>;
}

interface BarcodeDetectorCtor {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
}

function getBarcodeDetector(): BarcodeDetectorCtor | null {
  const ctor = (
    window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }
  ).BarcodeDetector;
  return typeof ctor === 'function' ? ctor : null;
}

/**
 * Opens the device camera and scans a QR code. A valid ScoutOff player-profile
 * QR navigates straight to that profile; anything else shows an inline error
 * and keeps scanning.
 */
export default function QRScannerModal({
  isOpen,
  onClose,
}: QRScannerModalProps) {
  const t = useTranslations('common');
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const frameRef = useRef<number | null>(null);
  const handledRef = useRef(false);

  // Keep the latest callbacks in refs so the camera effect below does not
  // restart whenever the parent passes a new `onClose` identity or translations
  // reload (which would tear down and re-request the camera stream).
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const tRef = useRef(t);
  tRef.current = t;

  const [state, setState] = useState<ScanState>('starting');
  const [error, setError] = useState<string | null>(null);

  const stopCamera = useCallback(() => {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  // ── Start / stop the camera with the modal lifecycle ──────────────────────
  useEffect(() => {
    if (!isOpen) {
      stopCamera();
      handledRef.current = false;
      setState('starting');
      setError(null);
      return;
    }

    let cancelled = false;

    async function start() {
      const Detector = getBarcodeDetector();
      if (!Detector || !navigator.mediaDevices?.getUserMedia) {
        setState('error');
        setError(tRef.current('qr_scan_unsupported'));
        return;
      }

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
          audio: false,
        });
      } catch {
        if (cancelled) return;
        setState('error');
        setError(tRef.current('qr_scan_permission_denied'));
        return;
      }

      if (cancelled) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        try {
          await video.play();
        } catch {
          /* autoplay rejection is non-fatal — the frame loop still reads it */
        }
      }

      // The modal may have closed while play() was pending; do not start the
      // frame loop or update state after teardown.
      if (cancelled) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      // Clear any error left over from a previous failed attempt before
      // showing the live preview again.
      setError(null);
      setState('scanning');
      const detector = new Detector({ formats: ['qr_code'] });

      const tick = async () => {
        if (cancelled || handledRef.current) return;
        const el = videoRef.current;
        if (el && el.readyState >= 2) {
          try {
            const codes = await detector.detect(el);
            const raw = codes[0]?.rawValue;
            if (raw) {
              const parsed = parsePlayerProfileQr(
                raw,
                window.location.origin,
              );
              if (parsed) {
                handledRef.current = true;
                stopCamera();
                onCloseRef.current();
                router.push(parsed.path);
                return;
              }
              const invalidMessage = tRef.current('qr_scan_invalid');
              // Only update state when the message changes; this loop runs on
              // every animation frame, so an unconditional setError would
              // re-render continuously while an unrelated QR stays in view.
              setError((previous) =>
                previous === invalidMessage ? previous : invalidMessage,
              );
            }
          } catch {
            /* transient decode failure — keep scanning */
          }
        }
        frameRef.current = requestAnimationFrame(() => {
          void tick();
        });
      };

      frameRef.current = requestAnimationFrame(() => {
        void tick();
      });
    }

    void start();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [isOpen, router, stopCamera]);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t('scan_qr')}>
      <div className="flex flex-col items-center gap-4">
        {state === 'error' ? (
          <p role="alert" className="text-sm text-red-400 text-center">
            {error}
          </p>
        ) : (
          <>
            {/* eslint-disable-next-line jsx-a11y/media-has-caption -- live camera preview, no audio track */}
            <video
              ref={videoRef}
              playsInline
              muted
              aria-label={t('qr_scan_preview')}
              className="w-full max-w-xs aspect-square rounded-lg bg-black object-cover"
            />
            <p className="text-xs text-gray-500 dark:text-gray-400 text-center">
              {t('qr_scan_hint')}
            </p>
            {error && (
              <p role="alert" className="text-sm text-red-400 text-center">
                {error}
              </p>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
