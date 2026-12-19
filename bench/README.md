# Booth benchmark: standard vs Ultra-fast serving

Same model weights, two Fireworks deployments:

| label      | model id                             |
|------------|--------------------------------------|
| standard   | `deepseek-v4p1-flash-1214`           |
| ultrafast  | `deepseek-v4p1-flash-1214-ultrafast` |

Every sentence is translated English -> Hindi / Bengali / Spanish with the
same system prompt the app uses (`convex/translate.ts`), temperature 0,
non-streaming, so `latencyMs` is the delay a caption would see for an
already-transcribed segment. Each call logs both the requested model and the
served model id from the response (`response.model`) — a mismatch between the
two is visible in the results.

## Run

```
node bench/fetch_data.mjs 200        # downloads pairs -> bench/data/<lang>.jsonl
export FIREWORKS_API_KEY=fw_...      # or put it in .env.local
node bench/run.mjs --n 200           # -> bench/out/calls.jsonl
pip install sacrebleu
python bench/score.py                # chrF++ and latency -> bench/out/summary.json
```

`run.mjs` flags: `--models standard|ultrafast|both`, `--langs hi,bn,es`,
`--n <sentences per language>`, `--concurrency 4`, `--out <file>`.

## Data

FLEURS test is FLORES devtest read aloud. FLoRes-200 text is gated on
HuggingFace and the FLEURS parquet embeds ~400 MB of audio per language, so
`fetch_data.mjs` uses the public FLORES-101 devtest tarball: the same English
Wikipedia sentences with the same professional Hindi / Bengali / Spanish
references (1012 aligned pairs per language, verified at fetch time). To score
on FLEURS rows instead, write `bench/data/<lang>.jsonl` in the same
`{"i", "source", "reference"}` shape and skip `fetch_data.mjs`.

## Metrics

- **chrF++**: sacrebleu `CHRF(word_order=2)` (character order 6, beta 2).
- **Latency**: full call wall time, p50 / p90 / mean.
- **Served model**: `response.model` from Fireworks, counted per group.
