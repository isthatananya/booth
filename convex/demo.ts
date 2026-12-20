// The demo room (/r/demo): recorded turns replayed through the same ingest
// path a live mic uses, so listeners see real captions, real revision and real
// delay numbers without a speaker. It only plays while someone is present
// (rooms.heartbeat arms it; it stops itself when the last listener leaves).
import { v } from "convex/values";
import { internalMutation, mutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { ingestSegment } from "./segments";
import { LANGS } from "./schema";

export const DEMO_SLUG = "demo";

// One short talk. Each turn is ingested twice: a draft (first ~60% of the
// words) and then the full text, so captions visibly revise like a live ASR.
const DEMO_TURNS = [
  "Good evening everyone, and welcome to the Booth demo room.",
  "Tonight I want to show you how live captions can reach every phone in this hall in the listener's own language.",
  "The speech is transcribed by an open weight model running on Fireworks, with no app to install.",
  "Each caption is then translated into Hindi, Bengali and Spanish in under a second.",
  "Convex fans every translation out to all the phones through a live query.",
  "We keep the delay low by serving the model on the Ultra-fast deployment.",
  "The benchmark compares that against the standard deployment of the same model, sentence by sentence.",
  "Thank you for listening, and please send your questions from your phone.",
];

const draftOf = (text: string) => {
  const words = text.split(" ");
  return words.slice(0, Math.max(2, Math.ceil(words.length * 0.6))).join(" ");
};

const TICK_MS = 500;
const DRAFT_TO_FINAL_MS = 1400;
const TURN_GAP_MS = 1600;
const RESTART_PAUSE_MS = 9000;
const PRESENT_WINDOW_MS = 45_000;

function randomId(n: number) {
  const abc = "abcdefghjkmnpqrstuvwxyz23456789";
  let s = "";
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  for (const b of bytes) s += abc[b % abc.length];
  return s;
}

export function demoRoomFields() {
  return {
    slug: DEMO_SLUG,
    name: "Demo room",
    speakerKey: randomId(24),
    langs: [...LANGS],
    isDemo: true,
    compare: true,
    glossary: ["Booth", "Fireworks", "Convex"],
  };
}

// One-off upgrade: rooms keep the language list they were created with, so
// the demo room made before the eight-language change needs this.
//   npx convex run demo:syncLangs
export const syncLangs = internalMutation({
  args: {},
  handler: async (ctx) => {
    const room = await ctx.db
      .query("rooms")
      .withIndex("by_slug", (q) => q.eq("slug", DEMO_SLUG))
      .unique();
    if (!room) return null;
    await ctx.db.patch(room._id, { langs: [...LANGS] });
    return [...LANGS];
  },
});

// Idempotent: creates the demo room on first hit, returns it after that.
export const ensure = mutation({
  args: {},
  handler: async (ctx) => {
    const room = await ctx.db
      .query("rooms")
      .withIndex("by_slug", (q) => q.eq("slug", DEMO_SLUG))
      .unique();
    if (room) return { slug: room.slug, name: room.name };
    await ctx.db.insert("rooms", demoRoomFields());
    return { slug: DEMO_SLUG, name: "Demo room" };
  },
});

// One step of the replay. A chain of these advances the talk; any listener
// heartbeat re-arms the chain if it has stopped. Reads the demo segments to
// find where the talk is, so multiple tabs or a restart never double-fire.
export const tick = internalMutation({
  args: { roomId: v.id("rooms") },
  handler: async (ctx, { roomId }) => {
    const room = await ctx.db.get(roomId);
    if (!room || !room.isDemo) return;
    const now = Date.now();
    const present = room.lastListenerAt != null && now - room.lastListenerAt < PRESENT_WINDOW_MS;
    if (!present) {
      await ctx.db.patch(roomId, { demoScheduledAt: undefined });
      return; // nobody listening: park the talk until a heartbeat re-arms it
    }

    const segs = await ctx.db
      .query("segments")
      .withIndex("by_room_seq", (q) => q.eq("roomId", roomId))
      .collect();
    const last = segs.length ? segs[segs.length - 1] : null; // demo seq = turn index

    const ingest = (idx: number, text: string, final: boolean) =>
      ingestSegment(ctx, {
        slug: DEMO_SLUG,
        speakerKey: room.speakerKey,
        segId: `demo-${idx}`,
        seq: idx,
        text,
        final,
        asrReceivedAt: now,
      });

    if (!last) {
      ingest(0, draftOf(DEMO_TURNS[0]), false);
    } else if (!last.final) {
      if (now - last.asrReceivedAt >= DRAFT_TO_FINAL_MS) {
        ingest(last.seq, DEMO_TURNS[last.seq], true);
      }
    } else if (last.seq + 1 < DEMO_TURNS.length) {
      if (now - last.asrReceivedAt >= TURN_GAP_MS) {
        ingest(last.seq + 1, draftOf(DEMO_TURNS[last.seq + 1]), false);
      }
    } else if (now - last.asrReceivedAt >= RESTART_PAUSE_MS) {
      // Talk over: clear it so the next listener sees it from the top.
      const caps = await ctx.db
        .query("captions")
        .withIndex("by_room_seq", (q) => q.eq("roomId", roomId))
        .collect();
      for (const c of caps) await ctx.db.delete(c._id);
      for (const s of segs) await ctx.db.delete(s._id);
    }

    await ctx.db.patch(roomId, { demoScheduledAt: now });
    await ctx.scheduler.runAfter(TICK_MS, internal.demo.tick, { roomId });
  },
});
