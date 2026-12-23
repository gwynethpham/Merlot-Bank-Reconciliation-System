import { createHash } from 'node:crypto';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import busboy from 'busboy';
import type { Request } from 'express';
import {
  FileTooLargeError,
  MissingUploadFileError,
  UnsupportedFileTypeError,
  UploadStreamAbortedError,
} from '../../application/errors.js';
import type {
  ActiveStreamUpload,
  ObjectStoragePort,
} from '../../application/ports/object-storage.port.js';

export type DetectedUploadType = 'csv' | 'xlsx';

const LEGACY_XLS_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const PDF_MAGIC = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const GIF_MAGIC = Buffer.from([0x47, 0x49, 0x46, 0x38]);
const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);
const GZIP_MAGIC = Buffer.from([0x1f, 0x8b]);
const MZ_MAGIC = Buffer.from([0x4d, 0x5a]);

function hasPrefix(buf: Buffer, prefix: Buffer): boolean {
  if (buf.length < prefix.length) {
    return false;
  }
  return buf.subarray(0, prefix.length).equals(prefix);
}

function isZipMagic(buf: Buffer): boolean {
  if (buf.length < 4) {
    return false;
  }
  return (
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    ((buf[2] === 0x03 && buf[3] === 0x04) ||
      (buf[2] === 0x05 && buf[3] === 0x06) ||
      (buf[2] === 0x07 && buf[3] === 0x08))
  );
}

/**
 * Validates the opening bytes of an uploaded file.
 * Accepts ZIP/XLSX signatures and valid UTF-8 CSV text (with optional UTF-8 BOM).
 * Rejects legacy .xls, PDF, images, executables, and arbitrary binary payloads.
 */
export function sniffUploadMagicBytes(sample: Buffer): DetectedUploadType {
  if (sample.length === 0) {
    throw new UnsupportedFileTypeError('Uploaded file is empty');
  }

  if (hasPrefix(sample, LEGACY_XLS_MAGIC)) {
    throw new UnsupportedFileTypeError(
      'Legacy .xls format is not supported; please upload .xlsx or .csv',
    );
  }
  if (
    hasPrefix(sample, PDF_MAGIC) ||
    hasPrefix(sample, PNG_MAGIC) ||
    hasPrefix(sample, JPEG_MAGIC) ||
    hasPrefix(sample, GIF_MAGIC) ||
    hasPrefix(sample, ELF_MAGIC) ||
    hasPrefix(sample, GZIP_MAGIC) ||
    hasPrefix(sample, MZ_MAGIC)
  ) {
    throw new UnsupportedFileTypeError('Unsupported file type; only .csv and .xlsx are accepted');
  }

  if (isZipMagic(sample)) {
    return 'xlsx';
  }

  // Strip optional UTF-8 BOM before checking printable UTF-8 CSV text.
  const textSlice =
    sample.length >= 3 && sample[0] === 0xef && sample[1] === 0xbb && sample[2] === 0xbf
      ? sample.subarray(3)
      : sample;

  if (textSlice.length === 0) {
    throw new UnsupportedFileTypeError('Uploaded file is empty');
  }

  for (let i = 0; i < textSlice.length; i++) {
    const byte = textSlice[i];
    if (byte === undefined) {
      continue;
    }
    // Disallow NUL and non-whitespace ASCII control bytes (except \t, \n, \r).
    if (byte === 0x00 || (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d)) {
      throw new UnsupportedFileTypeError(
        'Unsupported binary file; only .csv and .xlsx are accepted',
      );
    }
  }

  // Validate UTF-8 structure on the sniffed prefix (trimming up to 3 trailing bytes in case
  // the sample split a multi-byte UTF-8 character at the boundary).
  const safeSlice = trimIncompleteTrailingUtf8(textSlice);
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(safeSlice);
  } catch {
    throw new UnsupportedFileTypeError('Unsupported encoding; CSV files must be valid UTF-8');
  }

  return 'csv';
}

function trimIncompleteTrailingUtf8(buf: Buffer): Buffer {
  let end = buf.length;
  // Walk back at most 3 bytes if the tail is an incomplete UTF-8 sequence.
  let continuationCount = 0;
  while (end > 0 && continuationCount < 3) {
    const b = buf[end - 1];
    if (b === undefined) {
      break;
    }
    if ((b & 0xc0) === 0x80) {
      continuationCount += 1;
      end -= 1;
      continue;
    }
    // Check if b is a multi-byte lead byte that needs more bytes than remain.
    let expectedLen = 1;
    if ((b & 0xe0) === 0xc0) expectedLen = 2;
    else if ((b & 0xf0) === 0xe0) expectedLen = 3;
    else if ((b & 0xf8) === 0xf0) expectedLen = 4;

    if (expectedLen > continuationCount + 1) {
      return buf.subarray(0, end - 1);
    }
    return buf;
  }
  return buf;
}

export function sanitizeFileName(rawName: string | undefined): string {
  const base = path.basename((rawName ?? '').trim());
  let cleaned = '';
  for (let i = 0; i < base.length && cleaned.length < 255; i++) {
    const code = base.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      cleaned += base[i];
    }
  }
  return cleaned.length > 0 ? cleaned : 'upload.csv';
}

export interface StreamedMultipartResult {
  readonly fileName: string;
  readonly fileSize: number;
  readonly checksum: string;
  readonly detectedType: DetectedUploadType;
  readonly uploadedToStorage: boolean;
}

export interface StreamMultipartOptions {
  readonly request: Request;
  readonly maxFileSize: number;
  readonly storageTarget?: {
    readonly storage: ObjectStoragePort;
    readonly storageKey: string;
  };
}

const SNIFF_BYTES_THRESHOLD = 64;

/**
 * Streams the `file` field from a multipart/form-data HTTP request via busboy.
 * Computes SHA-256 and enforces MAX_FILE_SIZE + magic-byte sniffing in a single pass
 * with O(1) memory overhead. When `storageTarget` is supplied, streams directly to S3
 * via `@aws-sdk/lib-storage` Upload only after the opening magic bytes pass inspection.
 */
export async function streamMultipartUpload(
  options: StreamMultipartOptions,
): Promise<StreamedMultipartResult> {
  const { request, maxFileSize, storageTarget } = options;

  const contentTypeHeader = request.headers['content-type'] ?? '';
  if (!contentTypeHeader.toLowerCase().includes('multipart/form-data')) {
    throw new UnsupportedFileTypeError('Content-Type must be multipart/form-data');
  }

  return new Promise<StreamedMultipartResult>((resolve, reject) => {
    let settled = false;
    let sawFileField = false;
    let fileProcessingPromise: Promise<StreamedMultipartResult> | null = null;
    let activeUpload: ActiveStreamUpload | null = null;
    let activeFileStream: NodeJS.ReadableStream | null = null;

    const bb = busboy({
      headers: request.headers,
      limits: {
        files: 1,
        fields: 20,
        fieldSize: 16 * 1024,
      },
    });

    const cleanupAndReject = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      request.unpipe(bb);
      if (activeFileStream) {
        activeFileStream.resume();
      }
      const abortWork = activeUpload
        ? activeUpload
            .abort()
            .then(() =>
              storageTarget
                ? storageTarget.storage
                    .deleteObject(storageTarget.storageKey)
                    .catch(() => undefined)
                : undefined,
            )
        : Promise.resolve();
      void abortWork.finally(() => {
        reject(err);
      });
    };

    const onRequestAborted = (): void => {
      cleanupAndReject(new UploadStreamAbortedError('Client disconnected during upload'));
    };

    request.once('aborted', onRequestAborted);

    bb.on('file', (fieldName, fileStream, info) => {
      if (fieldName !== 'file') {
        fileStream.resume();
        return;
      }
      if (sawFileField) {
        fileStream.resume();
        cleanupAndReject(new MissingUploadFileError('Only a single "file" field is allowed'));
        return;
      }
      sawFileField = true;
      activeFileStream = fileStream;

      const fileName = sanitizeFileName(info.filename);
      const hash = createHash('sha256');
      let totalBytes = 0;
      let sniffChunks: Buffer[] = [];
      let sniffBytes = 0;
      let detectedType: DetectedUploadType | null = null;
      let s3PassThrough: PassThrough | null = null;

      const ensureStorageStarted = (
        type: DetectedUploadType,
        buffered: Buffer,
        done: (err?: Error | null) => void,
      ): void => {
        if (!storageTarget) {
          done();
          return;
        }
        s3PassThrough = new PassThrough();
        const contentType =
          type === 'xlsx'
            ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            : 'text/csv; charset=utf-8';
        activeUpload = storageTarget.storage.startStreamUpload(
          storageTarget.storageKey,
          s3PassThrough,
          contentType,
        );
        // Fail fast if S3 upload rejects mid-stream rather than draining the whole HTTP body.
        activeUpload.done.catch((err: unknown) => {
          cleanupAndReject(err instanceof Error ? err : new Error(String(err)));
        });
        if (buffered.length > 0) {
          writeToSink(buffered, done);
        } else {
          done();
        }
      };

      const writeToSink = (buf: Buffer, done: (err?: Error | null) => void): void => {
        if (!s3PassThrough) {
          done();
          return;
        }
        if (s3PassThrough.write(buf)) {
          done();
        } else {
          s3PassThrough.once('drain', () => done());
        }
      };

      const sink = new Writable({
        write(chunk: Buffer | string, _enc, callback): void {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.length;
          if (totalBytes > maxFileSize) {
            callback(new FileTooLargeError(maxFileSize));
            return;
          }

          hash.update(buf);

          if (detectedType === null) {
            sniffChunks.push(buf);
            sniffBytes += buf.length;
            if (sniffBytes < SNIFF_BYTES_THRESHOLD) {
              callback();
              return;
            }
            const combined = Buffer.concat(sniffChunks);
            sniffChunks = [];
            try {
              detectedType = sniffUploadMagicBytes(combined.subarray(0, SNIFF_BYTES_THRESHOLD));
            } catch (err: unknown) {
              callback(err instanceof Error ? err : new UnsupportedFileTypeError('Invalid file'));
              return;
            }
            ensureStorageStarted(detectedType, combined, callback);
            return;
          }

          writeToSink(buf, callback);
        },
        final(callback): void {
          if (totalBytes === 0) {
            callback(new UnsupportedFileTypeError('Uploaded file is empty'));
            return;
          }
          if (detectedType === null) {
            const combined = Buffer.concat(sniffChunks);
            sniffChunks = [];
            try {
              detectedType = sniffUploadMagicBytes(combined);
            } catch (err: unknown) {
              callback(err instanceof Error ? err : new UnsupportedFileTypeError('Invalid file'));
              return;
            }
            ensureStorageStarted(detectedType, combined, (err) => {
              if (err) {
                callback(err);
                return;
              }
              if (s3PassThrough) {
                s3PassThrough.end();
              }
              callback();
            });
            return;
          }
          if (s3PassThrough) {
            s3PassThrough.end();
          }
          callback();
        },
      });

      fileProcessingPromise = new Promise<StreamedMultipartResult>((resFile, rejFile) => {
        const failFile = (err: Error): void => {
          fileStream.unpipe(sink);
          fileStream.resume();
          if (s3PassThrough && !s3PassThrough.destroyed) {
            s3PassThrough.destroy(err);
          }
          rejFile(err);
        };

        fileStream.once('error', (err) => failFile(err));
        sink.once('error', (err) => failFile(err));
        sink.once('finish', () => {
          const finishUpload = activeUpload ? activeUpload.done : Promise.resolve();
          finishUpload
            .then(() => {
              if (!detectedType) {
                rejFile(new UnsupportedFileTypeError('Uploaded file is empty'));
                return;
              }
              resFile({
                fileName,
                fileSize: totalBytes,
                checksum: hash.digest('hex'),
                detectedType,
                uploadedToStorage: activeUpload !== null,
              });
            })
            .catch((err: unknown) => {
              rejFile(err instanceof Error ? err : new Error(String(err)));
            });
        });

        fileStream.pipe(sink);
      });

      // Attach immediate error handler so rejections before bb 'close' fail fast.
      fileProcessingPromise.catch((err: unknown) => {
        cleanupAndReject(err instanceof Error ? err : new Error(String(err)));
      });
    });

    bb.on('filesLimit', () => {
      cleanupAndReject(new MissingUploadFileError('Only a single "file" field is allowed'));
    });

    bb.on('error', (err: unknown) => {
      cleanupAndReject(
        err instanceof Error ? err : new MissingUploadFileError('Malformed multipart request'),
      );
    });

    bb.on('close', () => {
      request.off('aborted', onRequestAborted);
      if (settled) {
        return;
      }
      if (!sawFileField || !fileProcessingPromise) {
        cleanupAndReject(new MissingUploadFileError());
        return;
      }
      fileProcessingPromise
        .then((result) => {
          if (!settled) {
            settled = true;
            resolve(result);
          }
        })
        .catch((err: unknown) => {
          cleanupAndReject(err instanceof Error ? err : new Error(String(err)));
        });
    });

    request.pipe(bb);
  });
}
