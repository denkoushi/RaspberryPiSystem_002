#!/usr/bin/env python3
"""Mirror of the API's rescoring: candidates are the heard text plus every subset (first 3 pairs) of
the domain homophone replacements, with domain words protected; pick the highest LM log-probability.
ENTRIES/DOMAIN are a snapshot of procedure-speech-homophones.generated.ts and the grinding-chat hints (2026-12-12).
Usage on DGX: python3 rescore.py <run_eval output jsonl> <cond>"""
import json, sys, urllib.request, collections, itertools
URL = "http://127.0.0.1:38083/v1/completions"
PREFIX = "工場の研削工程(平面研削盤で部品を削る工程)の作業者が、研削の予定・着完・進捗・履歴・担当や、製番・伝票の検索について業務チャットに声で質問した文:\n"
ENTRIES = [("伝票", ["デンピョウ","でんぴょう"]), ("検査", ["ケンサ","けんさ"]), ("進捗", ["しんちょく","進ちょく","シンチョク"]),
  ("履歴", ["リレキ","りれき"]), ("完了", ["官僚","感量","管領","カンリョウ","かんりょう"]),
  ("研削", ["健作","健策","憲作","検索","献策","謙作","賢作","ケンサク","けんさく"])]
DOMAIN = "資源CD、製番、伝票、次工程、検査、今日、何件、どこ、進捗、履歴、未完了、完了、着完、着の件数、まだ着になっていない、完の件数、研削工程、研削の進捗、研削の着、研削の完、着、完、研削".split("、")

def resolve(text, pairs):
    used = [False] * len(text)
    for w in DOMAIN:
        i = text.find(w)
        while i != -1:
            for k in range(i, i + len(w)): used[k] = True
            i = text.find(w, i + 1)
    matches = []
    for f, t in sorted(pairs, key=lambda p: -len(p[0])):
        i = text.find(f)
        while i != -1:
            if not any(used[i:i + len(f)]):
                for k in range(i, i + len(f)): used[k] = True
                matches.append((i, f, t))
            i = text.find(f, i + 1)
    matches.sort()
    out, pos, reps = "", 0, []
    for i, f, t in matches:
        out += text[pos:i] + t; pos = i + len(f)
        if (f, t) not in reps: reps.append((f, t))
    return out + text[pos:], reps

ALL = [(h, w) for w, hs in ENTRIES for h in hs]
def candidates(text):
    _, reps = resolve(text, ALL)
    reps = reps[:3]
    c = [text]
    for n in range(1, len(reps) + 1):
        for sub in itertools.combinations(reps, n):
            t, _ = resolve(text, list(sub))
            if t not in c: c.append(t)
    return c

def score(texts):
    body = {"model": "system-prod-primary", "prompt": [PREFIX + t for t in texts], "max_tokens": 1, "echo": True, "logprobs": 0, "temperature": 0}
    req = urllib.request.Request(URL, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    out = json.loads(urllib.request.urlopen(req, timeout=60).read())
    res = []
    for ch in sorted(out["choices"], key=lambda c: c["index"]):
        lp = ch["logprobs"]
        res.append(sum(v for v, o in zip(lp["token_logprobs"][:-1], lp["text_offset"][:-1]) if v is not None and o >= len(PREFIX)))
    return res

def choose(text):
    cs = candidates(text)
    if len(cs) == 1: return text
    s = score(cs)
    return cs[max(range(len(cs)), key=lambda i: s[i])]

if __name__ == "__main__":
    src, cond = sys.argv[1], sys.argv[2]
    stat = collections.Counter(); ncand = collections.Counter()
    for l in open(src):
        r = json.loads(l)
        if r["cond"] != cond: continue
        ncand[len(candidates(r["hyp"]))] += 1
        pick = choose(r["hyp"]); k = r["kind"]
        ok = ("研削" in pick) if k == "pos" else ("検索" in pick) if k == "neg" else ("研削" not in pick)
        stat[(k, ok)] += 1
        if not ok: print("NG", k, r["id"], r["hyp"], "->", pick)
    for k in ("pos", "neg", "oth"): print(src, cond, k, "ok=%d/%d" % (stat[(k, True)], stat[(k, True)] + stat[(k, False)]))
    print("candidates", dict(ncand))
