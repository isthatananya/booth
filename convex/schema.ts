import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const LANGS = ["hi", "bn", "es", "ta", "te", "mr", "fr", "ar"] as const;
export const lang = v.union(
  v.literal("hi"),
  v.literal("bn"),
  v.literal("es"),
  v.literal("ta"),
  v.literal("te"),
  v.literal("mr"),
  v.literal("fr"),
  v.literal("ar"),
);

export default defineSchema({
  rooms: defineTable({
    slug: v.string(),
    name: v.string(),
    speakerKey: v.string(), // shared secret the relay passes to post segments
    langs: v.array(lang),
    isDemo: v.boolean(),
    compare: v.optional(v.boolean()), // F4: also translate on the standard deployment
    glossary: v.optional(v.array(v.string())),
    lastListenerAt: v.optional(v.number()),
    demoScheduledAt: v.optional(v.number()), // demo player chain heartbeat
  }).index("by_slug", ["slug"]),

  // One row per ASR segment id. `version` bumps on every text change.
  segments: defineTable({
    roomId: v.id("rooms"),
    segId: v.string(),
    seq: v.number(), // numeric order for display
    text: v.string(),
    version: v.number(),
    final: v.boolean(),
    lastTranslatedWords: v.number(),
    asrReceivedAt: v.number(), // relay clock, ms, for the latest version
    micLeftAt: v.optional(v.number()), // speaker clock, ms: when this window's last sample left the mic
  })
    .index("by_room_seg", ["roomId", "segId"])
    .index("by_room_seq", ["roomId", "seq"]),

  // One row per (segment, language, mode). Writes are versioned: an older
  // translation never overwrites a newer one.
  captions: defineTable({
    roomId: v.id("rooms"),
    segmentId: v.id("segments"),
    seq: v.number(),
    lang,
    mode: v.union(v.literal("fast"), v.literal("standard")),
    text: v.string(),
    firstDraft: v.string(),
    version: v.number(),
    final: v.boolean(),
    generating: v.optional(v.boolean()), // true while translation tokens are still streaming in
    revisions: v.number(),
    wordsChangedShare: v.optional(v.number()), // set when final
    delayMs: v.number(), // ASR receive -> caption write, latest version
    micLeftAt: v.optional(v.number()), // speaker clock, ms: when the window's last sample left the mic
    e2eMs: v.optional(v.number()), // true end-to-end: listener render time - micLeftAt (first render of the caption)
    finalE2eMs: v.optional(v.number()), // same, at the render of the final text
    renderedAt: v.optional(v.number()), // listener clock, ms, when e2eMs was measured
    model: v.string(), // exact served model id
  })
    .index("by_segment_lang_mode", ["segmentId", "lang", "mode"])
    .index("by_room_lang_seq", ["roomId", "lang", "seq"])
    .index("by_room_seq", ["roomId", "seq"]),

  // Which languages listeners in a room have picked, refreshed by their
  // heartbeat. Only these are translated, so 8 supported languages do not
  // mean 8 Fireworks calls per caption update.
  roomLangs: defineTable({
    roomId: v.id("rooms"),
    lang,
    lastSeen: v.number(),
  }).index("by_room_lang", ["roomId", "lang"]),

  // "Catch me up" summaries: the last 5 minutes of final captions as 3 to 5
  // bullets, cached per room and language for 30 seconds.
  catchUpCache: defineTable({
    roomId: v.id("rooms"),
    lang,
    bullets: v.array(v.string()),
    message: v.string(), // set instead of bullets when there is little to summarize
    createdAt: v.number(),
  }).index("by_room_lang", ["roomId", "lang"]),

  questions: defineTable({
    roomId: v.id("rooms"),
    lang,
    original: v.string(),
    english: v.optional(v.string()),
    model: v.optional(v.string()),
  }).index("by_room", ["roomId"]),
});
