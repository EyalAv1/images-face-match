import { google, drive_v3 } from "googleapis";
import { PhotoStorage, StoredPhoto } from "./types";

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
    const auth = new google.auth.GoogleAuth({
      credentials,
      scopes: ["https://www.googleapis.com/auth/drive.readonly"],
    });
    this.drive = google.drive({ version: "v3", auth });
  }

  emptyHint(): string {
    return `No photos found in Drive folder ${this.folderId}. Share the folder with ${this.clientEmail} (Viewer) and make sure it contains photos.`;
  }

  async list(): Promise<StoredPhoto[]> {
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
          q: `'${parent}' in parents and trashed = false and (mimeType contains 'image/' or mimeType = 'application/vnd.google-apps.folder' or mimeType = 'application/vnd.google-apps.shortcut')`,
          fields: "nextPageToken, files(id, name, mimeType, md5Checksum, modifiedTime, size, shortcutDetails)",
          pageSize: 1000,
          pageToken,
          supportsAllDrives: true,
          includeItemsFromAllDrives: true,
        });
        for (const f of res.data.files ?? []) {
          if (!f.id) continue;
          if (f.mimeType === "application/vnd.google-apps.folder") queue.push(f.id);
          else if (f.mimeType === "application/vnd.google-apps.shortcut") {
            // Follow shortcuts to photos or folders stored elsewhere in Drive.
            const target = f.shortcutDetails;
            if (!target?.targetId) continue;
            if (target.targetMimeType === "application/vnd.google-apps.folder") queue.push(target.targetId);
            else if (target.targetMimeType?.startsWith("image/"))
              out.push({
                id: target.targetId,
                name: f.name ?? target.targetId,
                mimeType: target.targetMimeType,
                version: `shortcut-${f.modifiedTime}`,
              });
          } else
            out.push({
              id: f.id,
              name: f.name ?? f.id,
              mimeType: f.mimeType ?? "image/jpeg",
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
