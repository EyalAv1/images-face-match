# findYou: find your wedding photos with a selfie

Guests open a link, take a selfie with their phone's camera, and see only the
photos they appear in. They can download all of them or pick some.

## How it keeps photos private

| Rule | How it's enforced |
| --- | --- |
| Selfie must be taken live, no uploads | The page has no file picker. The only input is the live camera (`getUserMedia`). The server only accepts a JPEG/PNG/WebP body from that capture, and the selfie is analyzed in memory and never saved. |
| Guests never get access to the folder | The photo folder is private and shared only with a Google service account. The browser never sees a Drive link, file id or file name list. The server downloads photos itself. |
| Guests only see their own photos | A selfie creates a random, 30-minute, `httpOnly` session that holds the list of matched photos. Every image and download request is checked against that list. Photos are addressed by position in *your* list (`/api/photos/0`, `/api/photos/1`, ...), so there's no way to ask for a photo outside it. |
| "Download all" = only matched photos | `/api/download` zips exactly the session's matched photos. `?select=0,3` downloads a subset; positions outside the match are ignored. |

Also: per-IP rate limit on selfie attempts (20 per 10 minutes by default), the
camera permission is restricted to this site, and admin endpoints are off
unless `ADMIN_TOKEN` is set.

> Note: a browser can't *prove* a picture came from a camera. Someone
> technical could send a stored image to the API directly. If that matters,
> add a liveness check (e.g. a "turn your head" step) later.

## How matching works

Face AI running on your own machine (no paid API, photos never leave your
server and Drive):

1. **Indexing (once per photo).** On startup, and every 30 minutes, the server
   lists the Drive folder (including sub-folders and shortcuts), finds every
   face with the
   [YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet)
   detector (also scanning tiles so small faces in group shots are found),
   and stores a face fingerprint for each face, plus a small thumbnail. Only
   new or changed photos are processed.
2. **Matching (per selfie).** The selfie must show one face looking at the
   camera. Its fingerprint is compared with every stored face; photos with a
   face above the match threshold are returned. Small faces (under 64 px) and
   turned-away faces must match more strongly, because their fingerprints are
   noisy and can look like anyone.

**Fingerprint model.** By default the app uses **ArcFace R50** from
[InsightFace](https://github.com/deepinsight/insightface) (`w600k_r50.onnx`),
which separates different people far better than the lighter
[SFace](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface)
model, so strangers' photos don't show up. InsightFace allows its models for
**non-commercial use only**, which fits a private wedding. To use only the
Apache-licensed SFace model, install with `SKIP_ARCFACE=1 npm install` or set
`RECOGNIZER=sface`. Switching models re-scans all photos automatically.

`npm install` downloads the models (`npm run models`; ArcFace is a one-time
~290 MB download).

## Storage: Google Drive (recommended)

Drive is free, the photographer can just drop photos into a folder, and a
service account keeps it private.

1. In [Google Cloud Console](https://console.cloud.google.com/) create a
   project, enable the **Google Drive API**.
2. **IAM & Admin → Service Accounts → Create**. Open it, **Keys → Add key →
   JSON**. Keep the downloaded file secret.
3. In Google Drive, share the wedding folder with the service account's email
   (`...@...iam.gserviceaccount.com`) as **Viewer**. Don't make the folder public.
4. Set `GOOGLE_SERVICE_ACCOUNT_JSON` (see `.env.example`).

The wedding folder
([link](https://drive.google.com/drive/folders/1dHCmrOOjw-Nfrq8Wy_0Xe0KANDM5dBGi))
is the built-in default (`DEFAULT_DRIVE_FOLDER_ID` in `lib/storage/index.ts`).
To use a different folder, set `GOOGLE_DRIVE_FOLDER_ID` to the part after
`/folders/` in its URL. Setting `LOCAL_PHOTOS_DIR` uses a folder on the server
instead (it takes priority over Drive).

## Run locally

```bash
cd my-app
npm install            # also downloads the face models into ./models
cp .env.example .env   # fill in Drive settings, or set LOCAL_PHOTOS_DIR
npm run dev            # http://localhost:3000
```

The camera works on `localhost` and on HTTPS sites only. To test on a phone,
deploy it or use an HTTPS tunnel.

Useful commands:

```bash
npm test               # unit + end-to-end matching tests
npm run index          # build/refresh the face index from the CLI
npm run index -- --full
```

## Run it for guests for free (from your computer)

```bash
cd my-app
npm install                 # first time only
npm run share
```

Put your Google key file in the `my-app` folder (for example `google-key.json`)
and create `my-app/.env` with:

```
GOOGLE_SERVICE_ACCOUNT_FILE=google-key.json
```

`npm run share` builds the app, starts it, and prints a public
`https://....trycloudflare.com` link (a free Cloudflare quick tunnel, no
account needed). Send that link to guests. It works while the window stays
open and the computer is awake and online. The link changes each time you
restart, so send the new one if you restart. `npm run share -- --no-build`
skips the build when nothing changed.

### Guest password

Add `APP_PASSWORD=...` to `.env`. Guests then see a password screen first;
nothing (status, selfie matching, photos, downloads) works without it. A
browser that entered it stays unlocked for 30 days. Leave it empty to turn the
screen off. Never commit the password.

### A fixed link on Netlify (free)

The trycloudflare link changes every restart. To give guests one link that
never changes, `npm run share` can point a free Netlify site at your computer
each time it starts:

1. Create a site on Netlify (any name; `eyal-ofek-photos.netlify.app` exists already).
2. In Netlify, open your avatar → **User settings** → **Applications** →
   **Personal access tokens** → **New access token**, and copy it.
3. Add to `.env`:
   ```
   NETLIFY_AUTH_TOKEN=the-token
   NETLIFY_SITE_ID=the site's "Project ID" from Site configuration
   ```

Then `npm run share` deploys a tiny forwarding rule (`_redirects`) to that site
and prints the netlify.app link. The face matching still runs on your computer
(Netlify's servers are too small and too short-lived for it). Downloads go
straight to the tunnel with a 15-minute link, because Netlify cuts forwarded
requests off after about 26 seconds. When you stop with Ctrl+C the site
switches to a "photos are offline right now" page.

Quick tunnels can drop (Wi-Fi change, sleep, a Cloudflare hiccup) and come
back with a new address. `npm run share` checks the tunnel every minute and,
if it's gone, opens a new one and re-points the Netlify link automatically,
so the link guests have keeps working. On a Mac it also keeps the computer
awake while sharing; closing the lid still puts it to sleep.

## Deploy to a server

Face matching needs a normal server (not serverless) with **at least 1 GB of
RAM** and a **persistent disk** for the index and thumbnails. The included
`Dockerfile` works on Render, Railway, Fly.io, or any VPS:

```bash
docker build -t findyou .
docker run -p 3000:3000 -v findyou-data:/data --env-file .env findyou
```

On Render: New → Web Service → this repo, root directory `my-app`, runtime
Docker, add a disk mounted at `/data`, and set the environment variables.

Indexing speed is roughly 2–5 photos per second per CPU, so 2,000 photos take
about 10–20 minutes the first time. Check progress with:

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://your-site/api/admin/status
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://your-site/api/admin/reindex
```

## Tuning

Defaults: `MATCH_THRESHOLD` 0.40 with ArcFace, 0.48 with SFace.

- Guests see strangers' photos → raise it (e.g. 0.45 with ArcFace).
- Guests are missing photos → lower it (e.g. 0.35 with ArcFace).

## Code map

- `components/FaceFinder.tsx`: the whole guest UI (camera, gallery, select, download)
- `app/api/match`: selfie → matched photos + private session
- `app/api/photos/[n]`: thumbnail/preview of match #n (session-checked)
- `app/api/download`: original files, one or a ZIP (session-checked)
- `lib/face/`: face detection, alignment and fingerprints (ONNX Runtime)
- `lib/face-index.ts`: incremental indexing and matching
- `lib/storage/`: Google Drive and local folder sources
- `instrumentation.ts`: starts indexing when the server boots
