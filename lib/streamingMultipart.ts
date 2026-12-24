import { Readable } from 'stream';

/**
 * Streaming multipart body builder (issue #1295).
 *
 * Pinning APIs take one complete file in a single multipart POST, so
 * /complete must send exactly one file part. This builds that body as a
 * lazily-pulled Node `Readable`: any extra form `fields`, the file part's
 * boundary preamble, then each file chunk in order, then the closing
 * boundary. Peak residency is one chunk (~1 MB), never the file.
 *
 * `chunks()` is called lazily on first read so validation gates (MIME,
 * magic bytes) can reject before any byte flows.
 */
export function buildStreamingMultipartBody(
  boundary: string,
  filename: string,
  fileType: string,
  fileSize: number,
  chunks: () => Iterable<Uint8Array> | AsyncIterable<Uint8Array>,
  fields: Record<string, string> = {},
): { stream: Readable; contentLength: number; contentType: string } {
  // Quotes and line breaks would let these values add their own part headers.
  const safeFilename = filename.replace(/["\r\n]/g, '_');
  const safeFileType = fileType.replace(/[\r\n]/g, '_');
  const fieldParts = Object.entries(fields)
    .map(
      ([name, value]) =>
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
    )
    .join('');
  const preamble = Buffer.from(
    fieldParts +
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${safeFilename}"\r\n` +
      `Content-Type: ${safeFileType}\r\n\r\n`,
  );
  const epilogue = Buffer.from(`\r\n--${boundary}--\r\n`);

  async function* body(): AsyncGenerator<Uint8Array, void, void> {
    yield preamble;
    for await (const chunk of chunks()) {
      // Copy to a plain-ArrayBuffer view for the DOM-lib tsconfig.
      yield new Uint8Array(chunk);
    }
    yield epilogue;
  }

  return {
    // Byte mode: object mode would queue up to 16 chunks ahead of the socket.
    stream: Readable.from(body(), { objectMode: false }),
    contentLength: preamble.length + fileSize + epilogue.length,
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}
