import { v } from "convex/values";
import { internalMutation, mutation, query, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { activeLangs } from "./langs";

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

    if (shouldTranslate) {
      await scheduleTranslate(ctx, room, {
        segmentId: segmentId!,
        seq,
        version,
        text,
        final: a.final,
        asrReceivedAt: a.asrReceivedAt,
        micLeftAt: a.micLeftAt,
      });
      return;
    }
    // Speculative: a partial with only 1-2 new words is translated anyway once
    // it has not changed for SPECULATE_DEBOUNCE_MS. A newer version cancels it.
    if (!a.final && words > lastTranslated && SPECULATE_DEBOUNCE_MS > 0) {
      await ctx.scheduler.runAfter(SPECULATE_DEBOUNCE_MS, internal.segments.speculate, {
        segmentId: segmentId!,
        version,
      });
    }
}

// Speculative partial translation, off by default: measured over 20 sentences
// it raised mic->screen first-render p50 from 757 to 1043 ms (each speculative
// caption pays the debounce on top of the translation), while cutting p90 from
// 1619 to 1153 ms. Set SPECULATE_DEBOUNCE_MS=300 on the deployment to enable.
const SPECULATE_DEBOUNCE_MS = Number(process.env.SPECULATE_DEBOUNCE_MS ?? 0);

type TranslateFields = {
  segmentId: Id<"segments">;
  seq: number;
  version: number;
  text: string;
  final: boolean;
  asrReceivedAt: number;
  micLeftAt?: number;
};

async function scheduleTranslate(ctx: MutationCtx, room: Doc<"rooms">, f: TranslateFields) {
  const base = {
    roomId: room._id,
    ...f,
    langs: await activeLangs(ctx, room), // only languages listeners have picked
    glossary: room.glossary ?? [],
  };
  await ctx.scheduler.runAfter(0, internal.translate.segment, { ...base, mode: "fast" });
  if (room.isDemo && room.compare) {
    await ctx.scheduler.runAfter(0, internal.translate.segment, { ...base, mode: "standard" });
  }
}

// Fires SPECULATE_DEBOUNCE_MS after a partial; translates it only if no newer
// version arrived in between and it still has untranslated words. The final
// turn always retranslates in ingestSegment, which reconciles the caption.
export const speculate = internalMutation({
  args: { segmentId: v.id("segments"), version: v.number() },
  handler: async (ctx, { segmentId, version }) => {
    const seg = await ctx.db.get(segmentId);
    if (!seg || seg.final || seg.version !== version) return;
    const words = wordCount(seg.text);
    if (words <= seg.lastTranslatedWords) return;
    const room = await ctx.db.get(seg.roomId);
    if (!room) return;
    await ctx.db.patch(segmentId, { lastTranslatedWords: words });
    await scheduleTranslate(ctx, room, {
      segmentId,
      seq: seg.seq,
      version: seg.version,
      text: seg.text,
      final: false,
      asrReceivedAt: seg.asrReceivedAt,
      micLeftAt: seg.micLeftAt,
    });
  },
});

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

// Full English transcript (finished segments, talk order) for export.
export const transcript = query({
  args: { roomId: v.id("rooms") },
  handler: async (ctx, { roomId }) => {
    const rows = await ctx.db
      .query("segments")
      .withIndex("by_room_seq", (q) => q.eq("roomId", roomId))
      .take(5000);
    return rows.filter((r) => r.final && r.text.trim()).map((r) => r.text.trim());
  },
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
