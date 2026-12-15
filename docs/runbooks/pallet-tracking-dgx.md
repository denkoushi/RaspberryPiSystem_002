---
title: パレット追跡 DGX 手順(手作業)
tags: [runbook, dgx, pallet-tracking, embedding]
audience: [運用者, 開発者]
last-verified: 2026-12-13
category: runbooks
---

# パレット追跡 DGX 手順(手作業)

計画は [pallet-camera-tracking-execplan.md](../plans/pallet-camera-tracking-execplan.md)。DGX の埋め込みサーバー(`system-prod-embedding`)に `POST /pallet/analyze` を足す手順。標準のローリング更新には含まれないので、DGX 上で手作業する。

- トレーの位置(枠)は Pi5 が業務 LLM に出させ、`/pallet/analyze` には `boxes`(0〜1 の [x1,y1,x2,y2])として渡す。DGX はその枠ごとに DINOv3(`facebook/dinov3-vitb16-pretrain-lvd1689m`)の特徴と載り具合を返す。検出モデルは DGX に載せない(12/13、OWLv2 を一緒に載せると DGX のメモリが足りず 1 コマ 1〜3 分かかった)。
- DINOv3 は CPU で動き、約 0.8GB、枠 4 個で約 0.3 秒(12/13 実測)。
- DINOv3 は利用申請が要るモデル(gated)。DGX にトークンを置かないため、Mac の lab で取得済みのキャッシュをコピーする。
- `PALLET_VISION_ENABLED` が真でなければ `/pallet/analyze` は 404。写真持出の `/embed` は変わらない。
- DINOv3 は `/embed` のサーバーとは別の子プロセス(spawn)で、最初の `/pallet/analyze` のときに読み込む。解析中に次の要求が来たら待たせず 503。子プロセスが落ちたときも 503 で、60 秒後の呼び出しで作り直す。
- 埋め込みサーバーには `/health` が無い(404 が正常)。確かめるときは `/embed` を 1 回呼ぶ。

確かめの要求は、画像の base64 がコマンドの引数に入りきらないので、ファイルから送る小さな台本を使う(`/tmp/pallet-deploy/req.py`)。

```python
import base64, json, sys, urllib.request
path, url, out = sys.argv[1], sys.argv[2], sys.argv[3]
payload = {"jpegBase64": base64.b64encode(open(path, "rb").read()).decode()}
if len(sys.argv) > 4:
    payload["boxes"] = json.loads(sys.argv[4])
req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})
with urllib.request.urlopen(req, timeout=180) as r:
    open(out, "wb").write(r.read()); print("status", r.status)
```

## 1. 事前の確認(変更前)

1. 確認用の写真を 1 枚 `/tmp/pallet-deploy/check.jpg` に置き、写真持出の `/embed` の今の値を控える。

```bash
cd /tmp/pallet-deploy && python3 req.py check.jpg http://127.0.0.1:38100/embed embed-before.json
```

2. 旧ファイルを控える。

```bash
cd /srv/dgx/system-prod/bin
cp -p embedding-server.py embedding-server.py.before-pallet
cp -p gateway-server.py gateway-server.py.before-pallet
cp -p start-embedding-server.sh start-embedding-server.sh.before-pallet
cp -p /srv/dgx/system-prod/etc/embedding-server.env /srv/dgx/system-prod/etc/embedding-server.env.before-pallet
```

## 2. モデルのキャッシュを置く

`hf-cache/hub/` は root の持ち物(入れ物が書いたもの)なので、普段のユーザーでは書けない。利用者のフォルダ `hf-cache/` の下に一度置き、既存の埋め込みイメージの入れ物で `hub/` へ写す。

Mac 側で実行する。

```bash
SRC=~/Library/Cursor-SSD/pallet-track-lab/models/hf/hub
ssh dgx-control-spark mkdir -p /srv/dgx/system-prod/data/hf-cache/pallet-staging
rsync -a "$SRC/models--facebook--dinov3-vitb16-pretrain-lvd1689m" dgx-control-spark:/srv/dgx/system-prod/data/hf-cache/pallet-staging/
```

DGX で実行する(イメージ名は `embedding-server.env` の `EMBEDDING_SERVER_IMAGE`、タグ付き)。

```bash
IMG=system-prod-embedding-eg2:20261007
docker run --rm --network none -v /srv/dgx/system-prod/data/hf-cache/pallet-staging:/src:ro \
  -v /srv/dgx/system-prod/data/hf-cache/hub:/dst --entrypoint cp "$IMG" -a /src/models--facebook--dinov3-vitb16-pretrain-lvd1689m /dst/ \
  && rm -rf /srv/dgx/system-prod/data/hf-cache/pallet-staging
docker run --rm -i --network none --memory 2g -e HF_HUB_OFFLINE=1 \
  -v /srv/dgx/system-prod/data/hf-cache:/root/.cache/huggingface --entrypoint python "$IMG" - <<'PY'
from transformers import AutoImageProcessor, AutoModel
AutoImageProcessor.from_pretrained("facebook/dinov3-vitb16-pretrain-lvd1689m")
AutoModel.from_pretrained("facebook/dinov3-vitb16-pretrain-lvd1689m")
print("ok")
PY
```

`ok` が出なければここで止め、第 4 節へ進まない。

## 3. ファイルを差し替える

リポジトリの次の 3 つを `/srv/dgx/system-prod/bin/` に置く(持ち主と権限を変えないよう、`cat 新 > 旧` で中身だけ書き換える)。

- `scripts/dgx-local-llm-system/embedding-server.py`
- `scripts/dgx-local-llm-system/gateway-server.py`
- `scripts/dgx-local-llm-system/start-embedding-server.sh`

gateway は `start-gateway-server.sh` が nohup で起動したプロセス(pid は `/srv/dgx/system-prod/logs/gateway-server.pid`)。業務 LLM の窓口でもあるので、作り直すと数秒、業務 LLM への要求が止まる。業務の少ない時間に、pid を止めてから `./start-gateway-server.sh` で起動し、`/v1/models` が答えること(トークンなしなら 403 で正常)を確かめる。

## 4. 設定してコンテナを作り直す

`/srv/dgx/system-prod/etc/embedding-server.env` に次の 2 行を足す(既存の行は残す)。

```
PALLET_VISION_ENABLED=true
EMBEDDING_MEMORY_LIMIT=3g
```

`EMBEDDING_MEMORY_LIMIT` はコンテナ全体の上限(`/embed` 約 0.7GB + DINOv3 約 0.8GB)。足りなくなると先に止まるのは子プロセスで(`/pallet/analyze` が 503、60 秒後に作り直し)、`/embed` のサーバーは落ちない。

作り直す(数十秒、写真持出の解析が止まる)。

```bash
cd /srv/dgx/system-prod/bin
./stop-embedding-server.sh && ./start-embedding-server.sh
docker inspect system-prod-embedding --format '{{.Config.Image}} mem={{.HostConfig.Memory}}'
```

更新の順番: DGX を先に入れ替え(第 5 節の確かめまで)、その後に Pi5 の `PALLET_TRACKING_ENABLED` を有効にする。Pi5 だけ新しく DGX が古いと、DGX は `boxes` を無視して古い検出で答える。

## 5. 動作の確認

1. 前後で `/embed` が同じ値を返すこと。

```bash
cd /tmp/pallet-deploy && python3 req.py check.jpg http://127.0.0.1:38100/embed embed-after.json
python3 - <<'PY'
import json
a=json.load(open('embed-before.json'));b=json.load(open('embed-after.json'))
print(a['modelId']==b['modelId'], max(abs(x-y) for x,y in zip(a['embedding'],b['embedding'])))
PY
```

`True` と 0(1e-5 未満)が出れば合格。

2. `/pallet/analyze` を枠付きで確かめる。

```bash
python3 req.py check.jpg http://127.0.0.1:38100/pallet/analyze pallet.json '[[0.4,0.2,0.6,0.55]]'
python3 -c "import json,base64;d=json.load(open('pallet.json'));print(d['modelId'],len(d['detections']),len(base64.b64decode(d['detections'][0]['embeddingBase64']))//4)"
```

`llm-boxes+dinov3-vitb16 1 1536` なら合格。

3. 解析の間、ホストのメモリの取り合いが増えないこと(`head -1 /proc/pressure/memory` の avg10 が大きく上がらない)。`docker stats --no-stream system-prod-embedding` が上限に収まり、`docker logs --tail 50 system-prod-embedding` に画像や base64 が出ていないこと。

## 6. 戻し方

1. `embedding-server.env` の 2 行を消す(または `.before-pallet` を戻す)。
2. `*.before-pallet` の 3 ファイルを元の名前に戻す(`cat 旧 > 新`)。
3. gateway を第 3 節と同じ方法で作り直し、`./stop-embedding-server.sh && ./start-embedding-server.sh` で埋め込みサーバーを作り直す。
4. 第 5 節の 1 で `/embed` が前と同じ値に戻ったことを確かめる。

キャッシュに足したフォルダは残して構わない(使われなくなるだけ)。12/13 の最初の配置で OWLv2 のキャッシュ(`models--google--owlv2-base-patch16-ensemble`)も置いたが、今は使わない。

## 7. 映った人を塗って骨格だけを出す(2026-12-15 から)

DGX が人を見つけて骨格(COCO 17 点)を返し、Pi5 は保存した写真の人の範囲を塗ってから、キオスクに出す。人を塗ったコマ(`pallet_tracking_frames.people_masked_at` が入ったコマ)だけがキオスクに出る。骨格の点は `pallet_tracking_people` に残り、写真と同じ保存期間で消える。

- モデル: rtmlib の YOLOX-m(人の検出)+ RTMPose-m(骨格)、onnxruntime の CPU。軽いモデル(tiny / s)は画面の端で切れた人を見落としたので使わない。実測は DGX CPU 8 コアで 1 枚約 0.6 秒。
- 骨格用の両モデルはイメージのビルド時に `https://download.openmmlab.com/` から取得し、`/opt/rtmlib-models/` に格納する。実行時はローカルの ONNX ファイルだけを読む。

更新の順番: **DGX を先に**入れ替えて有効にし、その後に Pi5 を反映する。Pi5 だけ新しいと、人を塗ったコマが無いので、キオスクの写真とカメラ上の枠が出ない(地図は出る)。12/15 より前に撮ったコマは塗っていないので、新しい Pi5 では出ない。

1. 第 3 節と同じ方法で `embedding-server.py` と `start-embedding-server.sh` を差し替える。
2. イメージを作り直す: `docker build -f Dockerfile.embedding-eg2 -t system-prod-embedding-eg2:20261215 .`(リポジトリの `scripts/dgx-local-llm-system/` で)。
3. `embedding-server.env` の `EMBEDDING_SERVER_IMAGE` を新しいタグにし、`PALLET_PERSON_POSE_ENABLED=true` を足す。`EMBEDDING_MEMORY_LIMIT` は 4g にする(骨格のモデルと onnxruntime で約 0.5GB 増える)。
4. `./stop-embedding-server.sh && ./start-embedding-server.sh` で作り直す。
5. 確かめ: 人の写った JPEG で `/pallet/analyze` を呼び、応答に `people` と `peopleModelId: "rtmpose-m+yolox-m"` があること。ログに `person pose failed` が出ていないこと。

戻し方: `PALLET_PERSON_POSE_ENABLED` の行を消し、`EMBEDDING_SERVER_IMAGE` を前のタグに戻して作り直す。応答に `people` が無くなると、Pi5 は新しいコマを塗らず、キオスクに出さない。

Pi5 を古い版に戻すと、旧 API は未加工のコマ(解析失敗・飛ばし・反映前)も配信するため、戻す前に `PALLET_TRACKING_ENABLED=false` にするか、キオスクの「パレット追跡」タブを使わないよう利用者に知らせる。
