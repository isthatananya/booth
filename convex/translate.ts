import { v } from "convex/values";
import { internalAction, action } from "./_generated/server";
import { internal } from "./_generated/api";
import { lang } from "./schema";

const FW_URL = "https://api.fireworks.ai/inference/v1/chat/completions";

export const LANG_NAMES = { hi: "Hindi", bn: "Bengali", es: "Spanish", en: "English" } as const;

// "fast" is the app default: Nexus Auto unless FW_MODEL_FAST pins an
// Ultra-fast deployment. "standard" is the same weights on a standard
// deployment, used only by the Compare toggle.
function modelFor(mode: "fast" | "standard") {
  if (mode === "standard") return process.env.FW_MODEL_STANDARD ?? "auto";
  return process.env.FW_MODEL_FAST ?? "auto";
}

export async function fireworksTranslate(opts: {
  text: string;
  from: keyof typeof LANG_NAMES;
  to: keyof typeof LANG_NAMES;
  partial: boolean;
  glossary: string[];
  model: string;
}): Promise<{ text: string; model: string }> {
  const key = process.env.FIREWORKS_API_KEY;
  if (!key) throw new Error("FIREWORKS_API_KEY not set on the Convex deployment");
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

  const res = await fetch(FW_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: opts.model,
      temperature: 0,
      max_tokens: 120, // captions are short; reasoning is off below
      reasoning_effort: "none", // no reasoning_content: cuts caption latency and keeps output in content
      messages: [
        { role: "system", content: sys },
        { role: "user", content: opts.text },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Fireworks ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json = await res.json();
  const out: string = json.choices?.[0]?.message?.content ?? "";
  return { text: stripThinking(out).trim(), model: String(json.model ?? opts.model) };
}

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
        try {
          const r = await fireworksTranslate({
            text: a.text,
            from: "en",
            to,
            partial: !a.final,
            glossary: a.glossary,
            model,
          });
          await ctx.runMutation(internal.captions.write, {
            roomId: a.roomId,
            segmentId: a.segmentId,
            seq: a.seq,
            lang: to,
            mode: a.mode,
            text: r.text,
            version: a.version,
            final: a.final,
            asrReceivedAt: a.asrReceivedAt,
            micLeftAt: a.micLeftAt,
            model: r.model,
          });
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
