// Same-model translation benchmark: standard vs Ultra-fast serving of the
// same weights, on the same sentences, with the same prompt the app uses.
//
//   node bench/run.mjs [--n 200] [--langs hi,bn,es] [--models both|standard|ultrafast]
//                      [--concurrency 4] [--out bench/out/calls.jsonl]
//
// Needs FIREWORKS_API_KEY in the environment (or in .env.local).
// Every call is logged to bench/out/calls.jsonl with the model that was
// requested AND the model id the server says served it (response.model).
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FW_URL = "https://api.fireworks.ai/inference/v1/chat/completions";

// The two deployments of the same model: standard serving vs Ultra-fast.
export const MODELS = {
  standard: "deepseek-v4p1-flash-1214",
  ultrafast: "deepseek-v4p1-flash-1214-ultrafast",
};
const LANG_NAMES = { hi: "Hindi", bn: "Bengali", es: "Spanish", en: "English" };

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}
const N = Number(arg("n", 200));
const LANGS = arg("langs", "hi,bn,es").split(",").filter(Boolean);
const WHICH = arg("models", "both");
const CONCURRENCY = Number(arg("concurrency", 4));
const OUT = arg("out", join(HERE, "out", "calls.jsonl"));
const DATA = join(HERE, "data");

async function loadKey() {
  if (process.env.FIREWORKS_API_KEY) return process.env.FIREWORKS_API_KEY;
  const envPath = join(HERE, "..", ".env.local");
  if (existsSync(envPath)) {
    for (const line of (await readFile(envPath, "utf8")).split(/\r?\n/)) {
      const m = line.match(/^\s*FIREWORKS_API_KEY\s*=\s*(.+?)\s*$/);
      if (m) return m[1].replace(/^["']|["']$/g, "");
    }
  }
  throw new Error("FIREWORKS_API_KEY not set (env or .env.local)");
}

// Same system prompt as convex/translate.ts, with partial=false.
function systemPrompt(from, to) {
  return [
    `Translate the ${LANG_NAMES[from]} speech transcript into ${LANG_NAMES[to]}.`,
    "Output only the translation, no quotes, notes or explanations.",
  ].join(" ");
}

async function translate(key, { lang, model, source }) {
  const body = JSON.stringify({
    model,
    temperature: 0,
    max_tokens: 256,
    reasoning_effort: "none", // same caption config as the app: no reasoning tokens
    messages: [
      { role: "system", content: systemPrompt("en", lang) },
      { role: "user", content: source },
    ],
  });
  const t0 = performance.now();
  try {
    const res = await fetch(FW_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body,
    });
    const latencyMs = Math.round(performance.now() - t0);
    if (!res.ok) {
      return { ok: false, latencyMs, servedModel: res.headers.get("x-served-model"), error: `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}` };
    }
    const json = await res.json();
    const text = String(json.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
    return {
      ok: true,
      latencyMs,
      servedModel: String(json.model ?? ""), // the id the server actually served
      hypothesis: text,
    };
  } catch (e) {
    return { ok: false, latencyMs: Math.round(performance.now() - t0), servedModel: null, error: String(e?.message ?? e) };
  }
}

const key = await loadKey();
const modelList = WHICH === "both" ? [MODELS.standard, MODELS.ultrafast] : [MODELS[WHICH] ?? WHICH];

const jobs = [];
for (const lang of LANGS) {
  const lines = (await readFile(join(DATA, `${lang}.jsonl`), "utf8")).split(/\r?\n/).filter(Boolean);
  for (const line of lines.slice(0, N)) {
    const row = JSON.parse(line);
    for (const model of modelList) jobs.push({ lang, model, ...row });
  }
}

await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, ""); // fresh run file
console.error(`${jobs.length} calls (${LANGS.join(",")} × ${N} × ${modelList.length} models), concurrency ${CONCURRENCY}`);

let done = 0;
let next = 0;
let failed = 0;
async function worker() {
  while (next < jobs.length) {
    const job = jobs[next++];
    const r = await translate(key, job);
    const rec = {
      ts: new Date().toISOString(),
      lang: job.lang,
      i: job.i,
      modelRequested: job.model,
      servedModel: r.servedModel,
      latencyMs: r.latencyMs,
      ok: r.ok,
      source: job.source,
      reference: job.reference,
      hypothesis: r.hypothesis ?? null,
      error: r.error ?? null,
    };
    await appendFile(OUT, JSON.stringify(rec) + "\n");
    done++;
    if (!r.ok) failed++;
    if (done % 25 === 0 || done === jobs.length) {
      console.error(`  ${done}/${jobs.length}${failed ? ` (${failed} failed)` : ""}`);
    }
  }
}
await Promise.all(Array.from({ length: Math.max(1, CONCURRENCY) }, worker));
console.error(`wrote ${OUT}`);
if (failed) process.exitCode = 1;
