import { flushQueue, isEnqueueWindowOpen } from "./_agents-queue.js";

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    },
  });
}

async function handleFlush(context) {
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Content-Type": "application/json",
  };
  const apiKey = context.env.AGENTS_API_KEY;
  const kv = context.env.LEADS_QUEUE;

  if (!apiKey) {
    return new Response(JSON.stringify({ error: "AGENTS_API_KEY not configured" }), { status: 500, headers });
  }
  if (!kv) {
    return new Response(JSON.stringify({ error: "LEADS_QUEUE KV binding not configured" }), { status: 500, headers });
  }
  if (!isEnqueueWindowOpen()) {
    return new Response(JSON.stringify({ success: false, reason: "outside_enqueue_window" }), { status: 200, headers });
  }

  try {
    const result = await flushQueue(kv, apiKey);
    return new Response(JSON.stringify({ success: true, ...result }), { status: 200, headers });
  } catch (e) {
    return new Response(JSON.stringify({ error: e.message }), { status: 500, headers });
  }
}

export async function onRequestGet(context) {
  return handleFlush(context);
}

export async function onRequestPost(context) {
  return handleFlush(context);
}
