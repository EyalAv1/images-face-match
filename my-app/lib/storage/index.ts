import fs from "node:fs";
import { GoogleDriveStorage } from "./drive";
import { LocalFolderStorage } from "./local";
import { PhotoStorage } from "./types";

export type { PhotoStorage, StoredPhoto } from "./types";

let storage: PhotoStorage | null = null;

/**
 * Picks the photo source from environment variables:
 *  - GOOGLE_DRIVE_FOLDER_ID + GOOGLE_SERVICE_ACCOUNT_JSON (or GOOGLE_SERVICE_ACCOUNT_FILE)
 *  - or LOCAL_PHOTOS_DIR for a folder on the server.
 */
export function getStorage(): PhotoStorage {
  if (storage) return storage;
  const folderId = process.env.GOOGLE_DRIVE_FOLDER_ID;
  if (folderId) {
    let creds = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    if (!creds && process.env.GOOGLE_SERVICE_ACCOUNT_FILE) {
      creds = fs.readFileSync(process.env.GOOGLE_SERVICE_ACCOUNT_FILE, "utf8");
    }
    if (!creds) throw new Error("GOOGLE_DRIVE_FOLDER_ID is set but no service account credentials were given.");
    storage = new GoogleDriveStorage(folderId, creds);
  } else if (process.env.LOCAL_PHOTOS_DIR) {
    storage = new LocalFolderStorage(process.env.LOCAL_PHOTOS_DIR);
  } else {
    throw new Error("No photo storage configured. Set GOOGLE_DRIVE_FOLDER_ID or LOCAL_PHOTOS_DIR.");
  }
  return storage;
}

/** For tests. */
export function setStorage(s: PhotoStorage | null) {
  storage = s;
}
