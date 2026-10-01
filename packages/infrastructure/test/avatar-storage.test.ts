import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { AvatarStorage } from '../src/storage/avatar-storage';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture() { const root = await mkdtemp(join(tmpdir(), 'hh-avatar-')); roots.push(root); return { root, storage: new AvatarStorage(root) }; }
async function image(format: 'jpeg' | 'png' | 'webp', width = 640, height = 480) {
  return sharp({ create: { width, height, channels: 3, background: '#f07a4e' } })[format]().toBuffer();
}

describe('AvatarStorage', () => {
  for (const [format, mediaType] of [['jpeg', 'image/jpeg'], ['png', 'image/png'], ['webp', 'image/webp']] as const) {
    it(`normalizes ${format} to a private 512 square WebP`, async () => {
      const { root, storage } = await fixture();
      const stored = await storage.storeNormalized(await image(format), { declaredMediaType: mediaType, maxBytes: 5 * 1024 * 1024 });
      expect(stored).toMatchObject({ mediaType: 'image/webp', width: 512, height: 512, version: 1 });
      expect(stored.storageKey).toMatch(/^sha256\/[0-9a-f]{2}\/[0-9a-f]{64}\.webp$/);
      expect(await sharp(await readFile(join(root, stored.storageKey))).metadata()).toMatchObject({ format: 'webp', width: 512, height: 512 });
      expect(await readdir(join(root, '.tmp'))).toEqual([]);
    });
  }

  it('rejects a forged media type and cleans its temporary input', async () => {
    const { root, storage } = await fixture();
    await expect(storage.storeNormalized(await image('jpeg'), { declaredMediaType: 'image/png', maxBytes: 5 * 1024 * 1024 })).rejects.toMatchObject({ code: 'AVATAR_TYPE_UNSUPPORTED' });
    expect(await readdir(join(root, '.tmp'))).toEqual([]);
  });

  it('rejects oversized pixels and invalid image bytes without publishing files', async () => {
    const { root, storage } = await fixture();
    await expect(storage.storeNormalized(await image('png', 4097, 1), { declaredMediaType: 'image/png', maxBytes: 5 * 1024 * 1024 })).rejects.toMatchObject({ code: 'AVATAR_DIMENSIONS_UNSUPPORTED' });
    await expect(storage.storeNormalized(Buffer.from('not an image'), { declaredMediaType: 'image/png', maxBytes: 5 * 1024 * 1024 })).rejects.toMatchObject({ code: 'AVATAR_TYPE_UNSUPPORTED' });
    expect((await readdir(root)).filter(name => name !== '.tmp')).toEqual([]);
    expect(await readdir(join(root, '.tmp'))).toEqual([]);
  });
});
