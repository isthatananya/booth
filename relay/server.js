// Booth relay: browser mic (PCM16 16 kHz mono) -> Fireworks streaming ASR -> Convex.
// The browser cannot hold the Fireworks key, so this process adds it.
//
// Fireworks sends {segments:[{id,text}]} messages that rewrite segments by id.
// There is no per-segment final flag, so a segment is treated as final when
//   (a) a segment with a higher id appears, or
//   (b) it has not changed for FINAL_IDLE_MS, or
//   (c) the stream ends (checkpoint "final").
import http from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";

const PORT = Number(process.env.PORT ?? 8787);
const FW_KEY = process.env.FIREWORKS_API_KEY;
const CONVEX_URL = process.env.CONVEX_URL;
const ASR_URL =
  process.env.FW_ASR_URL ??
  "wss://audio-streaming.us-virginia-1.direct.fireworks.ai/v1/audio/transcriptions/streaming";
const FINAL_IDLE_MS = Number(process.env.FINAL_IDLE_MS ?? 1500);
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? "").split(",").filter(Boolean);

if (!FW_KEY || !CONVEX_URL) {
  console.error("Set FIREWORKS_API_KEY and CONVEX_URL");
  process.exit(1);
}
const convex = new ConvexHttpClient(CONVEX_URL);
const api = anyApi;

const server = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/plain" });
  res.end("booth relay ok\n");
});
const wss = new WebSocketServer({ server, path: "/stream", maxPayload: 1 << 20 });

wss.on("connection", async (client, req) => {
  const origin = req.headers.origin ?? "";
  if (ALLOWED_ORIGINS.length && !ALLOWED_ORIGINS.includes(origin)) return client.close(4003, "origin");
  const url = new URL(req.url ?? "", "http://x");
  const slug = url.searchParams.get("room") ?? "";
  const speakerKey = url.searchParams.get("key") ?? "";
  const prompt = url.searchParams.get("prompt") ?? ""; // F7 glossary terms

  let ok = false;
  try {
    ok = await convex.query(api.rooms.checkSpeaker, { slug, speakerKey });
  } catch (e) {
    console.error("checkSpeaker failed", e);
  }
  if (!ok) return client.close(4001, "bad room or key");

  const session = new Session(client, slug, speakerKey, prompt);
  session.start();
});

class Session {
  constructor(client, slug, speakerKey, prompt) {
    this.client = client;
    this.slug = slug;
    this.speakerKey = speakerKey;
    this.prompt = prompt;
    this.streamSec = Math.floor(Date.now() / 1000); // namespaces segment ids per stream
    this.segs = new Map(); // asrId -> {text, final, timer}
    this.pending = new Map(); // segKey -> latest ingest payload (coalesced)
    this.draining = false;
    this.preOpen = [];
    this.closed = false;
  }

  start() {
    const q = new URLSearchParams({ language: "en" });
    if (this.prompt) q.set("prompt", this.prompt.slice(0, 1000));
    this.up = new WebSocket(`${ASR_URL}?${q}`, { headers: { Authorization: FW_KEY } });

    this.up.on("open", () => {
      for (const b of this.preOpen) this.up.send(b);
      this.preOpen = [];
      this.status({ type: "asr_open" });
    });
    this.up.on("message", (data) => this.onAsr(data));
    this.up.on("error", (e) => {
      console.error("asr error", e.message);
      this.status({ type: "error", message: `ASR: ${e.message}` });
    });
    this.up.on("unexpected-response", (_req, res) => {
      this.status({ type: "error", message: `ASR refused: HTTP ${res.statusCode}` });
      this.client.close(4002, "asr refused");
    });
    this.up.on("close", () => {
      this.finalizeAll();
      if (this.client.readyState === WebSocket.OPEN) this.client.close(1000, "asr closed");
    });

    this.client.on("message", (data, isBinary) => {
      if (!isBinary) {
        const msg = safeJson(data);
        if (msg?.type === "stop") this.stop();
        return;
      }
      if (this.up.readyState === WebSocket.OPEN) this.up.send(data);
      else if (this.up.readyState === WebSocket.CONNECTING && this.preOpen.length < 200) this.preOpen.push(data);
    });
    this.client.on("close", () => this.stop());
  }

  stop() {
    if (this.closed) return;
    this.closed = true;
    if (this.up.readyState === WebSocket.OPEN) {
      this.up.send(JSON.stringify({ checkpoint_id: "final" }));
      setTimeout(() => this.up.close(), 5000); // in case the final checkpoint never returns
    } else {
      this.up.terminate();
    }
  }

  onAsr(data) {
    const receivedAt = Date.now();
    const msg = safeJson(data);
    if (!msg) return;
    if (msg.checkpoint_id === "final" || msg.trace_id === "final") {
      this.finalizeAll();
      this.up.close();
      return;
    }
    if (!Array.isArray(msg.segments)) return;

    let maxId = -1;
    for (const s of msg.segments) {
      const id = Number(s.id);
      if (Number.isFinite(id)) maxId = Math.max(maxId, id);
      this.update(String(s.id), String(s.text ?? ""), receivedAt);
    }
    // (a) anything below the newest id is done
    for (const [id, seg] of this.segs) {
      if (!seg.final && Number(id) < maxId) this.finalize(id);
    }
  }

  update(id, text, receivedAt) {
    let seg = this.segs.get(id);
    if (!seg) {
      seg = { text: "", final: false, timer: null };
      this.segs.set(id, seg);
    }
    if (seg.final || seg.text === text) return;
    seg.text = text;
    seg.receivedAt = receivedAt;
    this.post(id, seg, false);
    clearTimeout(seg.timer);
    seg.timer = setTimeout(() => this.finalize(id), FINAL_IDLE_MS); // (b)
  }

  finalize(id) {
    const seg = this.segs.get(id);
    if (!seg || seg.final) return;
    clearTimeout(seg.timer);
    seg.final = true;
    if (seg.text.trim()) this.post(id, seg, true);
  }

  finalizeAll() {
    for (const id of this.segs.keys()) this.finalize(id); // (c)
  }

  post(id, seg, final) {
    const segKey = `${this.streamSec}-${id}`;
    this.pending.set(segKey, {
      slug: this.slug,
      speakerKey: this.speakerKey,
      segId: segKey,
      seq: this.streamSec * 10000 + Number(id),
      text: seg.text,
      final,
      asrReceivedAt: seg.receivedAt ?? Date.now(),
    });
    this.status({ type: "segment", id: segKey, text: seg.text, final });
    void this.drain();
  }

  // One mutation in flight per session, so versions arrive in order; while
  // one is in flight, newer text for the same segment replaces older text.
  async drain() {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.pending.size) {
        const [k, payload] = this.pending.entries().next().value;
        this.pending.delete(k);
        try {
          await convex.mutation(api.segments.ingest, payload);
        } catch (e) {
          console.error("ingest failed", e.message);
        }
      }
    } finally {
      this.draining = false;
    }
  }

  status(obj) {
    if (this.client.readyState === WebSocket.OPEN) this.client.send(JSON.stringify(obj));
  }
}

function safeJson(data) {
  try {
    return JSON.parse(data.toString());
  } catch {
    return null;
  }
}

server.listen(PORT, () => console.log(`booth relay on :${PORT}`));
