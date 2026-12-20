import { v } from "convex/values";
import { mutation, query, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { lang, LANGS } from "./schema";
import { DEMO_SLUG, demoRoomFields } from "./demo";

function randomId(n: number) {
  const abc = "abcdefghjkmnpqrstuvwxyz23456789";
  let s = "";
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  for (const b of bytes) s += abc[b % abc.length];
  return s;
}

export const create = mutation({
  args: { name: v.string(), langs: v.optional(v.array(lang)) },
  handler: async (ctx, { name, langs }) => {
    const slug = randomId(6);
    const speakerKey = randomId(24);
    await ctx.db.insert("rooms", {
      slug,
      name: name.trim().slice(0, 80) || "Untitled room",
      speakerKey,
      langs: langs ?? [...LANGS],
      isDemo: false,
    });
    return { slug, speakerKey };
  },
});

// Public view of a room. Never returns speakerKey.
export const get = query({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    const room = await ctx.db
      .query("rooms")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
    if (!room) return null;
    return {
      _id: room._id,
      slug: room.slug,
      name: room.name,
      langs: room.langs,
      isDemo: room.isDemo,
      compare: room.compare ?? false,
      glossary: room.glossary ?? [],
      lastListenerAt: room.lastListenerAt ?? null,
    };
  },
});

// Speaker-side glossary: names and terms kept as written. Used by the relay as
// STT key terms (read at stream start) and by every translation call.
export const GLOSSARY_MAX_TERMS = 100; // AssemblyAI keyterms_prompt limit
export const GLOSSARY_MAX_TERM_LEN = 50;

export const setGlossary = mutation({
  args: { slug: v.string(), speakerKey: v.string(), terms: v.array(v.string()) },
  handler: async (ctx, { slug, speakerKey, terms }) => {
    const room = await ctx.db
      .query("rooms")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
    if (!room || room.speakerKey !== speakerKey) throw new Error("forbidden");
    const seen = new Set<string>();
    const clean: string[] = [];
    for (const raw of terms) {
      const t = raw.replace(/\s+/g, " ").trim().slice(0, GLOSSARY_MAX_TERM_LEN);
      const k = t.toLowerCase();
      if (!t || seen.has(k)) continue;
      seen.add(k);
      clean.push(t);
      if (clean.length >= GLOSSARY_MAX_TERMS) break;
    }
    await ctx.db.patch(room._id, { glossary: clean });
    return clean;
  },
});

export const checkSpeaker = query({
  args: { slug: v.string(), speakerKey: v.string() },
  handler: async (ctx, { slug, speakerKey }) => {
    const room = await ctx.db
      .query("rooms")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
    return !!room && room.speakerKey === speakerKey;
  },
});

// Listeners ping this with the language they read; the demo room only plays
// while someone is present, and only picked languages are translated.
export const heartbeat = mutation({
  args: { slug: v.string(), lang: v.optional(lang) },
  handler: async (ctx, { slug, lang: picked }) => {
    let room = await ctx.db
      .query("rooms")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
    if (!room) {
      if (slug !== DEMO_SLUG) return;
      const id = await ctx.db.insert("rooms", demoRoomFields());
      room = await ctx.db.get(id);
    }
    if (!room) return;
    const now = Date.now();
    await ctx.db.patch(room._id, { lastListenerAt: now });
    if (picked && room.langs.includes(picked)) {
      const roomId = room._id;
      const row = await ctx.db
        .query("roomLangs")
        .withIndex("by_room_lang", (q) => q.eq("roomId", roomId).eq("lang", picked))
        .unique();
      if (row) await ctx.db.patch(row._id, { lastSeen: now });
      else await ctx.db.insert("roomLangs", { roomId, lang: picked, lastSeen: now });
    }
    if (room.isDemo && (room.demoScheduledAt == null || now - room.demoScheduledAt > 4000)) {
      await ctx.db.patch(room._id, { demoScheduledAt: now });
      await ctx.scheduler.runAfter(500, internal.demo.tick, { roomId: room._id });
    }
  },
});

export const internalGet = internalQuery({
  args: { roomId: v.id("rooms") },
  handler: (ctx, { roomId }) => ctx.db.get(roomId),
});
