// One command to run findYou on this computer and give guests a public link.
//   npm run share
// Builds the app, starts it, and opens a free Cloudflare "quick tunnel"
// (no account needed). The link works while this window stays open.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bin, install, Tunnel } from "cloudflared";
import crypto from "node:crypto";

const root = process.cwd();
const port = Number(process.env.PORT || 3000);
const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");
const say = (msg = "") => console.log(msg);

// 1. Settings check
const envFile = path.join(root, ".env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
const env = fs.existsSync(envFile) ? fs.readFileSync(envFile, "utf8") : "";
const has = (key) => new RegExp(`^\\s*${key}\\s*=\\s*\\S`, "m").test(env) || !!process.env[key];
if (!has("GOOGLE_SERVICE_ACCOUNT_JSON") && !has("GOOGLE_SERVICE_ACCOUNT_FILE") && !has("LOCAL_PHOTOS_DIR")) {
  say("\nMissing the Google key.");
  say("Create a file named .env in this folder (copy .env.example) and set");
  say("GOOGLE_SERVICE_ACCOUNT_FILE=path/to/your-key.json   (or paste the JSON into GOOGLE_SERVICE_ACCOUNT_JSON)\n");
  process.exit(1);
}
if (!process.env.APP_PASSWORD) say("Note: no APP_PASSWORD in .env, so anyone with the link can open the app.");

// Optional fixed link on Netlify that forwards to this computer.
const netlifyToken = process.env.NETLIFY_AUTH_TOKEN?.trim();
const netlifySite = process.env.NETLIFY_SITE_ID?.trim();
const netlifyOn = !!(netlifyToken && netlifySite);
const publicUrlFile = path.join(process.env.DATA_DIR || path.join(root, "data"), "public-url.txt");

const NETLIFY_API = "https://api.netlify.com/api/v1";
const netlifyFetch = async (url, init = {}) => {
  const res = await fetch(`${NETLIFY_API}${url}`, {
    ...init,
    headers: { authorization: `Bearer ${netlifyToken}`, ...init.headers },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Netlify said ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
};

/**
 * Replace the Netlify site with these files (a tiny static deploy).
 * Uses the same "file digest" upload as the Netlify CLI: Netlify only turns
 * _redirects / netlify.toml into forwarding rules that way (a zip upload
 * stores _redirects as a plain file).
 */
async function deployNetlify(files) {
  const bytes = Object.fromEntries(Object.entries(files).map(([k, v]) => [k, Buffer.from(v)]));
  const sha = (b) => crypto.createHash("sha1").update(b).digest("hex");
  const digest = Object.fromEntries(Object.entries(bytes).map(([k, b]) => [`/${k}`, sha(b)]));
  let deploy = await netlifyFetch(`/sites/${netlifySite}/deploys`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ files: digest }),
  });
  // Wait until Netlify has worked out which files it needs.
  for (let i = 0; i < 30 && deploy.state === "preparing"; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    deploy = await netlifyFetch(`/deploys/${deploy.id}`);
  }
  const required = new Set(deploy.required ?? []);
  for (const [name, b] of Object.entries(bytes)) {
    if (!required.has(sha(b))) continue;
    await netlifyFetch(`/deploys/${deploy.id}/files/${encodeURIComponent(name)}`, {
      method: "PUT",
      headers: { "content-type": "application/octet-stream" },
      body: b,
    });
  }
  // Wait until it's live so the link we print works right away.
  for (let i = 0; i < 60 && deploy.state !== "ready"; i++) {
    if (deploy.state === "error") throw new Error(deploy.error_message || "deploy failed");
    await new Promise((r) => setTimeout(r, 1000));
    deploy = await netlifyFetch(`/deploys/${deploy.id}`);
  }
  const rules = deploy.summary?.messages?.find((m) => /redirect rule/i.test(m.title ?? ""))?.title;
  if (rules) say(`Netlify: ${rules}`);
  return (deploy.ssl_url || deploy.url || "").replace(/\/$/, "");
}

/** Forwarding rule in both formats Netlify understands. */
const proxyFiles = (target, status = 200) => ({
  _redirects: `/* ${target} ${status}!\n`,
  "netlify.toml": `[[redirects]]\n  from = "/*"\n  to = "${target}"\n  status = ${status}\n  force = true\n`,
});

const OFFLINE_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>findYou</title>
<style>body{margin:0;min-height:100dvh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#faf5ff;color:#3b0764;text-align:center;padding:24px}p{color:#52525b}</style></head>
<body><div><h1>Find your wedding photos</h1><p>The photos are offline right now. Please try again a little later.</p></div></body></html>`;

async function goOffline() {
  try {
    fs.rmSync(publicUrlFile, { force: true });
  } catch {}
  if (!netlifyOn) return;
  try {
    await deployNetlify({ "index.html": OFFLINE_PAGE, ...proxyFiles("/index.html") });
  } catch {}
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
let restartTimer = null;
let stopping = false;
const shutdown = async (code = 0) => {
  if (stopping) return;
  stopping = true;
  clearTimeout(restartTimer);
  tunnel?.stop();
  server.kill();
  if (netlifyOn) say("Switching the Netlify link to the \"offline\" page...");
  await goOffline();
  process.exit(code);
};
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
process.on("SIGHUP", () => shutdown(0)); // terminal window closed
server.on("exit", (code) => {
  if (stopping) return;
  say("The app stopped.");
  shutdown(code ?? 1);
});

for (let i = 0; ; i++) {
  try {
    const r = await fetch(`http://localhost:${port}/api/status`);
    if (r.status < 500) break; // 401 = password on, still up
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
// Keep the Mac awake while sharing (closing the lid still sleeps it).
if (process.platform === "darwin") {
  try {
    spawn("caffeinate", ["-dims", "-w", String(process.pid)], { stdio: "ignore", detached: true }).unref();
  } catch {}
}

/**
 * Free Cloudflare quick tunnels get a new random address whenever they
 * restart, and they can drop (Wi-Fi change, sleep, Cloudflare hiccup). A
 * watchdog checks the tunnel every minute; when it's gone it opens a new one
 * and points the Netlify link at it, so the link guests have keeps working.
 */
let tunnelUrl = null;
let announcedOnce = false;
let failures = 0;

const scheduleRestart = (why) => {
  if (stopping || restartTimer) return;
  say(`\n${why} Opening a new public link in a few seconds...`);
  tunnelUrl = null;
  const old = tunnel;
  tunnel = null;
  try {
    old?.stop();
  } catch {}
  restartTimer = setTimeout(() => {
    restartTimer = null;
    startTunnel();
  }, 5000);
};

async function onTunnelUrl(raw) {
  const url0 = raw.replace(/\/$/, "");
  tunnelUrl = url0;
  failures = 0;
  fs.mkdirSync(path.dirname(publicUrlFile), { recursive: true });
  fs.writeFileSync(publicUrlFile, url0 + "\n");

  let url = url0;
  if (netlifyOn) {
    say("Pointing your Netlify link at this computer...");
    // Give the new tunnel a few seconds to come up before Netlify starts forwarding.
    await new Promise((r) => setTimeout(r, 5000));
    try {
      url = await deployNetlify(proxyFiles(`${url0}/:splat`));
      // Check the forwarding really works before telling you to share it.
      const probe = await fetch(`${url}/api/login`, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
      const body = probe ? await probe.text() : "";
      if (!body.includes('"required"')) {
        say(`Netlify is up but isn't forwarding to this computer yet (got ${probe?.status ?? "no answer"}).`);
        say("Guests can use the direct link below in the meantime; please send this message to Claude.");
        url = url0;
      }
    } catch (e) {
      say(`Couldn't update Netlify (${e.message}). Check NETLIFY_AUTH_TOKEN and NETLIFY_SITE_ID in .env.`);
      say("Guests can use the direct link below in the meantime.");
    }
  }
  if (announcedOnce && netlifyOn && url !== url0) {
    say(`Reconnected. ${url} works again (no need to send guests anything new).\n`);
    return;
  }
  announcedOnce = true;
  const line = "=".repeat(url.length + 4);
  say(`\n${line}\n  ${url}\n${line}`);
  say(netlifyOn && url !== url0
    ? "Send this link to your guests. It stays the same every time; it works while this window stays open."
    : "Send this link to your guests. It works while this window stays open.");
  say("The first scan of the Drive folder can take a while; the page says when photos are ready.");
  say("Keep this window open and the computer awake, plugged in and with the lid open.");
  say("Press Ctrl+C to stop.\n");
}

function startTunnel() {
  if (stopping) return;
  const t = Tunnel.quick(`http://localhost:${port}`);
  tunnel = t;
  let got = false;
  t.on("url", (raw) => {
    // cloudflared also prints its own API address; only a random subdomain is the guest link.
    if (got || tunnel !== t || !/^https:\/\/[a-z0-9-]+\.trycloudflare\.com\/?$/.test(raw) || raw.includes("//api.")) return;
    got = true;
    onTunnelUrl(raw).catch((e) => say(`Couldn't set up the link: ${e.message}`));
  });
  t.on("error", (e) => say(`Tunnel error: ${e.message}`));
  t.on("exit", (code) => {
    if (tunnel === t) scheduleRestart(`The public link closed (code ${code ?? "?"}).`);
  });
  // If no address shows up within a minute, try again.
  setTimeout(() => {
    if (!got && tunnel === t) scheduleRestart("The public link didn't start.");
  }, 60_000);
}

// Watchdog: is the current tunnel still reachable from the internet?
setInterval(async () => {
  if (stopping || !tunnelUrl || restartTimer) return;
  const url = tunnelUrl;
  const ok = await fetch(`${url}/api/login`, { signal: AbortSignal.timeout(15_000) })
    .then((r) => r.status < 500)
    .catch(() => false);
  if (url !== tunnelUrl) return;
  failures = ok ? 0 : failures + 1;
  if (failures >= 2) scheduleRestart("The public link stopped working.");
}, 60_000).unref();

startTunnel();
