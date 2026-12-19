import { v } from "convex/values";
import { mutation, query, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";

// Translate a changing segment once it has this many new words since the
// last translation. Final segments always translate.
export const RETRANSLATE_EVERY_WORDS = 3;

const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

export type IngestArgs = {
  slug: string;
  speakerKey: string;
  segId: string; // unique per room, e.g. "<streamStartSec>-<asrId>"
  seq: number; // sort key
  text: string;
  final: boolean;
  asrReceivedAt: number;
  micLeftAt?: number;
};

// Shared by the relay's `ingest` mutation (live mic) and the demo player
// (recorded turns), which calls it directly inside a scheduled tick.
export async function ingestSegment(ctx: MutationCtx, a: IngestArgs) {
    const room = await ctx.db
      .query("rooms")
      .withIndex("by_slug", (q) => q.eq("slug", a.slug))
      .unique();
    if (!room || room.speakerKey !== a.speakerKey) throw new Error("forbidden");

    const text = a.text.trim();
    const words = wordCount(text);
    const existing = await ctx.db
      .query("segments")
      .withIndex("by_room_seg", (q) => q.eq("roomId", room._id).eq("segId", a.segId))
      .unique();

    if (existing?.final) return; // finals are frozen
    if (existing && existing.text === text && existing.final === a.final) return;

    const seq = a.seq;
    const version = (existing?.version ?? 0) + 1;
    const lastTranslated = existing?.lastTranslatedWords ?? 0;
    const shouldTranslate =
      words > 0 && (a.final || words - lastTranslated >= RETRANSLATE_EVERY_WORDS);

    let segmentId = existing?._id;
    const patch = {
      text,
      version,
      final: a.final,
      asrReceivedAt: a.asrReceivedAt,
      micLeftAt: a.micLeftAt ?? existing?.micLeftAt,
      lastTranslatedWords: shouldTranslate ? words : lastTranslated,
    };
    if (existing) await ctx.db.patch(existing._id, patch);
    else segmentId = await ctx.db.insert("segments", { roomId: room._id, segId: a.segId, seq, ...patch });

    if (!shouldTranslate) return;
    await ctx.scheduler.runAfter(0, internal.translate.segment, {
      roomId: room._id,
      segmentId: segmentId!,
      seq,
      version,
      text,
      final: a.final,
      asrReceivedAt: a.asrReceivedAt,
      micLeftAt: a.micLeftAt,
      langs: room.langs,
      glossary: room.glossary ?? [],
      mode: "fast",
    });
    if (room.isDemo && room.compare) {
      await ctx.scheduler.runAfter(0, internal.translate.segment, {
        roomId: room._id,
        segmentId: segmentId!,
        seq,
        version,
        text,
        final: a.final,
        asrReceivedAt: a.asrReceivedAt,
        micLeftAt: a.micLeftAt,
        langs: room.langs,
        glossary: room.glossary ?? [],
        mode: "standard",
      });
    }
}

// Called by the relay (live mic); the demo player calls ingestSegment directly.
export const ingest = mutation({
  args: {
    slug: v.string(),
    speakerKey: v.string(),
    segId: v.string(),
    seq: v.number(),
    text: v.string(),
    final: v.boolean(),
    asrReceivedAt: v.number(),
    micLeftAt: v.optional(v.number()),
  },
  handler: (ctx, a) => ingestSegment(ctx, a),
});

// English transcript for the organizer view.
export const recent = query({
  args: { roomId: v.id("rooms"), limit: v.optional(v.number()) },
  handler: async (ctx, { roomId, limit }) => {
    const rows = await ctx.db
      .query("segments")
      .withIndex("by_room_seq", (q) => q.eq("roomId", roomId))
      .order("desc")
      .take(limit ?? 30);
    return rows.reverse().map((r) => ({ _id: r._id, seq: r.seq, text: r.text, final: r.final }));
  },
});
