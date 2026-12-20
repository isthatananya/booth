import { useEffect, useRef, useState } from "react";
import { useAction, useConvex, useMutation, useQuery } from "convex/react";
import { downloadTranscript } from "../transcript";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { LANGS, dirOf, fmtMs, type Lang } from "../lib";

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
    // The heartbeat carries this listener's language so the room only
    // translates into languages someone is reading. Re-sent on every change.
    const beat = () => void heartbeat(lang ? { slug, lang } : { slug });
    beat();
    const t = setInterval(beat, 20_000);
    return () => clearInterval(t);
  }, [room?._id, slug, heartbeat, lang]); // eslint-disable-line react-hooks/exhaustive-deps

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
          <DownloadOwn roomId={room._id} roomName={room.name} slug={slug} lang={lang} />
        </div>
      </header>
      <Captions roomId={room._id} lang={lang} mode={mode} />
      <Ask slug={slug} lang={lang} />
    </main>
  );
}

// The listener's own language as a .txt, for after the talk.
function DownloadOwn({
  roomId,
  roomName,
  slug,
  lang,
}: {
  roomId: Id<"rooms">;
  roomName: string;
  slug: string;
  lang: Lang;
}) {
  const convex = useConvex();
  const [busy, setBusy] = useState(false);
  const l = LANGS.find((x) => x.code === lang)!;
  async function get() {
    setBusy(true);
    try {
      const lines = await convex.query(api.captions.transcript, { roomId, lang });
      downloadTranscript({ roomName, slug, langLabel: l.en, langCode: l.code, lines });
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      className="secondary listen-download"
      onClick={get}
      disabled={busy}
      aria-label={`Transcript: download ${l.en} as text`}
    >
      <span aria-hidden="true">↓ </span>Transcript
    </button>
  );
}

// F3: the delay of the room on the listener's screen too, not just the
// organizer's. Shows the measured end-to-end (mic -> screen) p50/p90 when
// listener tabs have reported renders; falls back to ASR->caption delay for
// rooms with no mic stamp (the demo room).
function LatencyLine({ roomId }: { roomId: Id<"rooms"> }) {
  const s = useQuery(api.captions.stats, { roomId });
  const models = s?.models.map((m) => m.replace(/^accounts\/[^/]+\/models\//, "")).join(", ");
  if (s && s.e2eN > 0) {
    return (
      <span className="muted small lat-line">
        {`mic→screen ~${fmtMs(s.e2eMedianMs)} p50 · ${fmtMs(s.e2eP90Ms)} p90 (n=${s.e2eN})`}
        <span className="lat-models">{` · ${models}`}</span>
      </span>
    );
  }
  return (
    <span className="muted small lat-line">
      {s?.n ? (
        <>
          {`~${fmtMs(s.medianMs)} median · ${fmtMs(s.p90Ms)} p90 (ASR→caption)`}
          <span className="lat-models">{` · ${models}`}</span>
        </>
      ) : (
        "waiting for captions"
      )}
    </span>
  );
}

function Captions({ roomId, lang, mode }: { roomId: Id<"rooms">; lang: Lang; mode: "fast" | "standard" }) {
  const caps = useQuery(api.captions.forRoom, { roomId, lang, mode });
  const reportRender = useMutation(api.captions.reportRender);
  const listRef = useRef<HTMLElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const reportedFirst = useRef<Set<string>>(new Set());
  const reportedFinal = useRef<Set<string>>(new Set());
  // Follow new captions only while the reader is at the bottom. Scrolling up
  // to re-read stops the auto-scroll; scrolling back to the bottom resumes it.
  const following = useRef(true);
  const autoScrolling = useRef(false);
  const autoScrollTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [awayFromBottom, setAwayFromBottom] = useState(false);

  function scrollToLatest() {
    autoScrolling.current = true;
    clearTimeout(autoScrollTimer.current);
    autoScrollTimer.current = setTimeout(() => {
      autoScrolling.current = false;
    }, 700);
    // Smooth scrolling only for people who have not asked for reduced motion.
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    end.current?.scrollIntoView({ block: "end", behavior: reduce ? "auto" : "smooth" });
  }
  // Block body on purpose: scrollIntoView can return a Promise, which an
  // effect must never return as its cleanup.
  useEffect(() => {
    if (following.current) scrollToLatest();
  }, [caps]);
  useEffect(() => () => clearTimeout(autoScrollTimer.current), []);

  function onScroll() {
    if (autoScrolling.current) return; // ignore scroll events caused by our own scroll
    const el = listRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    following.current = nearBottom;
    setAwayFromBottom(!nearBottom);
  }
  function resumeFollowing() {
    following.current = true;
    setAwayFromBottom(false);
    scrollToLatest();
  }

  // True end-to-end: report the browser-clock difference from the moment the
  // window's audio left the mic to the moment its caption renders here — once
  // for the first render (draft or final) and once for the final text.
  useEffect(() => {
    if (!caps) return;
    for (const c of caps) {
      if (c.micLeftAt == null) continue;
      if (c.e2eMs == null && !reportedFirst.current.has(c._id)) {
        reportedFirst.current.add(c._id);
        void reportRender({ captionId: c._id, e2eMs: Date.now() - c.micLeftAt, final: c.final });
      } else if (c.final && !c.generating && c.finalE2eMs == null && !reportedFinal.current.has(c._id)) {
        reportedFinal.current.add(c._id);
        void reportRender({ captionId: c._id, e2eMs: Date.now() - c.micLeftAt, final: true });
      }
    }
  }, [caps, reportRender]);
  return (
    <div className="captions-wrap">
      <section ref={listRef} className="captions" lang={lang} dir={dirOf(lang)} aria-live="polite" onScroll={onScroll}>
        {caps?.length ? (
          caps.map((c) => (
            <div key={c._id} className={`cap ${c.final ? "final" : "draft"}`}>
              <p>{c.text}</p>
              <span className="meta">
                {c.e2eMs != null ? `e2e ${fmtMs(c.e2eMs)}` : fmtMs(c.delayMs)} ·{" "}
                {c.model.replace(/^accounts\/[^/]+\/models\//, "")}
              </span>
            </div>
          ))
        ) : (
          <p className="muted waiting">Waiting for the speaker...</p>
        )}
        <div ref={end} />
      </section>
      {awayFromBottom && (
        <button type="button" className="live-jump" onClick={resumeFollowing}>
          Jump to latest
        </button>
      )}
    </div>
  );
}

const ASK_PLACEHOLDER: Record<Lang, string> = {
  hi: "अपना सवाल लिखें",
  bn: "আপনার প্রশ্ন লিখুন",
  ta: "உங்கள் கேள்வியை எழுதுங்கள்",
  te: "మీ ప్రశ్నను రాయండి",
  mr: "तुमचा प्रश्न लिहा",
  es: "Escribe tu pregunta",
  fr: "Écrivez votre question",
  ar: "اكتب سؤالك",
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
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={ASK_PLACEHOLDER[lang]}
        aria-label={ASK_PLACEHOLDER[lang]}
        lang={lang}
        dir={dirOf(lang)}
        maxLength={500}
      />
      <button disabled={!text.trim()}>Ask</button>
      <span className="ask-sent" role="status">
        {sent ? "Question sent" : ""}
      </span>
    </form>
  );
}
