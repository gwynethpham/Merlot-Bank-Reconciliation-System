import type { Readable } from 'node:stream';
import type { RawRow } from '../../domain/index.js';

export type SupportedFileType = 'csv' | 'xlsx';

export type FileParserInput =
  | { readonly kind: 'stream'; readonly stream: Readable }
  | { readonly kind: 'file'; readonly filePath: string }
  | { readonly kind: 'buffer'; readonly buffer: Buffer };

export interface FileParser {
  readonly fileType: SupportedFileType;
  parse(input: FileParserInput): AsyncIterable<RawRow>;
}
