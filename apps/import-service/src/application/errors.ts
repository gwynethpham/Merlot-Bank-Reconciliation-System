export class FileTooLargeError extends Error {
  constructor(public readonly maxFileSize: number) {
    super(`Uploaded file exceeds maximum allowed size of ${maxFileSize} bytes`);
    this.name = 'FileTooLargeError';
  }
}

export class UnsupportedFileTypeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedFileTypeError';
  }
}

export class MissingUploadFileError extends Error {
  constructor(message = 'Multipart upload must include a "file" field') {
    super(message);
    this.name = 'MissingUploadFileError';
  }
}

export class UploadStreamAbortedError extends Error {
  constructor(message = 'Upload stream was aborted before completion') {
    super(message);
    this.name = 'UploadStreamAbortedError';
  }
}
