export const LANGS = [
  { code: "hi", name: "हिन्दी", en: "Hindi" },
  { code: "bn", name: "বাংলা", en: "Bengali" },
  { code: "es", name: "Español", en: "Spanish" },
] as const;
export type Lang = (typeof LANGS)[number]["code"];

export const RELAY_URL = (import.meta.env.VITE_RELAY_URL as string) ?? "ws://localhost:8787";

const keyName = (slug: string) => `booth:speakerKey:${slug}`;
export function saveSpeakerKey(slug: string, key: string) {
  try {
    localStorage.setItem(keyName(slug), key);
  } catch {
    /* private mode */
  }
}
export function loadSpeakerKey(slug: string): string | null {
  const fromHash = new URLSearchParams(location.hash.slice(1)).get("key");
  if (fromHash) {
    saveSpeakerKey(slug, fromHash);
    return fromHash;
  }
  try {
    return localStorage.getItem(keyName(slug));
  } catch {
    return null;
  }
}

export const fmtMs = (ms: number | null | undefined) =>
  ms == null ? "--" : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
