import { useEffect, useMemo, useState } from "react";
import { useMutation } from "convex/react";
import { QRCodeSVG } from "qrcode.react";
import { api } from "../../convex/_generated/api";
import { navigate } from "../App";
import { saveSpeakerKey } from "../lib";
import "../landing.css";

const DEMO_URL = "/r/demo";
const GITHUB_URL = "https://github.com/isthatananya/booth";
const SERVED_MODEL = "deepseek-v4p1-flash-1214-ultrafast";

// Sample talk for the hero picture: English source with three listener languages.
const TALK = [
  {
    en: "Tonight I want to show you how live captions can reach every phone in this hall.",
    hi: "आज रात मैं आपको दिखाना चाहता हूँ कि लाइव कैप्शन इस हॉल के हर फ़ोन तक कैसे पहुँच सकते हैं।",
    bn: "আজ রাতে আমি দেখাতে চাই কীভাবে লাইভ ক্যাপশন এই হলের প্রতিটি ফোনে পৌঁছাতে পারে।",
    ar: "الليلة أريد أن أريكم كيف يمكن للترجمة الحية أن تصل إلى كل هاتف في هذه القاعة.",
  },
  {
    en: "Scan the code on the screen and pick your language, no app to install.",
    hi: "स्क्रीन पर कोड स्कैन करें और अपनी भाषा चुनें, कोई ऐप इंस्टॉल नहीं करना है।",
    bn: "স্ক্রিনের কোডটি স্ক্যান করুন এবং আপনার ভাষা বেছে নিন, কোনো অ্যাপ ইনস্টল করতে হবে না।",
    ar: "امسحوا الرمز على الشاشة واختاروا لغتكم، دون تثبيت أي تطبيق.",
  },
  {
    en: "If you have a question, type it in your own language and I will see it in English.",
    hi: "अगर आपका कोई सवाल है, तो उसे अपनी भाषा में लिखें और मैं उसे अंग्रेज़ी में देखूँगा।",
    bn: "আপনার কোনো প্রশ্ন থাকলে নিজের ভাষায় লিখুন, আমি সেটা ইংরেজিতে দেখব।",
    ar: "إذا كان لديكم سؤال، اكتبوه بلغتكم وسأراه بالإنجليزية.",
  },
] as const;

type LangKey = "hi" | "bn" | "ar";
const PHONES: { k: LangKey; name: string; font: string; rtl?: boolean }[] = [
  { k: "hi", name: "हिन्दी", font: '"Noto Sans Devanagari"' },
  { k: "bn", name: "বাংলা", font: '"Noto Sans Bengali"' },
  { k: "ar", name: "العربية", font: '"Noto Sans Arabic"', rtl: true },
];
const DELAYS = [
  [812, 874, 931],
  [788, 903, 866],
  [845, 792, 958],
];
const WAVE_BARS = Array.from({ length: 32 }, (_, i) => (i * 137 % 1000) / 1000);

// Latency bars, from the README "Measured" section (production runs).
const RUNS = [
  { l: "Streamed translation, relay in US East", p50: 883, p90: 1368, cur: true },
  { l: "Streamed translation, relay in Amsterdam", p50: 987, p90: 1854 },
  { l: "One-shot translation, relay in Amsterdam", p50: 940, p90: 1623 },
  { l: "Self-hosted Whisper, 1 s chunks", p50: 1587, p90: 2437 },
];
const BAR_MAX = 2600;

const LANGS: [string, string, string][] = [
  ["हिन्दी", "Hindi", '"Noto Sans Devanagari"'],
  ["বাংলা", "Bengali", '"Noto Sans Bengali"'],
  ["தமிழ்", "Tamil", '"Noto Sans Tamil"'],
  ["తెలుగు", "Telugu", '"Noto Sans Telugu"'],
  ["मराठी", "Marathi", '"Noto Sans Devanagari"'],
  ["Español", "Spanish", "Inter"],
  ["Français", "French", "Inter"],
  ["العربية", "Arabic", '"Noto Sans Arabic"'],
];

const words = (s: string) => s.split(" ");

export default function Home() {
  const create = useMutation(api.rooms.create);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  const [hint, setHint] = useState("");
  const [reduce] = useState(
    () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches,
  );

  // Hero picture animation: English grows word by word, phones grow as drafts.
  const [turn, setTurn] = useState(0);
  const [spoken, setSpoken] = useState(reduce ? words(TALK[0].en).length : 0);
  const [phase, setPhase] = useState<"typing" | "final">(reduce ? "final" : "typing");

  useEffect(() => {
    if (reduce) return;
    const line = TALK[turn];
    const steps = words(line.en).length;
    let k = 0;
    let done: number | undefined;
    let next: number | undefined;
    setSpoken(0);
    setPhase("typing");
    const tick = window.setInterval(() => {
      k++;
      setSpoken(k);
      if (k >= steps) {
        clearInterval(tick);
        done = window.setTimeout(() => {
          setPhase("final");
          next = window.setTimeout(() => setTurn((t) => (t + 1) % TALK.length), 2600);
        }, 700);
      }
    }, 260);
    return () => {
      clearInterval(tick);
      clearTimeout(done);
      clearTimeout(next);
    };
  }, [turn, reduce]);

  const line = TALK[turn];
  const enWords = words(line.en);
  const shown = reduce ? enWords.length : Math.min(spoken, enWords.length);
  const frac = reduce ? 1 : Math.min(spoken, enWords.length - 1) / enWords.length;
  const demoUrl = useMemo(() => `${location.origin}${DEMO_URL}`, []);

  async function onStart(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const { slug, speakerKey } = await create({ name });
      saveSpeakerKey(slug, speakerKey);
      navigate(`/r/${slug}/speak#key=${speakerKey}`);
    } finally {
      setBusy(false);
    }
  }

  function onJoin(e: React.FormEvent) {
    e.preventDefault();
    const slug = code.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!slug) {
      setHint("Type a room code first.");
      return;
    }
    setHint("");
    navigate(`/r/${slug}`);
  }

  return (
    <div className="lp">
      <nav className="lp-nav" aria-label="Main">
        <div className="lp-wrap">
          <a className="lp-mark" href="#top" aria-label="Booth home">
            <svg viewBox="0 0 26 26" aria-hidden="true">
              <rect x="1" y="1" width="24" height="24" rx="6" fill="var(--accent)" />
              <rect x="6" y="8" width="14" height="2.6" rx="1.3" fill="var(--accent-ink)" />
              <rect x="6" y="12.7" width="10" height="2.6" rx="1.3" fill="var(--accent-ink)" opacity=".75" />
              <rect x="6" y="17.4" width="6" height="2.6" rx="1.3" fill="var(--accent-ink)" opacity=".5" />
            </svg>
            Booth
          </a>
          <div className="lp-links">
            <a href="#how">How it works</a>
            <a href="#numbers">Numbers</a>
            <a href="#languages">Languages</a>
            <a href={GITHUB_URL}>GitHub</a>
            <a className="lp-btn pri" href={DEMO_URL}>
              Open the demo room
            </a>
          </div>
        </div>
      </nav>

      <header className="lp-band lp-hero" id="top">
        <div className="lp-wrap">
          <div>
            <h1>Everyone in the room follows the talk in their own language.</h1>
            <p className="lp-lede">
              One speaker talks. Listeners scan a QR code and read live captions on their own phone, in Hindi,
              Bengali, Tamil, Arabic and four more,{" "}
              <span>about a second behind the voice. No app, no sign-in.</span>
            </p>
            <div className="lp-ctas">
              <a className="lp-btn pri" href={DEMO_URL}>
                Try the demo room
              </a>
              <a className="lp-btn sec" href="#start">
                Start your own room
              </a>
            </div>
            <p className="lp-note">
              The demo room plays a recorded talk with live translation, so you need no mic.
            </p>
            <div className="lp-stat">
              <div>
                <b className="acc">883 ms</b>
                <span>mic to listener screen, median</span>
              </div>
              <div>
                <b>1.37 s</b>
                <span>at p90</span>
              </div>
              <div>
                <b>8</b>
                <span>listener languages</span>
              </div>
            </div>
          </div>

          <figure className="lp-room" aria-label="A speaker screen with three phones showing live captions">
            <div className="lp-stage">
              <div className="lp-screen">
                <div className="lp-top">
                  <span>Delhi AI meetup</span>
                  <span className="lp-live">
                    <i aria-hidden="true"></i>Live
                  </span>
                </div>
                <div className="lp-wave" aria-hidden="true">
                  {WAVE_BARS.map((d, i) => (
                    <i key={i} style={{ animationDelay: `${d}s` }}></i>
                  ))}
                </div>
                <p className="lp-en">
                  {reduce || phase === "final" ? line.en : enWords.slice(0, shown).join(" ")}
                </p>
                <div className="lp-qrbox">
                  <QRCodeSVG
                    value={demoUrl}
                    size={64}
                    marginSize={1}
                    fgColor="#1b1a17"
                    bgColor="#ffffff"
                    title="Scan to open the demo room"
                  />
                  <p>
                    Scan to read along
                    <br />
                    Room code <strong>demo</strong>
                  </p>
                </div>
              </div>
              <div className="lp-phones">
                {PHONES.map((p, j) => {
                  const full = line[p.k];
                  const tw = words(full);
                  const isFinal = reduce || phase === "final";
                  const n = Math.max(0, Math.round((tw.length * Math.max(0, frac - 0.15)) / 0.85));
                  const text = isFinal ? full : tw.slice(0, n).join(" ");
                  return (
                    <div className="lp-phone" key={p.k} dir={p.rtl ? "rtl" : undefined}>
                      <div className="lp-ph">
                        <b>{p.name}</b>
                        <span>Booth</span>
                      </div>
                      <p
                        className={`lp-cap${isFinal ? "" : " lp-draft"}`}
                        style={{ fontFamily: `${p.font}, var(--sans-lp)` }}
                      >
                        {text}
                      </p>
                      <span className="lp-meta" dir="ltr">
                        {isFinal ? `${DELAYS[turn][j]} ms · ${SERVED_MODEL}` : n ? "draft" : ""}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
            <figcaption className="lp-foot">
              Sample captions for illustration. The demo room shows real ones with their measured delay.
            </figcaption>
          </figure>
        </div>
      </header>

      <section className="lp-band lp-dark" id="how">
        <div className="lp-wrap">
          <div className="lp-sec-h">
            <h2>From the speaker&apos;s mic to every phone in under a second.</h2>
            <p>
              Audio streams straight through. Each caption is translated as the sentence forms, then fanned out
              to every listener with a live query.
            </p>
          </div>
          <div className="lp-pipe">
            <div className="lp-node">
              <span className="lp-who">Speaker&apos;s browser</span>
              <h3>Mic</h3>
              <p>16 kHz audio, stamped when it leaves the page.</p>
            </div>
            <div className="lp-node">
              <span className="lp-who">Railway, US East</span>
              <h3>Relay</h3>
              <p>Holds the speech key and passes audio straight on.</p>
            </div>
            <div className="lp-node">
              <span className="lp-who">AssemblyAI</span>
              <h3>Streaming speech to text</h3>
              <p>Partial turns arrive as drafts, end of turn marks them final.</p>
            </div>
            <div className="lp-node lp-hot">
              <span className="lp-who">Fireworks, open weights</span>
              <h3>Translation</h3>
              <p>DeepSeek V4.1 Flash on the Ultra-fast deployment, into each room language.</p>
            </div>
            <div className="lp-node">
              <span className="lp-who">Convex</span>
              <h3>Live captions</h3>
              <p>Versioned writes, stale ones dropped, pushed to every phone.</p>
            </div>
          </div>

          <div className="lp-dvf">
            <div>
              <h3>You never wait for the full sentence.</h3>
              <p>
                A caption appears as a grey draft while the speaker is still talking, gets retranslated every 3
                new words, and turns solid once the sentence ends. Every caption carries its delay and the exact
                model that served it.
              </p>
            </div>
            <div className="lp-revs" aria-label="One caption revising from draft to final">
              <div className="lp-rev">
                <span>draft 1</span>
                <p>आज रात मैं आपको</p>
              </div>
              <div className="lp-rev">
                <span>draft 2</span>
                <p>आज रात मैं आपको दिखाना चाहता हूँ कि लाइव कैप्शन</p>
              </div>
              <div className="lp-rev lp-fin">
                <span>final</span>
                <p>
                  आज रात मैं आपको दिखाना चाहता हूँ कि लाइव कैप्शन इस हॉल के हर फ़ोन तक कैसे पहुँच सकते हैं।
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="lp-band" id="who">
        <div className="lp-wrap">
          <div className="lp-sec-h">
            <h2>For rooms that would otherwise get no interpreter.</h2>
            <p>
              Talks, classes and meetups happen in one language for audiences that speak several. Booth costs the
              organizer a QR code, not a booth full of interpreters.
            </p>
          </div>
          <div className="lp-who-grid">
            <div className="lp-card">
              <span className="lp-role">Organizer or speaker</span>
              <h3>Start a room, talk normally</h3>
              <ol>
                <li>Name the room and show the QR code on the projector.</li>
                <li>Add names and terms to the glossary so they come out right.</li>
                <li>Press the mic and speak. Questions arrive in English.</li>
              </ol>
            </div>
            <div className="lp-card">
              <span className="lp-role">Listener</span>
              <h3>Scan, pick a language, read</h3>
              <ol>
                <li>Scan the code. No app, no account.</li>
                <li>Pick your language and read along on your phone.</li>
                <li>Ask the speaker a question in your own language.</li>
              </ol>
            </div>
            <div className="lp-card">
              <span className="lp-role">Anyone curious</span>
              <h3>See it without a mic</h3>
              <ol>
                <li>Open the demo room.</li>
                <li>Pick a language and watch a recorded talk caption live.</li>
                <li>Flip Ultra-fast against Standard to see the speed difference.</li>
              </ol>
            </div>
          </div>
          <div className="lp-uses" aria-label="Where it fits">
            <span>College talks</span>
            <span>Community meetups</span>
            <span>Classes</span>
            <span>Town halls</span>
            <span>Conference side rooms</span>
          </div>

          <div className="lp-feats">
            <div className="lp-feat">
              <h3>QR join</h3>
              <p>A full-screen code for the projector, plus a short room code for anyone who can&apos;t scan.</p>
            </div>
            <div className="lp-feat">
              <h3>Glossary</h3>
              <p>Speaker names and jargon go to both speech recognition and translation.</p>
            </div>
            <div className="lp-feat">
              <h3>Ask in your language</h3>
              <p>Listener questions are translated to English for the speaker.</p>
            </div>
            <div className="lp-feat">
              <h3>Catch me up</h3>
              <p>Join late and get the last five minutes as 3 to 5 short bullets in your language.</p>
            </div>
            <div className="lp-feat">
              <h3>Transcript export</h3>
              <p>Download the talk as text in any room language.</p>
            </div>
            <div className="lp-feat">
              <h3>Right to left</h3>
              <p>Arabic captions render right to left, as they should.</p>
            </div>
            <div className="lp-feat">
              <h3>Delay on screen</h3>
              <p>Listeners see the measured delay of every caption, not a promise.</p>
            </div>
          </div>
        </div>
      </section>

      <section className="lp-band" id="numbers" style={{ paddingTop: 0 }}>
        <div className="lp-wrap">
          <div className="lp-sec-h">
            <h2>Measured end to end, in real browser tabs.</h2>
            <p>
              Mic to listener screen, same 20 sentences each run, on production. Moving the relay next to Convex
              in US East took about 100 ms off the median and half a second off p90.
            </p>
          </div>
          <div className="lp-nums">
            <div className="lp-panel">
              <h3>Mic to listener screen</h3>
              <p className="lp-sub">Median, with p90 behind it</p>
              <div className="lp-bars">
                {RUNS.map((r) => (
                  <div className={`lp-bar${r.cur ? " lp-cur" : ""}`} key={r.l}>
                    <div className="lp-lbl">
                      <span>{r.l}</span>
                      <b>
                        {r.p50.toLocaleString("en-US")} ms · {(r.p90 / 1000).toFixed(2)} s
                      </b>
                    </div>
                    <div className="lp-track">
                      <i className="lp-p90" style={{ width: `${(r.p90 / BAR_MAX) * 100}%` }}></i>
                      <i className="lp-p50" style={{ width: `${(r.p50 / BAR_MAX) * 100}%` }}></i>
                    </div>
                  </div>
                ))}
              </div>
              <div className="lp-key">
                <span>
                  <i style={{ background: "var(--accent)" }}></i>median
                </span>
                <span>
                  <i style={{ background: "color-mix(in srgb, var(--accent) 30%, transparent)" }}></i>p90
                </span>
              </div>
            </div>
            <div className="lp-panel">
              <h3>Ultra-fast serving, same weights</h3>
              <p className="lp-sub">Translation only, 200 FLORES sentences per language</p>
              <div className="lp-vs">
                <div className="lp-on">
                  <small>Ultra-fast</small>
                  <b>681 ms</b>
                  <em>chrF++ 53.95</em>
                </div>
                <div>
                  <small>Standard</small>
                  <b>947 ms</b>
                  <em>chrF++ 54.21</em>
                </div>
              </div>
              <p className="lp-take">
                About 28% faster at the median, with translation quality within a third of a point.
              </p>
              <p className="lp-method">
                Hindi, Bengali and Spanish, reasoning off. The benchmark scripts are in the repo.
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="lp-band" id="languages" style={{ paddingTop: 0 }}>
        <div className="lp-wrap">
          <div className="lp-sec-h">
            <h2>Eight languages, each checked on FLORES before it ships.</h2>
          </div>
          <div className="lp-langs">
            {LANGS.map(([n, e, f]) => (
              <div className="lp-lang" key={e}>
                <span className="lp-n" style={{ fontFamily: `${f}, var(--sans-lp)` }}>
                  {n}
                </span>
                <span className="lp-e">{e}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="lp-band lp-start" id="start">
        <div className="lp-wrap">
          <div>
            <h2>Open the demo room and pick a language.</h2>
            <p>A recorded talk plays through the same live pipeline. Your phone works too.</p>
            <a className="lp-btn inv" href={DEMO_URL}>
              Open the demo room
            </a>
          </div>
          <div className="lp-forms">
            <form onSubmit={onStart} noValidate>
              <label htmlFor="room-name">Start a room</label>
              <div className="lp-row">
                <input
                  id="room-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Delhi AI meetup, Dec 20"
                  maxLength={80}
                  autoComplete="off"
                />
                <button className="lp-btn pri" type="submit" disabled={busy}>
                  Start
                </button>
              </div>
            </form>
            <form onSubmit={onJoin} noValidate>
              <label htmlFor="room-code">Join with a code</label>
              <div className="lp-row">
                <input
                  id="room-code"
                  value={code}
                  onChange={(e) => {
                    setCode(e.target.value);
                    if (hint) setHint("");
                  }}
                  placeholder="e.g. kvq2jq"
                  maxLength={12}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                />
                <button className="lp-btn sec" type="submit">
                  Join
                </button>
              </div>
            </form>
            <p className="lp-hint" role="status">
              {hint}
            </p>
          </div>
        </div>
      </section>

      <footer className="lp-band lp-footer" style={{ paddingBlock: 28 }}>
        <div className="lp-wrap">
          <span>Booth. Built for the Fireworks Ultra-fast Buildathon and Convex Build Break.</span>
          <span>
            <a href={GITHUB_URL}>Source on GitHub</a> · AssemblyAI, Fireworks, Convex, Railway, Vercel
          </span>
        </div>
      </footer>
    </div>
  );
}
