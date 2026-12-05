import { google, drive_v3 } from "googleapis";
import { IMAGE_EXTENSIONS, PhotoStorage, StoredPhoto } from "./types";

const FOLDER = "application/vnd.google-apps.folder";
const SHORTCUT = "application/vnd.google-apps.shortcut";

export const isPhoto = (mimeType?: string | null, name?: string | null) =>
  !!mimeType?.startsWith("image/") || (!!name && IMAGE_EXTENSIONS.test(name));

/**
 * Google Drive folder, read through a service account. Share the folder with
 * the service account's email (Viewer). Guests never get a Drive link: the
 * server downloads files itself and only streams photos that matched.
 */
export class GoogleDriveStorage implements PhotoStorage {
  readonly kind = "google-drive";
  private drive: drive_v3.Drive;
  private clientEmail: string;

  constructor(private folderId: string, credentialsJson: string) {
    const credentials = JSON.parse(credentialsJson);
    this.clientEmail = credentials.client_email ?? "the service account";
    const auth = new google.auth.JWT({
      email: credentials.client_email,
      key: credentials.private_key,
      scopes: ["https://www.googleapis.com/auth/drive.readonly"],
    });
    this.drive = google.drive({ version: "v3", auth });
  }

  emptyHint(): string {
    return `No photos found in Drive folder ${this.folderId}. Share the folder with ${this.clientEmail} (Viewer) and make sure it contains photos.`;
  }

  get serviceAccountEmail() {
    return this.clientEmail;
  }

  get api() {
    return this.drive;
  }

  /** Throws a clear error if the service account can't open the folder. */
  async checkAccess(): Promise<{ name: string }> {
    try {
      const res = await this.drive.files.get({ fileId: this.folderId, fields: "id, name, mimeType", supportsAllDrives: true });
      if (res.data.mimeType !== FOLDER) throw new Error(`Drive item ${this.folderId} is not a folder.`);
      return { name: res.data.name ?? this.folderId };
    } catch (err) {
      const code = (err as { code?: number }).code;
      const reason = String((err as Error).message ?? "");
      if (code === 403 && /has not been used|is disabled|accessNotConfigured/i.test(reason)) {
        throw new Error(
          `The Google Drive API is turned off for this service account's Cloud project. Enable it at https://console.cloud.google.com/apis/library/drive.googleapis.com (Google said: ${reason.slice(0, 200)})`,
        );
      }
      if (code === 404 || code === 403) {
        throw new Error(
          `The app can't open Drive folder ${this.folderId}. In Drive, share the folder with ${this.clientEmail} as Viewer. (Google said: ${reason.slice(0, 200)})`,
        );
      }
      throw err;
    }
  }

  async list(): Promise<StoredPhoto[]> {
    await this.checkAccess();
    const out: StoredPhoto[] = [];
    const queue = [this.folderId];
    const seen = new Set<string>();
    while (queue.length) {
      const parent = queue.shift()!;
      if (seen.has(parent)) continue;
      seen.add(parent);
      let pageToken: string | undefined;
      do {
        const res = await this.drive.files.list({
          // List everything and filter here: uploads sometimes get a generic mime type.
          q: `'${parent}' in parents and trashed = false`,
          fields: "nextPageToken, files(id, name, mimeType, md5Checksum, modifiedTime, size, shortcutDetails)",
          pageSize: 1000,
          pageToken,
          supportsAllDrives: true,
          includeItemsFromAllDrives: true,
        });
        for (const f of res.data.files ?? []) {
          if (!f.id) continue;
          if (f.mimeType === FOLDER) queue.push(f.id);
          else if (f.mimeType === SHORTCUT) {
            // Follow shortcuts to photos or folders stored elsewhere in Drive.
            const target = f.shortcutDetails;
            if (!target?.targetId) continue;
            if (target.targetMimeType === FOLDER) queue.push(target.targetId);
            else if (isPhoto(target.targetMimeType, f.name))
              out.push({
                id: target.targetId,
                name: f.name ?? target.targetId,
                mimeType: target.targetMimeType?.startsWith("image/") ? target.targetMimeType : "image/jpeg",
                version: `shortcut-${f.modifiedTime}`,
              });
          } else if (isPhoto(f.mimeType, f.name))
            out.push({
              id: f.id,
              name: f.name ?? f.id,
              mimeType: f.mimeType?.startsWith("image/") ? f.mimeType : "image/jpeg",
              version: f.md5Checksum ?? `${f.modifiedTime}-${f.size}`,
            });
        }
        pageToken = res.data.nextPageToken ?? undefined;
      } while (pageToken);
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async read(id: string): Promise<Buffer> {
    const res = await this.drive.files.get(
      { fileId: id, alt: "media", supportsAllDrives: true },
      { responseType: "arraybuffer" },
    );
    return Buffer.from(res.data as ArrayBuffer);
  }
}
