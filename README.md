# Booth

Live captions of one speaker, in each listener's own language, on their own phone. Speech to text is
open-weight Whisper (`whisper-large-v3-turbo`) served by Groq; translation is open-weight models on
Fireworks via Nexus Auto (`model: "auto"`). Convex fans each caption out to every phone with a live
query.

> Fireworks deprecated audio inference in June 2026 (streaming ASR hosts return 503 and the REST
> audio endpoint is not part of this key's Nexus plan), so STT moved off Fireworks. The relay keeps
> the old Fireworks streaming path behind `STT_PROVIDER=fireworks`, and a self-hosted
> `faster-whisper` fallback behind `STT_PROVIDER=faster-whisper`.

Benchmark (delay and chrF++ on FLORES/FLEURS text, standard vs Ultra-fast serving of the same
weights): `bench/` — `node bench/fetch_data.mjs`, `node bench/run.mjs`, `python bench/score.py`.

## How it works

```
mic (browser, PCM16 16 kHz) -> relay (adds the STT key) -> Groq whisper-large-v3-turbo
  (1.5 s windows, 0.5 s overlap, overlap trimmed word-wise)
relay -> Convex segments.ingest (versioned) -> translate action (Fireworks, model "auto")
      -> captions.write (versioned, stale writes dropped) -> live query -> every listener
```

- A changing segment is retranslated every 3 new words, and once more when final.
- Chunked STT: each chunk is a segment; it is final when the next chunk arrives, when it is
  unchanged for 1.5 s, or when the stream stops. (`STT_PROVIDER=fireworks` keeps the old rule: a
  segment is final when a later segment id appears, when it is unchanged for 1.5 s, or at stream end.)
- Each caption stores its delay (ASR receive at the relay to caption write in Convex), the exact
  served model, how many times it changed, and the share of words changed from first draft to final.
- The demo room (`/r/demo`) replays recorded turns through the same ingest path while a listener is
  present, and has the Ultra-fast vs Standard compare toggle.

## Run locally

```
npm i && (cd relay && npm i)
npx convex dev                                   # local backend; writes VITE_CONVEX_URL to .env.local
npx convex env set FIREWORKS_API_KEY <key>       # translation
# relay env: GROQ_API_KEY (STT via Groq), CONVEX_URL, ALLOWED_ORIGINS
FIREWORKS_API_KEY=<key> GROQ_API_KEY=<key> CONVEX_URL=<url> node relay/server.js
npm run dev
```

`node relay/e2e.mjs --wav clip.wav --slug <room> --key <speakerKey>` streams a 16 kHz PCM16 mono WAV
through the relay like the browser worklet and prints the transcript and timings.

## Deploy

- **Convex**: cloud dev deployment `effervescent-pigeon-45` (`https://effervescent-pigeon-45.convex.cloud`).
  Deploy with `npx convex deploy` (deploy key) or `npx convex dev` once logged in.
- **Relay**: Railway service `relay` in project `booth-relay` →
  `wss://relay-production-068cc1ea.up.railway.app` (root `relay/`, start `node server.js`; env
  `CONVEX_URL`, `STT_PROVIDER=groq`, `GROQ_API_KEY`, `ALLOWED_ORIGINS=<frontend origin>`).
- **Frontend**: Vercel project `booth` → `https://booth-red.vercel.app`; env `VITE_CONVEX_URL`,
  `VITE_RELAY_URL=wss://relay-production-068cc1ea.up.railway.app`.
