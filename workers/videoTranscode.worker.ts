// workers/videoTranscode.worker.ts
/// <reference lib="webworker" />

/**
 * Web Worker hosting the client-side video transcoding pipeline.
 *
 * This worker is intentionally self-contained: it must not import from the
 * main bundle (or anything that pulls in React/DOM code) so that it can be
 * lazy-loaded via `new Worker(new URL('./videoTranscode.worker.ts', import.meta.url), { type: 'module' })`
 * without regressing the main bundle size budgets.
 *
 * Protocol (structured-clone messages):
 *   Main -> Worker:
 *     { type: 'transcode', id: string, file: File, options: TranscodeOptions }
 *     { type: 'cancel', id: string }
 *   Worker -> Main:
 *     { type: 'progress', id: string, progress: number, stage: TranscodeStage }
 *     { type: 'done', id: string, blob: Blob, width: number, height: number, duration: number }
 *     { type: 'error', id: string, message: string, code?: string }
 *     { type: 'cancelled', id: string }
 */

export type TranscodeStage =
  | 'probing'
  | 'demuxing'
  | 'decoding'
  | 'encoding'
  | 'muxing'
  | 'finalizing';

export interface TranscodeOptions {
  /** Target max height in pixels (default 720). Width is derived from aspect ratio. */
  maxHeight?: number;
  /** Target video bitrate in bits per second (default 2_500_000). */
  videoBitrate?: number;
  /** Target audio bitrate in bits per second (default 128_000). */
  audioBitrate?: number;
  /** Target frame rate cap (default 30). */
  maxFps?: number;
  /** Prefer H.264 (avc1) codec string. */
  videoCodec?: string;
  /** Prefer AAC audio codec string. */
  audioCodec?: string;
  /** Strip location/udta metadata from the output container. */
  stripMetadata?: boolean;
}

export interface TranscodeRequest {
  type: 'transcode';
  id: string;
  file: File;
  options?: TranscodeOptions;
}

export interface CancelRequest {
  type: 'cancel';
  id: string;
}

export type WorkerRequest = TranscodeRequest | CancelRequest;

export interface ProgressMessage {
  type: 'progress';
  id: string;
  progress: number; // 0..100
  stage: TranscodeStage;
}

export interface DoneMessage {
  type: 'done';
  id: string;
  blob: Blob;
  width: number;
  height: number;
  duration: number;
}

export interface ErrorMessage {
  type: 'error';
  id: string;
  message: string;
  code?: string;
}

export interface CancelledMessage {
  type: 'cancelled';
  id: string;
}

export type WorkerResponse =
  | ProgressMessage
  | DoneMessage
  | ErrorMessage
  | CancelledMessage;

const DEFAULT_OPTIONS: Required<TranscodeOptions> = {
  maxHeight: 720,
  videoBitrate: 2_500_000,
  audioBitrate: 128_000,
  maxFps: 30,
  videoCodec: 'avc1.4d0028', // H.264 Main profile, level 4.0
  audioCodec: 'mp4a.40.2', // AAC-LC
  stripMetadata: true,
};

/** Tracks in-flight jobs so cancellation can be requested from the main thread. */
const activeJobs = new Map<string, { cancelled: boolean }>();

function post(message: WorkerResponse): void {
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(message);
}

function postProgress(
  id: string,
  progress: number,
  stage: TranscodeStage,
): void {
  const clamped = Math.max(0, Math.min(100, Math.round(progress)));
  post({ type: 'progress', id, progress: clamped, stage });
}

class CancelledError extends Error {
  constructor() {
    super('Transcode cancelled');
    this.name = 'CancelledError';
  }
}

function throwIfCancelled(job: { cancelled: boolean }): void {
  if (job.cancelled) throw new CancelledError();
}

/**
 * Compute target dimensions preserving aspect ratio, never upscaling.
 */
function computeTargetSize(
  srcWidth: number,
  srcHeight: number,
  maxHeight: number,
): { width: number; height: number } {
  if (!srcWidth || !srcHeight) {
    return { width: 1280, height: maxHeight };
  }
  if (srcHeight <= maxHeight) {
    // Even dimensions are required by most H.264 encoders.
    return {
      width: srcWidth - (srcWidth % 2),
      height: srcHeight - (srcHeight % 2),
    };
  }
  const scale = maxHeight / srcHeight;
  const width = Math.max(2, Math.round(srcWidth * scale));
  const height = Math.max(2, Math.round(srcHeight * scale));
  return {
    width: width - (width % 2),
    height: height - (height % 2),
  };
}

/**
 * Probe basic metadata (dimensions, duration) using a hidden video element
 * created via OffscreenCanvas-friendly APIs where available. In a worker we
 * cannot use HTMLVideoElement, so we rely on the demuxer (mp4box) or a
 * lightweight MP4 box parser for dimensions/duration.
 */
interface ProbeResult {
  width: number;
  height: number;
  duration: number;
  hasAudio: boolean;
}

function readUint32(view: DataView, offset: number): number {
  return view.getUint32(offset, false);
}

/**
 * Minimal MP4 box walker to extract tkhd dimensions and mvhd duration.
 * This avoids loading mp4box.js just for probing and keeps the worker light.
 */
function probeMp4(buffer: ArrayBuffer): ProbeResult {
  const view = new DataView(buffer);
  const length = buffer.byteLength;
  let offset = 0;
  let width = 0;
  let height = 0;
  let duration = 0;
  let hasAudio = false;

  const readType = (pos: number): string =>
    String.fromCharCode(
      view.getUint8(pos),
      view.getUint8(pos + 1),
      view.getUint8(pos + 2),
      view.getUint8(pos + 3),
    );

  const walk = (start: number, end: number, depth: number): void => {
    let pos = start;
    while (pos + 8 <= end) {
      let size = readUint32(view, pos);
      const type = readType(pos + 4);
      let headerSize = 8;
      if (size === 1) {
        // 64-bit size
        if (pos + 16 > end) break;
        const hi = readUint32(view, pos + 8);
        const lo = readUint32(view, pos + 12);
        size = hi * 2 ** 32 + lo;
        headerSize = 16;
      } else if (size === 0) {
        size = end - pos;
      }
      if (size < headerSize || pos + size > end) break;

      const bodyStart = pos + headerSize;
      const bodyEnd = pos + size;

      if (type === 'moov' || type === 'trak' || type === 'mdia') {
        if (depth < 6) walk(bodyStart, bodyEnd, depth + 1);
      } else if (type === 'mvhd') {
        const version = view.getUint8(bodyStart);
        if (version === 1) {
          const timescale = readUint32(view, bodyStart + 20);
          const hi = readUint32(view, bodyStart + 24);
          const lo = readUint32(view, bodyStart + 28);
          const dur = hi * 2 ** 32 + lo;
          if (timescale) duration = dur / timescale;
        } else {
          const timescale = readUint32(view, bodyStart + 12);
          const dur = readUint32(view, bodyStart + 16);
          if (timescale) duration = dur / timescale;
        }
      } else if (type === 'tkhd') {
        const version = view.getUint8(bodyStart);
        // width/height are the last 8 bytes of tkhd (16.16 fixed point)
        const whOffset = bodyEnd - 8;
        if (whOffset + 8 <= bodyEnd) {
          const w = readUint32(view, whOffset) / 65536;
          const h = readUint32(view, whOffset + 4) / 65536;
          if (w > width) width = w;
          if (h > height) height = h;
        }
        void version;
      } else if (type === 'hdlr') {
        // handler type at bodyStart + 8
        if (bodyStart + 12 <= bodyEnd) {
          const handler = readType(bodyStart + 8);
          if (handler === 'soun') hasAudio = true;
        }
      }

      pos += size;
    }
  };

  walk(0, length, 0);

  return {
    width: Math.round(width) || 1280,
    height: Math.round(height) || 720,
    duration: duration || 0,
    hasAudio,
  };
}

/**
 * Capability check for WebCodecs in this worker context.
 */
function hasWebCodecs(): boolean {
  return (
    typeof (self as unknown as { VideoEncoder?: unknown }).VideoEncoder ===
      'function' &&
    typeof (self as unknown as { VideoDecoder?: unknown }).VideoDecoder ===
      'function' &&
    typeof (self as unknown as { VideoFrame?: unknown }).VideoFrame ===
      'function'
  );
}

/**
 * WebCodecs-based transcode path.
 *
 * NOTE: A full WebCodecs pipeline requires demuxing (mp4box.js) and muxing
 * (e.g. mp4-muxer). Those libraries are dynamically imported here so they are
 * only fetched when the worker actually runs, never in the main bundle.
 * If they are unavailable, we throw a specific error so the caller can fall
 * back to ffmpeg.wasm or the original file.
 */
async function transcodeWithWebCodecs(
  id: string,
  file: File,
  options: Required<TranscodeOptions>,
  job: { cancelled: boolean },
): Promise<DoneMessage> {
  if (!hasWebCodecs()) {
    throw Object.assign(new Error('WebCodecs not supported'), {
      code: 'WEBCODECS_UNSUPPORTED',
    });
  }

  postProgress(id, 2, 'probing');
  const buffer = await file.arrayBuffer();
  throwIfCancelled(job);

  const probe = probeMp4(buffer);
  const target = computeTargetSize(probe.width, probe.height, options.maxHeight);

  // Dynamically load demux/mux libraries. These are optional dependencies;
  // if they fail to load we surface a fallback signal.
  let Mp4Demuxer: unknown;
  let Muxer: unknown;
  try {
    // @ts-expect-error - optional dependency, resolved at runtime when installed
    const demuxMod = await import(/* webpackChunkName: "mp4box" */ 'mp4box');
    Mp4Demuxer = demuxMod;
    // @ts-expect-error - optional dependency, resolved at runtime when installed
    const muxMod = await import(/* webpackChunkName: "mp4-muxer" */ 'mp4-muxer');
    Muxer = muxMod;
  } catch {
    throw Object.assign(
      new Error('WebCodecs demux/mux libraries unavailable'),
      { code: 'WEBCODECS_DEPS_MISSING' },
    );
  }
  throwIfCancelled(job);

  if (!Mp4Demuxer || !Muxer) {
    throw Object.assign(new Error('WebCodecs demux/mux unavailable'), {
      code: 'WEBCODECS_DEPS_MISSING',
    });
  }

  // The heavy lifting (decode -> scale -> encode -> mux) is delegated to the
  // shared pipeline in lib/videoTranscode.ts when available. Because the
  // worker must stay self-contained and that module may pull in browser-only
  // helpers, we import it dynamically here.
  try {
    // @ts-expect-error - resolved at runtime; keeps worker self-contained
    const pipeline = await import(/* webpackChunkName: "video-transcode" */ '../lib/videoTranscode');
    if (typeof pipeline.runWebCodecsPipeline === 'function') {
      const result = await pipeline.runWebCodecsPipeline({
        buffer,
        probe,
        target,
        options,
        onProgress: (p: number, stage: TranscodeStage) => {
          throwIfCancelled(job);
          postProgress(id, p, stage);
        },
        isCancelled: () => job.cancelled,
      });
      throwIfCancelled(job);
      postProgress(id, 100, 'finalizing');
      return {
        type: 'done',
        id,
        blob: result.blob,
        width: result.width,
        height: result.height,
        duration: result.duration,
      };
    }
  } catch (err) {
    if (err instanceof CancelledError) throw err;
    // Fall through to error so caller can decide on ffmpeg fallback.
    throw Object.assign(
      new Error(
        err instanceof Error ? err.message : 'WebCodecs pipeline failed',
      ),
      { code: 'WEBCODECS_PIPELINE_FAILED' },
    );
  }

  throw Object.assign(new Error('WebCodecs pipeline not implemented'), {
    code: 'WEBCODECS_PIPELINE_MISSING',
  });
}

/**
 * ffmpeg.wasm fallback path. Lazy-loaded only when WebCodecs is unavailable
 * or fails. This is heavy (~25 MB) and must never be part of the main bundle.
 */
async function transcodeWithFfmpeg(
  id: string,
  file: File,
  options: Required<TranscodeOptions>,
  job: { cancelled: boolean },
): Promise<DoneMessage> {
  postProgress(id, 2, 'probing');

  let ffmpegMod: {
    FFmpeg?: new () => {
      load: (opts?: Record<string, unknown>) => Promise<boolean>;
      writeFile: (name: string, data: Uint8Array) => Promise<boolean>;
      exec: (args: string[]) => Promise<number>;
      readFile: (name: string) => Promise<Uint8Array | string>;
      deleteFile: (name: string) => Promise<boolean>;
      terminate: () => void;
      on: (event: string, cb: (data: unknown) => void) => void;
    };
  };
  try {
    // @ts-expect-error - optional dependency, resolved at runtime when installed
    ffmpegMod = await import(/* webpackChunkName: "ffmpeg-wasm" */ '@ffmpeg/ffmpeg');
  } catch {
    throw Object.assign(new Error('ffmpeg.wasm unavailable'), {
      code: 'FFMPEG_UNAVAILABLE',
    });
  }
  throwIfCancelled(job);

  const FFmpegCtor = ffmpegMod.FFmpeg;
  if (!FFmpegCtor) {
    throw Object.assign(new Error('ffmpeg.wasm unavailable'), {
      code: 'FFMPEG_UNAVAILABLE',
    });
  }

  const ffmpeg = new FFmpegCtor();
  ffmpeg.on('progress', (data: unknown) => {
    if (job.cancelled) return;
    const ratio =
      typeof data === 'object' && data !== null && 'progress' in data
        ? Number((data as { progress?: number }).progress)
        : NaN;
    if (Number.isFinite(ratio)) {
      postProgress(id, 5 + ratio * 90, 'encoding');
    }
  });

  await ffmpeg.load();
  throwIfCancelled(job);

  const inputName = 'input.mp4';
  const outputName = 'output.mp4';
  const bytes = new Uint8Array(await file.arrayBuffer());
  await ffmpeg.writeFile(inputName, bytes);
  throwIfCancelled(job);

  const args = [
    '-i',
    inputName,
    '-vf',
    `scale=-2:'min(${options.maxHeight},ih)'`,
    '-r',
    String(options.maxFps),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-b:v',
    String(options.videoBitrate),
    '-maxrate',
    String(Math.round(options.videoBitrate * 1.5)),
    '-bufsize',
    String(options.videoBitrate * 2),
    '-c:a',
    'aac',
    '-b:a',
    String(options.audioBitrate),
    '-movflags',
    '+faststart',
  ];
  if (options.stripMetadata) {
    args.push('-map_metadata', '-1');
  }
  args.push(outputName);

  postProgress(id, 5, 'encoding');
  await ffmpeg.exec(args);
  throwIfCancelled(job);

  postProgress(id, 96, 'muxing');
  const out = await ffmpeg.readFile(outputName);
  const outBytes =
    typeof out === 'string' ? new TextEncoder().encode(out) : out;
  const blob = new Blob([outBytes], { type: 'video/mp4' });

  try {
    await ffmpeg.deleteFile(inputName);
    await ffmpeg.deleteFile(outputName);
  } catch {
    // best-effort cleanup
  }
  ffmpeg.terminate();

  throwIfCancelled(job);
  postProgress(id, 100, 'finalizing');

  // Dimensions are not directly available from ffmpeg.wasm here; probe output.
  let width = 0;
  let height = 0;
  let duration = 0;
  try {
    const probe = probeMp4(
      outBytes.buffer.slice(
        outBytes.byteOffset,
        outBytes.byteOffset + outBytes.byteLength,
      ) as ArrayBuffer,
    );
    width = probe.width;
    height = probe.height;
    duration = probe.duration;
  } catch {
    // ignore probe failure
  }

  return { type: 'done', id, blob, width, height, duration };
}

async function handleTranscode(req: TranscodeRequest): Promise<void> {
  const { id, file } = req;
  const options: Required<TranscodeOptions> = {
    ...DEFAULT_OPTIONS,
    ...(req.options ?? {}),
  };
  const job = { cancelled: false };
  activeJobs.set(id, job);

  try {
    postProgress(id, 0, 'probing');

    let result: DoneMessage;
    try {
      result = await transcodeWithWebCodecs(id, file, options, job);
    } catch (err) {
      if (err instanceof CancelledError) throw err;
      // Fall back to ffmpeg.wasm when WebCodecs is unsupported or fails.
      result = await transcodeWithFfmpeg(id, file, options, job);
    }

    throwIfCancelled(job);
    post(result);
  } catch (err) {
    if (err instanceof CancelledError || job.cancelled) {
      post({ type: 'cancelled', id });
    } else {
      const message =
        err instanceof Error ? err.message : 'Unknown transcode error';
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: string }).code)
          : undefined;
      post({ type: 'error', id, message, code });
    }
  } finally {
    activeJobs.delete(id);
  }
}

self.onmessage = (event: MessageEvent<WorkerRequest>): void => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;

  if (data.type === 'transcode') {
    void handleTranscode(data);
  } else if (data.type === 'cancel') {
    const job = activeJobs.get(data.id);
    if (job) job.cancelled = true;
  }
};

export {};