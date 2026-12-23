import type { Readable } from 'node:stream';

export const OBJECT_READER_TOKEN = Symbol('OBJECT_READER');

export interface ObjectReaderPort {
  getObjectStream(storageKey: string): Promise<Readable>;
}
