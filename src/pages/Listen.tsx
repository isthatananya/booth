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
      <CatchUp roomId={room._id} lang={lang} />
      <Captions roomId={room._id} lang={lang} mode={mode} />
      <Ask slug={slug} lang={lang} />
    </main>
  );
}

// "Catch me up": the last 5 minutes as 3 to 5 bullets in the listener's
// language. The panel floats over the top of the captions, so the live list
// keeps updating and scrolling underneath it; closing it changes nothing there.
const CATCHUP: Record<Lang, { label: string; loading: string; close: string; error: string }> = {
  hi: { label: "अब तक का सार", loading: "सार बन रहा है…", close: "बंद करें", error: "सार नहीं बन सका। फिर से कोशिश करें।" },
  bn: { label: "এখন পর্যন্ত সারসংক্ষেপ", loading: "সারসংক্ষেপ তৈরি হচ্ছে…", close: "বন্ধ করুন", error: "সারসংক্ষেপ তৈরি করা যায়নি। আবার চেষ্টা করুন।" },
  ta: { label: "இதுவரை சுருக்கம்", loading: "சுருக்கம் தயாராகிறது…", close: "மூடு", error: "சுருக்கம் உருவாக்க முடியவில்லை. மீண்டும் முயற்சிக்கவும்." },
  te: { label: "ఇప్పటివరకు సారాంశం", loading: "సారాంశం తయారవుతోంది…", close: "మూసివేయి", error: "సారాంశం తయారు చేయలేకపోయాం. మళ్లీ ప్రయత్నించండి." },
  mr: { label: "आतापर्यंतचा सारांश", loading: "सारांश तयार होत आहे…", close: "बंद करा", error: "सारांश तयार झाला नाही. पुन्हा प्रयत्न करा." },
  es: { label: "Ponme al día", loading: "Resumiendo…", close: "Cerrar", error: "No se pudo resumir. Inténtalo de nuevo." },
  fr: { label: "Faire le point", loading: "Résumé en cours…", close: "Fermer", error: "Impossible de résumer. Réessayez." },
  ar: { label: "لخّص لي ما فات", loading: "جارٍ إعداد الملخص…", close: "إغلاق", error: "تعذّر إعداد الملخص. حاول مرة أخرى." },
};

type CatchUpResult = { bullets: string[]; message: string; error?: string };

function CatchUp({ roomId, lang }: { roomId: Id<"rooms">; lang: Lang }) {
  const catchUp = useAction(api.catchup.catchUp);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [res, setRes] = useState<CatchUpResult | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const s = CATCHUP[lang];

  function close() {
    setOpen(false);
    setLoading(false);
    btnRef.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setLoading(false);
        btnRef.current?.focus({ preventScroll: true });
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [open]);

  async function run() {
    setOpen(true);
    setLoading(true);
    setRes(null);
    const t0 = performance.now();
    try {
      const r = (await catchUp({ roomId, lang })) as CatchUpResult & { cached: boolean; ms: number };
      console.log(
        `catchUp ${lang}: ${Math.round(performance.now() - t0)} ms client, ${r.ms} ms server, cached=${r.cached}, bullets=${r.bullets.length}`,
      );
      setRes({ bullets: r.bullets, message: r.message, error: r.error });
    } catch (e) {
      console.error("catchUp failed", e);
      setRes({ bullets: [], message: "", error: "summary" });
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="catchup">
      <button
        ref={btnRef}
        type="button"
        className="catchup-btn"
        onClick={run}
        disabled={loading}
        aria-expanded={open}
        aria-controls="catchup-panel"
      >
        {s.label}
      </button>
      {open && (
        <div id="catchup-panel" className="catchup-panel" role="dialog" aria-label={s.label} dir={dirOf(lang)} lang={lang}>
          <div className="catchup-head">
            <strong>{s.label}</strong>
            <button ref={closeRef} type="button" className="catchup-close" onClick={close}>
              {s.close}
            </button>
          </div>
          {loading ? (
            <p className="catchup-loading" role="status">
              {s.loading}
            </p>
          ) : res?.error ? (
            <p className="catchup-error" role="status">
              {s.error}
            </p>
          ) : res?.bullets.length ? (
            <ul className="catchup-list">
              {res.bullets.map((b, i) => (
                <li key={i}>{b}</li>
              ))}
            </ul>
          ) : res?.message ? (
            <p className="catchup-msg" role="status">
              {res.message}
            </p>
          ) : null}
        </div>
      )}
    </div>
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
