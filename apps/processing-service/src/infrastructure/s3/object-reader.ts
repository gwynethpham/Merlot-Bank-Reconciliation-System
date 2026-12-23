import { Readable } from 'node:stream';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { UnrecoverableFileError } from '../../application/errors.js';
import type { ObjectReaderPort } from '../../application/ports/object-reader.port.js';

export interface S3ObjectReaderConfig {
  readonly endpoint?: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId?: string;
  readonly secretAccessKey?: string;
  readonly forcePathStyle: boolean;
}

function isNotFoundError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  const candidate = err as { name?: unknown; $metadata?: { httpStatusCode?: unknown } };
  return (
    candidate.name === 'NoSuchKey' ||
    candidate.name === 'NotFound' ||
    candidate.$metadata?.httpStatusCode === 404
  );
}

export class S3ObjectReader implements ObjectReaderPort {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: S3ObjectReaderConfig) {
    const accessKeyId = config.accessKeyId?.trim();
    const secretAccessKey = config.secretAccessKey?.trim();
    if ((accessKeyId && !secretAccessKey) || (!accessKeyId && secretAccessKey)) {
      throw new Error(
        'Incomplete S3 credentials: accessKeyId and secretAccessKey must both be provided or both omitted',
      );
    }

    this.bucket = config.bucket;
    this.client = new S3Client({
      region: config.region,
      ...(config.endpoint ? { endpoint: config.endpoint } : {}),
      forcePathStyle: config.forcePathStyle,
      ...(accessKeyId && secretAccessKey
        ? {
            credentials: {
              accessKeyId,
              secretAccessKey,
            },
          }
        : {}),
    });
  }

  async getObjectStream(storageKey: string): Promise<Readable> {
    try {
      const response = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: storageKey,
        }),
      );

      if (!response.Body) {
        throw new UnrecoverableFileError('CORRUPT_FILE', 'Object storage returned an empty body');
      }

      if (response.Body instanceof Readable) {
        return response.Body;
      }

      const bytes = await response.Body.transformToByteArray();
      return Readable.from([Buffer.from(bytes)]);
    } catch (err: unknown) {
      if (err instanceof UnrecoverableFileError) {
        throw err;
      }
      if (isNotFoundError(err)) {
        throw new UnrecoverableFileError(
          'CORRUPT_FILE',
          'Source object was not found in object storage',
          { cause: err },
        );
      }
      throw err;
    }
  }

  destroy(): void {
    this.client.destroy();
  }
}
