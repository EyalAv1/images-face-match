import fs from "node:fs";
import { GoogleDriveStorage } from "./drive";
import { LocalFolderStorage } from "./local";
import { PhotoStorage } from "./types";

export type { PhotoStorage, StoredPhoto } from "./types";

let storage: PhotoStorage | null = null;

/**
 * The wedding photos folder:
 * https://drive.google.com/drive/folders/1dHCmrOOjw-Nfrq8Wy_0Xe0KANDM5dBGi
 * Override with GOOGLE_DRIVE_FOLDER_ID to use a different folder.
 */
export const DEFAULT_DRIVE_FOLDER_ID = "1dHCmrOOjw-Nfrq8Wy_0Xe0KANDM5dBGi";

/**
 * Picks the photo source from environment variables:
 *  - LOCAL_PHOTOS_DIR: a folder on the server (handy for local testing).
 *  - otherwise the Google Drive folder (GOOGLE_DRIVE_FOLDER_ID, or the wedding
 *    folder above), read with GOOGLE_SERVICE_ACCOUNT_JSON or GOOGLE_SERVICE_ACCOUNT_FILE.
 */
export function getStorage(): PhotoStorage {
  if (storage) return storage;
  if (process.env.LOCAL_PHOTOS_DIR) {
    storage = new LocalFolderStorage(process.env.LOCAL_PHOTOS_DIR);
    return storage;
  }
  const folderId = process.env.GOOGLE_DRIVE_FOLDER_ID || DEFAULT_DRIVE_FOLDER_ID;
  let creds = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!creds && process.env.GOOGLE_SERVICE_ACCOUNT_FILE) {
    creds = fs.readFileSync(process.env.GOOGLE_SERVICE_ACCOUNT_FILE, "utf8");
  }
  if (!creds) {
    throw new Error(
      "Google Drive credentials missing. Set GOOGLE_SERVICE_ACCOUNT_JSON (or GOOGLE_SERVICE_ACCOUNT_FILE), or LOCAL_PHOTOS_DIR to use a local folder.",
    );
  }
  storage = new GoogleDriveStorage(folderId, creds);
  return storage;
}

/** For tests. */
export function setStorage(s: PhotoStorage | null) {
  storage = s;
}
