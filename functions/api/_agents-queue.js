export const AGENTS_ENQUEUE_URL = "https://agents.muktam.online/api/v1/public/campaign/00d4affea3b04a70b792315951e00e6f85f843a577fa43349930f137aa1f2be6/leads";

const QUEUE_PREFIX = "pending:";

// The campaign enqueue endpoint is unavailable 9pm-9am IST.
export function isEnqueueWindowOpen(now = new Date()) {
  const istMs = now.getTime() + (5 * 60 + 30) * 60 * 1000;
  const istHour = new Date(istMs).getUTCHours();
  return istHour >= 9 && istHour < 21;
}

function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
}

export async function postToCampaign(payload, apiKey) {
  try {
    const res = await fetchWithTimeout(AGENTS_ENQUEUE_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": apiKey,
      },
      body: JSON.stringify(payload),
    }, 8000);
    if (!res.ok) {
      let text = "";
      try {
        text = await res.text();
      } catch (e) {
        // ignore read errors
      }
      return { ok: false, status: res.status, error: text };
    }
    return { ok: true, status: res.status };
  } catch (e) {
    return { ok: false, status: 0, error: e && e.message ? e.message : String(e) };
  }
}

function makeQueueKey() {
  return QUEUE_PREFIX + String(Date.now()).padStart(13, "0") + ":" + Math.random().toString(36).slice(2, 10);
}

export async function queueLead(kv, payload) {
  if (!kv) return false;
  await kv.put(makeQueueKey(), JSON.stringify(payload));
  return true;
}

export async function flushQueue(kv, apiKey, maxItems = 25) {
  const summary = { attempted: 0, sent: 0, dropped: 0, stopped: false };
  if (!kv || !apiKey) return summary;

  const list = await kv.list({ prefix: QUEUE_PREFIX, limit: maxItems });
  for (const key of list.keys) {
    summary.attempted += 1;
    const raw = await kv.get(key.name);
    if (!raw) {
      await kv.delete(key.name);
      summary.dropped += 1;
      continue;
    }

    let payload;
    try {
      payload = JSON.parse(raw);
    } catch (e) {
      await kv.delete(key.name);
      summary.dropped += 1;
      continue;
    }

    const result = await postToCampaign(payload, apiKey);
    if (result.ok) {
      await kv.delete(key.name);
      summary.sent += 1;
    } else if (result.status === 0 || result.status === 429 || result.status >= 500) {
      // Endpoint unavailable or rate-limited; keep queued for the next attempt.
      summary.stopped = true;
      console.warn("[agents-queue] Endpoint unavailable, will retry queued leads later:", result.status, result.error);
      return summary;
    } else {
      // Permanent rejection (e.g. bad payload) — drop so the queue doesn't clog.
      console.error("[agents-queue] Dropping undeliverable queued lead:", result.status, result.error);
      await kv.delete(key.name);
      summary.dropped += 1;
    }
  }

  return summary;
}
