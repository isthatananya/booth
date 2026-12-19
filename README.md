# Booth

Live captions of one speaker, in each listener's own language, on their own phone. Every model call
(speech to text and translation) runs on open-weight models hosted by Fireworks; translation goes
through Nexus Auto (`model: "auto"`). Convex fans each caption out to every phone with a live query.

Benchmark (delay and chrF++ on FLORES/FLEURS text, standard vs Ultra-fast serving of the same
weights): `bench/` — `node bench/fetch_data.mjs`, `node bench/run.mjs`, `python bench/score.py`.

## How it works

```
mic (browser, PCM16 16 kHz) -> relay (adds Fireworks key) -> Fireworks streaming ASR
relay -> Convex segments.ingest (versioned) -> translate action (Fireworks, model "auto")
      -> captions.write (versioned, stale writes dropped) -> live query -> every listener
```

- A changing segment is retranslated every 3 new words, and once more when final.
- Fireworks streaming ASR has no per-segment final flag. The relay marks a segment final when a later
  segment id appears, when it is unchanged for 1.5 s, or when the stream ends.
- Each caption stores its delay (ASR receive at the relay to caption write in Convex), the exact
  served model, how many times it changed, and the share of words changed from first draft to final.

## Run locally

```
npm i && (cd relay && npm i)
npx convex dev                                   # writes VITE_CONVEX_URL to .env.local
npx convex env set FIREWORKS_API_KEY <key>
FIREWORKS_API_KEY=<key> CONVEX_URL=<url> node relay/server.js
npm run dev
```
