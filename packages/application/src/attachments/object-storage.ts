export interface StoredObject {
  readonly storageKey: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly detectedMediaType: string;
  readonly published?: boolean;
}

export interface ObjectStorage {
  store(input: AsyncIterable<Uint8Array>, options: { maxBytes: number; declaredMediaType: string }): Promise<StoredObject>;
  open?(storageKey: string): Promise<AsyncIterable<Uint8Array>>;
  remove(storageKey: string): Promise<void>;
}
