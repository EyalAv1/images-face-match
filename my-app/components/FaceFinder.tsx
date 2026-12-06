"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import GallerySaver, { detectPlatform, type SavePlatform } from "./GallerySaver";

type Photo = { n: number; width: number; height: number };
type Step = "intro" | "camera" | "searching" | "results";
type GalleryStatus = {
  ready: boolean;
  indexing: boolean;
  progress: { done: number; total: number } | null;
  problem: "no-photos" | "error" | null;
};

/**
 * The whole guest flow on one screen:
 * selfie from the live camera -> matching photos -> pick some or all -> download.
 * There is deliberately no file input: the only way in is the camera.
 */
export default function FaceFinder() {
  const [step, setStep] = useState<Step>("intro");
  const [error, setError] = useState<string | null>(null);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [view, setView] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [viewer, setViewer] = useState<number | null>(null);
  const [status, setStatus] = useState<GalleryStatus | null>(null);
  // null = still checking; true = show the password screen
  const [locked, setLocked] = useState<boolean | null>(null);
  const [downloading, setDownloading] = useState(false);
  const platform = useSyncExternalStore<SavePlatform>(noSubscribe, detectPlatform, () => "desktop");
  const [saveJob, setSaveJob] = useState<number[] | null>(null);
  const verb = platform === "desktop" ? "Download" : "Save";
  const ready = status ? status.ready : null;

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // Does this browser still need the guest password?
  useEffect(() => {
    fetch("/api/login", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { required: boolean; ok: boolean }) => setLocked(d.required && !d.ok))
      .catch(() => setLocked(false));
  }, []);

  // Check the gallery, and keep checking every few seconds until it's ready.
  useEffect(() => {
    if (locked !== false) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const check = async () => {
      try {
        const res = await fetch("/api/status", { cache: "no-store" });
        if (res.status === 401) return setLocked(true);
        const s: GalleryStatus = await res.json();
        if (stopped) return;
        setStatus(s);
        if (s.ready) return;
      } catch {
        // server restarting; try again
      }
      if (!stopped) timer = setTimeout(check, 5000);
    };
    check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [locked]);

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  useEffect(() => stopCamera, [stopCamera]);

  const startCamera = async () => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("This browser can't open the camera. Please open the link in Safari or Chrome.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 1280 } },
        audio: false,
      });
      streamRef.current = stream;
      setStep("camera");
    } catch {
      setError("We need your camera to find your photos. Please allow camera access and try again.");
    }
  };

  // Attach the stream once the <video> is on screen.
  useEffect(() => {
    if (step === "camera" && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      videoRef.current.play().catch(() => {});
    }
  }, [step]);

  const capture = async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")!.drawImage(video, 0, 0);
    stopCamera();
    setStep("searching");
    setError(null);

    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.92));
    if (!blob) {
      setError("Something went wrong taking the picture. Please try again.");
      setStep("intro");
      return;
    }
    try {
      const res = await fetch("/api/match", { method: "POST", headers: { "content-type": "image/jpeg" }, body: blob });
      const data = await res.json();
      if (data.locked) setLocked(true);
      if (!res.ok) throw new Error(data.error || "Something went wrong.");
      setView(data.view);
      setPhotos(data.photos);
      setSelected(new Set());
      setSelecting(false);
      setStep("results");
    } catch (e) {
      setError((e as Error).message);
      setStep("intro");
    }
  };

  const restart = async () => {
    await fetch("/api/match", { method: "DELETE" }).catch(() => {});
    setPhotos([]);
    setView("");
    setSelected(new Set());
    setSelecting(false);
    setViewer(null);
    setStep("intro");
  };

  const toggle = (n: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(n)) next.delete(n);
      else next.add(n);
      return next;
    });

  // Preload the photos either side of the open one so swiping feels instant.
  useEffect(() => {
    if (viewer === null) return;
    for (const n of [viewer - 1, viewer + 1]) {
      if (n >= 0 && n < photos.length) new window.Image().src = `/api/photos/${n}?size=preview&v=${view}`;
    }
  }, [viewer, photos.length, view]);

  // Ask the server where to download from (it may hand back a direct link
  // that skips the Netlify forwarder, which can't carry big ZIPs).
  const download = async (picked?: number[]) => {
    if (downloading) return;
    setDownloading(true);
    setError(null);
    try {
      const res = await fetch("/api/download-link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ select: picked?.length ? picked.join(",") : null }),
      });
      const data = await res.json();
      if (data.locked) setLocked(true);
      if (!res.ok) throw new Error(data.error || "Couldn't start the download.");
      window.location.href = data.url;
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTimeout(() => setDownloading(false), 3000);
    }
  };

  // Phones save straight into the gallery; computers get a file / ZIP.
  const getPhotos = (picked?: number[]) => {
    if (platform === "desktop") return download(picked);
    setSaveJob(picked?.length ? [...picked].sort((a, b) => a - b) : photos.map((p) => p.n));
  };

  if (locked === null) return <div className="min-h-dvh" />;
  if (locked) return <PasswordGate onUnlock={() => setLocked(false)} />;

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col px-4 pb-28 pt-6 sm:px-6">
      <header className="mb-6 flex items-center gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icon.png" alt="" className="h-10 w-10 rounded-xl" />
        <span className="text-xl font-semibold tracking-tight text-violet-900">findYou</span>
        {step === "results" && (
          <button onClick={restart} className="ml-auto rounded-full px-4 py-2 text-sm font-medium text-violet-700 hover:bg-violet-100">
            Start over
          </button>
        )}
      </header>

      {error && (
        <div role="alert" className="mb-4 rounded-2xl bg-rose-50 px-4 py-3 text-sm text-rose-800 ring-1 ring-rose-200">
          {error}
        </div>
      )}

      {step === "intro" && (
        <section className="flex flex-1 flex-col items-center justify-center text-center">
          <div className="mb-8 grid h-40 w-40 place-items-center rounded-full bg-gradient-to-br from-sky-200 via-violet-200 to-amber-100 ring-8 ring-violet-100">
            <CameraIcon className="h-14 w-14 text-violet-700" />
          </div>
          <h1 className="mb-3 text-3xl font-semibold tracking-tight text-violet-950 sm:text-4xl">Find your wedding photos</h1>
          <p className="mb-8 max-w-md text-lg leading-relaxed text-zinc-600">
            Take a quick selfie and we&apos;ll show you every photo you appear in. Only you see your photos.
          </p>
          <button
            onClick={startCamera}
            disabled={ready === false}
            className="rounded-full bg-violet-700 px-8 py-4 text-lg font-semibold text-white shadow-lg shadow-violet-300 transition hover:bg-violet-800 disabled:cursor-not-allowed disabled:bg-zinc-300 disabled:shadow-none"
          >
            Take a selfie
          </button>
          {ready === false && status && <PreparingNote status={status} />}
          <p className="mt-6 max-w-sm text-xs text-zinc-400">Your selfie is used once to find your photos and is not saved.</p>
        </section>
      )}

      {step === "camera" && (
        <section className="flex flex-1 flex-col items-center justify-center">
          <div className="relative aspect-[3/4] w-full max-w-sm overflow-hidden rounded-3xl bg-black shadow-xl">
            <video ref={videoRef} playsInline muted className="h-full w-full -scale-x-100 object-cover" />
            <div className="pointer-events-none absolute inset-0 grid place-items-center">
              <div className="h-[62%] w-[70%] rounded-[50%] shadow-[0_0_0_9999px_rgba(0,0,0,0.45)] ring-4 ring-white/80" />
            </div>
            <p className="absolute inset-x-0 top-4 text-center text-sm font-medium text-white drop-shadow">Fit your face in the oval</p>
          </div>
          <div className="mt-6 flex items-center gap-6">
            <button
              onClick={() => {
                stopCamera();
                setStep("intro");
              }}
              className="rounded-full px-5 py-3 font-medium text-zinc-600 hover:bg-zinc-100"
            >
              Cancel
            </button>
            <button
              onClick={capture}
              aria-label="Take photo"
              className="grid h-20 w-20 place-items-center rounded-full bg-white ring-4 ring-violet-700 transition active:scale-95"
            >
              <span className="h-14 w-14 rounded-full bg-violet-700" />
            </button>
            <span className="w-[84px]" />
          </div>
        </section>
      )}

      {step === "searching" && (
        <section className="flex flex-1 flex-col items-center justify-center text-center">
          <div className="mb-6 h-16 w-16 animate-spin rounded-full border-4 border-violet-200 border-t-violet-700" />
          <h2 className="text-2xl font-semibold text-violet-950">Looking for you…</h2>
          <p className="mt-2 text-zinc-500">This takes a few seconds.</p>
        </section>
      )}

      {step === "results" && photos.length === 0 && (
        <section className="flex flex-1 flex-col items-center justify-center text-center">
          <h2 className="mb-2 text-2xl font-semibold text-violet-950">We didn&apos;t find you yet</h2>
          <p className="mb-8 max-w-md text-zinc-600">Try another selfie facing the camera in good light, without sunglasses.</p>
          <button onClick={restart} className="rounded-full bg-violet-700 px-8 py-4 text-lg font-semibold text-white">
            Try again
          </button>
        </section>
      )}

      {step === "results" && photos.length > 0 && (
        <section>
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-2xl font-semibold text-violet-950">
                We found you in {photos.length} photo{photos.length === 1 ? "" : "s"}
              </h2>
              <p className="text-sm text-zinc-500">
                {selecting ? "Tap photos to select them." : "Tap a photo to view it, or select the ones you want."}
              </p>
            </div>
            <div className="flex gap-2">
              {selecting ? (
                <>
                  <button
                    onClick={() => setSelected(selected.size === photos.length ? new Set() : new Set(photos.map((p) => p.n)))}
                    className="rounded-full px-4 py-2 text-sm font-medium text-violet-700 hover:bg-violet-100"
                  >
                    {selected.size === photos.length ? "Clear" : "Select all"}
                  </button>
                  <button
                    onClick={() => {
                      setSelecting(false);
                      setSelected(new Set());
                    }}
                    className="rounded-full px-4 py-2 text-sm font-medium text-zinc-600 hover:bg-zinc-100"
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <button onClick={() => setSelecting(true)} className="rounded-full bg-violet-100 px-4 py-2 text-sm font-medium text-violet-800 hover:bg-violet-200">
                  Select
                </button>
              )}
            </div>
          </div>

          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
            {photos.map((p) => {
              const isSel = selected.has(p.n);
              return (
                <li key={p.n}>
                  <button
                    onClick={() => (selecting ? toggle(p.n) : setViewer(p.n))}
                    aria-pressed={selecting ? isSel : undefined}
                    aria-label={`Photo ${p.n + 1}`}
                    className={`relative block aspect-square w-full overflow-hidden rounded-xl bg-violet-50 transition ${isSel ? "ring-4 ring-violet-600" : ""}`}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`/api/photos/${p.n}?size=thumb&v=${view}`}
                      alt=""
                      loading="lazy"
                      draggable={false}
                      className={`h-full w-full object-cover transition ${isSel ? "scale-95 rounded-lg" : ""}`}
                    />
                    {selecting && (
                      <span
                        className={`absolute right-2 top-2 grid h-7 w-7 place-items-center rounded-full border-2 text-sm font-bold ${
                          isSel ? "border-violet-600 bg-violet-600 text-white" : "border-white bg-black/20 text-transparent"
                        }`}
                      >
                        ✓
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>

          <div className="fixed inset-x-0 bottom-0 border-t border-violet-100 bg-white/95 px-4 py-3 backdrop-blur">
            <div className="mx-auto flex max-w-5xl items-center justify-end gap-3">
              {selecting ? (
                <button
                  onClick={() => getPhotos([...selected])}
                  disabled={!selected.size || downloading}
                  className="rounded-full bg-violet-700 px-6 py-3 font-semibold text-white hover:bg-violet-800 disabled:bg-zinc-300"
                >
                  {downloading ? "Starting download…" : `${verb} ${selected.size || ""} selected`}
                </button>
              ) : (
                <button
                  onClick={() => getPhotos()}
                  disabled={downloading}
                  className="rounded-full bg-violet-700 px-6 py-3 font-semibold text-white hover:bg-violet-800 disabled:bg-zinc-300"
                >
                  {downloading ? "Starting download…" : `${verb} all ${photos.length}`}
                </button>
              )}
            </div>
          </div>
        </section>
      )}

      {viewer !== null && (
        <div className="fixed inset-0 z-50 flex flex-col bg-black/95" role="dialog" aria-modal="true">
          <div className="flex items-center justify-between p-3 text-white">
            <span className="text-sm text-white/70">
              {viewer + 1} / {photos.length}
            </span>
            <div className="flex gap-2">
              <button
                onClick={() => getPhotos([viewer])}
                disabled={downloading}
                className="rounded-full bg-white/10 px-4 py-2 text-sm font-medium hover:bg-white/20 disabled:opacity-50"
              >
                {downloading ? "Starting…" : verb}
              </button>
              <button onClick={() => setViewer(null)} className="rounded-full bg-white/10 px-4 py-2 text-sm font-medium hover:bg-white/20">
                Close
              </button>
            </div>
          </div>
          <div className="relative flex flex-1 items-center justify-center overflow-hidden">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/api/photos/${viewer}?size=preview&v=${view}`} alt="" draggable={false} className="max-h-full max-w-full object-contain" />
            {viewer > 0 && (
              <button onClick={() => setViewer(viewer - 1)} aria-label="Previous" className="absolute left-2 rounded-full bg-white/10 px-4 py-6 text-2xl text-white hover:bg-white/20">
                ‹
              </button>
            )}
            {viewer < photos.length - 1 && (
              <button onClick={() => setViewer(viewer + 1)} aria-label="Next" className="absolute right-2 rounded-full bg-white/10 px-4 py-6 text-2xl text-white hover:bg-white/20">
                ›
              </button>
            )}
          </div>
        </div>
      )}
      {saveJob && platform !== "desktop" && <GallerySaver photos={saveJob} platform={platform} onClose={() => setSaveJob(null)} />}
    </div>
  );
}

const noSubscribe = () => () => {};

function PasswordGate({ onUnlock }: { onUnlock: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Wrong password. Please try again.");
      onUnlock();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col items-center justify-center px-6 text-center">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/icon.png" alt="" className="mb-4 h-16 w-16 rounded-2xl" />
      <h1 className="mb-2 text-3xl font-semibold tracking-tight text-violet-950">Find your wedding photos</h1>
      <p className="mb-8 text-zinc-600">Enter the password you got from the couple.</p>
      <form onSubmit={submit} className="flex w-full flex-col gap-3">
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoFocus
          autoComplete="current-password"
          placeholder="Password"
          aria-label="Password"
          className="w-full rounded-2xl border border-violet-200 bg-white px-5 py-4 text-center text-lg outline-none ring-violet-300 focus:ring-4"
        />
        {error && (
          <p role="alert" className="text-sm text-rose-700">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={busy || !password.trim()}
          className="rounded-full bg-violet-700 px-8 py-4 text-lg font-semibold text-white shadow-lg shadow-violet-300 transition hover:bg-violet-800 disabled:bg-zinc-300 disabled:shadow-none"
        >
          {busy ? "Checking…" : "Continue"}
        </button>
      </form>
    </div>
  );
}

function PreparingNote({ status }: { status: GalleryStatus }) {
  let text = "The photos are still being prepared. This page will update by itself.";
  if (status.problem === "no-photos") text = "No photos have been added yet. Please check back soon.";
  else if (status.problem === "error") text = "The photos couldn't be loaded right now. Please check back soon.";
  else if (status.progress && status.progress.total > 0)
    text = `Preparing the photos: ${status.progress.done} of ${status.progress.total}. This page will update by itself.`;
  return <p className="mt-4 max-w-sm text-sm text-zinc-500">{text}</p>;
}

function CameraIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M3 8.5A2.5 2.5 0 0 1 5.5 6h1.6l1.2-1.8A1.5 1.5 0 0 1 9.55 3.5h4.9a1.5 1.5 0 0 1 1.25.7L16.9 6h1.6A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z" />
      <circle cx="12" cy="13" r="4" />
    </svg>
  );
}
