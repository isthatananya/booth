import { useEffect, useRef, useState } from "react";
import { useConvex, useQuery } from "convex/react";
import { downloadTranscript } from "../transcript";
import { QRCodeSVG } from "qrcode.react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { startMic, type RelayEvent } from "../mic";
import { RELAY_URL, loadSpeakerKey, fmtMs, LANGS } from "../lib";

export default function Speak({ slug }: { slug: string }) {
  const room = useQuery(api.rooms.get, { slug });
  const [key] = useState(() => loadSpeakerKey(slug));
  const [live, setLive] = useState<"off" | "connecting" | "on">("off");
  const [error, setError] = useState<string | null>(null);
  const mic = useRef<{ stop(): void } | null>(null);
  const [bigQr, setBigQr] = useState(false);

  useEffect(() => () => mic.current?.stop(), []);
  useEffect(() => {
    if (!bigQr) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setBigQr(false);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [bigQr]);

  if (room === undefined) return <main className="center muted">Loading...</main>;
  if (room === null) return <main className="center">No such room.</main>;
  if (!key) return <main className="center">This device does not hold the speaker key for this room.</main>;

  const listenUrl = `${location.origin}/r/${slug}`;

  async function toggle() {
    if (mic.current) {
      mic.current.stop();
      mic.current = null;
      setLive("off");
      return;
    }
    setError(null);
    setLive("connecting");
    try {
      mic.current = await startMic({
        relayUrl: RELAY_URL,
        slug,
        speakerKey: key!,
        onEvent: (e: RelayEvent) => {
          if (e.type === "asr_open") setLive("on");
          if (e.type === "error") setError(e.message);
        },
        onClose: (reason) => {
          mic.current = null;
          setLive("off");
          if (reason && !reason.startsWith("asr closed")) setError(`Stream ended: ${reason}`);
        },
      });
    } catch (e) {
      setLive("off");
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <main className="speak">
      <header className="speak-head">
        <div>
          <h1>{room.name}</h1>
          <p className="muted">
            Listeners scan the code or open <a href={listenUrl}>{listenUrl.replace(/^https?:\/\//, "")}</a>
          </p>
        </div>
        <button className={`mic ${live}`} onClick={toggle} disabled={live === "connecting"}>
          {live === "off" ? "Start" : live === "connecting" ? "Connecting..." : "Stop"}
        </button>
      </header>
      {error && <p className="error">{error}</p>}

      <div className="speak-grid">
        <section className="qr">
          <QRCodeSVG value={listenUrl} size={220} marginSize={2} title={`Join ${room.name}`} />
          <p className="room-code">
            Code <strong>{slug}</strong>
          </p>
          <button type="button" className="secondary" onClick={() => setBigQr(true)}>
            Show full screen
          </button>
          <p className="muted">{room.langs.map((l) => LANGS.find((x) => x.code === l)?.en).join(" · ")}</p>
        </section>
        <LagMeter roomId={room._id} />
        <Transcript roomId={room._id} />
        <Questions roomId={room._id} />
        <Export roomId={room._id} roomName={room.name} slug={slug} live={live !== "off"} />
      </div>

      {bigQr && (
        <div
          className="qr-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={`Join ${room.name}`}
          onClick={() => setBigQr(false)}
        >
          <div className="qr-big" onClick={(e) => e.stopPropagation()}>
            <QRCodeSVG value={listenUrl} size={512} marginSize={2} title={`Join ${room.name}`} />
            <p className="qr-big-url">{listenUrl.replace(/^https?:\/\//, "")}</p>
            <p className="qr-big-code">
              or enter code <strong>{slug}</strong> on {location.host}
            </p>
            <button type="button" autoFocus onClick={() => setBigQr(false)}>
              Close
            </button>
          </div>
        </div>
      )}
    </main>
  );
}

// Transcript export: English plus every language that has captions. Offered
// while live too, but the hint makes clear it is complete once the talk ends.
function Export({
  roomId,
  roomName,
  slug,
  live,
}: {
  roomId: Id<"rooms">;
  roomName: string;
  slug: string;
  live: boolean;
}) {
  const convex = useConvex();
  const langs = useQuery(api.captions.transcriptLangs, { roomId });
  const [busy, setBusy] = useState<string | null>(null);

  async function get(code: string) {
    setBusy(code);
    try {
      if (code === "en") {
        const lines = await convex.query(api.segments.transcript, { roomId });
        downloadTranscript({ roomName, slug, langLabel: "English (original)", langCode: "en", lines });
      } else {
        const l = LANGS.find((x) => x.code === code)!;
        const lines = await convex.query(api.captions.transcript, { roomId, lang: l.code });
        downloadTranscript({ roomName, slug, langLabel: l.en, langCode: l.code, lines });
      }
    } finally {
      setBusy(null);
    }
  }

  const options = [
    { code: "en", label: "English" },
    ...LANGS.filter((l) => langs?.includes(l.code)).map((l) => ({ code: l.code, label: l.en })),
  ];
  return (
    <section className="panel export">
      <h2>Transcript</h2>
      <p className="muted small">
        {live ? "Complete once you stop. " : ""}Plain text, one caption per line.
      </p>
      <div className="export-list">
        {options.map((o) => (
          <button key={o.code} type="button" className="secondary" disabled={busy !== null} onClick={() => get(o.code)}>
            {busy === o.code ? "Preparing…" : `Download ${o.label}`}
          </button>
        ))}
      </div>
    </section>
  );
}

function LagMeter({ roomId }: { roomId: Id<"rooms"> }) {
  const s = useQuery(api.captions.stats, { roomId: roomId });
  return (
    <section className="panel lag">
      <h2>Caption delay</h2>
      <div className="lag-nums">
        <div>
          <span className="big">{fmtMs(s?.medianMs)}</span>
          <span className="muted">median</span>
        </div>
        <div>
          <span className="big">{fmtMs(s?.p90Ms)}</span>
          <span className="muted">p90</span>
        </div>
      </div>
      <p className="muted small">
        Last {s?.n ?? 0} captions, ASR receive to caption write.
        {s?.models.length ? ` Served: ${s.models.join(", ")}` : ""}
      </p>
    </section>
  );
}

function Transcript({ roomId }: { roomId: Id<"rooms"> }) {
  const segs = useQuery(api.segments.recent, { roomId: roomId });
  const end = useRef<HTMLDivElement>(null);
  // Block body: scrollIntoView can return a Promise, which is not a valid cleanup.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [segs]);
  return (
    <section className="panel transcript">
      <h2>Transcript (English)</h2>
      <div className="scroll">
        {segs?.length ? (
          segs.map((s) => (
            <p key={s._id} className={s.final ? "final" : "draft"}>
              {s.text}
            </p>
          ))
        ) : (
          <p className="muted">Press Start and speak.</p>
        )}
        <div ref={end} />
      </div>
    </section>
  );
}

function Questions({ roomId }: { roomId: Id<"rooms"> }) {
  const qs = useQuery(api.questions.forRoom, { roomId: roomId });
  return (
    <section className="panel questions">
      <h2>Questions</h2>
      {qs?.length ? (
        <ul>
          {qs.map((q) => (
            <li key={q._id}>
              <p>{q.english ?? <span className="muted">translating...</span>}</p>
              <p className="muted small">
                {LANGS.find((l) => l.code === q.lang)?.en} · {new Date(q.at).toLocaleTimeString()} · "{q.original}"
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">Listener questions show up here in English.</p>
      )}
    </section>
  );
}
