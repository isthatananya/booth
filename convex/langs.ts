import type { QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";

// A language counts as active while a listener reading it has sent a heartbeat
// (every 20 s) within this window.
export const ACTIVE_LANG_MS = 60_000;

// Languages to translate a new caption into: the room's languages that some
// listener has picked recently. Falls back to every room language when no
// listener has reported one yet (older clients, or a room nobody joined).
export async function activeLangs(ctx: QueryCtx, room: Doc<"rooms">) {
  const now = Date.now();
  const rows = await ctx.db
    .query("roomLangs")
    .withIndex("by_room_lang", (q) => q.eq("roomId", room._id))
    .collect();
  const active = new Set(rows.filter((r) => now - r.lastSeen < ACTIVE_LANG_MS).map((r) => r.lang));
  const picked = room.langs.filter((l) => active.has(l));
  return picked.length ? picked : room.langs;
}
