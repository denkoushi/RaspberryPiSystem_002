"""Replay 16 kHz mono WAVs on a 20 ms clock. Requires numpy, scipy and onnxruntime."""
import argparse
from pathlib import Path

import numpy as np
from scipy.io import wavfile

FRAME = 320


def models(folder):
    import onnxruntime as ort

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = opts.inter_op_num_threads = 1
    vad = ort.InferenceSession(str(folder / "silero_vad.onnx"), opts, providers=["CPUExecutionProvider"])

    def voice(window, state):
        score, state = vad.run(None, {"input": window[None], "state": state, "sr": np.array(16000, np.int64)})
        return score.item() >= .5, state

    return voice


def volume(db):
    start = above = last = 0
    for i, level in enumerate(db, 1):
        now = i * 20
        if i >= 16:
            if not start:
                floor = sorted(db[5:i])[(i - 5) * 15 // 100]
            if level > floor + 10:
                above += 1
                last = now
                if above == 3 and not start:
                    start = now - 60
            else:
                above = 0
            if start and now - last >= (2000 if last - start < 1500 else 1000):
                return now, "SILENCE"
        if not start and now >= 6000:
            return now, "NO_SPEECH"
    return 15000, "LIMIT"


def silero(audio, voice):
    state = np.zeros((2, 1, 128), np.float32)
    context = np.pad(audio, (64, 0))
    offset = above = start = last = 0
    for now in range(20, 15001, 20):
        if now * 16 >= offset + 512:
            speaking, state = voice(context[offset:offset + 576], state)
            offset += 512
            above = above + 1 if speaking else 0
            if speaking and (last or above >= 2):
                if not last:
                    start = offset // 16 - 64
                last = now
                spoken = offset // 16 - start
        if not last and now >= 6000:
            return now, "NO_SPEECH"
        if now >= 15000:
            return now, "LIMIT"
        if last and now - last >= (2000 if spoken < 1500 else 400):
            return now, "SILENCE"


def machine_noise(rng, length):
    t = np.arange(length) / 16000
    noise = rng.standard_normal(length)
    for freq in (50, 60):
        for harmonic in range(1, 5):
            noise += np.sin(2 * np.pi * freq * harmonic * t) / harmonic
    return noise / np.sqrt(np.mean(noise ** 2))


def examples(folder):
    files = sorted(folder.rglob("*.wav"))
    if not files:
        raise SystemExit(f"No WAVs under {folder}")
    for path in files:
        rate, x = wavfile.read(path)
        if rate != 16000 or x.ndim != 1:
            raise ValueError(f"Expected 16 kHz mono: {path}")
        if x.dtype.kind == "i":
            x = x.astype(np.float32) / float(-np.iinfo(x.dtype).min)
        elif x.dtype.kind != "f":
            raise ValueError(f"Expected signed PCM or float: {path}")
        x = np.pad(x.astype(np.float32), (0, -len(x) % FRAME))
        # Shared reference independent of both detectors: first/last frame within 40 dB of peak RMS.
        rms = np.sqrt(np.mean(x.reshape(-1, FRAME) ** 2, axis=1))
        active = np.flatnonzero(rms > rms.max(initial=0) * .01)
        if not active.size:
            raise ValueError(f"No speech reference: {path}")
        yield path.relative_to(folder), x[active[0] * FRAME:(active[-1] + 1) * FRAME]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wavs", type=Path)
    parser.add_argument("--models", type=Path, default=Path(__file__).parent / "app/src/grinding/assets")
    parser.add_argument("--snr", type=float, help="machine noise SNR in dB relative to trimmed utterance RMS")
    args = parser.parse_args()
    inference = models(args.models)
    rng = np.random.default_rng(0)
    results = {"volume": [], "silero": []}
    for _, x in examples(args.wavs):
        # Leave 400 ms for floor estimation. Noise continues through the entire 15 s recording.
        reference = 400 + len(x) // 16
        audio = np.zeros(15000 * 16, np.float32)
        audio[6400:6400 + len(x)] = x[:len(audio) - 6400]
        if args.snr is not None:
            noise = machine_noise(rng, len(audio))
            audio += noise * np.sqrt(np.mean(x ** 2)) * 10 ** (-args.snr / 20)
        audio = np.clip(np.rint(audio * 32768), -32768, 32767) / 32768
        rms = np.sqrt(np.mean(audio.reshape(-1, FRAME).astype(float) ** 2, axis=1))
        db = 20 * np.log10(np.maximum(rms, 1e-6))
        for name, (now, end) in (("volume", volume(db)), ("silero", silero(audio, inference))):
            results[name].append((now - reference, end))

    print("snr_db method n complete median_ms p90_ms cuts limit no_speech")
    for name, rows in results.items():
        sent = [delay for delay, end in rows if end != "NO_SPEECH"]
        complete = [delay for delay in sent if delay >= 0]
        median, p90 = np.percentile(complete, [50, 90]) if complete else (np.nan, np.nan)
        print(args.snr, name, len(rows), len(complete), f"{median:.0f}", f"{p90:.0f}",
              sum(delay < 0 for delay in sent), sum(end == "LIMIT" for _, end in rows), len(rows) - len(sent))


if __name__ == "__main__":
    main()
