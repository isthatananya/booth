"""Local fallback STT worker (STT_PROVIDER=faster-whisper).

Reads JSON lines from stdin: {"pcm_b64": <base64 PCM16 16 kHz mono>, "language": "en", "prompt": "..."}
Writes JSON lines to stdout: {"text": "..."} or {"error": "..."}.

Uses faster-whisper with the open-weight Whisper model named by WHISPER_MODEL
(default large-v3-turbo). Requires: pip install faster-whisper
"""
import base64
import json
import os
import sys


def main():
    import numpy as np
    from faster_whisper import WhisperModel

    model = WhisperModel(os.environ.get("WHISPER_MODEL", "large-v3-turbo"), device="cpu", compute_type="int8")
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            pcm = np.frombuffer(base64.b64decode(req["pcm_b64"]), dtype=np.int16).astype(np.float32) / 32768.0
            segments, _ = model.transcribe(
                pcm,
                language=req.get("language") or "en",
                initial_prompt=req.get("prompt") or None,
                beam_size=1,
                vad_filter=False,
            )
            text = "".join(s.text for s in segments).strip()
            sys.stdout.write(json.dumps({"text": text}) + "\n")
        except Exception as e:  # noqa: BLE001
            sys.stdout.write(json.dumps({"error": str(e)}) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
