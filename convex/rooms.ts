import { v } from "convex/values";
import { mutation, query, internalQuery } from "./_generated/server";
import { lang } from "./schema";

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
      langs: langs ?? ["hi", "bn", "es"],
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
      lastListenerAt: room.lastListenerAt ?? null,
    };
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

// Listeners ping this; the demo room only plays while someone is present.
export const heartbeat = mutation({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    const room = await ctx.db
      .query("rooms")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
    if (!room) return;
    await ctx.db.patch(room._id, { lastListenerAt: Date.now() });
  },
});

export const internalGet = internalQuery({
  args: { roomId: v.id("rooms") },
  handler: (ctx, { roomId }) => ctx.db.get(roomId),
});
