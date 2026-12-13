---
title: パレット追跡 DGX 手順(手作業)
tags: [runbook, dgx, pallet-tracking, embedding]
audience: [運用者, 開発者]
last-verified: 2026-12-13
category: runbooks
---

# パレット追跡 DGX 手順(手作業)

計画は [pallet-camera-tracking-execplan.md](../plans/pallet-camera-tracking-execplan.md)。DGX の埋め込みサーバー(`system-prod-embedding`)に `POST /pallet/analyze` を足す手順。標準のローリング更新には含まれないので、DGX 上で手作業する。

- 検出は OWLv2(`google/owlv2-base-patch16-ensemble`)、見た目の特徴は DINOv3(`facebook/dinov3-vitb16-pretrain-lvd1689m`)。どちらも CPU で動かす。
- DINOv3 は利用申請が要るモデル(gated)。DGX にトークンを置かないため、Mac の lab で取得済みのキャッシュをそのままコピーする。
- `PALLET_VISION_ENABLED` が真でなければ `/pallet/analyze` は 404。写真持出の `/embed` は変わらない。
- 2 つのモデルは `/embed` のサーバーとは別の子プロセス(spawn)で動かす。最初の `/pallet/analyze` で作り、torch のスレッド数もその中だけで設定する。解析中に次の要求が来たら待たせず 503、子プロセスが落ちた・モデルを読めなかったときも 503 で、60 秒待ってから次の呼び出しで作り直す。

## 1. 事前の確認(変更前)

1. 写真持出の `/embed` の今の値を控える。確認用の写真を 1 枚決め、DGX で実行する。

```bash
B64=$(base64 -w0 /path/to/check.jpg)
curl -s -H 'Content-Type: application/json' -d "{\"jpegBase64\":\"$B64\"}" \
  http://127.0.0.1:38100/embed > /tmp/embed-before.json
python3 -c "import json;d=json.load(open('/tmp/embed-before.json'));print(len(d['embedding']),d['modelId'])"
```

2. 旧ファイルを控える。

```bash
cd /srv/dgx/system-prod/bin
cp embedding-server.py embedding-server.py.before-pallet
cp gateway-server.py gateway-server.py.before-pallet
cp start-embedding-server.sh start-embedding-server.sh.before-pallet
cp /srv/dgx/system-prod/etc/embedding-server.env /srv/dgx/system-prod/etc/embedding-server.env.before-pallet
```

## 2. モデルのキャッシュを置く

Mac の lab のキャッシュから 2 つのフォルダを DGX の HF キャッシュへコピーする(Mac 側で実行)。

```bash
SRC=~/Library/Cursor-SSD/pallet-track-lab/models/hf/hub
DST=<DGX のユーザー>@<DGX の Tailscale IP>:/srv/dgx/system-prod/data/hf-cache/hub/
rsync -a "$SRC/models--google--owlv2-base-patch16-ensemble" "$SRC/models--facebook--dinov3-vitb16-pretrain-lvd1689m" "$DST"
```

DGX で、`/srv/dgx/system-prod/data/hf-cache/hub/` の下に 2 つのフォルダがあり、それぞれ `snapshots/` の中にファイルがあることを確かめる。

コピーしたキャッシュから、既存の埋め込みイメージ(`embedding-server.env` の `EMBEDDING_SERVER_IMAGE`。`system-prod-embedding-eg2`)の `transformers` が 2 つのモデルを読めることを、有効にする前に確かめる(ネットワークには出さない)。

```bash
docker run --rm -i --memory 6g -e HF_HUB_OFFLINE=1 \
  -v /srv/dgx/system-prod/data/hf-cache:/root/.cache/huggingface \
  system-prod-embedding-eg2 python - <<'PY'
from transformers import AutoImageProcessor, AutoModel, Owlv2ForObjectDetection, Owlv2Processor
Owlv2Processor.from_pretrained("google/owlv2-base-patch16-ensemble")
Owlv2ForObjectDetection.from_pretrained("google/owlv2-base-patch16-ensemble")
AutoImageProcessor.from_pretrained("facebook/dinov3-vitb16-pretrain-lvd1689m")
AutoModel.from_pretrained("facebook/dinov3-vitb16-pretrain-lvd1689m")
print("ok")
PY
```

`ok` が出なければ(DINOv3 に対応した `transformers` でない、キャッシュが欠けている、など)ここで止め、第 4 節へ進まない。

## 3. ファイルを差し替える

リポジトリの次の 3 つを `/srv/dgx/system-prod/bin/` に置く。

- `scripts/dgx-local-llm-system/embedding-server.py`
- `scripts/dgx-local-llm-system/gateway-server.py`
- `scripts/dgx-local-llm-system/start-embedding-server.sh`(実行権限を残す)

gateway を再起動する(gateway の起動方法は DGX の運用に従う)。再起動後、`/embed` と `/v1/models` が従来どおり答えることを確かめる。

## 4. 設定してコンテナを作り直す

`/srv/dgx/system-prod/etc/embedding-server.env` に次の 2 行を足す(既存の行は残す)。

```
PALLET_VISION_ENABLED=true
EMBEDDING_MEMORY_LIMIT=6g
```

`EMBEDDING_MEMORY_LIMIT` はコンテナ全体の上限。足りなくなると、カーネルの OOM キラーはコンテナの中で一番大きいプロセスを止める。2 つのモデルは別の子プロセスにあるので、先に止まるのはその子プロセス(`/pallet/analyze` が 503 になり、60 秒後に作り直される)で、`/embed` のサーバーは落ちない。上限がないと、ホストの業務 LLM が巻き込まれる。

作り直す。

```bash
cd /srv/dgx/system-prod/bin
./stop-embedding-server.sh && ./start-embedding-server.sh
docker ps --filter name=system-prod-embedding
docker exec system-prod-embedding nvidia-smi -L
```

## 5. 動作の確認

1. 前後で `/embed` が同じ値を返すこと。

```bash
curl -s -H 'Content-Type: application/json' -d "{\"jpegBase64\":\"$B64\"}" \
  http://127.0.0.1:38100/embed > /tmp/embed-after.json
python3 - <<'PY'
import json
a=json.load(open('/tmp/embed-before.json'));b=json.load(open('/tmp/embed-after.json'))
print(a['modelId']==b['modelId'], max(abs(x-y) for x,y in zip(a['embedding'],b['embedding'])))
PY
```

`True` と、ほぼ 0(1e-5 未満)が出れば合格。

2. `/pallet/analyze` を 1 枚で確かめる(最初の 1 回はモデルの読み込みで遅い)。

```bash
curl -s -H 'Content-Type: application/json' -d "{\"jpegBase64\":\"$B64\"}" \
  http://127.0.0.1:38100/pallet/analyze | python3 -c "
import json,sys,base64
d=json.load(sys.stdin)
print(d['modelId'],d['width'],d['height'],len(d['detections']))
for x in d['detections'][:3]:
    print(x['box'],x['score'],x['load'],len(base64.b64decode(x['embeddingBase64']))//4)"
```

`modelId` が `owlv2-base+dinov3-vitb16`、各検出の埋め込みが 1536 個なら合格。
3. gateway 経由でも同じ要求が通ること(`EMBEDDING_API_KEY` を設定している場合は `Authorization: Bearer <鍵>` を付ける)。
4. `docker stats --no-stream system-prod-embedding` でメモリが 6g の上限に収まっていること(解析のあと、子プロセスが `/embed` のサーバーより大きくなる)。ログに画像や base64 が出ていないこと(`docker logs --tail 50 system-prod-embedding`)。

## 6. 戻し方

1. `embedding-server.env` の 2 行(`PALLET_VISION_ENABLED`、`EMBEDDING_MEMORY_LIMIT`)を消す、または `.before-pallet` を戻す。
2. `*.before-pallet` の 3 ファイルを元の名前に戻す。
3. gateway を再起動し、`./stop-embedding-server.sh && ./start-embedding-server.sh` で作り直す。
4. 第 5 節の 1 で `/embed` が前と同じ値に戻ったことを確かめる。

キャッシュに足した 2 つのフォルダは残して構わない(使われなくなるだけ)。
