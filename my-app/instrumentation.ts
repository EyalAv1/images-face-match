/**
 * Runs once when the server starts: brings the face index up to date in the
 * background, then re-checks the folder periodically so new photos show up.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.INDEX_ON_START === "false") return;
  const { syncIndex } = await import("./lib/face-index");
  const run = () => {
    syncIndex().catch((e) => console.error("[index] sync failed", e));
  };
  run();
  const minutes = Number(process.env.INDEX_INTERVAL_MINUTES ?? 30);
  if (minutes > 0) setInterval(run, minutes * 60_000).unref();
}
