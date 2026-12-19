import { v } from "convex/values";
import { internalMutation, query } from "./_generated/server";
import { lang } from "./schema";

export const insert = internalMutation({
  args: { slug: v.string(), lang, original: v.string() },
  handler: async (ctx, a) => {
    const room = await ctx.db
      .query("rooms")
      .withIndex("by_slug", (q) => q.eq("slug", a.slug))
      .unique();
    if (!room) throw new Error("no such room");
    return await ctx.db.insert("questions", { roomId: room._id, lang: a.lang, original: a.original });
  },
});

export const setEnglish = internalMutation({
  args: { id: v.id("questions"), english: v.string(), model: v.string() },
  handler: (ctx, { id, english, model }) => ctx.db.patch(id, { english, model }),
});

export const forRoom = query({
  args: { roomId: v.id("rooms") },
  handler: async (ctx, { roomId }) => {
    const rows = await ctx.db
      .query("questions")
      .withIndex("by_room", (q) => q.eq("roomId", roomId))
      .order("desc")
      .take(30);
    return rows.map((r) => ({
      _id: r._id,
      at: r._creationTime,
      lang: r.lang,
      original: r.original,
      english: r.english ?? null,
    }));
  },
});
