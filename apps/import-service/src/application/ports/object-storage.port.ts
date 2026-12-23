import type { Readable } from 'node:stream';

export const OBJECT_STORAGE_TOKEN = Symbol('OBJECT_STORAGE');

export interface ActiveStreamUpload {
  readonly done: Promise<void>;
  abort(): Promise<void>;
}

export interface ObjectStoragePort {
  ensureBucket(): Promise<void>;
  startStreamUpload(key: string, body: Readable, contentType: string): ActiveStreamUpload;
  deleteObject(key: string): Promise<void>;
  destroy(): void;
}
