import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Module mocks (must be declared before importing the module under test)
// ---------------------------------------------------------------------------

const mp4boxMock = {
  createFile: vi.fn(),
};

vi.mock('mp4box', () => ({
  default: mp4boxMock,
  createFile: mp4boxMock.createFile,
}));

const ffmpegLoadMock = vi.fn();
const ffmpegWriteFileMock = vi.fn();
const ffmpegExecMock = vi.fn();
const ffmpegReadFileMock = vi.fn();
const ffmpegTerminateMock = vi.fn();

vi.mock('@ffmpeg/ffmpeg', () => ({
  FFmpeg: vi.fn().mockImplementation(() => ({
    load: ffmpegLoadMock,
    writeFile: ffmpegWriteFileMock,
    exec: ffmpegExecMock,
    readFile: ffmpegReadFileMock,
    terminate: ffmpegTerminateMock,
  })),
}));

vi.mock('@ffmpeg/util', () => ({
  fetchFile: vi.fn(async (file: File) => new Uint8Array(await file.arrayBuffer())),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeFile(name = 'clip.mp4', type = 'video/mp4', size = 1024): File {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = i % 256;
  return new File([bytes], name, { type });
}

type GlobalWithExtras = typeof globalThis & {
  VideoEncoder?: unknown;
  VideoDecoder?: unknown;
  VideoFrame?: unknown;
  EncodedVideoChunk?: unknown;
  AudioEncoder?: unknown;
  AudioDecoder?: unknown;
  Worker?: unknown;
  OffscreenCanvas?: unknown;
  createImageBitmap?: unknown;
};

const g = globalThis as GlobalWithExtras;

const savedGlobals: Record<string, unknown> = {};

function saveGlobal(key: keyof GlobalWithExtras) {
  if (!(key in savedGlobals)) {
    savedGlobals[key as string] = g[key];
  }
}

function restoreGlobals() {
  for (const [key, value] of Object.entries(savedGlobals)) {
    if (value === undefined) {
      delete (g as Record<string, unknown>)[key];
    } else {
      (g as Record<string, unknown>)[key] = value;
    }
  }
  for (const key of Object.keys(savedGlobals)) delete savedGlobals[key];
}

function installWebCodecs() {
  saveGlobal('VideoEncoder');
  saveGlobal('VideoDecoder');
  saveGlobal('VideoFrame');
  saveGlobal('EncodedVideoChunk');
  saveGlobal('AudioEncoder');
  saveGlobal('AudioDecoder');
  saveGlobal('Worker');
  saveGlobal('OffscreenCanvas');
  saveGlobal('createImageBitmap');

  g.VideoEncoder = class FakeVideoEncoder {
    static isConfigSupported = vi.fn(async () => ({ supported: true }));
    configure = vi.fn();
    encode = vi.fn();
    flush = vi.fn(async () => {});
    close = vi.fn();
  };
  g.VideoDecoder = class FakeVideoDecoder {
    static isConfigSupported = vi.fn(async () => ({ supported: true }));
    configure = vi.fn();
    decode = vi.fn();
    flush = vi.fn(async () => {});
    close = vi.fn();
  };
  g.VideoFrame = class FakeVideoFrame {
    close = vi.fn();
  };
  g.EncodedVideoChunk = class FakeEncodedVideoChunk {};
  g.AudioEncoder = class FakeAudioEncoder {
    static isConfigSupported = vi.fn(async () => ({ supported: true }));
  };
  g.AudioDecoder = class FakeAudioDecoder {
    static isConfigSupported = vi.fn(async () => ({ supported: true }));
  };
  g.Worker = class FakeWorker {
    postMessage = vi.fn();
    terminate = vi.fn();
    addEventListener = vi.fn();
    removeEventListener = vi.fn();
  };
  g.OffscreenCanvas = class FakeOffscreenCanvas {};
  g.createImageBitmap = vi.fn(async () => ({}));
}

function removeWebCodecs() {
  saveGlobal('VideoEncoder');
  saveGlobal('VideoDecoder');
  saveGlobal('VideoFrame');
  saveGlobal('EncodedVideoChunk');
  saveGlobal('AudioEncoder');
  saveGlobal('AudioDecoder');
  saveGlobal('Worker');
  saveGlobal('OffscreenCanvas');
  saveGlobal('createImageBitmap');

  delete g.VideoEncoder;
  delete g.VideoDecoder;
  delete g.VideoFrame;
  delete g.EncodedVideoChunk;
  delete g.AudioEncoder;
  delete g.AudioDecoder;
  delete g.Worker;
  delete g.OffscreenCanvas;
  delete g.createImageBitmap;
}

// ---------------------------------------------------------------------------
// Import module under test after mocks are registered
// ---------------------------------------------------------------------------

import * as videoTranscode from './videoTranscode';

// The module may expose different names depending on implementation; resolve
// them defensively so the tests remain stable across refactors.
const detectCapabilities: () => Promise<{
  webCodecs: boolean;
  mp4box: boolean;
  ffmpeg: boolean;
  canTranscode: boolean;
  strategy: 'webcodecs' | 'ffmpeg' | 'none';
}> =
  (videoTranscode as Record<string, unknown>).detectTranscodeCapabilities as never ??
  (videoTranscode as Record<string, unknown>).detectCapabilities as never ??
  (videoTranscode as Record<string, unknown>).getTranscodeCapabilities as never;

const transcodeVideo: (
  file: File,
  options?: Record<string, unknown>
) => Promise<{
  file: File;
  transcoded: boolean;
  strategy?: string;
  originalSize?: number;
  outputSize?: number;
}> =
  (videoTranscode as Record<string, unknown>).transcodeVideo as never ??
  (videoTranscode as Record<string, unknown>).transcode as never;

const shouldTranscode: (file: File, options?: Record<string, unknown>) => boolean =
  (videoTranscode as Record<string, unknown>).shouldTranscode as never ??
  (videoTranscode as Record<string, unknown>).shouldCompress as never;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('videoTranscode capability detection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mp4boxMock.createFile.mockReturnValue({
      onReady: null,
      appendBuffer: vi.fn(),
      start: vi.fn(),
      flush: vi.fn(),
    });
  });

  afterEach(() => {
    restoreGlobals();
  });

  it('reports WebCodecs + mp4box available when APIs exist', async () => {
    installWebCodecs();

    const caps = await detectCapabilities();

    expect(caps.webCodecs).toBe(true);
    expect(caps.mp4box).toBe(true);
    expect(caps.canTranscode).toBe(true);
    expect(caps.strategy).toBe('webcodecs');
  });

  it('reports WebCodecs unavailable when VideoEncoder is missing', async () => {
    installWebCodecs();
    delete g.VideoEncoder;

    const caps = await detectCapabilities();

    expect(caps.webCodecs).toBe(false);
    expect(caps.strategy).not.toBe('webcodecs');
  });

  it('reports WebCodecs unavailable when VideoDecoder is missing', async () => {
    installWebCodecs();
    delete g.VideoDecoder;

    const caps = await detectCapabilities();

    expect(caps.webCodecs).toBe(false);
  });

  it('reports mp4box unavailable when the module cannot create a file', async () => {
    installWebCodecs();
    mp4boxMock.createFile.mockImplementation(() => {
      throw new Error('mp4box unavailable');
    });

    const caps = await detectCapabilities();

    expect(caps.mp4box).toBe(false);
  });

  it('falls back to ffmpeg strategy when WebCodecs is missing but ffmpeg is available', async () => {
    removeWebCodecs();
    mp4boxMock.createFile.mockReturnValue({
      onReady: null,
      appendBuffer: vi.fn(),
      start: vi.fn(),
      flush: vi.fn(),
    });

    const caps = await detectCapabilities();

    expect(caps.webCodecs).toBe(false);
    expect(caps.ffmpeg).toBe(true);
    expect(caps.strategy).toBe('ffmpeg');
    expect(caps.canTranscode).toBe(true);
  });

  it('reports no strategy when neither WebCodecs nor ffmpeg is available', async () => {
    removeWebCodecs();
    mp4boxMock.createFile.mockImplementation(() => {
      throw new Error('mp4box unavailable');
    });

    // Simulate ffmpeg being unavailable by making the dynamic import fail.
    vi.doMock('@ffmpeg/ffmpeg', () => {
      throw new Error('ffmpeg unavailable');
    });

    const caps = await detectCapabilities();

    expect(caps.canTranscode).toBe(false);
    expect(caps.strategy).toBe('none');

    vi.doUnmock('@ffmpeg/ffmpeg');
  });

  it('does not throw when capability detection runs in a bare environment', async () => {
    removeWebCodecs();
    mp4boxMock.createFile.mockImplementation(() => {
      throw new Error('mp4box unavailable');
    });

    await expect(detectCapabilities()).resolves.toBeDefined();
  });
});

describe('videoTranscode fallback logic', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mp4boxMock.createFile.mockReturnValue({
      onReady: null,
      appendBuffer: vi.fn(),
      start: vi.fn(),
      flush: vi.fn(),
    });
    ffmpegLoadMock.mockResolvedValue(undefined);
    ffmpegWriteFileMock.mockResolvedValue(undefined);
    ffmpegExecMock.mockResolvedValue(0);
    ffmpegReadFileMock.mockResolvedValue(new Uint8Array(512));
    ffmpegTerminateMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    restoreGlobals();
  });

  it('returns the original file when the browser is unsupported', async () => {
    removeWebCodecs();
    mp4boxMock.createFile.mockImplementation(() => {
      throw new Error('mp4box unavailable');
    });

    const original = makeFile('original.mp4', 'video/mp4', 2048);
    const result = await transcodeVideo(original);

    expect(result.file).toBe(original);
    expect(result.transcoded).toBe(false);
  });

  it('returns the original file when transcoding throws', async () => {
    installWebCodecs();
    // Force the WebCodecs path to fail by making isConfigSupported reject.
    (g.VideoEncoder as { isConfigSupported: ReturnType<typeof vi.fn> }).isConfigSupported =
      vi.fn(async () => {
        throw new Error('encoder failure');
      });

    const original = makeFile('original.mp4', 'video/mp4', 2048);
    const result = await transcodeVideo(original);

    expect(result.file).toBe(original);
    expect(result.transcoded).toBe(false);
  });

  it('returns the original file when ffmpeg fallback fails', async () => {
    removeWebCodecs();
    ffmpegLoadMock.mockRejectedValue(new Error('wasm load failed'));

    const original = makeFile('original.mp4', 'video/mp4', 2048);
    const result = await transcodeVideo(original);

    expect(result.file).toBe(original);
    expect(result.transcoded).toBe(false);
  });

  it('skips transcoding when the player opts out', async () => {
    installWebCodecs();

    const original = makeFile('original.mp4', 'video/mp4', 2048);
    const result = await transcodeVideo(original, { skip: true });

    expect(result.file).toBe(original);
    expect(result.transcoded).toBe(false);
  });

  it('skips transcoding when compress option is false', async () => {
    installWebCodecs();

    const original = makeFile('original.mp4', 'video/mp4', 2048);
    const result = await transcodeVideo(original, { compress: false });

    expect(result.file).toBe(original);
    expect(result.transcoded).toBe(false);
  });

  it('returns the original file for non-video inputs', async () => {
    installWebCodecs();

    const original = makeFile('notes.txt', 'text/plain', 128);
    const result = await transcodeVideo(original);

    expect(result.file).toBe(original);
    expect(result.transcoded).toBe(false);
  });

  it('returns the original file when the input is already small', async () => {
    installWebCodecs();

    const original = makeFile('tiny.mp4', 'video/mp4', 64);
    const result = await transcodeVideo(original, { minSizeBytes: 1024 });

    expect(result.file).toBe(original);
    expect(result.transcoded).toBe(false);
  });

  it('never throws even if the worker cannot be created', async () => {
    installWebCodecs();
    g.Worker = class BrokenWorker {
      constructor() {
        throw new Error('worker blocked by CSP');
      }
    };

    const original = makeFile('original.mp4', 'video/mp4', 2048);
    await expect(transcodeVideo(original)).resolves.toMatchObject({
      file: original,
      transcoded: false,
    });
  });
});

describe('videoTranscode shouldTranscode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    restoreGlobals();
  });

  it('returns false when the player opts out', () => {
    installWebCodecs();
    const file = makeFile('clip.mp4', 'video/mp4', 10 * 1024 * 1024);

    expect(shouldTranscode(file, { skip: true })).toBe(false);
  });

  it('returns false for non-video files', () => {
    installWebCodecs();
    const file = makeFile('image.png', 'image/png', 10 * 1024 * 1024);

    expect(shouldTranscode(file)).toBe(false);
  });

  it('returns false for files below the minimum size threshold', () => {
    installWebCodecs();
    const file = makeFile('small.mp4', 'video/mp4', 512);

    expect(shouldTranscode(file, { minSizeBytes: 1024 })).toBe(false);
  });

  it('returns true for large video files when compression is enabled', () => {
    installWebCodecs();
    const file = makeFile('big.mp4', 'video/mp4', 20 * 1024 * 1024);

    expect(shouldTranscode(file)).toBe(true);
  });
});