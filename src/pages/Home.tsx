import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "../../convex/_generated/api";
import { navigate } from "../App";
import { saveSpeakerKey } from "../lib";

export default function Home() {
  const create = useMutation(api.rooms.create);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");

  function onJoin(e: React.FormEvent) {
    e.preventDefault();
    const slug = code.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
    if (slug) navigate(`/r/${slug}`);
  }

  async function onCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const { slug, speakerKey } = await create({ name });
      saveSpeakerKey(slug, speakerKey);
      navigate(`/r/${slug}/speak#key=${speakerKey}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="home">
      <h1>Booth</h1>
      <p className="lede">
        Your talk, captioned live in eight languages (Hindi, Bengali, Tamil, Telugu, Marathi, Spanish,
        French and Arabic) on every listener's own phone. Open-weight models on Fireworks, no app to
        install.
      </p>
      <form onSubmit={onCreate} className="create">
        <label htmlFor="room-name">Room name</label>
        <div className="row">
          <input
            id="room-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Delhi AI meetup, Dec 20"
            maxLength={80}
          />
          <button disabled={busy}>{busy ? "Creating..." : "Start a room"}</button>
        </div>
      </form>
      <form onSubmit={onJoin} className="create join">
        <label htmlFor="room-code">Join with a code</label>
        <div className="row">
          <input
            id="room-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="e.g. kvq2jq"
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            maxLength={12}
          />
          <button disabled={!code.trim()}>Join</button>
        </div>
      </form>
      <p className="muted">
        Just looking? <a href="/r/demo">Open the demo room</a>: recorded speech, live translation, no mic needed.
      </p>
    </main>
  );
}
