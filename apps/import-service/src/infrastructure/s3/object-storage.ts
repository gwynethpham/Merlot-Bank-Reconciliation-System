import type { Readable } from 'node:stream';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import type {
  ActiveStreamUpload,
  ObjectStoragePort,
} from '../../application/ports/object-storage.port.js';

export interface S3ObjectStorageConfig {
  readonly endpoint?: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId?: string;
  readonly secretAccessKey?: string;
  readonly forcePathStyle?: boolean;
}

function isNotFoundS3Error(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  const record = err as Record<string, unknown>;
  const name = typeof record['name'] === 'string' ? record['name'] : '';
  const meta =
    typeof record['$metadata'] === 'object' && record['$metadata'] !== null
      ? (record['$metadata'] as Record<string, unknown>)
      : null;
  const statusCode =
    meta && typeof meta['httpStatusCode'] === 'number' ? meta['httpStatusCode'] : 0;
  return (
    name === 'NotFound' || name === 'NoSuchBucket' || name === 'NoSuchKey' || statusCode === 404
  );
}

function isBucketAlreadyExistsError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  const record = err as Record<string, unknown>;
  const name = typeof record['name'] === 'string' ? record['name'] : '';
  return name === 'BucketAlreadyOwnedByYou' || name === 'BucketAlreadyExists';
}

export class S3ObjectStorage implements ObjectStoragePort {
  public readonly client: S3Client;
  public readonly bucket: string;

  constructor(config: S3ObjectStorageConfig) {
    const accessKeyId = config.accessKeyId?.trim();
    const secretAccessKey = config.secretAccessKey?.trim();
    if ((accessKeyId && !secretAccessKey) || (!accessKeyId && secretAccessKey)) {
      throw new Error(
        'Incomplete S3 credentials: accessKeyId and secretAccessKey must both be provided or both omitted',
      );
    }

    this.bucket = config.bucket;
    this.client = new S3Client({
      ...(config.endpoint ? { endpoint: config.endpoint } : {}),
      region: config.region,
      forcePathStyle: config.forcePathStyle ?? Boolean(config.endpoint),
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

  async ensureBucket(): Promise<void> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch (err: unknown) {
      if (!isNotFoundS3Error(err)) {
        throw err;
      }
      try {
        await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
      } catch (createErr: unknown) {
        if (!isBucketAlreadyExistsError(createErr)) {
          throw createErr;
        }
      }
    }
  }

  startStreamUpload(key: string, body: Readable, contentType: string): ActiveStreamUpload {
    const upload = new Upload({
      client: this.client,
      params: {
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      },
      queueSize: 4,
      partSize: 5 * 1024 * 1024,
      leavePartsOnError: false,
    });

    const done = upload.done().then(() => undefined);

    return {
      done,
      abort: async (): Promise<void> => {
        await upload.abort().catch(() => undefined);
      },
    };
  }

  async deleteObject(key: string): Promise<void> {
    try {
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
      );
    } catch (err: unknown) {
      if (isNotFoundS3Error(err)) {
        return;
      }
      throw err;
    }
  }

  destroy(): void {
    this.client.destroy();
  }
}
