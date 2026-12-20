// "Catch me up": a listener who joins late gets the last 5 minutes of final
// captions as 3 to 5 short bullets in their own language. Results are cached
// per room and language for 30 seconds so many taps make one Fireworks call.
import { v } from "convex/values";
import { action, internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { lang } from "./schema";

const FW_URL = "https://api.fireworks.ai/inference/v1/chat/completions";
const CATCHUP_MODEL = process.env.CATCHUP_MODEL ?? "deepseek-v4p1-flash-1214-ultrafast";
const WINDOW_MS = 5 * 60 * 1000;
const CACHE_MS = 30 * 1000;
const MIN_CAPTIONS = 3;
const MAX_SOURCE_CHARS = 6000;

const LANG_NAMES = {
  hi: "Hindi",
  bn: "Bengali",
  ta: "Tamil",
  te: "Telugu",
  mr: "Marathi",
  es: "Spanish",
  fr: "French",
  ar: "Arabic",
} as const;

// Shown instead of bullets when the last 5 minutes hold fewer than 3 captions.
const NOT_ENOUGH: Record<keyof typeof LANG_NAMES, string> = {
  hi: "अभी तक ज़्यादा कुछ नहीं कहा गया है।",
  bn: "এখনও বেশি কিছু বলা হয়নি।",
  ta: "இதுவரை அதிகமாக எதுவும் சொல்லப்படவில்லை.",
  te: "ఇంకా ఎక్కువగా ఏమీ చెప్పలేదు.",
  mr: "अजून फारसं काही सांगितलेले नाही.",
  es: "Todavía no se ha dicho mucho.",
  fr: "Pas encore grand-chose à résumer.",
  ar: "لم يُقَل الكثير بعد.",
};

// Final captions in the listener's language from the last 5 minutes, in order.
export const recentFinals = internalQuery({
  args: { roomId: v.id("rooms"), lang },
  handler: async (ctx, { roomId, lang: l }) => {
    const now = Date.now();
    const rows = await ctx.db
      .query("captions")
      .withIndex("by_room_lang_seq", (q) => q.eq("roomId", roomId).eq("lang", l))
      .order("desc")
      .take(80);
    const lines = rows
      .filter((r) => r.mode === "fast" && r.final && r.text.trim() && now - r._creationTime <= WINDOW_MS)
      .reverse()
      .map((r) => r.text.trim());
    // Keep the tail if the talk ran long, so the prompt stays small.
    const out: string[] = [];
    let chars = 0;
    for (let i = lines.length - 1; i >= 0; i--) {
      chars += lines[i].length + 1;
      if (chars > MAX_SOURCE_CHARS) break;
      out.unshift(lines[i]);
    }
    return out;
  },
});

export const getCache = internalQuery({
  args: { roomId: v.id("rooms"), lang },
  handler: async (ctx, { roomId, lang: l }) => {
    const row = await ctx.db
      .query("catchUpCache")
      .withIndex("by_room_lang", (q) => q.eq("roomId", roomId).eq("lang", l))
      .unique();
    if (!row || Date.now() - row.createdAt > CACHE_MS) return null;
    return { bullets: row.bullets, message: row.message };
  },
});

export const putCache = internalMutation({
  args: { roomId: v.id("rooms"), lang, bullets: v.array(v.string()), message: v.string() },
  handler: async (ctx, a) => {
    const existing = await ctx.db
      .query("catchUpCache")
      .withIndex("by_room_lang", (q) => q.eq("roomId", a.roomId).eq("lang", a.lang))
      .unique();
    const doc = { bullets: a.bullets, message: a.message, createdAt: Date.now() };
    if (existing) await ctx.db.patch(existing._id, doc);
    else await ctx.db.insert("catchUpCache", { roomId: a.roomId, lang: a.lang, ...doc });
  },
});

function parseBullets(content: string): string[] {
  return content
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•–—]|\d+[.)])\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 5);
}

async function summarize(lines: string[], to: keyof typeof LANG_NAMES): Promise<string[]> {
  const key = process.env.FIREWORKS_API_KEY;
  if (!key) throw new Error("FIREWORKS_API_KEY not set on the Convex deployment");
  const sys = [
    "You help a listener who just joined a live talk catch up.",
    `Using only the captions below, write 3 to 5 short bullet points in ${LANG_NAMES[to]}.`,
    'Write every bullet in ' + LANG_NAMES[to] + ' (the listener\'s language), not in English.',
    'Each bullet starts with "- " and is one short sentence.',
    "No title, no introduction, no closing remarks, no extra text.",
  ].join(" ");
  const res = await fetch(FW_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: CATCHUP_MODEL,
      temperature: 0,
      max_tokens: 400,
      reasoning_effort: "none",
      messages: [
        { role: "system", content: sys },
        { role: "user", content: lines.join("\n") },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Fireworks ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json = await res.json();
  const content = String(json.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "");
  const bullets = parseBullets(content);
  if (!bullets.length) throw new Error("empty summary");
  return bullets;
}

export type CatchUpResponse = {
  bullets: string[];
  message: string;
  cached: boolean;
  ms: number;
  error?: string;
};

export const catchUp = action({
  args: { roomId: v.id("rooms"), lang },
  handler: async (ctx, { roomId, lang: to }): Promise<CatchUpResponse> => {
    const t0 = Date.now();
    const cached: { bullets: string[]; message: string } | null = await ctx.runQuery(
      internal.catchup.getCache,
      { roomId, lang: to },
    );
    if (cached) return { ...cached, cached: true, ms: Date.now() - t0 };

    const lines: string[] = await ctx.runQuery(internal.catchup.recentFinals, { roomId, lang: to });
    if (lines.length < MIN_CAPTIONS) {
      const result = { bullets: [], message: NOT_ENOUGH[to] };
      await ctx.runMutation(internal.catchup.putCache, { roomId, lang: to, ...result });
      return { ...result, cached: false, ms: Date.now() - t0 };
    }
    try {
      const bullets = await summarize(lines, to);
      const result = { bullets, message: "" };
      await ctx.runMutation(internal.catchup.putCache, { roomId, lang: to, ...result });
      return { ...result, cached: false, ms: Date.now() - t0 };
    } catch (e) {
      console.error("catchUp failed", e);
      return { bullets: [], message: "", error: "summary", cached: false, ms: Date.now() - t0 };
    }
  },
});
