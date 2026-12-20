# Booth

Live captions of one speaker, in each listener's own language, on their own phone. Speech to text is
**AssemblyAI Universal-Streaming** over WebSocket (the provider the organizers allow); translation
is open-weight models on **Fireworks** (`deepseek-v4p1-flash-1214-ultrafast` via Nexus,
`reasoning_effort: "none"`, max 120 tokens). Convex fans each caption out to every phone with a
live query.

**Live:** https://booth-red.vercel.app · demo room (no mic needed): https://booth-red.vercel.app/r/demo

**Stack:** AssemblyAI (speech to text) · Fireworks Nexus (translation) · Convex (realtime backend,
scheduling, live queries) · Railway (relay that holds the STT key) · Vercel (frontend). Built with
Claude Code through `nexus claude`.

> Fireworks deprecated audio inference in June 2026 (streaming ASR hosts return 503 and the REST
> audio endpoint is not part of this key's Nexus plan), and the organizers allow only Fireworks
> streaming ASR or AssemblyAI for STT. `STT_PROVIDER` picks the STT path: `assemblyai` (default),
> `modal` (fallback: faster-whisper `large-v3-turbo` on a scale-to-zero Modal L4 endpoint), `groq`
> (Groq `whisper-large-v3-turbo`), `faster-whisper` (self-hosted in the relay), or the legacy
> `fireworks` streaming path.

Benchmark (delay and chrF++ on FLORES/FLEURS text, standard vs Ultra-fast serving of the same
weights): `bench/` — `node bench/fetch_data.mjs`, `node bench/run.mjs`, `python bench/score.py`.

## Models and APIs

| role | model / service | where | notes |
|---|---|---|---|
| Speech to text (default) | AssemblyAI Universal-Streaming v3, server-default speech model (`assemblyai-stt-3-7-realtime-agent`), `mode=min_latency`, `include_partial_turns=true` | `wss://streaming.assemblyai.com/v3/ws` from the relay (`STT_PROVIDER=assemblyai`) | partial Turns are drafts, `end_of_turn` Turns are finals; raw key in `Authorization` header |
| Speech to text (fallback) | faster-whisper `large-v3-turbo` (open-weight Whisper), float16, beam 1, no timestamps, no VAD | Modal L4 GPU, scale to zero (`modal_stt.py`, `STT_PROVIDER=modal`; workspace `bhattacharya-ananya004`) | 1.5 s windows / 0.5 s overlap, relay-side |
| Speech to text (other fallbacks) | Groq `whisper-large-v3-turbo`; local faster-whisper worker; legacy Fireworks streaming ASR | `STT_PROVIDER=groq` / `faster-whisper` / `fireworks` | not used by default |
| Translation (captions) | Fireworks Nexus `deepseek-v4p1-flash-1214-ultrafast`, `reasoning_effort: "none"`, `max_tokens: 120`, temperature 0 | `api.fireworks.ai/inference/v1/chat/completions` from Convex actions (`FW_MODEL_FAST`) | en → hi, bn, ta, te, mr, es, fr, ar; served model id stored on every caption |
| Translation (compare column) | `deepseek-v4p1-flash-1214` (standard serving of the same weights) | same API (`FW_MODEL_STANDARD`), demo room compare toggle only | |
| Benchmark | `deepseek-v4p1-flash-1214` vs `deepseek-v4p1-flash-1214-ultrafast`, `reasoning_effort: "none"`, max 256 tokens; chrF++ via sacrebleu | `bench/run.mjs`, `bench/score.py` | FLORES-101 devtest (FLEURS text), 200 sentences × 3 languages |
| Realtime backend | Convex (queries, mutations, scheduled actions, live subscriptions) | cloud dev deployment `effervescent-pigeon-45` | |
| Relay hosting | Railway service `relay` (`relay/server.js`, Node `ws`) | `wss://relay-production-068cc1ea.up.railway.app` | holds the STT key; stamps `micLeftAt` |
| Frontend hosting | Vercel project `booth` (Vite + React) | `https://booth-red.vercel.app` | |
| Demo room data | authored recorded turns in `convex/demo.ts` (text only) | Convex demo room | no external dataset at runtime |

## How it works

```
mic (browser, PCM16 16 kHz) -> relay -> AssemblyAI Universal-Streaming (WebSocket, PCM straight through)
  partial Turns = drafts, end_of_turn Turns = finals
relay -> Convex segments.ingest (versioned) -> translate action (Fireworks, model "auto")
      -> captions.write (versioned, stale writes dropped) -> live query -> every listener
```

- A changing segment is retranslated every 3 new words, and once more when final.
- **Catch me up**: a listener who joins late taps one button near the top of the listener page and gets
  the last 5 minutes of final captions as 3 to 5 short bullets in their own language (Fireworks
  `deepseek-v4p1-flash-1214-ultrafast`); cached per room and language for 30 s; works in the demo room too.
- AssemblyAI: each turn is a segment; partials update it as a draft, `end_of_turn` finalizes it.
  (`STT_PROVIDER=modal|groq|faster-whisper` chunk STT: a chunk is final when the next chunk arrives,
  when it is unchanged for 1.5 s, or when the stream stops. `STT_PROVIDER=fireworks` keeps the old
  rule: a segment is final when a later segment id appears, when it is unchanged for 1.5 s, or at
  stream end.)
- Each caption stores its delay (ASR receive at the relay to caption write in Convex), the exact
  served model, how many times it changed, and the share of words changed from first draft to final.
- The demo room (`/r/demo`) replays recorded turns through the same ingest path while a listener is
  present, and has the Ultra-fast vs Standard compare toggle.

## Run locally

```
npm i && (cd relay && npm i)
npx convex dev                                   # local backend; writes VITE_CONVEX_URL to .env.local
npx convex env set FIREWORKS_API_KEY <key>       # translation
# relay env: STT_PROVIDER=assemblyai, ASSEMBLYAI_API_KEY, CONVEX_URL, ALLOWED_ORIGINS
FIREWORKS_API_KEY=<key> ASSEMBLYAI_API_KEY=<key> CONVEX_URL=<url> node relay/server.js
npm run dev
```

Fallback STT: `STT_PROVIDER=modal MODAL_STT_URL=<endpoint> node relay/server.js` after
`modal deploy modal_stt.py` (Modal workspace, L4, scale to zero).

`node relay/e2e.mjs --wav clip.wav --slug <room> --key <speakerKey>` streams a 16 kHz PCM16 mono WAV
through the relay like the browser worklet and prints the transcript and timings.

## Measured

**Translation quality and speed** (200 FLORES sentences per language, reasoning off, max 256 tokens, served model id logged on every call):

| model | chrF++ (all) | hi | bn | es | latency p50 | p90 |
|---|---|---|---|---|---|---|
| `deepseek-v4p1-flash-1214` (standard) | 54.21 | 57.42 | 48.56 | 55.90 | 947 ms | 1228 ms |
| `deepseek-v4p1-flash-1214-ultrafast` | 53.95 | 57.28 | 47.77 | 55.97 | 681 ms | 847 ms |

**True end-to-end latency** (production: speaker browser stamps each audio frame when its last sample leaves the page; the listener tab reports the browser-clock time when the caption first renders — `mic→screen` — and when its final text renders; same 20 TTS sentences, real Chrome tabs):

| STT | captions | mic→screen p50 | p90 | final-text render p50 | p90 | avg words/caption |
|---|---|---|---|---|---|---|
| **AssemblyAI + streamed translation, relay in US East (current)** | 28 turns | **883 ms** | **1368 ms** | **1223 ms** | 2326 ms | 20.8 |
| AssemblyAI + streamed translation, relay in Amsterdam | 28 turns | 987 ms | 1854 ms | 1455 ms | 2538 ms | 19.8 |
| AssemblyAI, one-shot translation, relay in Amsterdam | 29 turns | 940 ms | 1623 ms | 1403 ms | 2445 ms | 19.0 |
| Modal faster-whisper, 1.5 s / 0.5 s windows | 100 chunks | 1748 ms | 2926 ms | 2943 ms | 3246 ms | 5.0 |
| Modal faster-whisper, 1.0 s / 0.3 s windows | 100 chunks | 1587 ms | 2437 ms | 2390 ms | 2482 ms | 3.3 |

AssemblyAI streams partials continuously, so drafts render ~0.9 s after the words are spoken and the caption grows in place (mean ~5 revisions per turn); turns finalize on AssemblyAI's end-of-turn detection (whole sentences, ~19 words/caption) instead of being cut every 1.5 s. The Modal rows are the fallback (`STT_PROVIDER=modal`, chunked).

The listener latency line shows the measured mic→screen p50/p90 over the last 20 rendered captions (AssemblyAI run: 917 ms / 1009 ms; demo room, which has no mic, falls back to ASR→caption delay).

## Deploy

- **Convex**: cloud dev deployment `effervescent-pigeon-45` (`https://effervescent-pigeon-45.convex.cloud`).
  Deploy with `npx convex deploy` (deploy key) or `npx convex dev` once logged in.
- **Relay**: Railway service `relay` in project `booth-relay`, region US East (`us-east4-eqdc4a`,
  next to Convex; measured faster than Amsterdam) →
  `wss://relay-production-068cc1ea.up.railway.app` (root `relay/`, start `node server.js`; env
  `CONVEX_URL`, `STT_PROVIDER=assemblyai`, `ASSEMBLYAI_API_KEY`, `MODAL_STT_URL` (kept for the
  fallback flag), `PORT=8787`, `ALLOWED_ORIGINS=<frontend origin>`).
- **STT fallback (Modal)**: `modal deploy modal_stt.py` in workspace `bhattacharya-ananya004` →
  `https://bhattacharya-ananya004--booth-stt-transcribe.us-east.modal.run` (L4 GPU, `min_containers=0`,
  model weights baked into the image; first call after idle pays a ~13 s cold start). Used only when
  `STT_PROVIDER=modal`.
- **Frontend**: Vercel project `booth` → `https://booth-red.vercel.app`; env `VITE_CONVEX_URL`,
  `VITE_RELAY_URL=wss://relay-production-068cc1ea.up.railway.app`.
