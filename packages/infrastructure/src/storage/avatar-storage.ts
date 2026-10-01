import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import { chmod, lstat, link, mkdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import sharp from 'sharp';

const INPUT_FORMATS = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
} as const;

const STORAGE_KEY = /^sha256\/[0-9a-f]{2}\/[0-9a-f]{64}\.webp$/;

export type StoredAvatar = Readonly<{
  storageKey: string;
  sha256: string;
  sizeBytes: number;
  mediaType: 'image/webp';
  width: 512;
  height: 512;
  version: 1;
}>;

export class AvatarStorageError extends Error {
  constructor(
    readonly code:
      | 'AVATAR_TYPE_UNSUPPORTED'
      | 'AVATAR_TOO_LARGE'
      | 'AVATAR_DIMENSIONS_UNSUPPORTED',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'AvatarStorageError';
  }
}

export class AvatarStorage {
  readonly #root: string;

  constructor(root: string) {
    this.#root = resolve(root);
  }

  async storeNormalized(
    bytes: Uint8Array,
    options: { declaredMediaType: string; maxBytes: number },
  ): Promise<StoredAvatar> {
    if (bytes.byteLength > options.maxBytes) {
      throw new AvatarStorageError('AVATAR_TOO_LARGE', 'Avatar exceeds the configured size limit');
    }

    const root = await this.#prepareDirectory(this.#root);
    const temporaryDirectory = await this.#prepareDirectory(join(root, '.tmp'), root);
    const temporaryPath = join(temporaryDirectory, `${randomUUID()}.webp`);

    try {
      const input = sharp(bytes, { limitInputPixels: 4096 * 4096, failOn: 'error' });
      let metadata: sharp.Metadata;
      try {
        metadata = await input.metadata();
      } catch (error) {
        if (error instanceof Error && /pixel limit/i.test(error.message)) {
          throw new AvatarStorageError(
            'AVATAR_DIMENSIONS_UNSUPPORTED',
            'Avatar dimensions exceed the configured limit',
            { cause: error },
          );
        }
        throw new AvatarStorageError('AVATAR_TYPE_UNSUPPORTED', 'Avatar is not a supported image', {
          cause: error,
        });
      }

      const expectedMediaType = INPUT_FORMATS[metadata.format as keyof typeof INPUT_FORMATS];
      if (expectedMediaType === undefined || expectedMediaType !== options.declaredMediaType) {
        throw new AvatarStorageError(
          'AVATAR_TYPE_UNSUPPORTED',
          'Declared avatar media type does not match its content',
        );
      }
      if (
        metadata.width === undefined ||
        metadata.height === undefined ||
        metadata.width > 4096 ||
        metadata.height > 4096
      ) {
        throw new AvatarStorageError(
          'AVATAR_DIMENSIONS_UNSUPPORTED',
          'Avatar dimensions exceed the configured limit',
        );
      }

      const normalized = await input
        .rotate()
        .resize(512, 512, { fit: 'cover', position: 'centre' })
        .webp({ quality: 86 })
        .toBuffer();
      const sha256 = createHash('sha256').update(normalized).digest('hex');
      const storageKey = `sha256/${sha256.slice(0, 2)}/${sha256}.webp`;
      const targetDirectory = await this.#prepareDirectory(join(root, 'sha256', sha256.slice(0, 2)), root);
      const targetPath = join(targetDirectory, `${sha256}.webp`);

      await writeFile(temporaryPath, normalized, { flag: 'wx', mode: 0o600 });
      try {
        await link(temporaryPath, targetPath);
        await chmod(targetPath, 0o600);
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
      }

      return {
        storageKey,
        sha256,
        sizeBytes: normalized.byteLength,
        mediaType: 'image/webp',
        width: 512,
        height: 512,
        version: 1,
      };
    } finally {
      await unlink(temporaryPath).catch(error => {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      });
    }
  }

  open(storageKey: string): ReadStream {
    return createReadStream(this.#resolveStorageKey(storageKey));
  }

  async read(storageKey: string): Promise<Buffer> {
    const path = this.#resolveStorageKey(storageKey);
    const entry = await lstat(path);
    if (entry.isSymbolicLink() || !entry.isFile()) throw new Error('Avatar storage entry is not a file');
    return readFile(path);
  }

  #resolveStorageKey(storageKey: string): string {
    if (!STORAGE_KEY.test(storageKey)) throw new Error('Invalid avatar storage key');
    const path = resolve(this.#root, storageKey);
    if (!this.#isWithin(path, this.#root)) throw new Error('Avatar storage key escapes its root');
    return path;
  }

  async #prepareDirectory(path: string, expectedParent?: string): Promise<string> {
    await mkdir(path, { recursive: true, mode: 0o700 });
    const resolved = await realpath(path);
    if (expectedParent !== undefined && !this.#isWithin(resolved, expectedParent)) {
      throw new Error('Avatar storage directory escapes its root');
    }
    const entry = await lstat(path);
    if (entry.isSymbolicLink() || !entry.isDirectory()) throw new Error('Unsafe avatar storage directory');
    return resolved;
  }

  #isWithin(path: string, parent: string): boolean {
    const child = relative(resolve(parent), resolve(path));
    return child === '' || (!child.startsWith(`..${sep}`) && child !== '..');
  }
}
