# Booth

Live captions of one speaker, in each listener's own language, on their own phone. Speech to text is
open-weight Whisper (`large-v3-turbo`) via faster-whisper on a scale-to-zero Modal GPU endpoint
(`modal_stt.py`: L4, float16, beam_size=1, `without_timestamps`, no VAD, `min_containers=0`,
`scaledown_window=300`); translation is open-weight models on Fireworks (`deepseek-v4p1-flash-1214-ultrafast`
via Nexus, `reasoning_effort: "none"`, max 120 tokens). Convex fans each caption out to every phone
with a live query.

> Fireworks deprecated audio inference in June 2026 (streaming ASR hosts return 503 and the REST
> audio endpoint is not part of this key's Nexus plan), so STT moved off Fireworks. `STT_PROVIDER`
> picks the STT path: `modal` (default), `groq` (Groq `whisper-large-v3-turbo`), `faster-whisper`
> (self-hosted in the relay), or the legacy `fireworks` streaming path.

Benchmark (delay and chrF++ on FLORES/FLEURS text, standard vs Ultra-fast serving of the same
weights): `bench/` — `node bench/fetch_data.mjs`, `node bench/run.mjs`, `python bench/score.py`.

## How it works

```
mic (browser, PCM16 16 kHz) -> relay -> Modal STT (faster-whisper large-v3-turbo, L4 GPU, scale to zero)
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
modal deploy modal_stt.py                        # STT endpoint (Modal workspace, L4, scale to zero)
npx convex dev                                   # local backend; writes VITE_CONVEX_URL to .env.local
npx convex env set FIREWORKS_API_KEY <key>       # translation
# relay env: STT_PROVIDER=modal, MODAL_STT_URL=<modal endpoint>, CONVEX_URL, ALLOWED_ORIGINS
FIREWORKS_API_KEY=<key> CONVEX_URL=<url> STT_PROVIDER=modal MODAL_STT_URL=<url> node relay/server.js
npm run dev
```

`node relay/e2e.mjs --wav clip.wav --slug <room> --key <speakerKey>` streams a 16 kHz PCM16 mono WAV
through the relay like the browser worklet and prints the transcript and timings.

## Deploy

- **Convex**: cloud dev deployment `effervescent-pigeon-45` (`https://effervescent-pigeon-45.convex.cloud`).
  Deploy with `npx convex deploy` (deploy key) or `npx convex dev` once logged in.
- **Relay**: Railway service `relay` in project `booth-relay` →
  `wss://relay-production-068cc1ea.up.railway.app` (root `relay/`, start `node server.js`; env
  `CONVEX_URL`, `STT_PROVIDER=modal`, `MODAL_STT_URL`, `PORT=8787`, `ALLOWED_ORIGINS=<frontend origin>`).
- **STT (Modal)**: `modal deploy modal_stt.py` in workspace `bhattacharya-ananya004` →
  `https://bhattacharya-ananya004--booth-stt-transcribe.us-east.modal.run` (L4 GPU, `min_containers=0`,
  model weights baked into the image; first call after idle pays a ~13 s cold start).
- **Frontend**: Vercel project `booth` → `https://booth-red.vercel.app`; env `VITE_CONVEX_URL`,
  `VITE_RELAY_URL=wss://relay-production-068cc1ea.up.railway.app`.
