"""Scores bench/out/calls.jsonl: chrF++ (quality) and latency (speed) per model.

    pip install sacrebleu
    python bench/score.py [bench/out/calls.jsonl]

chrF++ is sacrebleu's CHRF with word_order=2 (char order 6, beta 2 — its
defaults). Latency is the full non-streaming call, so it is the delay a
caption would see from an already-transcribed segment. The served model id is
the one the Fireworks response reported for each call.
"""
import json
import statistics
import sys
from collections import Counter, defaultdict
from pathlib import Path

from sacrebleu.metrics import CHRF

path = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).parent / "out" / "calls.jsonl")
rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]

chrf = CHRF(word_order=2)
groups = defaultdict(list)
for r in rows:
    groups[(r["modelRequested"], r["lang"])].append(r)


def pct(sorted_vals, p):
    if not sorted_vals:
        return None
    i = max(0, min(len(sorted_vals) - 1, int(-(-p * len(sorted_vals) // 100)) - 1))
    return sorted_vals[i]


summary = []
print(f"{'model':<40} {'lang':<5} {'n':>4} {'chrF++':>7} {'p50 ms':>8} {'p90 ms':>8} {'mean ms':>8}  served model ids")
for (model, lang), g in sorted(groups.items()):
    ok = [r for r in g if r["ok"]]
    hyps = [r["hypothesis"] for r in ok]
    refs = [r["reference"] for r in ok]
    score = round(chrf.corpus_score(hyps, [refs]).score, 2) if hyps else None
    lat = sorted(r["latencyMs"] for r in ok)
    served = Counter(r.get("servedModel") or "(none)" for r in g)
    row = {
        "modelRequested": model,
        "lang": lang,
        "n": len(g),
        "failed": len(g) - len(ok),
        "chrf_pp": score,
        "latency_p50_ms": pct(lat, 50),
        "latency_p90_ms": pct(lat, 90),
        "latency_mean_ms": round(statistics.mean(lat), 1) if lat else None,
        "servedModels": dict(served),
    }
    summary.append(row)
    print(
        f"{model:<40} {lang:<5} {len(g):>4} {score if score is not None else '--':>7} "
        f"{row['latency_p50_ms'] or '--':>8} {row['latency_p90_ms'] or '--':>8} "
        f"{row['latency_mean_ms'] or '--':>8}  {', '.join(f'{k} x{v}' for k, v in served.items())}"
    )

# Overall per model (all languages pooled: quality is a micro-average over sentences).
print()
print(f"{'model':<40} {'n':>4} {'chrF++':>7} {'p50 ms':>8} {'p90 ms':>8}")
overall = []
for model in sorted({r["modelRequested"] for r in rows}):
    ok = [r for r in rows if r["modelRequested"] == model and r["ok"]]
    score = round(chrf.corpus_score([r["hypothesis"] for r in ok], [[r["reference"] for r in ok]]).score, 2) if ok else None
    lat = sorted(r["latencyMs"] for r in ok)
    o = {"modelRequested": model, "n": len(ok), "chrf_pp": score, "latency_p50_ms": pct(lat, 50), "latency_p90_ms": pct(lat, 90)}
    overall.append(o)
    print(f"{model:<40} {len(ok):>4} {score if score is not None else '--':>7} {o['latency_p50_ms'] or '--':>8} {o['latency_p90_ms'] or '--':>8}")

out = path.with_name("summary.json")
out.write_text(json.dumps({"overall": overall, "byLang": summary}, ensure_ascii=False, indent=2), encoding="utf-8")
print(f"\nwrote {out}")
