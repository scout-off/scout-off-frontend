/**
 * Client-side highlight video transcoder (issue #1822).
 *
 * Compresses/downscales highlight videos to a sensible upload profile
 * (720p H.264/AAC, target bitrate) before the chunked upload runs.
 *
 * Design notes:
 *  - Primary path: WebCodecs (VideoEncoder/VideoDecoder) + mp4box.js demux/mux.
 *  - Fallback path: @ffmpeg/ffmpeg, *dynamically* imported only when WebCodecs
 *    is unavailable or fails, so it never lands in the main bundle.
 *  - Everything heavy runs inside a Web Worker to keep the UI responsive.
 *  - On any unsupported browser or error we resolve to the original file so
 *    the upload proceeds unchanged.
 *  - This module is intentionally free of React so it can be unit tested.
 */

export interface TranscodeProfile {
  /** Target maximum height in pixels (width is derived from aspect ratio). */
  maxHeight: number;
  /** Target video bitrate in bits per second. */
  videoBitrate: number;
  /** Target audio bitrate in bits per second. */
  audioBitrate: number;
  /** Target frame rate cap. */
  maxFps: number;
  /** Container/codec label used for diagnostics. */
  label: string;
}

export const DEFAULT_TRANSCODE_PROFILE: TranscodeProfile = {
  maxHeight: 720,
  videoBitrate: 2_500_000,
  audioBitrate: 128_000,
  maxFps: 30,
  label: '720p-h264-aac',
};

export interface TranscodeCapabilities {
  /** WebCodecs VideoEncoder/VideoDecoder are available in this environment. */
  webCodecs: boolean;
  /** mp4box.js is available (bundled or dynamically importable). */
  mp4box: boolean;
  /** The ffmpeg.wasm fallback can be used (lazy-loaded). */
  ffmpegFallback: boolean;
  /** Web Workers are available. */
  worker: boolean;
  /** True when at least one transcode path can run. */
  canTranscode: boolean;
  /** Human readable reason when canTranscode is false. */
  reason?: string;
}

export interface TranscodeProgress {
  /** 0..1 overall progress. */
  ratio: number;
  /** Coarse phase label for UI display. */
  phase: 'probing' | 'demuxing' | 'decoding' | 'encoding' | 'muxing' | 'finalizing';
}

export interface TranscodeResult {
  /** The blob to upload. Equals the original file when transcoding was skipped. */
  blob: Blob;
  /** True when the returned blob is the transcoded output. */
  transcoded: boolean;
  /** Estimated bytes saved (original size - output size), never negative. */
  bytesSaved: number;
  /** Original input size in bytes. */
  originalSize: number;
  /** Output size in bytes. */
  outputSize: number;
  /** Reason transcoding was skipped, when transcoded is false. */
  skippedReason?: string;
}

export interface TranscodeOptions {
  profile?: TranscodeProfile;
  /** Called with coarse progress updates. */
  onProgress?: (progress: TranscodeProgress) => void;
  /** Abort signal to cancel an in-flight transcode. */
  signal?: AbortSignal;
  /** Force skipping transcoding (e.g. "Upload original"). */
  skip?: boolean;
}

/* -------------------------------------------------------------------------- */
/* Capability detection                                                       */
/* -------------------------------------------------------------------------- */

type GlobalLike = Record<string, unknown>;

function getGlobal(): GlobalLike {
  if (typeof globalThis !== 'undefined') return globalThis as GlobalLike;
  if (typeof self !== 'undefined') return self as unknown as GlobalLike;
  if (typeof window !== 'undefined') return window as unknown as GlobalLike;
  return {};
}

/**
 * Detect whether WebCodecs video encode/decode is usable.
 * Exported for unit testing with an injectable global.
 */
export function detectWebCodecs(scope: GlobalLike = getGlobal()): boolean {
  const VideoEncoderCtor = scope['VideoEncoder'];
  const VideoDecoderCtor = scope['VideoDecoder'];
  const VideoFrameCtor = scope['VideoFrame'];
  if (
    typeof VideoEncoderCtor !== 'function' ||
    typeof VideoDecoderCtor !== 'function' ||
    typeof VideoFrameCtor !== 'function'
  ) {
    return false;
  }
  // Some browsers expose the constructors but not the static support probe.
  const encoder = VideoEncoderCtor as unknown as {
    isConfigSupported?: (config: unknown) => Promise<{ supported?: boolean }>;
  };
  return typeof encoder.isConfigSupported === 'function';
}

/**
 * Detect whether mp4box.js is available. We accept either a global injected by
 * a loader or the ability to dynamically import the module.
 */
export function detectMp4box(scope: GlobalLike = getGlobal()): boolean {
  if (scope['MP4Box'] && typeof scope['MP4Box'] === 'object') return true;
  // Dynamic import capability is assumed when a module loader exists.
  return typeof scope['importScripts'] === 'function' || typeof scope['fetch'] === 'function';
}

/**
 * Detect whether the ffmpeg.wasm fallback can be used. We only check for the
 * primitives it needs (WebAssembly + Worker + fetch); the heavy module itself
 * is never imported here.
 */
export function detectFfmpegFallback(scope: GlobalLike = getGlobal()): boolean {
  const hasWasm = typeof scope['WebAssembly'] === 'object' && scope['WebAssembly'] !== null;
  const hasWorker = typeof scope['Worker'] === 'function';
  const hasFetch = typeof scope['fetch'] === 'function';
  return hasWasm && hasWorker && hasFetch;
}

/**
 * Aggregate capability detection. Exported for unit testing.
 */
export function detectTranscodeCapabilities(
  scope: GlobalLike = getGlobal(),
): TranscodeCapabilities {
  const webCodecs = detectWebCodecs(scope);
  const mp4box = detectMp4box(scope);
  const ffmpegFallback = detectFfmpegFallback(scope);
  const worker = typeof scope['Worker'] === 'function';

  const webCodecsPath = webCodecs && mp4box && worker;
  const canTranscode = webCodecsPath || ffmpegFallback;

  let reason: string | undefined;
  if (!canTranscode) {
    if (!worker) {
      reason = 'Web Workers are not available in this browser.';
    } else if (!webCodecs && !ffmpegFallback) {
      reason = 'Neither WebCodecs nor the ffmpeg.wasm fallback is available.';
    } else {
      reason = 'Transcoding is not supported in this browser.';
    }
  }

  return {
    webCodecs,
    mp4box,
    ffmpegFallback,
    worker,
    canTranscode,
    reason,
  };
}

/* -------------------------------------------------------------------------- */
/* Worker source                                                              */
/* -------------------------------------------------------------------------- */

/**
 * The worker is created from a Blob URL so it stays self-contained and does
 * not require a separate build entry. It implements:
 *   - WebCodecs + mp4box.js path (primary)
 *   - ffmpeg.wasm fallback (lazy dynamic import)
 *   - MP4 udta/location metadata stripping
 *
 * The worker communicates via postMessage:
 *   in:  { type: 'transcode', file: File, profile: TranscodeProfile }
 *   out: { type: 'progress', ratio, phase }
 *        { type: 'done', buffer: ArrayBuffer, mimeType: string }
 *        { type: 'error', message: string }
 */
const WORKER_SOURCE = `
/* eslint-disable no-restricted-globals */
self.onmessage = async function (event) {
  var data = event.data || {};
  if (data.type !== 'transcode') return;

  var file = data.file;
  var profile = data.profile || {};

  function postProgress(ratio, phase) {
    self.postMessage({ type: 'progress', ratio: ratio, phase: phase });
  }

  try {
    var result = await runTranscode(file, profile, postProgress);
    self.postMessage(
      { type: 'done', buffer: result.buffer, mimeType: result.mimeType },
      [result.buffer]
    );
  } catch (err) {
    self.postMessage({
      type: 'error',
      message: err && err.message ? err.message : String(err),
    });
  }
};

async function runTranscode(file, profile, postProgress) {
  postProgress(0, 'probing');

  // Primary path: WebCodecs + mp4box.js.
  if (typeof VideoEncoder === 'function' && typeof VideoDecoder === 'function') {
    try {
      return await transcodeWithWebCodecs(file, profile, postProgress);
    } catch (webCodecsErr) {
      // Fall through to ffmpeg.wasm.
      postProgress(0, 'probing');
    }
  }

  // Fallback path: lazy-load ffmpeg.wasm only when needed.
  return await transcodeWithFfmpeg(file, profile, postProgress);
}

/* ----------------------------- WebCodecs path ---------------------------- */

async function transcodeWithWebCodecs(file, profile, postProgress) {
  var MP4Box = await loadMp4Box();
  var arrayBuffer = await file.arrayBuffer();

  postProgress(0.05, 'demuxing');

  var mp4File = MP4Box.createFile();
  var trackInfo = { video: null, audio: null };
  var samples = { video: [], audio: [] };

  mp4File.onReady = function (info) {
    for (var i = 0; i < info.tracks.length; i++) {
      var track = info.tracks[i];
      if (track.type === 'video' && !trackInfo.video) {
        trackInfo.video = track;
      } else if (track.type === 'audio' && !trackInfo.audio) {
        trackInfo.audio = track;
      }
    }
  };

  mp4File.onSamples = function (trackId, user, trackSamples) {
    for (var i = 0; i < trackSamples.length; i++) {
      var s = trackSamples[i];
      if (trackInfo.video && trackId === trackInfo.video.id) {
        samples.video.push(s);
      } else if (trackInfo.audio && trackId === trackInfo.audio.id) {
        samples.audio.push(s);
      }
    }
  };

  mp4File.appendBuffer(arrayBuffer);
  mp4File.flush();

  if (!trackInfo.video) {
    throw new Error('No video track found');
  }

  var videoTrack = trackInfo.video;
  var srcWidth = videoTrack.video ? videoTrack.video.width : 1280;
  var srcHeight = videoTrack.video ? videoTrack.video.height : 720;
  var maxHeight = profile.maxHeight || 720;
  var scale = Math.min(1, maxHeight / srcHeight);
  var dstWidth = Math.max(2, Math.round((srcWidth * scale) / 2) * 2);
  var dstHeight = Math.max(2, Math.round((srcHeight * scale) / 2) * 2);

  // Extract samples for both tracks.
  if (trackInfo.video) {
    mp4File.setExtractionOptions(trackInfo.video.id, null, { nbSamples: 1000 });
  }
  if (trackInfo.audio) {
    mp4File.setExtractionOptions(trackInfo.audio.id, null, { nbSamples: 1000 });
  }
  mp4File.start();

  // Re-parse to trigger sample extraction.
  var mp4File2 = MP4Box.createFile();
  mp4File2.onReady = function () {};
  mp4File2.onSamples = function (trackId, user, trackSamples) {
    for (var i = 0; i < trackSamples.length; i++) {
      var s = trackSamples[i];
      if (trackInfo.video && trackId === trackInfo.video.id) {
        samples.video.push(s);
      } else if (trackInfo.audio && trackId === trackInfo.audio.id) {
        samples.audio.push(s);
      }
    }
  };
  mp4File2.appendBuffer(arrayBuffer);
  mp4File2.flush();
  if (trackInfo.video) {
    mp4File2.setExtractionOptions(trackInfo.video.id, null, { nbSamples: 1000 });
  }
  if (trackInfo.audio) {
    mp4File2.setExtractionOptions(trackInfo.audio.id, null, { nbSamples: 1000 });
  }
  mp4File2.start();

  if (!samples.video.length) {
    throw new Error('No video samples extracted');
  }

  postProgress(0.15, 'decoding');

  // Decode video samples.
  var decoderConfig = {
    codec: videoTrack.codec,
    codedWidth: srcWidth,
    codedHeight: srcHeight,
    description: getAvcDescription(mp4File2, videoTrack),
  };

  var decoderSupported = await VideoDecoder.isConfigSupported(decoderConfig);
  if (!decoderSupported.supported) {
    throw new Error('VideoDecoder config not supported: ' + videoTrack.codec);
  }

  var decoder = new VideoDecoder({
    output: function (frame) {
      decodedFrames.push(frame);
    },
    error: function (e) {
      decodeError = e;
    },
  });
  decoder.configure(decoderConfig);

  var decodedFrames = [];
  var decodeError = null;

  for (var i = 0; i < samples.video.length; i++) {
    var sample = samples.video[i];
    var chunk = new EncodedVideoChunk({
      type: sample.is_sync ? 'key' : 'delta',
      timestamp: (sample.cts / sample.timescale) * 1e6,
      duration: (sample.duration / sample.timescale) * 1e6,
      data: sample.data,
    });
    decoder.decode(chunk);
    if (i % 30 === 0) {
      postProgress(0.15 + 0.25 * (i / samples.video.length), 'decoding');
    }
  }
  await decoder.flush();
  decoder.close();

  if (decodeError) {
    throw decodeError;
  }

  postProgress(0.4, 'encoding');

  // Encode to H.264.
  var encoderConfig = {
    codec: 'avc1.42001f',
    width: dstWidth,
    height: dstHeight,
    bitrate: profile.videoBitrate || 2500000,
    framerate: profile.maxFps || 30,
    avc: { format: 'avc' },
  };

  var encoderSupported = await VideoEncoder.isConfigSupported(encoderConfig);
  if (!encoderSupported.supported) {
    throw new Error('VideoEncoder config not supported');
  }

  var encodedChunks = [];
  var encodeError = null;

  var encoder = new VideoEncoder({
    output: function (chunk, meta) {
      encodedChunks.push({ chunk: chunk, meta: meta });
    },
    error: function (e) {
      encodeError = e;
    },
  });
  encoder.configure(encoderConfig);

  var frameIndex = 0;
  for (var j = 0; j < decodedFrames.length; j++) {
    var frame = decodedFrames[j];
    // Downscale via OffscreenCanvas if needed.
    var outFrame = frame;
    if (dstWidth !== srcWidth || dstHeight !== srcHeight) {
      var canvas = new OffscreenCanvas(dstWidth, dstHeight);
      var ctx = canvas.getContext('2d');
      ctx.drawImage(frame, 0, 0, dstWidth, dstHeight);
      outFrame = new VideoFrame(canvas, {
        timestamp: frame.timestamp,
        duration: frame.duration,
      });
      frame.close();
    }
    encoder.encode(outFrame, { keyFrame: frameIndex % 60 === 0 });
    if (outFrame !== frame) {
      outFrame.close();
    }
    frameIndex++;
    if (j % 30 === 0) {
      postProgress(0.4 + 0.35 * (j / decodedFrames.length), 'encoding');
    }
  }
  await encoder.flush();
  encoder.close();

  if (encodeError) {
    throw encodeError;
  }

  postProgress(0.8, 'muxing');

  // Mux encoded video chunks into an MP4 using mp4box.js.
  var muxedBuffer = muxMp4(MP4Box, encodedChunks, dstWidth, dstHeight, profile);

  postProgress(0.95, 'finalizing');

  // Strip udta/location metadata.
  var cleaned = stripMp4Metadata(muxedBuffer);

  return { buffer: cleaned, mimeType: 'video/mp4' };
}

function getAvcDescription(mp4File, track) {
  try {
    var trak = mp4File.getTrackById(track.id);
    if (!trak) return undefined;
    var entries = trak.mdia.minf.stbl.stsd.entries;
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      if (entry.avcC) {
        var stream = new MP4Box.DataStream(undefined, 0, MP4Box.DataStream.BIG_ENDIAN);
        entry.avcC.write(stream);
        return new Uint8Array(stream.buffer, 8);
      }
    }
  } catch (e) {
    return undefined;
  }
  return undefined;
}

function muxMp4(MP4Box, encodedChunks, width, height, profile) {
  var muxFile = MP4Box.createFile();
  var videoTrack = muxFile.addTrack({
    timescale: 1000,
    width: width,
    height: height,
    avcDecoderConfigRecord: encodedChunks.length && encodedChunks[0].meta
      ? encodedChunks[0].meta.decoderConfig.description
      : undefined,
  });

  var timescale = 1000;
  for (var i = 0; i < encodedChunks.length; i++) {
    var item = encodedChunks[i];
    var chunk = item.chunk;
    var data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    var duration = chunk.duration || (1000 / (profile.maxFps || 30));
    muxFile.addSample(videoTrack, data, {
      duration: Math.round((duration / 1e6) * timescale),
      dts: Math.round((chunk.timestamp / 1e6) * timescale),
      cts: Math.round((chunk.timestamp / 1e6) * timescale),
      is_sync: chunk.type === 'key',
    });
  }

  var stream = new MP4Box.DataStream(undefined, 0, MP4Box.DataStream.BIG_ENDIAN);
  muxFile.write(stream);
  return stream.buffer;
}

function stripMp4Metadata(buffer) {
  // Remove udta boxes (which may contain location/EXIF metadata) from the MP4.
  var bytes = new Uint8Array(buffer);
  var result = [];
  var offset = 0;

  function readBoxHeader(pos) {
    if (pos + 8 > bytes.length) return null;
    var size = (bytes[pos] << 24) | (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3];
    size = size >>> 0;
    var type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    var headerSize = 8;
    if (size === 1) {
      // 64-bit size.
      if (pos + 16 > bytes.length) return null;
      var hi = (bytes[pos + 8] << 24) | (bytes[pos + 9] << 16) | (bytes[pos + 10] << 8) | bytes[pos + 11];
      var lo = (bytes[pos + 12] << 24) | (bytes[pos + 13] << 16) | (bytes[pos + 14] << 8) | bytes[pos + 15];
      size = hi * 4294967296 + (lo >>> 0);
      headerSize = 16;
    }
    if (size === 0) size = bytes.length - pos;
    return { size: size, type: type, headerSize: headerSize };
  }

  function processBoxes(start, end, depth) {
    var pos = start;
    while (pos < end) {
      var header = readBoxHeader(pos);
      if (!header || header.size < header.headerSize) break;
      var boxEnd = Math.min(pos + header.size, end);
      if (header.type === 'udta') {
        // Skip udta entirely.
        pos = boxEnd;
        continue;
      }
      if (header.type === 'moov' || header.type === 'trak' || header.type === 'mdia' || header.type === 'minf' || header.type === 'stbl') {
        // Recurse into container boxes.
        var innerStart = pos + header.headerSize;
        var innerBytes = [];
        var innerResult = processBoxesToArray(innerStart, boxEnd, depth + 1);
        var newSize = header.headerSize + innerResult.length;
        var newHeader = new Uint8Array(header.headerSize);
        newHeader.set(bytes.subarray(pos, pos + header.headerSize));
        // Update size field.
        newHeader[0] = (newSize >>> 24) & 0xff;
        newHeader[1] = (newSize >>> 16) & 0xff;
        newHeader[2] = (newSize >>> 8) & 0xff;
        newHeader[3] = newSize & 0xff;
        result.push(newHeader);
        result.push(innerResult);
        pos = boxEnd;
        continue;
      }
      result.push(bytes.subarray(pos, boxEnd));
      pos = boxEnd;
    }
  }

  function processBoxesToArray(start, end, depth) {
    var saved = result;
    result = [];
    processBoxes(start, end, depth);
    var out = result;
    result = saved;
    var total = 0;
    for (var i = 0; i < out.length; i++) total += out[i].length;
    var merged = new Uint8Array(total);
    var off = 0;
    for (var j = 0; j < out.length; j++) {
      merged.set(out[j], off);
      off += out[j].length;
    }
    return merged;
  }

  processBoxes(0, bytes.length, 0);

  var totalLen = 0;
  for (var i = 0; i < result.length; i++) totalLen += result[i].length;
  var output = new Uint8Array(totalLen);
  var offsetOut = 0;
  for (var j = 0; j < result.length; j++) {
    output.set(result[j], offsetOut);
    offsetOut += result[j].length;
  }
  return output.buffer;
}

async function loadMp4Box() {
  if (typeof MP4Box !== 'undefined') return MP4Box;
  // Dynamic import of mp4box.js.
  var mod = await import('mp4box');
  return mod.default || mod;
}

/* ----------------------------- ffmpeg fallback --------------------------- */

async function transcodeWithFfmpeg(file, profile, postProgress) {
  postProgress(0.05, 'probing');

  var ffmpegMod;
  try {
    ffmpegMod = await import('@ffmpeg/ffmpeg');
  } catch (e) {
    throw new Error('ffmpeg.wasm fallback is not available');
  }

  var FFmpeg = ffmpegMod.FFmpeg;
  var ffmpeg = new FFmpeg();

  ffmpeg.on('progress', function (p) {
    postProgress(0.1 + 0.8 * (p.progress || 0), 'encoding');
  });

  await ffmpeg.load();

  var inputName = 'input' + (file.name ? file.name.substring(file.name.lastIndexOf('.')) : '.mp4');
  var outputName = 'output.mp4';

  var inputData = new Uint8Array(await file.arrayBuffer());
  await ffmpeg.writeFile(inputName, inputData);

  var maxHeight = profile.maxHeight || 720;
  var videoBitrate = profile.videoBitrate || 2500000;
  var audioBitrate = profile.audioBitrate || 128000;

  await ffmpeg.exec([
    '-i', inputName,
    '-vf', 'scale=-2:' + maxHeight,
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-b:v', String(videoBitrate),
    '-maxrate', String(videoBitrate),
    '-bufsize', String(videoBitrate * 2),
    '-c:a', 'aac',
    '-b:a', String(audioBitrate),
    '-movflags', '+faststart',
    '-map_metadata', '-1',
    outputName,
  ]);

  postProgress(0.95, 'finalizing');

  var outputData = await ffmpeg.readFile(outputName);
  var outputBytes = outputData instanceof Uint8Array ? outputData : new Uint8Array(outputData);

  ffmpeg.terminate();

  return { buffer: outputBytes.buffer, mimeType: 'video/mp4' };
}
`;

/* -------------------------------------------------------------------------- */
/* Worker management                                                          */
/* -------------------------------------------------------------------------- */

let workerBlobUrl: string | null = null;

function getWorkerBlobUrl(): string {
  if (workerBlobUrl) return workerBlobUrl;
  const blob = new Blob([WORKER_SOURCE], { type: 'application/javascript' });
  workerBlobUrl = URL.createObjectURL(blob);
  return workerBlobUrl;
}

function createTranscodeWorker(): Worker {
  return new Worker(getWorkerBlobUrl(), { type: 'module' });
}

/* -------------------------------------------------------------------------- */
/* Public entry point                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Transcode a highlight video to the upload profile.
 *
 * Always resolves: on unsupported browsers, skip requests, or any error it
 * resolves to the original file so the upload proceeds unchanged.
 */
export async function transcodeVideo(
  file: File,
  options: TranscodeOptions = {},
): Promise<TranscodeResult> {
  const originalSize = file.size;
  const profile = options.profile ?? DEFAULT_TRANSCODE_PROFILE;

  const skipped = (reason: string): TranscodeResult => ({
    blob: file,
    transcoded: false,
    bytesSaved: 0,
    originalSize,
    outputSize: originalSize,
    skippedReason: reason,
  });

  if (options.skip) {
    return skipped('Compression skipped by user.');
  }

  const capabilities = detectTranscodeCapabilities();
  if (!capabilities.canTranscode) {
    return skipped(capabilities.reason ?? 'Transcoding is not supported in this browser.');
  }

  if (options.signal?.aborted) {
    return skipped('Transcode aborted.');
  }

  let worker: Worker | null = null;

  try {
    worker = createTranscodeWorker();

    const result = await new Promise<TranscodeResult>((resolve) => {
      let settled = false;

      const finish = (value: TranscodeResult) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };

      const onAbort = () => {
        finish(skipped('Transcode aborted.'));
      };

      if (options.signal) {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      worker!.onmessage = (event: MessageEvent) => {
        const data = event.data as
          | { type: 'progress'; ratio: number; phase: TranscodeProgress['phase'] }
          | { type: 'done'; buffer: ArrayBuffer; mimeType: string }
          | { type: 'error'; message: string };

        if (data.type === 'progress') {
          options.onProgress?.({ ratio: data.ratio, phase: data.phase });
          return;
        }

        if (data.type === 'done') {
          const outputSize = data.buffer.byteLength;
          if (outputSize >= originalSize) {
            // No benefit; keep the original.
            finish(skipped('Compressed output was not smaller than the original.'));
            return;
          }
          const blob = new Blob([data.buffer], { type: data.mimeType || 'video/mp4' });
          finish({
            blob,
            transcoded: true,
            bytesSaved: originalSize - outputSize,
            originalSize,
            outputSize,
          });
          return;
        }

        if (data.type === 'error') {
          finish(skipped(data.message || 'Transcode failed.'));
        }
      };

      worker!.onerror = () => {
        finish(skipped('Transcode worker failed.'));
      };

      worker!.postMessage({ type: 'transcode', file, profile });
    });

    return result;
  } catch {
    return skipped('Transcode failed.');
  } finally {
    if (worker) {
      worker.terminate();
    }
  }
}

/**
 * Estimate the byte saving for a given input size and profile without running
 * a transcode. Useful for showing an estimate in the UI before upload.
 */
export function estimateBytesSaved(
  originalSize: number,
  durationSeconds: number,
  profile: TranscodeProfile = DEFAULT_TRANSCODE_PROFILE,
): number {
  if (originalSize <= 0 || durationSeconds <= 0) return 0;
  const targetBits = (profile.videoBitrate + profile.audioBitrate) * durationSeconds;
  const targetBytes = Math.ceil(targetBits / 8);
  return Math.max(0, originalSize - targetBytes);
}

/**
 * Release the worker blob URL. Call on app teardown or in tests.
 */
export function disposeTranscodeWorker(): void {
  if (workerBlobUrl) {
    URL.revokeObjectURL(workerBlobUrl);
    workerBlobUrl = null;
  }
}