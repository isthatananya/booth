"""Booth STT on Modal: open-weight Whisper (large-v3-turbo) via faster-whisper
behind a scale-to-zero web endpoint.

    modal deploy modal_stt.py

POST JSON {"pcm_b64": <base64 PCM16 16 kHz mono>, "language": "en", "prompt": "..."}
  -> {"text": "..."}

The relay (STT_PROVIDER=modal) sends 1.5 s windows with 0.5 s overlap, the
same chunking it uses for Groq and the in-process faster-whisper fallback.
min_containers=0: nothing runs (and nothing is billed) until a listener speaks.
"""
import base64
import os

import modal

MODEL_NAME = os.environ.get("WHISPER_MODEL", "large-v3-turbo")
CACHE = "/root/.cache/whisper"

app = modal.App("booth-stt")


def _bake_model():
    # Download the weights at image build time so scale-to-zero cold starts
    # only pay for loading them, not fetching them.
    from faster_whisper import WhisperModel

    WhisperModel(MODEL_NAME, device="cpu", compute_type="int8", download_root=CACHE)


image = (
    modal.Image.from_registry("nvidia/cuda:12.4.1-cudnn-runtime-ubuntu22.04", add_python="3.11")
    .apt_install("ffmpeg")
    .pip_install("faster-whisper>=1.1.1", "numpy", "fastapi[standard]")
    .run_function(_bake_model)
)

_model = None


def _get_model():
    global _model
    if _model is None:
        from faster_whisper import WhisperModel

        _model = WhisperModel(MODEL_NAME, device="cuda", compute_type="float16", download_root=CACHE)
    return _model


# Small GPU: L4 (24 GB, fp16). Scales to zero between listeners.
@app.function(image=image, gpu="L4", min_containers=0, scaledown_window=120, timeout=120)
@modal.fastapi_endpoint(method="POST")
def transcribe(body: dict) -> dict:
    import numpy as np

    try:
        pcm = np.frombuffer(base64.b64decode(body["pcm_b64"]), dtype=np.int16).astype(np.float32) / 32768.0
        segments, _ = _get_model().transcribe(
            pcm,
            language=body.get("language") or "en",
            initial_prompt=body.get("prompt") or None,
            beam_size=1,
            vad_filter=False,
        )
        return {"text": "".join(s.text for s in segments).strip()}
    except Exception as e:  # noqa: BLE001
        return {"error": str(e)}
