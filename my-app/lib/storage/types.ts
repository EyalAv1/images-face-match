export interface StoredPhoto {
  /** Storage-specific id. Never sent to the browser. */
  id: string;
  name: string;
  mimeType: string;
  /** Changes when the file changes; used for incremental re-indexing. */
  version: string;
}

export interface PhotoStorage {
  readonly kind: string;
  /** Hint printed when the source looks empty (e.g. which account needs access). */
  emptyHint?(): string;
  list(): Promise<StoredPhoto[]>;
  read(id: string): Promise<Buffer>;
}

export const IMAGE_EXTENSIONS = /\.(jpe?g|png|webp|heic|heif|tiff?)$/i;
