import { useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { LANGS, fmtMs, type Lang } from "../lib";

const langKey = "booth:lang";

export default function Listen({ slug }: { slug: string }) {
  const room = useQuery(api.rooms.get, { slug });
  const heartbeat = useMutation(api.rooms.heartbeat);
  const ensureDemo = useMutation(api.demo.ensure);
  const [lang, setLang] = useState<Lang | null>(() => {
    try {
      return (localStorage.getItem(langKey) as Lang) || null;
    } catch {
      return null;
    }
  });
  const [mode, setMode] = useState<"fast" | "standard">("fast");

  useEffect(() => {
    if (room === null && slug === "demo") void ensureDemo({});
  }, [room, slug, ensureDemo]);

  useEffect(() => {
    if (!room) return;
    void heartbeat({ slug });
    const t = setInterval(() => void heartbeat({ slug }), 20_000);
    return () => clearInterval(t);
  }, [room?._id, slug, heartbeat]); // eslint-disable-line react-hooks/exhaustive-deps

  if (room === undefined) return <main className="center muted">Loading...</main>;
  if (room === null) return <main className="center">No such room.</main>;

  const pick = (l: Lang) => {
    setLang(l);
    try {
      localStorage.setItem(langKey, l);
    } catch {
      /* private mode */
    }
  };

  const available = LANGS.filter((l) => room.langs.includes(l.code));
  if (!lang || !room.langs.includes(lang)) {
    return (
      <main className="pick">
        <h1>{room.name}</h1>
        <p className="muted">Choose your language</p>
        <div className="langs">
          {available.map((l) => (
            <button key={l.code} onClick={() => pick(l.code)}>
              <span className="native">{l.name}</span>
              <span className="muted">{l.en}</span>
            </button>
          ))}
        </div>
      </main>
    );
  }

  return (
    <main className="listen">
      <header className="listen-head">
        <div className="head-id">
          <span className="room-name">{room.name}</span>
          <LatencyLine roomId={room._id} />
        </div>
        <div className="head-ctl">
          {room.compare && (
            <button
              className={`seg ${mode}`}
              onClick={() => setMode(mode === "fast" ? "standard" : "fast")}
              title="Compare the Ultra-fast deployment against the standard one"
            >
              <span>Ultra-fast</span>
              <span>Standard</span>
            </button>
          )}
          <select value={lang} onChange={(e) => pick(e.target.value as Lang)} aria-label="Language">
            {available.map((l) => (
              <option key={l.code} value={l.code}>
                {l.name}
              </option>
            ))}
          </select>
        </div>
      </header>
      <Captions roomId={room._id} lang={lang} mode={mode} />
      <Ask slug={slug} lang={lang} />
    </main>
  );
}

// F3: the delay of the room on the listener's screen too, not just the
// organizer's. Median/p90 over the last 20 fast captions.
function LatencyLine({ roomId }: { roomId: Id<"rooms"> }) {
  const s = useQuery(api.captions.stats, { roomId });
  return (
    <span className="muted small lat-line">
      {s?.n
        ? `~${fmtMs(s.medianMs)} median · ${fmtMs(s.p90Ms)} p90 · ${s.models
            .map((m) => m.replace(/^accounts\/[^/]+\/models\//, ""))
            .join(", ")}`
        : "waiting for captions"}
    </span>
  );
}

function Captions({ roomId, lang, mode }: { roomId: Id<"rooms">; lang: Lang; mode: "fast" | "standard" }) {
  const caps = useQuery(api.captions.forRoom, { roomId, lang, mode });
  const end = useRef<HTMLDivElement>(null);
  // Block body on purpose: scrollIntoView can return a Promise, which an
  // effect must never return as its cleanup.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [caps]);
  return (
    <section className="captions" lang={lang} aria-live="polite">
      {caps?.length ? (
        caps.map((c) => (
          <div key={c._id} className={`cap ${c.final ? "final" : "draft"}`}>
            <p>{c.text}</p>
            <span className="meta">
              {fmtMs(c.delayMs)} · {c.model.replace(/^accounts\/[^/]+\/models\//, "")}
            </span>
          </div>
        ))
      ) : (
        <p className="muted waiting">Waiting for the speaker...</p>
      )}
      <div ref={end} />
    </section>
  );
}

const ASK_PLACEHOLDER: Record<Lang, string> = {
  hi: "अपना सवाल लिखें",
  bn: "আপনার প্রশ্ন লিখুন",
  es: "Escribe tu pregunta",
};

function Ask({ slug, lang }: { slug: string; lang: Lang }) {
  const ask = useAction(api.translate.question);
  const [text, setText] = useState("");
  const [sent, setSent] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    setText("");
    setSent(true);
    setTimeout(() => setSent(false), 2500);
    await ask({ slug, lang, text: t });
  }
  return (
    <form className="ask" onSubmit={submit}>
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder={ASK_PLACEHOLDER[lang]} maxLength={500} />
      <button disabled={!text.trim()}>{sent ? "✓" : "Ask"}</button>
    </form>
  );
}
