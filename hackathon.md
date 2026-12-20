# Hackathon log

- **Project:** Booth
- **Event:** Build Break, week 1
- **What it does:** Live captions of one speaker, in each listener's own language, on their own phone. Listeners scan a QR code or type a room code, pick one of eight languages, and read captions about a second behind the voice; they can ask questions in their own language and catch up on the last five minutes in one tap. No app, no sign-in.
- **Live app:** https://booth-red.vercel.app (demo room, no mic needed: https://booth-red.vercel.app/r/demo)
- **Repo:** https://github.com/isthatananya/booth
- **Frontend:** Vercel (Vite + React)
- **Convex deployment:** https://effervescent-pigeon-45.convex.cloud
- **Components:** none
- **Partner stack:** convex, assemblyai
- **Convex features used:** schema, indexes, queries, mutations, actions, internal queries and mutations, scheduled functions, live query subscriptions
- **Auth:** none (listeners join by QR code or room code; the speaker key stays in the browser)
- **AI models:** AssemblyAI Universal-Streaming v3 (speech to text, default); Fireworks Nexus `deepseek-v4p1-flash-1214-ultrafast` (caption translation and Catch me up summaries, reasoning off) and `deepseek-v4p1-flash-1214` (standard serving, demo compare toggle); fallbacks not used by default: faster-whisper `large-v3-turbo` on Modal, Groq `whisper-large-v3-turbo`
- **Started:** 2026-12-19T15:51:16Z
- **Last updated:** 2026-12-20T20:49:55Z

## Partner evidence

- **Convex:** schema and indexes for rooms, segments, captions, room languages, questions and the Catch me up cache; versioned mutations, scheduled translation actions, live queries and the demo replay (`convex/schema.ts`, `convex/rooms.ts`, `convex/segments.ts`, `convex/captions.ts`, `convex/translate.ts`, `convex/langs.ts`, `convex/demo.ts`, `convex/catchup.ts`).
- **AssemblyAI:** default speech to text, Universal-Streaming v3 over WebSocket from the relay: partial turns are drafts, end-of-turn turns are finals, the room glossary is passed as key terms (`relay/server.js`, `README.md` Models and APIs).

Build Break partner check: of the Build Break partner list (Anchor Browser, AssemblyAI, Composio, Daytona, Entire, Firecrawl, Hedra, Instabox, Mastra, Photon, Revyl, Sentry, Supermemory, Treg, WorkOS), Booth uses AssemblyAI, so it qualifies with Convex plus AssemblyAI. Sentry and Firecrawl are not used. Fireworks Nexus, Railway and Modal are used but are not on the Build Break partner list.

**How it was built:** the code was written with Claude Code through Fireworks Nexus.

## Log

### 2026-12-19 evening - bb28a70, 664688f, 9248514, 773619d, 8fb1287, d892a76, 47c54a9

- `bb28a70` Scaffolded Booth: Convex schema and functions (rooms, segments, captions, translation action, questions), the relay that holds the speech key, and the speaker and listener pages (`convex/`, `relay/server.js`, `src/pages/Home.tsx`, `src/pages/Speak.tsx`, `src/pages/Listen.tsx`, `src/mic.ts`, `public/pcm-worklet.js`).
- `664688f`, `9248514` Added the demo room, replaying recorded turns through the same ingest path while a listener is present, plus the Ultra-fast vs Standard compare toggle and the on-screen latency line (`convex/demo.ts`, `convex/segments.ts`, `convex/rooms.ts`, `convex/schema.ts`, `src/pages/Listen.tsx`, `src/index.css`).
- `773619d`, `8fb1287`, `d892a76`, `47c54a9` Added the benchmark: FLORES devtest source and reference pairs, a runner for standard vs Ultra-fast serving that logs the served model id on every call, and a chrF++ and latency scorer (`bench/fetch_data.mjs`, `bench/run.mjs`, `bench/score.py`, `bench/README.md`, `README.md`).

### 2026-12-20 early hours, speech to text and latency - 2209ba8, 6f26b4a, fce641b, b4b2cf2, 2265fe3, 29d3745, e46ac04, e34030b, 4e2f1b8, 1880ce8, 634a05e, b4d0e24, cb3afc6, 611d3ac, 0879a60, 8341e20, 6426257, 6db6849, c3aba2c, be834fb, aec58e3, 8d81178, 28072d3, 3f2490c, 8cf7e5f, 11a56b2, 2708a3b, cb637f9

- `2209ba8` Added a relay end-to-end harness that streams a 16 kHz PCM16 WAV through `/stream` like the browser worklet (`relay/e2e.mjs`).
- `6f26b4a`, `fce641b`, `b4b2cf2` Added chunked relay STT (1.5 s windows, 0.5 s overlap) with a provider flag and a local faster-whisper worker (`relay/server.js`, `relay/whisper_worker.py`, `.env.example`, `README.md`).
- `29d3745`, `e46ac04` Fixed the listener crash where an effect returned `scrollIntoView`'s Promise, and recorded the live Convex, Railway and Vercel endpoints (`src/pages/Listen.tsx`, `src/pages/Speak.tsx`, `README.md`).
- `e34030b`, `4e2f1b8`, `1880ce8`, `634a05e`, `b4d0e24` Added a Modal STT endpoint (faster-whisper `large-v3-turbo` on an L4 GPU, scale to zero) as `STT_PROVIDER=modal`, and raised translation max_tokens (`modal_stt.py`, `relay/server.js`, `convex/translate.ts`, `.env.example`, `README.md`).
- `cb3afc6`, `611d3ac`, `0879a60`, `8341e20`, `6426257` Latency pass: no timestamps, 5 minute scaledown, reasoning off and max_tokens 120 for caption calls, per-chunk STT timing log (`modal_stt.py`, `convex/translate.ts`, `relay/server.js`, `relay/e2e.mjs`, `.env.example`, `README.md`).
- `6db6849`, `c3aba2c`, `be834fb`, `aec58e3`, `8d81178`, `28072d3`, `3f2490c`, `8cf7e5f` True end-to-end measurement: each audio frame is stamped as it leaves the speaker page, the listener tab reports when its caption renders, and the latency line shows the measured mic-to-screen p50 and p90 (`convex/captions.ts`, `convex/schema.ts`, `convex/segments.ts`, `convex/translate.ts`, `relay/server.js`, `src/mic.ts`, `src/pages/Listen.tsx`, `bench/run.mjs`, `README.md`). Measured on production: 883 ms median and 1.37 s p90 with the relay in US East, 987 ms / 1.85 s in Amsterdam, 940 ms / 1.62 s one-shot, and 1587 ms / 2.44 s for Modal 1.0 s windows; translation benchmark: Ultra-fast 681 ms p50 at chrF++ 53.95 vs Standard 947 ms at chrF++ 54.21.
- `11a56b2`, `2708a3b`, `cb637f9` Made AssemblyAI Universal-Streaming the default speech-to-text path with Modal kept as a fallback flag, and documented the Models and APIs section and the true end-to-end comparison (`relay/server.js`, `.env.example`, `README.md`).

### 2026-12-20 early hours, streaming, languages, QR and export - 8b841f1, 79fb72a, 1662ebb, 4907561, ec0e8a2, e1efb24, ff8d685

- `8b841f1` Streamed Fireworks translation tokens into the caption so it fills in as it is generated, holding older fragments so a caption never shrinks (`convex/captions.ts`, `convex/schema.ts`, `convex/translate.ts`, `src/pages/Listen.tsx`).
- `79fb72a`, `1662ebb` Added speculative translation of partials after 300 ms without change, then turned it off by default because it raised first-render p50 (`convex/segments.ts`).
- `4907561` Added a full-screen QR with the room code on the speaker screen and join-by-code on the home page (`src/pages/Speak.tsx`, `src/pages/Home.tsx`, `src/index.css`).
- `ec0e8a2`, `e1efb24` Added eight listener languages (Hindi, Bengali, Tamil, Telugu, Marathi, Spanish, French, Arabic), translated only the languages listeners have picked, and right-to-left Arabic (`convex/schema.ts`, `convex/langs.ts`, `convex/rooms.ts`, `convex/segments.ts`, `convex/translate.ts`, `convex/demo.ts`, `src/lib.ts`, `src/pages/Listen.tsx`).
- `ff8d685` Added transcript export as text: English and every captioned language for the speaker, the listener's own language for listeners (`convex/captions.ts`, `convex/segments.ts`, `src/transcript.ts`, `src/pages/Speak.tsx`, `src/pages/Listen.tsx`, `src/index.css`).

### 2026-12-20 midday and evening, glossary, interface fixes and landing page - 996a659, 038b183, 9e5057b, 0621d71, d577bcc, 2dcebd2, 71284e9, fa9a56b, 2b23818

- `996a659` Added the speaker glossary for names and terms, passed to AssemblyAI as key terms and to every translation (`convex/rooms.ts`, `relay/server.js`, `src/pages/Speak.tsx`, `src/index.css`).
- `038b183`, `9e5057b`, `0621d71`, `d577bcc`, `71284e9` Interface fixes: caption and error contrast, control borders, reduced-motion scroll, transcript button name, full room name at 320 px, QR dialog focus trap and inert background, auto-scroll that pauses for readers who scrolled up, Ask keeping its label, listener header under 100 px at 320 px, speaker header wrap; demo room offers all eight languages; README records the relay in US East and the production numbers (`src/index.css`, `src/pages/Listen.tsx`, `src/pages/Speak.tsx`, `src/pages/Home.tsx`, `convex/demo.ts`, `README.md`).
- `2dcebd2`, `fa9a56b`, `2b23818` Added the landing page at `/`: hero with the speaker screen and three phones, pipeline, numbers, eight languages, and working Start a room and Join with a code forms; fixed the Arabic phone meta line to read left to right; README now has the live URL, stack summary and eight languages (`src/pages/Home.tsx`, `src/landing.css`, `index.html`, `convex/demo.ts`, `README.md`).

### 2026-12-21 early hours - 212614e

- `212614e` Added Catch me up: `catchUp(roomId, lang)` summarizes the last 5 minutes of final captions as 3 to 5 short bullets in the listener's language with Fireworks `deepseek-v4p1-flash-1214-ultrafast`, cached per room and language for 30 s, with a localized "not much said yet" message under 3 captions; listener button and floating panel, works in the demo room, landing feature line and README line. A summary takes about 0.9 s (`convex/catchup.ts`, `convex/schema.ts`, `convex/_generated/api.d.ts`, `src/pages/Listen.tsx`, `src/index.css`, `src/pages/Home.tsx`, `README.md`).
