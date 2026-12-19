// End-to-end check of the STT path without a browser: streams a 16 kHz PCM16
// mono WAV to the relay exactly as the browser worklet does (100 ms binary
// chunks over /stream), prints every relay event with its timing, then sends
// `{type:"stop"}` and waits for the relay to close.
//
//   node relay/e2e.mjs --wav clip.wav --slug <room> --key <speakerKey> [--url ws://localhost:8787]
import { readFile } from "node:fs/promises";
import { WebSocket } from "ws";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const WAV = arg("wav");
const SLUG = arg("slug");
const KEY = arg("key");
const URL = arg("url", "ws://localhost:8787");
if (!WAV || !SLUG || !KEY) {
  console.error("usage: node relay/e2e.mjs --wav clip.wav --slug <room> --key <speakerKey>");
  process.exit(1);
}

// Locate the `data` chunk of the RIFF/WAVE file (skips any extra chunks).
const buf = await readFile(WAV);
if (buf.toString("ascii", 0, 4) !== "RIFF") throw new Error("not a WAV file");
let p = 12;
let pcm = null;
while (p + 8 <= buf.length) {
  const id = buf.toString("ascii", p, p + 4);
  const size = buf.readUInt32LE(p + 4);
  if (id === "data") {
    pcm = buf.subarray(p + 8, p + 8 + size);
    break;
  }
  p += 8 + size + (size % 2);
}
if (!pcm) throw new Error("no data chunk");
const CHUNK = 3200; // 100 ms of PCM16 16 kHz mono, same as public/pcm-worklet.js
const audioMs = (pcm.length / 32000) * 1000;
console.log(`audio: ${WAV} (${audioMs.toFixed(0)} ms), room ${SLUG}, relay ${URL}`);

const t0 = performance.now();
const rel = () => `${Math.round(performance.now() - t0)} ms`;
const ws = new WebSocket(`${URL.replace(/\/$/, "")}/stream?room=${encodeURIComponent(SLUG)}&key=${encodeURIComponent(KEY)}`, {
  headers: { Origin: arg("origin", "https://booth-red.vercel.app") },
});
ws.binaryType = "arraybuffer";
const events = [];

ws.on("open", () => {
  console.log(`[${rel()}] relay ws open, streaming ${pcm.length} bytes`);
  let off = 0;
  let firstChunk = true;
  const tick = setInterval(() => {
    if (off >= pcm.length) {
      clearInterval(tick);
      console.log(`[${rel()}] audio sent, sending stop`);
      ws.send(JSON.stringify({ type: "stop" }));
      return;
    }
    if (firstChunk) {
      firstChunk = false;
      console.log(`[${rel()}] first audio chunk sent`);
    }
    ws.send(pcm.subarray(off, Math.min(off + CHUNK, pcm.length)));
    off += CHUNK;
  }, 100);
});

ws.on("message", (data) => {
  let m;
  try {
    m = JSON.parse(data.toString());
  } catch {
    return;
  }
  events.push({ at: Math.round(performance.now() - t0), ...m });
  if (m.type === "asr_open") console.log(`[${rel()}] asr_open (relay STT ready)`);
  else if (m.type === "segment") console.log(`[${rel()}] ${m.final ? "FINAL  " : "partial"} ${m.id}: ${m.text}`);
  else console.log(`[${rel()}] ${JSON.stringify(m)}`);
});

ws.on("close", (code, reason) => {
  console.log(`[${rel()}] relay closed (${code}${reason?.length ? ` ${reason}` : ""})`);
  const finals = events.filter((e) => e.type === "segment" && e.final);
  const parts = events.filter((e) => e.type === "segment");
  const lastAudioAt = Math.round(audioMs);
  console.log("\n--- transcript ---");
  console.log(finals.map((e) => e.text).join(" "));
  const firstPartial = parts[0];
  const lastPartial = parts[parts.length - 1];
  if (firstPartial) console.log(`first partial at ${firstPartial.at} ms (after ${firstPartial.at - lastAudioAt} ms of audio sent: ${firstPartial.at - lastAudioAt} ms from stream start)`);
  if (lastPartial) console.log(`last update at ${lastPartial.at} ms`);
  for (const f of finals) console.log(`final "${f.id}" at ${f.at} ms — ${f.at - lastAudioAt} ms after audio ended, ${f.at - (firstPartial?.at ?? 0)} ms after first partial`);
  process.exit(0);
});

setTimeout(() => {
  console.error("timeout waiting for relay");
  process.exit(1);
}, 30_000);
