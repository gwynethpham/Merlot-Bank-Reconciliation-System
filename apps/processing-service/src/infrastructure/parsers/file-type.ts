import { open as fsOpen } from 'node:fs/promises';
import { PassThrough, Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';
import { UnrecoverableFileError } from '../../application/errors.js';
import type { SupportedFileType } from '../../application/ports/file-parser.port.js';

export interface ZipBombLimits {
  readonly maxUncompressedBytes: number;
  readonly maxEntries: number;
  readonly maxCompressedBytes?: number;
}

export const DEFAULT_ZIP_BOMB_LIMITS: ZipBombLimits = {
  maxUncompressedBytes: 500 * 1024 * 1024, // 500 MiB
  maxEntries: 1000,
};

export interface ZipEntryMetadata {
  readonly name: string;
  readonly compressionMethod: number;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
  readonly cdEntryBytes: Buffer;
}

export interface ZipInspectionResult {
  readonly entryCount: number;
  readonly totalUncompressedBytes: number;
  readonly entries: readonly ZipEntryMetadata[];
}

const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ZIP_LOCAL_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const ZIP_EMPTY_MAGIC = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const ZIP_SPANNED_MAGIC = Buffer.from([0x50, 0x4b, 0x07, 0x08]);

const KNOWN_UNSUPPORTED_BINARIES: readonly Buffer[] = [
  Buffer.from('%PDF-', 'ascii'),
  Buffer.from([0x89, 0x50, 0x4e, 0x47]), // PNG
  Buffer.from([0xff, 0xd8, 0xff]), // JPEG
  Buffer.from('GIF8', 'ascii'),
  Buffer.from([0x1f, 0x8b]), // GZIP
  Buffer.from([0x7f, 0x45, 0x4c, 0x46]), // ELF
  Buffer.from([0xfe, 0xed, 0xfa, 0xce]), // Mach-O
  Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), // Mach-O 64
  Buffer.from([0xca, 0xfe, 0xba, 0xbe]), // Mach-O fat / Java class
];

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_EOCD_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const CD_ENTRY_SIGNATURE = 0x02014b50;
const MAX_EOCD_SEARCH = 65535 + 22;
const MAX_CENTRAL_DIR_BYTES = 64 * 1024 * 1024; // 64 MiB cap on central directory buffer

function startsWithBytes(buf: Buffer, prefix: Buffer): boolean {
  if (buf.length < prefix.length) {
    return false;
  }
  return buf.subarray(0, prefix.length).equals(prefix);
}

/**
 * Detects file type purely by magic bytes (never trusting file extensions).
 * Rejects legacy .xls (OLE2), binary formats, and empty files.
 */
export function detectFileTypeFromBuffer(sample: Buffer): SupportedFileType {
  if (sample.length === 0) {
    throw new UnrecoverableFileError('INVALID_HEADER', 'Uploaded file is empty');
  }

  if (startsWithBytes(sample, OLE2_MAGIC)) {
    throw new UnrecoverableFileError(
      'UNSUPPORTED_FILE_TYPE',
      'Legacy binary .xls (OLE2) files are not supported; upload .xlsx or .csv',
    );
  }

  if (
    startsWithBytes(sample, ZIP_LOCAL_MAGIC) ||
    startsWithBytes(sample, ZIP_EMPTY_MAGIC) ||
    startsWithBytes(sample, ZIP_SPANNED_MAGIC)
  ) {
    return 'xlsx';
  }

  for (const magic of KNOWN_UNSUPPORTED_BINARIES) {
    if (startsWithBytes(sample, magic)) {
      throw new UnrecoverableFileError(
        'UNSUPPORTED_FILE_TYPE',
        'Unsupported binary file format; only .xlsx and UTF-8 .csv are accepted',
      );
    }
  }

  // Reject binary payloads containing NUL bytes in the inspected header window.
  const inspectLen = Math.min(sample.length, 4096);
  for (let i = 0; i < inspectLen; i += 1) {
    if (sample[i] === 0x00) {
      throw new UnrecoverableFileError(
        'UNSUPPORTED_FILE_TYPE',
        'Unsupported binary content; only .xlsx and UTF-8 .csv are accepted',
      );
    }
  }

  return 'csv';
}

/**
 * Peeks initial bytes from a Readable stream without consuming the rest of the stream,
 * detects the file type by magic bytes, and returns a replay stream starting from byte 0.
 */
export async function peekStreamFileType(
  source: Readable,
  minBytes = 64,
): Promise<{ readonly fileType: SupportedFileType; readonly stream: Readable }> {
  const buffered: Buffer[] = [];
  let totalLength = 0;

  const iterator = source[Symbol.asyncIterator]();
  while (totalLength < minBytes) {
    const step = await iterator.next();
    if (step.done) {
      break;
    }
    const chunk = Buffer.isBuffer(step.value) ? step.value : Buffer.from(step.value as Uint8Array);
    if (chunk.length > 0) {
      buffered.push(chunk);
      totalLength += chunk.length;
    }
  }

  const head = Buffer.concat(buffered);
  const fileType = detectFileTypeFromBuffer(head);

  const replay = new PassThrough();
  let replayClosed = false;

  const onReplayClose = (): void => {
    replayClosed = true;
    if (!source.destroyed) {
      source.destroy();
    }
  };
  replay.once('close', onReplayClose);

  const waitForDrainOrClose = (): Promise<void> => {
    if (replayClosed || replay.destroyed) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const done = (): void => {
        replay.off('drain', done);
        replay.off('close', done);
        replay.off('error', done);
        resolve();
      };
      replay.once('drain', done);
      replay.once('close', done);
      replay.once('error', done);
    });
  };

  void (async () => {
    try {
      if (head.length > 0 && !replayClosed && !replay.destroyed) {
        if (!replay.write(head)) {
          await waitForDrainOrClose();
        }
      }
      while (!replayClosed && !replay.destroyed) {
        const next = await iterator.next();
        if (next.done || replayClosed || replay.destroyed) {
          break;
        }
        const chunk = Buffer.isBuffer(next.value)
          ? next.value
          : Buffer.from(next.value as Uint8Array);
        if (!replay.write(chunk)) {
          await waitForDrainOrClose();
        }
      }
      if (!replayClosed && !replay.destroyed) {
        replay.end();
      }
    } catch (err: unknown) {
      if (!replayClosed && !replay.destroyed) {
        replay.destroy(err instanceof Error ? err : new Error(String(err)));
      }
    } finally {
      replay.off('close', onReplayClose);
      if (replayClosed && !source.destroyed) {
        source.destroy();
      }
    }
  })();

  return { fileType, stream: replay };
}

export interface RandomAccessReader {
  readonly size: number;
  readAt(offset: number, length: number): Promise<Buffer>;
}

interface Zip64ExtraSizes {
  readonly uncompressedSize?: number;
  readonly compressedSize?: number;
  readonly localHeaderOffset?: number;
}

function parseZip64ExtraSizes(
  extra: Buffer,
  needUncompressed: boolean,
  needCompressed: boolean,
  needLocalHeaderOffset: boolean,
): Zip64ExtraSizes {
  let pos = 0;
  while (pos + 4 <= extra.length) {
    const headerId = extra.readUInt16LE(pos);
    const dataSize = extra.readUInt16LE(pos + 2);
    pos += 4;
    if (pos + dataSize > extra.length) {
      break;
    }
    if (headerId === 0x0001) {
      let cursor = pos;
      const end = pos + dataSize;
      const toSafeNumber = (val: bigint): number =>
        val > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(val);

      let uncompressedSize: number | undefined;
      let compressedSize: number | undefined;
      let localHeaderOffset: number | undefined;

      if (needUncompressed && cursor + 8 <= end) {
        uncompressedSize = toSafeNumber(extra.readBigUInt64LE(cursor));
        cursor += 8;
      }
      if (needCompressed && cursor + 8 <= end) {
        compressedSize = toSafeNumber(extra.readBigUInt64LE(cursor));
        cursor += 8;
      }
      if (needLocalHeaderOffset && cursor + 8 <= end) {
        localHeaderOffset = toSafeNumber(extra.readBigUInt64LE(cursor));
      }
      return {
        ...(uncompressedSize !== undefined ? { uncompressedSize } : {}),
        ...(compressedSize !== undefined ? { compressedSize } : {}),
        ...(localHeaderOffset !== undefined ? { localHeaderOffset } : {}),
      };
    }
    pos += dataSize;
  }
  return {};
}

async function inspectZipRandomAccess(
  reader: RandomAccessReader,
  limits: ZipBombLimits,
): Promise<ZipInspectionResult> {
  if (reader.size < 22) {
    throw new UnrecoverableFileError('CORRUPT_FILE', 'Archive is too small to be a valid XLSX');
  }

  const tailSize = Math.min(reader.size, MAX_EOCD_SEARCH);
  const tailOffset = reader.size - tailSize;
  const tail = await reader.readAt(tailOffset, tailSize);

  let eocdLocalPos = -1;
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) === EOCD_SIGNATURE) {
      const commentLen = tail.readUInt16LE(i + 20);
      if (i + 22 + commentLen === tail.length) {
        eocdLocalPos = i;
        break;
      }
    }
  }

  if (eocdLocalPos < 0) {
    throw new UnrecoverableFileError(
      'CORRUPT_FILE',
      'Invalid XLSX archive: missing ZIP end-of-central-directory record',
    );
  }

  let declaredEntries = tail.readUInt16LE(eocdLocalPos + 10);
  let cdSize = tail.readUInt32LE(eocdLocalPos + 12);
  let cdOffset = tail.readUInt32LE(eocdLocalPos + 16);

  // Support ZIP64 EOCD Locator immediately preceding EOCD when 32-bit sentinels are present.
  const eocdAbsOffset = tailOffset + eocdLocalPos;
  if (eocdAbsOffset >= 20) {
    const locatorBuf = await reader.readAt(eocdAbsOffset - 20, 20);
    if (locatorBuf.readUInt32LE(0) === ZIP64_EOCD_LOCATOR_SIGNATURE) {
      const zip64EocdOffsetBig = locatorBuf.readBigUInt64LE(8);
      if (zip64EocdOffsetBig <= BigInt(reader.size - 56)) {
        const zip64Eocd = await reader.readAt(Number(zip64EocdOffsetBig), 56);
        if (zip64Eocd.readUInt32LE(0) === ZIP64_EOCD_SIGNATURE) {
          const entries64 = zip64Eocd.readBigUInt64LE(32);
          const cdSize64 = zip64Eocd.readBigUInt64LE(40);
          const cdOffset64 = zip64Eocd.readBigUInt64LE(48);
          if (entries64 > BigInt(limits.maxEntries)) {
            throw new UnrecoverableFileError(
              'ZIP_BOMB_DETECTED',
              `XLSX archive entry count (${entries64.toString()}) exceeds limit (${limits.maxEntries})`,
            );
          }
          declaredEntries = Number(entries64);
          cdSize =
            cdSize64 > BigInt(MAX_CENTRAL_DIR_BYTES) ? MAX_CENTRAL_DIR_BYTES + 1 : Number(cdSize64);
          cdOffset =
            cdOffset64 > BigInt(Number.MAX_SAFE_INTEGER)
              ? Number.MAX_SAFE_INTEGER
              : Number(cdOffset64);
        }
      }
    }
  }

  if (declaredEntries > limits.maxEntries) {
    throw new UnrecoverableFileError(
      'ZIP_BOMB_DETECTED',
      `XLSX archive entry count (${declaredEntries}) exceeds limit (${limits.maxEntries})`,
    );
  }

  if (cdSize > MAX_CENTRAL_DIR_BYTES) {
    throw new UnrecoverableFileError(
      'ZIP_BOMB_DETECTED',
      `XLSX central directory size (${cdSize} bytes) exceeds safety limit`,
    );
  }

  if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > reader.size) {
    throw new UnrecoverableFileError(
      'CORRUPT_FILE',
      'Invalid XLSX archive: central directory bounds exceed file size',
    );
  }

  const cd = await reader.readAt(cdOffset, cdSize);
  let pos = 0;
  let entryCount = 0;
  let totalUncompressedBytes = 0;
  let hasOoxmlMarker = false;
  const entries: ZipEntryMetadata[] = [];

  while (pos < cd.length) {
    if (pos + 46 > cd.length || cd.readUInt32LE(pos) !== CD_ENTRY_SIGNATURE) {
      throw new UnrecoverableFileError(
        'CORRUPT_FILE',
        'Invalid XLSX archive: corrupted ZIP central directory entry',
      );
    }

    entryCount += 1;
    if (entryCount > limits.maxEntries) {
      throw new UnrecoverableFileError(
        'ZIP_BOMB_DETECTED',
        `XLSX archive entry count exceeds limit (${limits.maxEntries})`,
      );
    }

    const compressionMethod = cd.readUInt16LE(pos + 10);
    const crc32 = cd.readUInt32LE(pos + 16);
    const compressedSize32 = cd.readUInt32LE(pos + 20);
    const uncompressedSize32 = cd.readUInt32LE(pos + 24);
    const fileNameLen = cd.readUInt16LE(pos + 28);
    const extraLen = cd.readUInt16LE(pos + 30);
    const commentLen = cd.readUInt16LE(pos + 32);
    const localHeaderOffset32 = cd.readUInt32LE(pos + 42);

    const recordEnd = pos + 46 + fileNameLen + extraLen + commentLen;
    if (recordEnd > cd.length) {
      throw new UnrecoverableFileError(
        'CORRUPT_FILE',
        'Invalid XLSX archive: truncated ZIP central directory entry',
      );
    }

    const entryName = cd.subarray(pos + 46, pos + 46 + fileNameLen).toString('utf8');
    if (entryName === '[Content_Types].xml' || entryName.startsWith('xl/')) {
      hasOoxmlMarker = true;
    }

    let entryUncompressed = uncompressedSize32;
    let entryCompressed = compressedSize32;
    let entryLocalOffset = localHeaderOffset32;
    if (
      uncompressedSize32 === 0xffffffff ||
      compressedSize32 === 0xffffffff ||
      localHeaderOffset32 === 0xffffffff
    ) {
      const extraBuf = cd.subarray(pos + 46 + fileNameLen, pos + 46 + fileNameLen + extraLen);
      const parsed64 = parseZip64ExtraSizes(
        extraBuf,
        uncompressedSize32 === 0xffffffff,
        compressedSize32 === 0xffffffff,
        localHeaderOffset32 === 0xffffffff,
      );
      if (uncompressedSize32 === 0xffffffff) {
        if (parsed64.uncompressedSize === undefined) {
          throw new UnrecoverableFileError(
            'CORRUPT_FILE',
            'Invalid XLSX archive: missing ZIP64 uncompressed size extra field',
          );
        }
        entryUncompressed = parsed64.uncompressedSize;
      }
      if (compressedSize32 === 0xffffffff && parsed64.compressedSize !== undefined) {
        entryCompressed = parsed64.compressedSize;
      }
      if (localHeaderOffset32 === 0xffffffff && parsed64.localHeaderOffset !== undefined) {
        entryLocalOffset = parsed64.localHeaderOffset;
      }
    }

    totalUncompressedBytes += entryUncompressed;
    if (totalUncompressedBytes > limits.maxUncompressedBytes) {
      throw new UnrecoverableFileError(
        'ZIP_BOMB_DETECTED',
        `XLSX uncompressed size (${totalUncompressedBytes} bytes) exceeds limit (${limits.maxUncompressedBytes} bytes)`,
      );
    }

    entries.push({
      name: entryName,
      compressionMethod,
      crc32,
      compressedSize: entryCompressed,
      uncompressedSize: entryUncompressed,
      localHeaderOffset: entryLocalOffset,
      cdEntryBytes: Buffer.from(cd.subarray(pos, recordEnd)),
    });

    pos = recordEnd;
  }

  if (!hasOoxmlMarker) {
    throw new UnrecoverableFileError(
      'UNSUPPORTED_FILE_TYPE',
      'ZIP archive is not a valid .xlsx workbook (missing OOXML entries)',
    );
  }

  return { entryCount, totalUncompressedBytes, entries };
}

function canonicalEntryPriority(name: string): number {
  if (name === '_rels/.rels') return 1;
  if (name === 'xl/_rels/workbook.xml.rels') return 2;
  if (name === 'xl/workbook.xml') return 3;
  if (name === 'xl/styles.xml') return 4;
  if (name === 'xl/sharedStrings.xml') return 5;
  if (name.startsWith('xl/worksheets/')) return 20;
  return 10;
}

function extractSheetSortNumber(name: string): number {
  const match = /xl\/worksheets\/sheet(\d+)\.xml$/.exec(name);
  return match ? Number(match[1]) : 0;
}

function sortEntriesCanonical(entries: readonly ZipEntryMetadata[]): ZipEntryMetadata[] {
  return [...entries].sort((a, b) => {
    const pa = canonicalEntryPriority(a.name);
    const pb = canonicalEntryPriority(b.name);
    if (pa !== pb) {
      return pa - pb;
    }
    if (pa === 20) {
      return extractSheetSortNumber(a.name) - extractSheetSortNumber(b.name);
    }
    return 0;
  });
}

export function partitionXlsxEntries(entries: readonly ZipEntryMetadata[]): {
  readonly metadataEntries: readonly ZipEntryMetadata[];
  readonly worksheetEntries: readonly ZipEntryMetadata[];
} {
  const ordered = sortEntriesCanonical(entries);
  const metadataEntries: ZipEntryMetadata[] = [];
  const worksheetEntries: ZipEntryMetadata[] = [];

  for (const entry of ordered) {
    if (/^xl\/worksheets\/sheet\d+\.xml$/.test(entry.name)) {
      worksheetEntries.push(entry);
    } else if (!entry.name.startsWith('xl/worksheets/')) {
      metadataEntries.push(entry);
    }
  }

  return { metadataEntries, worksheetEntries };
}

const STREAM_CHUNK_SIZE = 64 * 1024;

/**
 * Streams a validated ZIP archive in canonical metadata-first order
 * (rels -> workbook.xml -> styles.xml -> sharedStrings.xml -> selected worksheet(s))
 * in fixed 64 KiB chunks without decompressing or loading the file into RAM.
 * Streaming one worksheet per WorkbookReader avoids ExcelJS 4.4.0's unzipper bug
 * where async pauses during row iteration (e.g. Postgres COPY) drop subsequent sheets.
 */
export async function* streamCanonicalZipEntries(
  reader: RandomAccessReader,
  entries: readonly ZipEntryMetadata[],
): AsyncGenerator<Buffer> {
  const ordered = sortEntriesCanonical(entries);
  const newCdParts: Buffer[] = [];
  let currentOffset = 0;

  for (const entry of ordered) {
    if (entry.localHeaderOffset + 30 > reader.size) {
      throw new UnrecoverableFileError(
        'CORRUPT_FILE',
        'Invalid XLSX archive: local file header offset out of bounds',
      );
    }

    const fixedLocalHdr = await reader.readAt(entry.localHeaderOffset, 30);
    if (fixedLocalHdr.length < 30 || fixedLocalHdr.readUInt32LE(0) !== 0x04034b50) {
      throw new UnrecoverableFileError(
        'CORRUPT_FILE',
        'Invalid XLSX archive: invalid local file header signature',
      );
    }

    const localNameLen = fixedLocalHdr.readUInt16LE(26);
    const localExtraLen = fixedLocalHdr.readUInt16LE(28);
    const fullLocalHdrLen = 30 + localNameLen + localExtraLen;
    const dataOffset = entry.localHeaderOffset + fullLocalHdrLen;

    if (dataOffset + entry.compressedSize > reader.size) {
      throw new UnrecoverableFileError(
        'CORRUPT_FILE',
        'Invalid XLSX archive: entry compressed payload exceeds archive bounds',
      );
    }

    const localHdr = Buffer.from(await reader.readAt(entry.localHeaderOffset, fullLocalHdrLen));
    // Clear data-descriptor flag (bit 3) and materialize exact sizes in the local header
    // when sizes fit in 32-bit fields, ensuring unzipper streams deterministically.
    if (
      entry.compressedSize < 0xffffffff &&
      entry.uncompressedSize < 0xffffffff &&
      currentOffset < 0xffffffff
    ) {
      const flags = localHdr.readUInt16LE(6);
      localHdr.writeUInt16LE(flags & ~0x0008, 6);
      localHdr.writeUInt32LE(entry.crc32, 14);
      localHdr.writeUInt32LE(entry.compressedSize, 18);
      localHdr.writeUInt32LE(entry.uncompressedSize, 22);
    }

    yield localHdr;

    let remaining = entry.compressedSize;
    let cursor = dataOffset;
    while (remaining > 0) {
      const toRead = Math.min(remaining, STREAM_CHUNK_SIZE);
      const chunk = await reader.readAt(cursor, toRead);
      if (chunk.length === 0) {
        throw new UnrecoverableFileError(
          'CORRUPT_FILE',
          'Invalid XLSX archive: unexpected EOF while streaming ZIP entry',
        );
      }
      yield chunk;
      cursor += chunk.length;
      remaining -= chunk.length;
    }

    const cdCopy = Buffer.from(entry.cdEntryBytes);
    if (currentOffset < 0xffffffff) {
      cdCopy.writeUInt16LE(cdCopy.readUInt16LE(8) & ~0x0008, 8);
      cdCopy.writeUInt32LE(currentOffset, 42);
    }
    newCdParts.push(cdCopy);
    currentOffset += localHdr.length + entry.compressedSize;
  }

  const cdBuf = Buffer.concat(newCdParts);
  yield cdBuf;

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIGNATURE, 0);
  eocd.writeUInt16LE(Math.min(ordered.length, 0xffff), 8);
  eocd.writeUInt16LE(Math.min(ordered.length, 0xffff), 10);
  eocd.writeUInt32LE(Math.min(cdBuf.length, 0xffffffff), 12);
  eocd.writeUInt32LE(Math.min(currentOffset, 0xffffffff), 16);
  yield eocd;
}

/**
 * Verifies the ACTUAL runtime decompressed byte count of every ZIP entry in O(1) memory,
 * defending against zip bombs that spoof small uncompressedSize values in the Central Directory.
 */
export async function verifyActualZipInflatedSize(
  reader: RandomAccessReader,
  entries: readonly ZipEntryMetadata[],
  limits: ZipBombLimits,
): Promise<number> {
  let actualTotalBytes = 0;

  for (const entry of entries) {
    if (entry.localHeaderOffset + 30 > reader.size) {
      throw new UnrecoverableFileError(
        'CORRUPT_FILE',
        'Invalid XLSX archive: local file header offset out of bounds',
      );
    }

    const fixedLocalHdr = await reader.readAt(entry.localHeaderOffset, 30);
    if (fixedLocalHdr.length < 30 || fixedLocalHdr.readUInt32LE(0) !== 0x04034b50) {
      throw new UnrecoverableFileError(
        'CORRUPT_FILE',
        'Invalid XLSX archive: invalid local file header signature',
      );
    }

    const localNameLen = fixedLocalHdr.readUInt16LE(26);
    const localExtraLen = fixedLocalHdr.readUInt16LE(28);
    const dataOffset = entry.localHeaderOffset + 30 + localNameLen + localExtraLen;

    if (dataOffset + entry.compressedSize > reader.size) {
      throw new UnrecoverableFileError(
        'CORRUPT_FILE',
        'Invalid XLSX archive: entry compressed payload exceeds archive bounds',
      );
    }

    if (entry.compressionMethod === 0) {
      actualTotalBytes += entry.compressedSize;
      if (actualTotalBytes > limits.maxUncompressedBytes) {
        throw new UnrecoverableFileError(
          'ZIP_BOMB_DETECTED',
          `XLSX actual uncompressed size exceeds limit (${limits.maxUncompressedBytes} bytes)`,
        );
      }
      continue;
    }

    if (entry.compressionMethod !== 8) {
      throw new UnrecoverableFileError(
        'UNSUPPORTED_FILE_TYPE',
        `Unsupported ZIP compression method (${entry.compressionMethod}) in XLSX archive`,
      );
    }

    async function* readEntryCompressedChunks(): AsyncGenerator<Buffer> {
      let remaining = entry.compressedSize;
      let cursor = dataOffset;
      while (remaining > 0) {
        const toRead = Math.min(remaining, STREAM_CHUNK_SIZE);
        const chunk = await reader.readAt(cursor, toRead);
        if (chunk.length === 0) {
          throw new UnrecoverableFileError(
            'CORRUPT_FILE',
            'Invalid XLSX archive: unexpected EOF while verifying compressed entry',
          );
        }
        yield chunk;
        cursor += chunk.length;
        remaining -= chunk.length;
      }
    }

    const countingSink = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        actualTotalBytes += chunk.length;
        if (actualTotalBytes > limits.maxUncompressedBytes) {
          callback(
            new UnrecoverableFileError(
              'ZIP_BOMB_DETECTED',
              `XLSX actual inflated size exceeds limit (${limits.maxUncompressedBytes} bytes)`,
            ),
          );
          return;
        }
        callback();
      },
    });

    try {
      await pipeline(Readable.from(readEntryCompressedChunks()), createInflateRaw(), countingSink);
    } catch (err: unknown) {
      if (err instanceof UnrecoverableFileError) {
        throw err;
      }
      throw new UnrecoverableFileError(
        'CORRUPT_FILE',
        'Invalid XLSX archive: failed to decompress ZIP entry',
        { cause: err },
      );
    }
  }

  return actualTotalBytes;
}

/**
 * Opens a streaming decompressed Readable for a single validated ZIP entry in fixed 64 KiB chunks.
 * Supports stored (method 0) and deflate (method 8) entries without materializing the archive in RAM.
 */
export async function openZipEntryStream(
  reader: RandomAccessReader,
  entry: ZipEntryMetadata,
): Promise<Readable> {
  if (entry.localHeaderOffset + 30 > reader.size) {
    throw new UnrecoverableFileError(
      'CORRUPT_FILE',
      'Invalid XLSX archive: local file header offset out of bounds',
    );
  }

  const fixedLocalHdr = await reader.readAt(entry.localHeaderOffset, 30);
  if (fixedLocalHdr.length < 30 || fixedLocalHdr.readUInt32LE(0) !== 0x04034b50) {
    throw new UnrecoverableFileError(
      'CORRUPT_FILE',
      'Invalid XLSX archive: invalid local file header signature',
    );
  }

  const localNameLen = fixedLocalHdr.readUInt16LE(26);
  const localExtraLen = fixedLocalHdr.readUInt16LE(28);
  const dataOffset = entry.localHeaderOffset + 30 + localNameLen + localExtraLen;

  if (dataOffset + entry.compressedSize > reader.size) {
    throw new UnrecoverableFileError(
      'CORRUPT_FILE',
      'Invalid XLSX archive: entry compressed payload exceeds archive bounds',
    );
  }

  async function* readEntryRawChunks(): AsyncGenerator<Buffer> {
    let remaining = entry.compressedSize;
    let cursor = dataOffset;
    while (remaining > 0) {
      const toRead = Math.min(remaining, STREAM_CHUNK_SIZE);
      const chunk = await reader.readAt(cursor, toRead);
      if (chunk.length === 0) {
        throw new UnrecoverableFileError(
          'CORRUPT_FILE',
          'Invalid XLSX archive: unexpected EOF while reading ZIP entry',
        );
      }
      yield chunk;
      cursor += chunk.length;
      remaining -= chunk.length;
    }
  }

  const rawStream = Readable.from(readEntryRawChunks());

  if (entry.compressionMethod === 0) {
    return rawStream;
  }

  if (entry.compressionMethod !== 8) {
    rawStream.destroy();
    throw new UnrecoverableFileError(
      'UNSUPPORTED_FILE_TYPE',
      `Unsupported ZIP compression method (${entry.compressionMethod}) in XLSX archive`,
    );
  }

  const inflate = createInflateRaw();
  rawStream.on('error', (err) => {
    inflate.destroy(err);
  });
  inflate.on('close', () => {
    if (!rawStream.destroyed) {
      rawStream.destroy();
    }
  });
  rawStream.pipe(inflate);
  return inflate;
}

export async function readZipEntryUtf8(
  reader: RandomAccessReader,
  entry: ZipEntryMetadata,
): Promise<string> {
  const stream = await openZipEntryStream(reader, entry);
  const chunks: Buffer[] = [];
  try {
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    }
  } finally {
    if (!stream.destroyed) {
      stream.destroy();
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createBufferRandomAccessReader(buffer: Buffer): RandomAccessReader {
  return {
    size: buffer.length,
    readAt: async (offset, length) => buffer.subarray(offset, offset + length),
  };
}

export async function openFileRandomAccessReader(
  filePath: string,
): Promise<{ readonly reader: RandomAccessReader; close(): Promise<void> }> {
  const handle = await fsOpen(filePath, 'r');
  const stat = await handle.stat();
  return {
    reader: {
      size: stat.size,
      readAt: async (offset, length) => {
        const buf = Buffer.alloc(length);
        let bytesReadTotal = 0;
        while (bytesReadTotal < length) {
          const { bytesRead } = await handle.read(
            buf,
            bytesReadTotal,
            length - bytesReadTotal,
            offset + bytesReadTotal,
          );
          if (bytesRead === 0) {
            break;
          }
          bytesReadTotal += bytesRead;
        }
        return buf.subarray(0, bytesReadTotal);
      },
    },
    close: () => handle.close(),
  };
}

export async function inspectZipBufferLimits(
  buffer: Buffer,
  limits: ZipBombLimits = DEFAULT_ZIP_BOMB_LIMITS,
): Promise<ZipInspectionResult> {
  return inspectZipRandomAccess(
    {
      size: buffer.length,
      readAt: async (offset, length) => buffer.subarray(offset, offset + length),
    },
    limits,
  );
}

export async function inspectZipFileLimits(
  filePath: string,
  limits: ZipBombLimits = DEFAULT_ZIP_BOMB_LIMITS,
): Promise<ZipInspectionResult> {
  const handle = await fsOpen(filePath, 'r');
  try {
    const stat = await handle.stat();
    return await inspectZipRandomAccess(
      {
        size: stat.size,
        readAt: async (offset, length) => {
          const buf = Buffer.alloc(length);
          let bytesReadTotal = 0;
          while (bytesReadTotal < length) {
            const { bytesRead } = await handle.read(
              buf,
              bytesReadTotal,
              length - bytesReadTotal,
              offset + bytesReadTotal,
            );
            if (bytesRead === 0) {
              break;
            }
            bytesReadTotal += bytesRead;
          }
          return buf.subarray(0, bytesReadTotal);
        },
      },
      limits,
    );
  } finally {
    await handle.close();
  }
}
