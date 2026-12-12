#!/usr/bin/env python3
"""Send wav files to whisper-server with the same fixed fields as the DGX business proxy
(response_format=json, language=ja, temperature=0) under several prompt conditions."""
import json, sys, uuid, urllib.request, unicodedata, re, time, os

URL = os.environ.get("WHISPER_URL", "http://127.0.0.1:38111/inference")

def post(wav_path, prompt):
    b = uuid.uuid4().hex
    parts = []
    for k, v in (("response_format", "json"), ("language", "ja"), ("temperature", "0")):
        parts.append(f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    if prompt:
        parts.append(f'--{b}\r\nContent-Disposition: form-data; name="prompt"\r\n\r\n{prompt}\r\n'.encode())
    with open(wav_path, "rb") as f:
        audio = f.read()
    parts.append(f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\nContent-Type: audio/wav\r\n\r\n'.encode() + audio + b"\r\n")
    parts.append(f"--{b}--\r\n".encode())
    req = urllib.request.Request(URL, data=b"".join(parts), headers={"Content-Type": f"multipart/form-data; boundary={b}"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read())["text"].strip()

def norm(s):
    s = unicodedata.normalize("NFKC", s)
    return re.sub(r"[\s\p{P}]" if False else r"[\s、。，．,.!?！？「」『』（）()・…:：;；\-ー―~〜\"'“”]", "", s)

def cer(ref, hyp):
    r, h = norm(ref), norm(hyp)
    if not r: return 0.0 if not h else 1.0
    prev = list(range(len(h) + 1))
    for i, rc in enumerate(r, 1):
        cur = [i] + [0] * len(h)
        for j, hc in enumerate(h, 1):
            cur[j] = min(prev[j] + 1, cur[j-1] + 1, prev[j-1] + (rc != hc))
        prev = cur
    return prev[-1] / len(r)

def main():
    items_path, conds_path, out_path = sys.argv[1:4]
    conds = json.load(open(conds_path))          # {name: prompt or ""}
    done = set()
    if os.path.exists(out_path):
        for line in open(out_path):
            d = json.loads(line); done.add((d["id"], d["cond"]))
    out = open(out_path, "a")
    items = [json.loads(l) for l in open(items_path)]   # {id, wav, ref, kind}
    for it in items:
        for name, prompt in conds.items():
            if (it["id"], name) in done: continue
            t = time.time()
            try: hyp = post(it["wav"], prompt)
            except Exception as e: hyp = f"<ERROR {e}>"
            out.write(json.dumps({**it, "cond": name, "hyp": hyp, "cer": cer(it["ref"], hyp), "sec": round(time.time()-t, 2)}, ensure_ascii=False) + "\n"); out.flush()

if __name__ == "__main__":
    main()
