"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type SavePlatform = "ios" | "android" | "desktop";

/** Phones save photos one by one into the gallery; computers get a ZIP. */
export function detectPlatform(): SavePlatform {
  if (typeof navigator === "undefined") return "desktop";
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  if (ios) return typeof navigator.share === "function" ? "ios" : "desktop";
  if (/Android/i.test(ua)) return "android";
  return "desktop";
}

/** Photos per share sheet. iPhones get slow with many big photos at once. */
const BATCH = 20;

type Phase =
  | { kind: "fetching"; done: number; total: number }
  | { kind: "ready"; files: File[] }
  | { kind: "finished" }
  | { kind: "error"; message: string };

async function fetchPhoto(n: number, signal: AbortSignal): Promise<File> {
  const res = await fetch(`/api/download?select=${n}`, { signal, cache: "no-store" });
  if (!res.ok) {
    let msg = "Couldn't get a photo. Please try again.";
    try {
      msg = (await res.json()).error || msg;
    } catch {}
    throw new Error(msg);
  }
  const blob = await res.blob();
  const cd = res.headers.get("content-disposition") ?? "";
  const name = /filename="([^"]+)"/.exec(cd)?.[1] ?? `photo-${n + 1}.jpg`;
  return new File([blob], name, { type: blob.type || "image/jpeg" });
}

/** Fetch with a few downloads in flight, in order. */
async function fetchAll(ns: number[], signal: AbortSignal, onProgress: (done: number) => void) {
  const out: File[] = new Array(ns.length);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < ns.length) {
      const i = next++;
      out[i] = await fetchPhoto(ns[i], signal);
      onProgress(++done);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return out;
}

function saveFile(file: File) {
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Saves the picked photos to the phone's gallery.
 * iPhone: opens the share sheet with the photos, where "Save N Images" puts
 * them in Photos (a web page can't write to Photos by itself; this is the
 * one-tap way). Batches of 20, so a long list takes a few taps.
 * Android: saves each photo as its own file, which shows up in Google Photos /
 * Gallery under "Download".
 */
export default function GallerySaver({
  photos,
  platform,
  onClose,
}: {
  photos: number[];
  platform: Exclude<SavePlatform, "desktop">;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: "fetching", done: 0, total: Math.min(BATCH, photos.length) });
  const [batchStart, setBatchStart] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const total = photos.length;

  const prepare = useCallback(
    async (start: number) => {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      // Android saves everything in one go; iPhone works in share-sheet batches.
      const ns = platform === "android" ? photos.slice(start) : photos.slice(start, start + BATCH);
      setBatchStart(start);
      setPhase({ kind: "fetching", done: 0, total: ns.length });
      try {
        if (platform === "android") {
          // Save each photo as soon as it arrives.
          let done = 0;
          for (const n of ns) {
            saveFile(await fetchPhoto(n, ac.signal));
            setPhase({ kind: "fetching", done: ++done, total: ns.length });
            await new Promise((r) => setTimeout(r, 400));
          }
          setPhase({ kind: "finished" });
          return;
        }
        const files = await fetchAll(ns, ac.signal, (done) => setPhase({ kind: "fetching", done, total: ns.length }));
        setPhase({ kind: "ready", files });
      } catch (e) {
        if (ac.signal.aborted) return;
        setPhase({ kind: "error", message: (e as Error).message });
      }
    },
    [photos, platform],
  );

  useEffect(() => {
    const t = setTimeout(() => prepare(0), 0);
    return () => {
      clearTimeout(t);
      abortRef.current?.abort();
    };
  }, [prepare]);

  const share = async (files: File[]) => {
    try {
      await navigator.share({ files });
    } catch (e) {
      if ((e as Error).name === "AbortError") return; // closed the sheet; let them try again
      // Very old iOS without file sharing: fall back to opening each photo.
      files.forEach(saveFile);
    }
    const nextStart = batchStart + files.length;
    if (nextStart < total) prepare(nextStart);
    else setPhase({ kind: "finished" });
  };

  const close = () => {
    abortRef.current?.abort();
    onClose();
  };

  const range = (n: number) => (total > BATCH ? ` (${batchStart + 1}–${batchStart + n} of ${total})` : "");

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/50 p-4 sm:items-center" role="dialog" aria-modal="true">
      <div className="w-full max-w-sm rounded-3xl bg-white p-6 text-center shadow-2xl">
        {phase.kind === "fetching" && (
          <>
            <h3 className="mb-1 text-lg font-semibold text-violet-950">
              {platform === "android" ? "Saving your photos…" : "Getting your photos ready…"}
            </h3>
            <p className="mb-4 text-sm text-zinc-500">
              {phase.done} of {phase.total}
              {platform === "ios" ? range(phase.total) : ""}
            </p>
            <div className="mb-5 h-2 overflow-hidden rounded-full bg-violet-100">
              <div className="h-full bg-violet-600 transition-all" style={{ width: `${(phase.done / Math.max(1, phase.total)) * 100}%` }} />
            </div>
          </>
        )}
        {phase.kind === "ready" && (
          <>
            <h3 className="mb-1 text-lg font-semibold text-violet-950">
              {phase.files.length} photo{phase.files.length === 1 ? "" : "s"} ready{range(phase.files.length)}
            </h3>
            <p className="mb-5 text-sm text-zinc-500">
              Tap the button, then choose <b>&ldquo;Save {phase.files.length === 1 ? "Image" : `${phase.files.length} Images`}&rdquo;</b>.
            </p>
            <button
              onClick={() => share(phase.files)}
              className="mb-3 w-full rounded-full bg-violet-700 px-6 py-4 text-lg font-semibold text-white hover:bg-violet-800"
            >
              Save to Photos
            </button>
          </>
        )}
        {phase.kind === "finished" && (
          <>
            <h3 className="mb-1 text-lg font-semibold text-violet-950">Done!</h3>
            <p className="mb-5 text-sm text-zinc-500">
              {platform === "ios"
                ? "Your photos are in the Photos app."
                : "Your photos are saved. Find them in Google Photos or Gallery, under “Download”."}
            </p>
          </>
        )}
        {phase.kind === "error" && (
          <>
            <h3 className="mb-1 text-lg font-semibold text-rose-800">Something went wrong</h3>
            <p className="mb-5 text-sm text-zinc-600">{phase.message}</p>
            <button
              onClick={() => prepare(batchStart)}
              className="mb-3 w-full rounded-full bg-violet-700 px-6 py-3 font-semibold text-white hover:bg-violet-800"
            >
              Try again
            </button>
          </>
        )}
        <button onClick={close} className="w-full rounded-full px-6 py-3 font-medium text-zinc-600 hover:bg-zinc-100">
          {phase.kind === "finished" ? "Close" : "Cancel"}
        </button>
      </div>
    </div>
  );
}
