import { v } from "convex/values";
import { internalAction, action } from "./_generated/server";
import { internal } from "./_generated/api";
import { lang } from "./schema";

const FW_URL = "https://api.fireworks.ai/inference/v1/chat/completions";

export const LANG_NAMES = {
  hi: "Hindi",
  bn: "Bengali",
  es: "Spanish",
  ta: "Tamil",
  te: "Telugu",
  mr: "Marathi",
  fr: "French",
  ar: "Arabic",
  en: "English",
} as const;

// "fast" is the app default: Nexus Auto unless FW_MODEL_FAST pins an
// Ultra-fast deployment. "standard" is the same weights on a standard
// deployment, used only by the Compare toggle.
function modelFor(mode: "fast" | "standard") {
  if (mode === "standard") return process.env.FW_MODEL_STANDARD ?? "auto";
  return process.env.FW_MODEL_FAST ?? "auto";
}

type TranslateOpts = {
  text: string;
  from: keyof typeof LANG_NAMES;
  to: keyof typeof LANG_NAMES;
  partial: boolean;
  glossary: string[];
  model: string;
};

function translateBody(opts: TranslateOpts, stream: boolean) {
  const sys = [
    `Translate the ${LANG_NAMES[opts.from]} speech transcript into ${LANG_NAMES[opts.to]}.`,
    "Output only the translation, no quotes, notes or explanations.",
    opts.partial
      ? "The sentence may be unfinished: translate only the words given, do not complete it."
      : "",
    opts.glossary.length
      ? `Keep these terms as written (names, products, jargon): ${opts.glossary.join(", ")}.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
  return JSON.stringify({
    model: opts.model,
    temperature: 0,
    max_tokens: 120, // captions are short; reasoning is off below
    reasoning_effort: "none", // no reasoning_content: cuts caption latency and keeps output in content
    stream,
    messages: [
      { role: "system", content: sys },
      { role: "user", content: opts.text },
    ],
  });
}

function fwKey() {
  const key = process.env.FIREWORKS_API_KEY;
  if (!key) throw new Error("FIREWORKS_API_KEY not set on the Convex deployment");
  return key;
}

export async function fireworksTranslate(opts: TranslateOpts): Promise<{ text: string; model: string }> {
  const res = await fetch(FW_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${fwKey()}`, "Content-Type": "application/json" },
    body: translateBody(opts, false),
  });
  if (!res.ok) throw new Error(`Fireworks ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json = await res.json();
  const out: string = json.choices?.[0]?.message?.content ?? "";
  return { text: stripThinking(out).trim(), model: String(json.model ?? opts.model) };
}

// Same call with stream:true. onDelta gets the text so far after each SSE
// chunk; the resolved value is the complete translation.
export async function fireworksTranslateStream(
  opts: TranslateOpts,
  onDelta: (textSoFar: string, model: string) => Promise<void> | void,
): Promise<{ text: string; model: string }> {
  const res = await fetch(FW_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${fwKey()}`, "Content-Type": "application/json" },
    body: translateBody(opts, true),
  });
  if (!res.ok || !res.body) throw new Error(`Fireworks ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let out = "";
  let model = opts.model;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl;
    let grew = false;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") continue;
      try {
        const chunk = JSON.parse(data);
        if (chunk.model) model = String(chunk.model);
        const delta: string = chunk.choices?.[0]?.delta?.content ?? "";
        if (delta) {
          out += delta;
          grew = true;
        }
      } catch {
        /* partial or keep-alive line */
      }
    }
    if (grew) await onDelta(stripThinking(out).trim(), model);
  }
  return { text: stripThinking(out).trim(), model };
}

// TRANSLATE_STREAM=0 turns token streaming off (one write per translation).
const STREAM = (process.env.TRANSLATE_STREAM ?? "1") !== "0";
// Minimum gap between progressive caption writes while tokens stream in.
const STREAM_WRITE_MS = Number(process.env.TRANSLATE_STREAM_WRITE_MS ?? 120);

// Some open-weight reasoning models emit <think>...</think> first.
function stripThinking(s: string) {
  return s.replace(/<think>[\s\S]*?<\/think>/g, "");
}

export const segment = internalAction({
  args: {
    roomId: v.id("rooms"),
    segmentId: v.id("segments"),
    seq: v.number(),
    version: v.number(),
    text: v.string(),
    final: v.boolean(),
    asrReceivedAt: v.number(),
    micLeftAt: v.optional(v.number()),
    langs: v.array(lang),
    glossary: v.array(v.string()),
    mode: v.union(v.literal("fast"), v.literal("standard")),
  },
  handler: async (ctx, a) => {
    const model = modelFor(a.mode);
    await Promise.all(
      a.langs.map(async (to) => {
        const write = (text: string, served: string, complete: boolean) =>
          ctx.runMutation(internal.captions.write, {
            roomId: a.roomId,
            segmentId: a.segmentId,
            seq: a.seq,
            lang: to,
            mode: a.mode,
            text,
            version: a.version,
            final: a.final,
            complete,
            asrReceivedAt: a.asrReceivedAt,
            micLeftAt: a.micLeftAt,
            model: served,
          });
        const opts = { text: a.text, from: "en" as const, to, partial: !a.final, glossary: a.glossary, model };
        try {
          if (!STREAM) {
            const r = await fireworksTranslate(opts);
            await write(r.text, r.model, true);
            return;
          }
          // Progressive writes, at most one in flight and one per STREAM_WRITE_MS,
          // so the listener's caption fills in as tokens arrive.
          let lastWrite = 0;
          let inFlight: Promise<unknown> | null = null;
          let written = "";
          const r = await fireworksTranslateStream(opts, (soFar, served) => {
            const now = Date.now();
            if (inFlight || !soFar || soFar === written || now - lastWrite < STREAM_WRITE_MS) return;
            lastWrite = now;
            written = soFar;
            inFlight = write(soFar, served, false).finally(() => {
              inFlight = null;
            });
          });
          if (inFlight) await inFlight;
          await write(r.text, r.model, true);
        } catch (e) {
          console.error(`translate ${to} v${a.version} failed`, e);
        }
      }),
    );
  },
});

// F5: listener question -> English for the organizer.
export const question = action({
  args: { slug: v.string(), lang, text: v.string() },
  handler: async (ctx, { slug, lang: from, text }) => {
    const t = text.trim().slice(0, 500);
    if (!t) return;
    const qid = await ctx.runMutation(internal.questions.insert, { slug, lang: from, original: t });
    const r = await fireworksTranslate({
      text: t,
      from,
      to: "en",
      partial: false,
      glossary: [],
      model: modelFor("fast"),
    });
    await ctx.runMutation(internal.questions.setEnglish, { id: qid, english: r.text, model: r.model });
  },
});
