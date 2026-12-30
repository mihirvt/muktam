import { flushQueue, isEnqueueWindowOpen } from "./api/_agents-queue.js";

let lastFlushAt = 0;
const FLUSH_COOLDOWN_MS = 2 * 60 * 1000;

export async function onRequest(context) {
  try {
    const { request, env, waitUntil } = context;
    const url = new URL(request.url);
    const isPageRequest = request.method === "GET" && !url.pathname.startsWith("/api/");
    const now = Date.now();

    if (
      isPageRequest &&
      env.LEADS_QUEUE &&
      env.AGENTS_API_KEY &&
      isEnqueueWindowOpen() &&
      now - lastFlushAt > FLUSH_COOLDOWN_MS
    ) {
      lastFlushAt = now;
      const flushPromise = flushQueue(env.LEADS_QUEUE, env.AGENTS_API_KEY)
        .catch((e) => console.error("[middleware] Queue flush error:", e));
      if (typeof waitUntil === "function") {
        waitUntil(flushPromise);
      } else {
        await flushPromise;
      }
    }
  } catch (e) {
    console.error("[middleware] error:", e);
  }

  return context.next();
}
