// Booth relay: browser mic (PCM16 16 kHz mono) -> speech to text -> Convex.
// The browser cannot hold the STT key, so this process adds it.
//
// STT_PROVIDER selects the speech-to-text path:
//   assemblyai (default)  AssemblyAI Universal-Streaming over WebSocket: mic
//                    PCM goes straight through; partial Turn messages are
//                    drafts, end_of_turn Turns are finals.
//   modal            faster-whisper large-v3-turbo on Modal (modal_stt.py),
//                    a scale-to-zero GPU web endpoint; chunked 1.5 s windows
//                    with 0.5 s overlap. Fallback.
//   groq             Groq's open-weight Whisper (whisper-large-v3-turbo), same chunking.
//   faster-whisper   Fallback: open-weight Whisper run locally in this process
//                    via relay/whisper_worker.py (pip install faster-whisper).
//   fireworks        Legacy Fireworks streaming ASR (wss). Fireworks deprecated
//                    audio inference in June 2026; kept only for when it returns.
//
// In the Fireworks path segments rewrite by id with no final flag, so a
// segment is final when a higher id appears, when it is unchanged for
// FINAL_IDLE_MS, or when the stream ends. Chunked providers finalize a
// segment when the next chunk arrives, after FINAL_IDLE_MS of silence, or on
// stop. AssemblyAI finalizes on end_of_turn — the same Convex ingest path for all.
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";

const PORT = Number(process.env.PORT ?? 8787);
const CONVEX_URL = process.env.CONVEX_URL;
const STT_PROVIDER = (process.env.STT_PROVIDER ?? "assemblyai").toLowerCase();
const FW_KEY = process.env.FIREWORKS_API_KEY;
const ASR_URL =
  process.env.FW_ASR_URL ??
  "wss://audio-streaming.us-virginia-1.direct.fireworks.ai/v1/audio/transcriptions/streaming";
const AAI_KEY = process.env.ASSEMBLYAI_API_KEY;
const AAI_WS_URL = process.env.ASSEMBLYAI_WS_URL ?? "wss://streaming.assemblyai.com/v3/ws";
const AAI_SPEECH_MODEL = process.env.ASSEMBLYAI_SPEECH_MODEL; // default: server default (realtime-agent)
const AAI_MODE = process.env.ASSEMBLYAI_MODE ?? "min_latency";
const GROQ_KEY = process.env.GROQ_API_KEY;
const GROQ_URL = process.env.GROQ_URL ?? "https://api.groq.com/openai/v1/audio/transcriptions";
const GROQ_MODEL = process.env.GROQ_MODEL ?? "whisper-large-v3-turbo";
const MODAL_STT_URL = process.env.MODAL_STT_URL;
const MODAL_STT_TOKEN = process.env.MODAL_STT_TOKEN; // optional bearer, if the endpoint is protected
const PYTHON_BIN = process.env.PYTHON_BIN ?? "python";
const WHISPER_MODEL = process.env.WHISPER_MODEL ?? "large-v3-turbo";
const FINAL_IDLE_MS = Number(process.env.FINAL_IDLE_MS ?? 1500);
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? "").split(",").filter(Boolean);

if (!CONVEX_URL) {
  console.error("Set CONVEX_URL");
  process.exit(1);
}
if (STT_PROVIDER === "assemblyai" && !AAI_KEY) {
  console.error("STT_PROVIDER=assemblyai needs ASSEMBLYAI_API_KEY");
  process.exit(1);
}
if (STT_PROVIDER === "modal" && !MODAL_STT_URL) {
  console.error("STT_PROVIDER=modal needs MODAL_STT_URL");
  process.exit(1);
}
if (STT_PROVIDER === "groq" && !GROQ_KEY) {
  console.error("STT_PROVIDER=groq needs GROQ_API_KEY");
  process.exit(1);
}
if (STT_PROVIDER === "fireworks" && !FW_KEY) {
  console.error("STT_PROVIDER=fireworks needs FIREWORKS_API_KEY");
  process.exit(1);
}
if (!["assemblyai", "modal", "groq", "faster-whisper", "fireworks"].includes(STT_PROVIDER)) {
  console.error(`Unknown STT_PROVIDER=${STT_PROVIDER} (assemblyai | modal | groq | faster-whisper | fireworks)`);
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
  const urlPrompt = url.searchParams.get("prompt") ?? ""; // optional extra terms from the client

  // Check the key and read the room's glossary in parallel, so the glossary
  // adds no time before audio starts flowing.
  let ok = false;
  let glossary = [];
  try {
    const [isSpeaker, room] = await Promise.all([
      convex.query(api.rooms.checkSpeaker, { slug, speakerKey }),
      convex.query(api.rooms.get, { slug }).catch(() => null),
    ]);
    ok = isSpeaker;
    glossary = Array.isArray(room?.glossary) ? room.glossary : [];
  } catch (e) {
    console.error("checkSpeaker failed", e);
  }
  if (!ok) return client.close(4001, "bad room or key");

  const terms = [...glossary, ...urlPrompt.split(",")]
    .map((t) => String(t).trim())
    .filter((t) => t && t.length <= 50)
    .slice(0, 100);
  const session = new Session(client, slug, speakerKey, terms);
  session.start();
});

// ---- PCM helpers (PCM16 16 kHz mono: 32 bytes per ms) ----
const BYTES_PER_MS = 32;
const CHUNK_MS = Number(process.env.CHUNK_MS ?? 1500);
const OVERLAP_MS = Number(process.env.OVERLAP_MS ?? 500);
const CHUNK_BYTES = CHUNK_MS * BYTES_PER_MS;
const OVERLAP_BYTES = OVERLAP_MS * BYTES_PER_MS;
const MIN_TAIL_BYTES = 300 * BYTES_PER_MS;

// The browser appends a float64 LE epoch-ms stamp to every frame (when its
// last sample left the page). Test clients that send raw PCM have no stamp.
function splitFrame(data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  if (buf.length >= 8 && buf.length % 2 === 0) {
    const ts = buf.readDoubleLE(buf.length - 8);
    if (Number.isFinite(ts) && ts > 1.6e12 && ts < Date.now() + 5000) {
      return { pcm: buf.subarray(0, buf.length - 8), at: ts };
    }
  }
  return { pcm: buf, at: Date.now() };
}

function toWav(pcm) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "ascii");
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write("WAVEfmt ", 8, "ascii");
  h.writeUInt32LE(16, 16); // fmt chunk size
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(16000, 24); // sample rate
  h.writeUInt32LE(32000, 28); // byte rate
  h.writeUInt16LE(2, 32); // block align
  h.writeUInt16LE(16, 34); // bits per sample
  h.write("data", 36, "ascii");
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

const normWord = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

// Drop the words a new chunk repeats from the tail of the previous chunk
// (the 0.5 s audio overlap comes back as overlapping text).
function trimOverlap(prevText, newText) {
  const prev = prevText.split(/\s+/).filter(Boolean);
  const next = newText.split(/\s+/).filter(Boolean);
  const max = Math.min(prev.length, next.length, 10);
  for (let k = max; k >= 1; k--) {
    let same = true;
    for (let i = 0; i < k; i++) {
      if (normWord(prev[prev.length - k + i]) !== normWord(next[i])) {
        same = false;
        break;
      }
    }
    if (same) return next.slice(k).join(" ");
  }
  return next.join(" ");
}

// ---- Providers: audio (PCM16) -> text ----
async function groqTranscribe(pcm, { language, prompt }) {
  const form = new FormData();
  form.append("file", new Blob([toWav(pcm)], { type: "audio/wav" }), "chunk.wav");
  form.append("model", GROQ_MODEL);
  form.append("language", language);
  form.append("response_format", "json");
  form.append("temperature", "0");
  if (prompt) form.append("prompt", prompt.slice(0, 800));
  const res = await fetch(GROQ_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${GROQ_KEY}` },
    body: form,
  });
  if (!res.ok) throw new Error(`Groq ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const json = await res.json();
  return String(json.text ?? "").trim();
}

// Modal endpoint (modal_stt.py): JSON in, JSON out, same body as the worker.
async function modalTranscribe(pcm, { language, prompt }) {
  const res = await fetch(MODAL_STT_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(MODAL_STT_TOKEN ? { Authorization: `Bearer ${MODAL_STT_TOKEN}` } : {}),
    },
    body: JSON.stringify({ pcm_b64: pcm.toString("base64"), language, prompt }),
  });
  if (!res.ok) throw new Error(`Modal STT ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const json = await res.json();
  if (json.error) throw new Error(`Modal STT: ${json.error}`);
  return String(json.text ?? "").trim();
}

// One persistent python worker; requests are JSON lines with base64 PCM.
let localWorker = null;
let localChain = Promise.resolve();
function startLocalWorker() {
  if (localWorker) return localWorker;
  const here = dirname(fileURLToPath(import.meta.url));
  const child = spawn(PYTHON_BIN, [join(here, "whisper_worker.py")], {
    env: { ...process.env, WHISPER_MODEL },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const pending = [];
  let buf = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      const r = pending.shift();
      if (r) r(line);
    }
  });
  child.on("exit", (code) => {
    console.error("whisper worker exited", code);
    while (pending.length) pending.shift()(JSON.stringify({ error: "worker exited" }));
    localWorker = null;
  });
  localWorker = {
    transcribe(req) {
      return new Promise((resolve) => {
        pending.push(resolve);
        child.stdin.write(JSON.stringify(req) + "\n");
      });
    },
  };
  return localWorker;
}
function fasterWhisperTranscribe(pcm, { language, prompt }) {
  // faster-whisper is not thread-safe and the worker answers in order.
  const run = localChain.then(async () => {
    const line = await startLocalWorker().transcribe({
      pcm_b64: pcm.toString("base64"),
      language,
      prompt,
    });
    const j = safeJson(line);
    if (!j || j.error) throw new Error(`faster-whisper: ${j?.error ?? "bad worker reply"}`);
    return String(j.text ?? "").trim();
  });
  localChain = run.catch(() => {});
  return run;
}

class Session {
  constructor(client, slug, speakerKey, terms) {
    this.client = client;
    this.slug = slug;
    this.speakerKey = speakerKey;
    this.terms = terms; // glossary: names and terms to keep as written
    this.prompt = terms.join(", "); // Whisper-style providers take the terms as a prompt
    this.streamSec = Math.floor(Date.now() / 1000); // namespaces segment ids per stream
    this.segs = new Map(); // segId -> {text, final, timer, receivedAt}
    this.pending = new Map(); // segKey -> latest ingest payload (coalesced)
    this.draining = false;
    this.preOpen = [];
    this.closed = false;
    this.language = "en";
  }

  start() {
    if (STT_PROVIDER === "assemblyai") return this.startAssemblyAI();
    if (STT_PROVIDER === "fireworks") return this.startFireworks();

    // Chunked providers (groq, faster-whisper): no persistent upstream.
    this.pendingAudio = Buffer.alloc(0);
    this.overlapTail = Buffer.alloc(0);
    this.lastText = "";
    this.chunkIdx = 0;
    this.chain = Promise.resolve();
    this.stopping = false;
    this.lastFrameAt = Date.now();
    this.status({ type: "asr_open" });

    this.client.on("message", (data, isBinary) => {
      if (!isBinary) {
        const msg = safeJson(data);
        if (msg?.type === "stop") this.stop();
        return;
      }
      if (this.stopping) return;
      const frame = splitFrame(data);
      this.lastFrameAt = frame.at;
      this.pendingAudio = Buffer.concat([this.pendingAudio, frame.pcm]);
      while (this.pendingAudio.length >= CHUNK_BYTES) {
        const fresh = this.pendingAudio.subarray(0, CHUNK_BYTES);
        this.pendingAudio = this.pendingAudio.subarray(CHUNK_BYTES);
        // The frame that completed this window carries the last sample; its
        // stamp is when that sample left the mic.
        this.dispatchChunk(fresh, frame.at);
      }
    });
    this.client.on("close", () => this.stop());
  }

  dispatchChunk(fresh, micLeftAt) {
    const window = Buffer.concat([this.overlapTail, fresh]);
    this.overlapTail = window.subarray(Math.max(0, window.length - OVERLAP_BYTES));
    const idx = this.chunkIdx++;
    this.chain = this.chain.then(() => this.transcribeChunk(idx, window, micLeftAt));
  }

  async transcribeChunk(idx, pcm, micLeftAt) {
    let text;
    const t0 = performance.now();
    try {
      const opts = { language: this.language, prompt: this.prompt };
      text =
        STT_PROVIDER === "modal"
          ? await modalTranscribe(pcm, opts)
          : STT_PROVIDER === "groq"
            ? await groqTranscribe(pcm, opts)
            : await fasterWhisperTranscribe(pcm, opts);
      console.log(`stt chunk ${idx} ${Math.round(performance.now() - t0)}ms`);
    } catch (e) {
      console.error("stt chunk failed", e.message);
      this.status({ type: "error", message: `STT: ${e.message}` });
      return;
    }
    const receivedAt = Date.now();
    const trimmed = trimOverlap(this.lastText, text);
    if (!trimmed) return;
    this.lastText = this.lastText ? `${this.lastText} ${trimmed}` : trimmed;
    // The previous chunk's segment is done now that the next one has text.
    if (idx > 0) this.finalize(String(idx - 1));
    this.update(String(idx), trimmed, receivedAt, micLeftAt);
  }

  stop() {
    if (this.closed) return;
    this.closed = true;
    if (STT_PROVIDER === "assemblyai") return this.stopAssemblyAI();
    if (STT_PROVIDER === "fireworks") return this.stopFireworks();
    this.stopping = true;
    // Flush whatever audio is left as a last chunk.
    if (this.pendingAudio.length >= MIN_TAIL_BYTES) {
      const fresh = this.pendingAudio;
      this.pendingAudio = Buffer.alloc(0);
      this.dispatchChunk(fresh, this.lastFrameAt);
    }
    this.chain = this.chain.then(() => {
      for (const id of this.segs.keys()) this.finalize(id);
      if (this.client.readyState === WebSocket.OPEN) this.client.close(1000, "asr closed");
    });
  }

  // ---- AssemblyAI Universal-Streaming (v3) ----
  // Mic PCM goes straight through to AssemblyAI. Turn messages with
  // end_of_turn=false are drafts (segment id = turn_order); the end_of_turn
  // Turn is the final. micLeftAt for a final comes from the last word's end
  // (ms from stream start) mapped back through the frame timestamps.
  startAssemblyAI() {
    const q = new URLSearchParams({
      sample_rate: "16000",
      encoding: "pcm_s16le",
      include_partial_turns: "true",
    });
    if (AAI_MODE) q.set("mode", AAI_MODE);
    if (AAI_SPEECH_MODEL) q.set("speech_model", AAI_SPEECH_MODEL);
    // AssemblyAI key terms: JSON-encoded array, at most 100 terms of 50 chars.
    if (this.terms.length) q.set("keyterms_prompt", JSON.stringify(this.terms));
    this.frameLog = []; // { endMs, at }: audio position -> mic clock
    this.audioMs = 0;
    this.lastFrameAt = Date.now();
    this.up = new WebSocket(`${AAI_WS_URL}?${q}`, { headers: { Authorization: AAI_KEY } });

    this.up.on("open", () => {
      for (const b of this.preOpen) this.up.send(b);
      this.preOpen = [];
      this.status({ type: "asr_open" });
    });
    this.up.on("message", (data) => this.onAssemblyAi(data));
    this.up.on("error", (e) => {
      console.error("assemblyai error", e.message);
      this.status({ type: "error", message: `STT: ${e.message}` });
    });
    this.up.on("unexpected-response", (_req, res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => console.error(`assemblyai refused HTTP ${res.statusCode} ${body.slice(0, 200)}`));
      this.status({ type: "error", message: `STT refused: HTTP ${res.statusCode}` });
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
      if (this.closed) return;
      const frame = splitFrame(data);
      this.lastFrameAt = frame.at;
      this.audioMs += frame.pcm.length / BYTES_PER_MS;
      this.frameLog.push({ endMs: this.audioMs, at: frame.at });
      if (this.frameLog.length > 20000) this.frameLog.splice(0, 10000);
      if (this.up.readyState === WebSocket.OPEN) this.up.send(frame.pcm);
      else if (this.up.readyState === WebSocket.CONNECTING && this.preOpen.length < 400) this.preOpen.push(frame.pcm);
    });
    this.client.on("close", () => this.stop());
  }

  // Mic-clock time when the audio position (ms from stream start) left the page.
  micAt(audioPosMs) {
    for (const f of this.frameLog) if (f.endMs >= audioPosMs) return f.at;
    return this.lastFrameAt;
  }

  onAssemblyAi(data) {
    const receivedAt = Date.now();
    const msg = safeJson(data);
    if (!msg) return;
    if (msg.type === "Begin") return;
    if (msg.type === "Termination") {
      this.finalizeAll();
      if (this.up.readyState === WebSocket.OPEN) this.up.close();
      return;
    }
    if (msg.type !== "Turn") return;
    const id = String(msg.turn_order);
    const text = String(msg.transcript ?? "").trim();
    if (msg.end_of_turn) {
      if (text) {
        const words = Array.isArray(msg.words) ? msg.words : [];
        const lastEnd = words.length ? Number(words[words.length - 1].end) : NaN;
        const micLeftAt = Number.isFinite(lastEnd) ? this.micAt(lastEnd) : this.lastFrameAt;
        this.update(id, text, receivedAt, micLeftAt);
      }
      this.finalize(id);
    } else if (text) {
      // Partial: a draft for this turn. Its last sample is the latest audio sent.
      this.update(id, text, receivedAt, this.lastFrameAt);
    }
  }

  stopAssemblyAI() {
    if (this.up.readyState === WebSocket.OPEN) {
      this.up.send(JSON.stringify({ type: "Terminate" })); // finalizes the open turn
      setTimeout(() => {
        for (const id of this.segs.keys()) this.finalize(id);
        if (this.up.readyState === WebSocket.OPEN) this.up.close();
        if (this.client.readyState === WebSocket.OPEN) this.client.close(1000, "asr closed");
      }, 4000);
    } else {
      this.up.terminate();
      this.finalizeAll();
      if (this.client.readyState === WebSocket.OPEN) this.client.close(1000, "asr closed");
    }
  }

  // ---- Legacy Fireworks streaming path ----
  startFireworks() {
    const q = new URLSearchParams({ language: this.language });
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

  stopFireworks() {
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

  // ---- Segment plumbing shared by all providers ----
  update(id, text, receivedAt, micLeftAt) {
    let seg = this.segs.get(id);
    if (!seg) {
      seg = { text: "", final: false, timer: null };
      this.segs.set(id, seg);
    }
    if (seg.final || seg.text === text) return;
    seg.text = text;
    seg.receivedAt = receivedAt;
    if (micLeftAt != null) seg.micLeftAt = micLeftAt;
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
      micLeftAt: seg.micLeftAt,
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

server.listen(PORT, () => console.log(`booth relay on :${PORT} (stt: ${STT_PROVIDER})`));
