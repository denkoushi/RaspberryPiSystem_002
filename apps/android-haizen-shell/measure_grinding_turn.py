"""Replay 16 kHz mono WAVs on a 20 ms clock. Requires numpy, scipy and onnxruntime."""
import argparse
from pathlib import Path

import numpy as np
from scipy.io import wavfile

FRAME = 320
WAITING_RESUME_WINDOWS = 2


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
                return [now]
        if not start and now >= 6000:
            break
    return []


def plan_a(audio, voice, window_ms):
    state = np.zeros((2, 1, 128), np.float32)
    context = np.zeros(len(audio) + 64, np.float32)
    end = 0
    offset = above = last = 0
    waiting = False
    sends = []
    retained = np.zeros(len(audio) // FRAME, dtype=bool)
    start = 0
    for now in range(20, len(audio) // 16 + 1, 20):
        if waiting:
            if now - sends[-1] > window_ms:
                break
            if now - sends[-1] <= 220:  # VOICE_END plus playback margin, as on Android
                continue
        # Keep partial windows across the muted interval, just like the recorder.
        context[64 + end:64 + end + FRAME] = audio[now * 16 - FRAME:now * 16]
        end += FRAME
        if end >= offset + 512:
            speaking, state = voice(context[offset:offset + 576], state)
            offset += 512
            above = above + 1 if speaking else 0
            if waiting and above >= WAITING_RESUME_WINDOWS:
                # No TTS in the replay. The beep suppresses inference only.
                start = sends[-1]
                waiting = False
            if not waiting and speaking and (last or above >= 2):
                last = now
        if not last and now >= 6000:
            break
        if not waiting and last and now - last >= 700:
            retained[start // 20:now // 20] = True
            sends.append(now)
            waiting = True
            above = 0
    return sends, retained


def examples(folder):
    if folder is None:
        yield "smoke", np.full(70 * FRAME, .15, np.float32)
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
        yield path.relative_to(folder), x[active[0] * FRAME:(active[-1] + 1) * FRAME]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wavs", type=Path, nargs="?")
    parser.add_argument("--models", type=Path, default=Path(__file__).parent / "app/src/grinding/assets")
    parser.add_argument("--smoke", action="store_true", help="fake inference and synthetic input only")
    parser.add_argument("--window-ms", type=int, default=3000, help="listening time after each send")
    args = parser.parse_args()
    if args.window_ms < 0:
        parser.error("--window-ms must be nonnegative")
    if args.smoke == bool(args.wavs):
        parser.error("Specify a WAV directory or --smoke")
    if args.smoke:
        print("SMOKE ONLY: fake VAD, no model measurements")
        inference = lambda x, state: (x[-1] != 0, state)
    else:
        inference = models(args.models)

    pauses = (800, 1400)
    names = ["original"] + [f"pause{pause}" for pause in pauses]
    results = {(case, method): [] for case in names for method in ("original", "planA")}
    print("file case method first_delay_ms final_delay_ms cuts resent_full final_send_ms")
    for path, x in examples(args.wavs):
        power = np.mean(x.reshape(-1, FRAME) ** 2, axis=1)
        lo, hi = len(power) // 3, (2 * len(power) + 2) // 3
        split = (lo + int(np.argmin(power[lo:hi]))) * FRAME
        cases = [("original", x)]
        for pause in pauses:
            cases.append((f"pause{pause}", np.concatenate((x[:split], np.zeros(pause * 16, np.float32), x[split:]))))
        for case, samples in cases:
            # Prepend 400 ms room for floor estimation. Add enough silence for either timeout.
            reference = 400 + len(samples) // 16
            audio = np.pad(samples, (6400, 32000))
            rms = np.sqrt(np.mean(audio.reshape(-1, FRAME).astype(float) ** 2, axis=1))
            db = 20 * np.log10(np.maximum(rms, 1e-6))
            retries, retained = plan_a(audio, inference, args.window_ms)
            # Check every original voiced frame at its position after inserting the pause.
            voiced = rms > rms.max() * .01
            resent_full = len(retries) > 1 and bool(np.all(retained[voiced]))
            for name, sends in (("original", volume(db)), ("planA", retries)):
                cuts = sum(t < reference for t in sends)
                delay = sends[-1] - reference if sends else None
                recovered = resent_full if cuts and name == "planA" else None
                print(path, case, name, sends[0] - reference if sends else "-", delay if sends else "-",
                      cuts, recovered if recovered is not None else "-", sends[-1] if sends else "-")
                results[case, name].append((delay, cuts, recovered))

    print("case method n complete median_final_delay_ms p90_final_delay_ms cuts resent_full missed no_speech")
    for (case, name), rows in results.items():
        good = [delay for delay, _, ok in rows if delay is not None and delay >= 0 and ok is not False]
        median, p90 = np.percentile(good, [50, 90]) if good else (np.nan, np.nan)
        print(case, name, len(rows), len(good), f"{median:.0f}", f"{p90:.0f}",
              sum(cuts for _, cuts, _ in rows), sum(ok is True for _, _, ok in rows),
              sum(delay is not None and (delay < 0 or ok is False) for delay, _, ok in rows),
              sum(delay is None for delay, _, _ in rows))


if __name__ == "__main__":
    main()
