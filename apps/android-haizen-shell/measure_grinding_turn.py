"""Replay 16 kHz mono WAVs on a 20 ms clock. Requires numpy, scipy, transformers and onnxruntime."""
import argparse
from pathlib import Path
from time import perf_counter

import numpy as np
from scipy.io import wavfile

FRAME = 320


def models(folder):
    import onnxruntime as ort
    from transformers import WhisperFeatureExtractor

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = opts.inter_op_num_threads = 1
    vad, turn = [ort.InferenceSession(str(folder / name), opts, providers=["CPUExecutionProvider"])
                 for name in ("silero_vad.onnx", "smart-turn-v3.2-cpu.onnx")]
    extractor = WhisperFeatureExtractor(chunk_length=8)

    def voice(window, state):
        score, state = vad.run(None, {"input": window[None], "state": state, "sr": np.array(16000, np.int64)})
        return score.item() >= .5, state

    def complete(audio):
        clip = audio[-128000:]
        features = extractor(np.pad(clip, (128000 - len(clip), 0)), sampling_rate=16000,
                             do_normalize=True, return_tensors="np").input_features
        return turn.run(None, {"input_features": features})[0].item() > .5

    return voice, complete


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
            if start and now - last >= (2000 if last - start < 1500 else 700):
                return now
        if not start and now >= 6000:
            return None
    return 15000


def smart(audio, voice, complete):
    state = np.zeros((2, 1, 128), np.float32)
    context = np.pad(audio, (64, 0))
    offset = above = last = 0
    ready = None
    for now in range(20, 15001, 20):
        end = now * 16
        if end >= offset + 512:
            speaking, state = voice(context[offset:offset + 576], state)
            offset += 512
            above = above + 1 if speaking else 0
            if speaking and (last or above >= 2):
                last, ready = now, None
        if not last and now >= 6000:
            return None
        if last and now - last >= 240:
            if ready is None:
                # Simulate async inference while the microphone continues on the sample clock.
                start = perf_counter()
                finished = complete(audio[:end])
                ready = now + (perf_counter() - start) * 1000 if finished else np.inf
            if now >= ready or now - last >= 2000:
                return now
    return 15000


def examples(folder):
    if folder is None:
        yield np.full(70 * FRAME, .15, np.float32)
        return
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
        yield x[active[0] * FRAME:(active[-1] + 1) * FRAME]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wavs", type=Path, nargs="?")
    parser.add_argument("--models", type=Path, default=Path(__file__).parent / "app/src/grinding/assets")
    parser.add_argument("--smoke", action="store_true", help="fake inference and synthetic input only")
    args = parser.parse_args()
    if args.smoke == bool(args.wavs):
        parser.error("Specify a WAV directory or --smoke")
    if args.smoke:
        print("SMOKE ONLY: fake VAD and completion, no model measurements")
        inference = (lambda x, state: (x[-1] != 0, state), lambda x: np.count_nonzero(x) > 8000)
    else:
        inference = models(args.models)

    results = {(case, method): [] for case in ("original", "pause") for method in ("volume", "smart")}
    for x in examples(args.wavs):
        for case, samples in [("original", x), ("pause", np.concatenate(
                (np.resize(x, 6400), np.zeros(22400, np.float32), x)))]:
            # Prepend 400 ms room for floor estimation. Add enough silence for either timeout.
            reference = 400 + len(samples) // 16
            audio = np.pad(samples, (6400, 240000))[:240000]
            rms = np.sqrt(np.mean(audio.reshape(-1, FRAME).astype(float) ** 2, axis=1))
            for name, stop in (("volume", volume(20 * np.log10(np.maximum(rms, 1e-6)))),
                               ("smart", smart(audio, *inference))):
                results[case, name].append(None if stop is None else stop - reference)

    print("case method n median_ms p90_ms cut no_speech")
    for (case, name), values in results.items():
        good = [v for v in values if v is not None and v >= 0]
        cut = sum(v is not None and v < 0 for v in values)
        median, p90 = np.percentile(good, [50, 90]) if good else (np.nan, np.nan)
        print(case, name, len(values), f"{median:.0f}", f"{p90:.0f}", cut, values.count(None))


if __name__ == "__main__":
    main()
