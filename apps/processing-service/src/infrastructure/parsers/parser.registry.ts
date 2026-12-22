import type { Readable } from 'node:stream';
import type { FileParser, SupportedFileType } from '../../application/ports/file-parser.port.js';
import type { RawRow } from '../../domain/index.js';
import { CsvFileParser } from './csv.parser.js';
import { peekStreamFileType, type ZipBombLimits } from './file-type.js';
import { XlsxFileParser } from './xlsx.parser.js';

export const PARSER_REGISTRY_TOKEN = Symbol('PARSER_REGISTRY');

/**
 * Strategy selector that detects CSV vs XLSX by magic bytes (never file extension)
 * and dispatches to the matching streaming FileParser implementation.
 */
export class ParserRegistry {
  private readonly parsers: Readonly<Record<SupportedFileType, FileParser>>;

  constructor(zipLimits?: ZipBombLimits) {
    this.parsers = {
      csv: new CsvFileParser(),
      xlsx: new XlsxFileParser(zipLimits),
    };
  }

  getParser(fileType: SupportedFileType): FileParser {
    return this.parsers[fileType];
  }

  async *parseStream(source: Readable): AsyncIterable<RawRow> {
    const { fileType, stream } = await peekStreamFileType(source);
    const parser = this.getParser(fileType);
    yield* parser.parse({ kind: 'stream', stream });
  }
}
