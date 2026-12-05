// One command to run findYou on this computer and give guests a public link.
//   npm run share
// Builds the app, starts it, and opens a free Cloudflare "quick tunnel"
// (no account needed). The link works while this window stays open.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bin, install, Tunnel } from "cloudflared";

const root = process.cwd();
const port = Number(process.env.PORT || 3000);
const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");
const say = (msg = "") => console.log(msg);

// 1. Settings check
const envFile = path.join(root, ".env");
const env = fs.existsSync(envFile) ? fs.readFileSync(envFile, "utf8") : "";
const has = (key) => new RegExp(`^\\s*${key}\\s*=\\s*\\S`, "m").test(env) || !!process.env[key];
if (!has("GOOGLE_SERVICE_ACCOUNT_JSON") && !has("GOOGLE_SERVICE_ACCOUNT_FILE") && !has("LOCAL_PHOTOS_DIR")) {
  say("\nMissing the Google key.");
  say("Create a file named .env in this folder (copy .env.example) and set");
  say("GOOGLE_SERVICE_ACCOUNT_FILE=path/to/your-key.json   (or paste the JSON into GOOGLE_SERVICE_ACCOUNT_JSON)\n");
  process.exit(1);
}

// 2. Build
if (!process.argv.includes("--no-build")) {
  say("Building the app (about a minute)...");
  const res = spawnSync(process.execPath, [nextBin, "build"], { stdio: "inherit", env: { ...process.env, NODE_ENV: "production" } });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

// 3. Start the server
say(`Starting the app on http://localhost:${port} ...`);
const server = spawn(process.execPath, [nextBin, "start", "-p", String(port)], {
  stdio: "inherit",
  env: { ...process.env, NODE_ENV: "production" },
});
let tunnel = null;
const shutdown = (code = 0) => {
  tunnel?.stop();
  server.kill();
  process.exit(code);
};
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
server.on("exit", (code) => {
  say("The app stopped.");
  tunnel?.stop();
  process.exit(code ?? 1);
});

for (let i = 0; ; i++) {
  try {
    const r = await fetch(`http://localhost:${port}/api/status`);
    if (r.ok) break;
  } catch {}
  if (i > 120) {
    say("The app didn't start. See the messages above.");
    shutdown(1);
  }
  await new Promise((r) => setTimeout(r, 1000));
}

// 4. Public link
if (!fs.existsSync(bin)) {
  say("Downloading Cloudflare's tunnel tool (one time)...");
  await install(bin);
}
tunnel = Tunnel.quick(`http://localhost:${port}`);
let announced = false;
tunnel.on("url", (url) => {
  // cloudflared also prints its own API address; only a random subdomain is the guest link.
  if (announced || !/^https:\/\/[a-z0-9-]+\.trycloudflare\.com\/?$/.test(url) || url.includes("//api.")) return;
  announced = true;
  const line = "=".repeat(url.length + 4);
  say(`\n${line}\n  ${url}\n${line}`);
  say("Send this link to your guests. It works while this window stays open.");
  say("The first scan of the Drive folder can take a while; the page says when photos are ready.");
  say("Press Ctrl+C to stop.\n");
});
tunnel.on("error", (e) => say(`Tunnel error: ${e.message}`));
tunnel.on("exit", (code) => {
  if (code) say(`Public link closed (code ${code}). Check your internet connection and run "npm run share -- --no-build" again.`);
});
