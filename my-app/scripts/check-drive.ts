// Shows what the app can see in the Google Drive folder.
//   npm run check-drive
import fs from "node:fs";
import { DEFAULT_DRIVE_FOLDER_ID } from "../lib/storage";
import { GoogleDriveStorage, isPhoto } from "../lib/storage/drive";

if (fs.existsSync(".env")) process.loadEnvFile(".env");

(async () => {
  const folderId = process.env.GOOGLE_DRIVE_FOLDER_ID || DEFAULT_DRIVE_FOLDER_ID;
  let creds = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!creds && process.env.GOOGLE_SERVICE_ACCOUNT_FILE) creds = fs.readFileSync(process.env.GOOGLE_SERVICE_ACCOUNT_FILE, "utf8");
  if (!creds) {
    console.log("No Google key found. Set GOOGLE_SERVICE_ACCOUNT_FILE in .env.");
    process.exit(1);
  }
  const drive = new GoogleDriveStorage(folderId, creds);
  console.log(`Service account: ${drive.serviceAccountEmail}`);
  console.log(`Folder id:       ${folderId}`);

  try {
    const { name } = await drive.checkAccess();
    console.log(`Folder access:   OK ("${name}")`);
  } catch (err) {
    console.log(`Folder access:   FAILED\n  ${(err as Error).message}`);
    process.exit(1);
  }

  const res = await drive.api.files.list({
    q: `'${folderId}' in parents and trashed = false`,
    fields: "files(name, mimeType)",
    pageSize: 1000,
    supportsAllDrives: true,
    includeItemsFromAllDrives: true,
  });
  const items = res.data.files ?? [];
  const byType = new Map<string, number>();
  for (const f of items) byType.set(f.mimeType ?? "?", (byType.get(f.mimeType ?? "?") ?? 0) + 1);
  console.log(`\nItems directly in the folder: ${items.length}`);
  for (const [t, n] of byType) console.log(`  ${n} x ${t}`);
  const others = items.filter((f) => !isPhoto(f.mimeType, f.name) && !f.mimeType?.startsWith("application/vnd.google-apps.")).slice(0, 5);
  if (others.length) console.log(`  Not photos (examples): ${others.map((f) => f.name).join(", ")}`);

  const photos = await drive.list();
  console.log(`\nPhotos the app will use (including sub-folders): ${photos.length}`);
  for (const p of photos.slice(0, 5)) console.log(`  ${p.name}`);
  if (photos.length === 0 && items.length === 0) {
    console.log("\nThe folder looks empty to the app. If you see photos in Drive, they may be in a different folder than this id.");
  }
})().catch((err) => {
  console.error(`Error: ${(err as Error).message}`);
  process.exit(1);
});
