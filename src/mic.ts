// Streams the mic to the relay as PCM16 16 kHz mono.
export type RelayEvent =
  | { type: "asr_open" }
  | { type: "segment"; id: string; text: string; final: boolean }
  | { type: "error"; message: string };

export async function startMic(opts: {
  relayUrl: string;
  slug: string;
  speakerKey: string;
  prompt?: string;
  onEvent: (e: RelayEvent) => void;
  onClose: (reason: string) => void;
}) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const ctx = new AudioContext();
  await ctx.audioWorklet.addModule("/pcm-worklet.js");
  const src = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, "pcm-worklet");
  src.connect(node);

  const q = new URLSearchParams({ room: opts.slug, key: opts.speakerKey });
  if (opts.prompt) q.set("prompt", opts.prompt);
  const ws = new WebSocket(`${opts.relayUrl.replace(/\/$/, "")}/stream?${q}`);
  ws.binaryType = "arraybuffer";
  node.port.onmessage = (ev) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(ev.data as ArrayBuffer);
  };
  ws.onmessage = (ev) => {
    try {
      opts.onEvent(JSON.parse(ev.data as string));
    } catch {
      /* ignore */
    }
  };
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    node.port.onmessage = null;
    src.disconnect();
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close();
  };
  ws.onclose = (ev) => {
    cleanup();
    opts.onClose(ev.reason || `closed (${ev.code})`);
  };

  return {
    stop() {
      cleanup();
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "stop" }));
    },
  };
}
