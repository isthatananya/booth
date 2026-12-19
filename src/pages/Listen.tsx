import { useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { LANGS, fmtMs, type Lang } from "../lib";

const langKey = "booth:lang";

export default function Listen({ slug }: { slug: string }) {
  const room = useQuery(api.rooms.get, { slug });
  const heartbeat = useMutation(api.rooms.heartbeat);
  const [lang, setLang] = useState<Lang | null>(() => {
    try {
      return (localStorage.getItem(langKey) as Lang) || null;
    } catch {
      return null;
    }
  });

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
        <span className="room-name">{room.name}</span>
        <select value={lang} onChange={(e) => pick(e.target.value as Lang)} aria-label="Language">
          {available.map((l) => (
            <option key={l.code} value={l.code}>
              {l.name}
            </option>
          ))}
        </select>
      </header>
      <Captions roomId={room._id} lang={lang} />
      <Ask slug={slug} lang={lang} />
    </main>
  );
}

function Captions({ roomId, lang }: { roomId: Id<"rooms">; lang: Lang }) {
  const caps = useQuery(api.captions.forRoom, { roomId, lang });
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => end.current?.scrollIntoView({ block: "end", behavior: "smooth" }), [caps]);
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
