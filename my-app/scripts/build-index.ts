// Analyze every photo in the configured storage and write data/face-index.json.
//   npm run index            (only new/changed photos)
//   npm run index -- --full  (re-analyze everything)
import { getIndexStatus, syncIndex } from "../lib/face-index";

(async () => {
  const full = process.argv.includes("--full");
  await syncIndex({ full, log: (m) => console.log(m) });
  const s = getIndexStatus();
  console.log(`Index: ${s.photos} photos, ${s.faces} faces${s.error ? `, error: ${s.error}` : ""}`);
  process.exit(s.state === "error" ? 1 : 0);
})();
