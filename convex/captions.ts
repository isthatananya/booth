import { v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import { lang } from "./schema";

const mode = v.union(v.literal("fast"), v.literal("standard"));

// Share of words changed between first draft and final (word-level edit
// distance over the longer length).
export function wordsChangedShare(a: string, b: string) {
  const x = a.split(/\s+/).filter(Boolean);
  const y = b.split(/\s+/).filter(Boolean);
  const n = Math.max(x.length, y.length);
  if (n === 0) return 0;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[y.length] / n;
}

// Versioned write: a slower, older translation never overwrites a newer one.
// Streaming: a translation arrives as several writes of the same version with
// complete=false (text growing) and one last write with complete=true.
//  - Same version, still generating: the text grows in place.
//  - Newer version while streaming: the row only switches once the new text
//    is at least as long as what is on screen, so a caption never shrinks to
//    a fragment and grows back.
export const write = internalMutation({
  args: {
    roomId: v.id("rooms"),
    segmentId: v.id("segments"),
    seq: v.number(),
    lang,
    mode,
    text: v.string(),
    version: v.number(),
    final: v.boolean(),
    complete: v.optional(v.boolean()), // default true (non-streaming write)
    asrReceivedAt: v.number(),
    micLeftAt: v.optional(v.number()),
    model: v.string(),
  },
  handler: async (ctx, a) => {
    const complete = a.complete ?? true;
    const delayMs = Math.max(0, Date.now() - a.asrReceivedAt);
    const existing = await ctx.db
      .query("captions")
      .withIndex("by_segment_lang_mode", (q) =>
        q.eq("segmentId", a.segmentId).eq("lang", a.lang).eq("mode", a.mode),
      )
      .unique();

    if (!existing) {
      if (!a.text.trim()) return;
      await ctx.db.insert("captions", {
        roomId: a.roomId,
        segmentId: a.segmentId,
        seq: a.seq,
        lang: a.lang,
        mode: a.mode,
        text: a.text,
        firstDraft: a.text,
        version: a.version,
        final: a.final,
        generating: !complete,
        revisions: 0,
        wordsChangedShare: a.final && complete ? 0 : undefined,
        delayMs,
        micLeftAt: a.micLeftAt,
        model: a.model,
      });
      return;
    }
    if (existing.final && !existing.generating) return; // finished finals are frozen
    if (a.version < existing.version) return; // stale

    if (a.version === existing.version) {
      if (!existing.generating) return; // this version already finished
      // Same translation, more tokens.
      const firstDraft = existing.revisions === 0 ? a.text : existing.firstDraft;
      await ctx.db.patch(existing._id, {
        text: a.text,
        generating: !complete,
        firstDraft,
        wordsChangedShare: a.final && complete ? wordsChangedShare(firstDraft, a.text) : undefined,
        delayMs,
        model: a.model,
      });
      return;
    }

    // Newer version. Hold a streamed fragment until it is no shorter than the
    // caption already shown.
    if (!complete && a.text.length < existing.text.length) return;
    const changed = existing.text !== a.text;
    await ctx.db.patch(existing._id, {
      text: a.text,
      version: a.version,
      final: a.final,
      generating: !complete,
      revisions: existing.revisions + (changed ? 1 : 0),
      wordsChangedShare: a.final && complete ? wordsChangedShare(existing.firstDraft, a.text) : undefined,
      delayMs,
      micLeftAt: a.micLeftAt ?? existing.micLeftAt,
      model: a.model,
    });
  },
});

// Called by a listener tab when a caption renders: e2eMs is the browser clock
// difference from when the window's last sample left the mic (micLeftAt,
// stamped by the speaker page) to now. The first render of the row (draft or
// final) is the headline number; the render of the final text is kept too.
export const reportRender = mutation({
  args: { captionId: v.id("captions"), e2eMs: v.number(), final: v.boolean() },
  handler: async (ctx, { captionId, e2eMs, final }) => {
    const c = await ctx.db.get(captionId);
    if (!c) return;
    const ms = Math.max(0, Math.min(60_000, Math.round(e2eMs)));
    const patch: { e2eMs?: number; renderedAt?: number; finalE2eMs?: number } = {};
    if (c.e2eMs == null) {
      patch.e2eMs = ms;
      patch.renderedAt = Date.now();
    }
    if (final && c.final && !c.generating && c.finalE2eMs == null) patch.finalE2eMs = ms;
    if (Object.keys(patch).length) await ctx.db.patch(captionId, patch);
  },
});

export const forRoom = query({
  args: { roomId: v.id("rooms"), lang, mode: v.optional(mode), limit: v.optional(v.number()) },
  handler: async (ctx, { roomId, lang: l, mode: m, limit }) => {
    const want = m ?? "fast";
    const rows = await ctx.db
      .query("captions")
      .withIndex("by_room_lang_seq", (q) => q.eq("roomId", roomId).eq("lang", l))
      .order("desc")
      .take((limit ?? 40) * 2);
    return rows
      .filter((r) => r.mode === want)
      .slice(0, limit ?? 40)
      .reverse()
      .map((r) => ({
        _id: r._id,
        seq: r.seq,
        text: r.text,
        final: r.final,
        generating: r.generating ?? false,
        delayMs: r.delayMs,
        micLeftAt: r.micLeftAt ?? null,
        e2eMs: r.e2eMs ?? null,
        finalE2eMs: r.finalE2eMs ?? null,
        model: r.model,
        revisions: r.revisions,
      }));
  },
});

// Transcript export: every finished caption in one language, in talk order.
export const transcript = query({
  args: { roomId: v.id("rooms"), lang },
  handler: async (ctx, { roomId, lang: l }) => {
    const rows = await ctx.db
      .query("captions")
      .withIndex("by_room_lang_seq", (q) => q.eq("roomId", roomId).eq("lang", l))
      .take(5000);
    return rows.filter((r) => r.mode === "fast" && r.final && r.text.trim()).map((r) => r.text.trim());
  },
});

// Languages that have at least one caption, for the export menu.
export const transcriptLangs = query({
  args: { roomId: v.id("rooms") },
  handler: async (ctx, { roomId }) => {
    const rows = await ctx.db
      .query("captions")
      .withIndex("by_room_seq", (q) => q.eq("roomId", roomId))
      .take(5000);
    return [...new Set(rows.filter((r) => r.mode === "fast").map((r) => r.lang))];
  },
});

function pct(sorted: number[], p: number) {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, i)];
}

// F3: organizer lag meter, median and p90 over the last 20 captions.
export const stats = query({
  args: { roomId: v.id("rooms") },
  handler: async (ctx, { roomId }) => {
    const rows = await ctx.db
      .query("captions")
      .withIndex("by_room_seq", (q) => q.eq("roomId", roomId))
      .order("desc")
      .take(120);
    const fast = rows.filter((r) => r.mode === "fast").slice(0, 20);
    const d = fast.map((r) => r.delayMs).sort((a, b) => a - b);
    // True end-to-end: mic-leave stamp -> listener render, measured in the
    // listener tab. Only listener-rendered rows carry e2eMs, so pool the last
    // 20 measured captions rather than the last 20 across all languages.
    const e2e = rows.filter((r) => r.e2eMs != null).slice(0, 20).map((r) => r.e2eMs!).sort((a, b) => a - b);
    const finalE2e = rows.filter((r) => r.finalE2eMs != null).slice(0, 20).map((r) => r.finalE2eMs!).sort((a, b) => a - b);
    const finals = fast.filter((r) => r.final);
    return {
      n: d.length,
      medianMs: pct(d, 50),
      p90Ms: pct(d, 90),
      e2eN: e2e.length,
      e2eMedianMs: pct(e2e, 50),
      e2eP90Ms: pct(e2e, 90),
      finalE2eN: finalE2e.length,
      finalE2eMedianMs: pct(finalE2e, 50),
      finalE2eP90Ms: pct(finalE2e, 90),
      models: [...new Set(fast.map((r) => r.model))],
      meanRevisions: finals.length ? finals.reduce((s, r) => s + r.revisions, 0) / finals.length : null,
    };
  },
});
