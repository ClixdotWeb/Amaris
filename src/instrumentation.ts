/** Runs once when the server starts: the background sender for email and WhatsApp messages. */
export async function register() {
  // Written this way round so the edge build (middleware) leaves the import out
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    const { startWorker } = await import("./lib/notifications/worker");
    startWorker();
  }
}
