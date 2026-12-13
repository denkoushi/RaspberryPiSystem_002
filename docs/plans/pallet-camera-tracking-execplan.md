# パレット追跡(固定カメラ → Pi5 → DGX → キオスク)ExecPlan

2026-12-13 作成。ブランチ `feat/pallet-camera-tracking`。

## 目的

構内のパレット(上のワーク・材料を含む)を固定カメラで自動追跡し、キオスクの専用タブで見返せるようにする。一番の使い道は「部品の行方を追う」(載せ替えた部品が今どこにあるかをさかのぼる)。2026-12-15(火)から ATOM Cam 2 を1台つないで現場検証する。

## 決まっていること(ユーザーの決定)

- 現場の人はパレットに番号を付けない。区別は仕組みの中で自動に付ける(画面では P1, P2…)。製番は人が後で付ける。
- 社内の映像を社外の AI に送らない。解析は DGX(Pi5 経由)。
- 作業者の動作分析は今は入れない(画面の作業者の行と説明文は空)。
- カメラは増える(同じフロアを別方向から、機種混在)。1台目から、カメラの一覧登録・機種差を取り込み口で吸収・床座標を後で足せる記録の形にする。
- 画面はモック `VW3YwGbKKei5v1uEEd1xUj`(lab の `ideas/motion-view/mock.html`)を土台にする。

## 全体の流れ

```
カメラ(RTSP / JPEG の URL) ──ffmpeg・fetch──▶ Pi5 API(リーダーのスロットだけ)
   1. 取り込み: カメラごとに intervalSec ごとに1枚。長辺 1280px の JPEG にして保存(PalletTrackingFrame。保存先は専用の `pallet-tracking/`)
   2. 解析: カメラごとに最も新しい未解析のコマを DGX の /pallet/analyze へ(重ねない)。選んだら、そのカメラの古い未解析のコマは skipped にする(遅れず、時間順は保つ)
   3. 追跡: 検出をカメラごとの状態(PalletTrackingObject)に結び付け、検出(PalletTrackingDetection)に objectId を入れる
キオスク「パレット追跡」タブ ──▶ 時間帯の記録を1回で取得 → 出来事(停止・移動・載せ替え・置かれた・運び出し)は API が計算
```

## 置き場所の判断

- 検出は OWLv2(`google/owlv2-base-patch16-ensemble`、言葉 "a tray with parts" / "a pallet with parts")、照合は DINOv3(`facebook/dinov3-vitb16-pretrain-lvd1689m`、切り出しの CLS と patch 平均をつないだ 1536 次元)。机上検証で切り出してから照合すると 36/36(差の最小 0.0046、`out/exp1b/all6_detect.csv`)。
- 手元 Mac の CPU 8 スレッドで 1 枚 約 3.5 秒、最大メモリ 約 1.9GB。Pi5(4 コア、空き約 3GB、API と DB が同居)では重すぎる。DGX の CPU に置く。
- DGX は空きメモリが約 3.3GB(業務 LLM が大半を確保)。新しいコンテナ名は Control Plane との共有の取り決めに当たるので作らない。既存の `system-prod-embedding` に別の口 `/pallet/analyze` を足す。2 つのモデルは `/embed` のサーバーとは別の子プロセス(spawn)に置き、初回の呼び出しで子プロセスを作ってモデルを読む(torch のスレッド数もその中だけ)。`/embed`(写真持出、EmbeddingGemma 2)のモデルと応答は変えない。コンテナにメモリ上限(`EMBEDDING_MEMORY_LIMIT`、runbook は 6g)を付け、足りないときにホストの業務 LLM ではなくこのコンテナが止まるようにする。止まるときは一番大きい子プロセスが先なので、`/embed` のサーバーは落ちない。
- カメラが増えて CPU で間に合わなくなったら GPU の別コンテナへ移す(そのときは Control Plane を先に変える)。取り込み口と解析口は差し替えられる作りにしておく。

## DGX の口(`scripts/dgx-local-llm-system/embedding-server.py`)

`POST /pallet/analyze`(gateway が `/pallet/analyze` を `/embed` と同じ鍵で中継)

```json
要求: { "jpegBase64": "...", "prompts": ["a tray with parts", "a pallet with parts"], "threshold": 0.1, "maxDetections": 12 }
応答: { "modelId": "owlv2-base+dinov3-vitb16", "width": 1280, "height": 720,
        "detections": [ { "box": [x1, y1, x2, y2], "score": 0.42, "load": 0.083, "embeddingBase64": "<float32 LE 1536 個>" } ] }
```

- box は元画像の画素。NMS(IoU 0.5)をかけ、score の高い順に maxDetections 件まで。
- load(載り具合)= 切り出しの内側 80% の輪郭画素の割合(lab の `fuse.load_of` と同じ考え。OpenCV が無いので Sobel で計算)。
- `PALLET_VISION_ENABLED` が真でないときは 404。解析中に呼ばれたら待たせず 503。子プロセスが落ちた・モデルを読めなかったときも 503 で、60 秒待ってから作り直す。画像は子プロセスへ渡す前に読めることと大きさ(25 メガ画素まで)を確かめる。
- 失敗は 5xx と短い理由。画像やモデルの中身をログに出さない。

## Pi5 の記録(Prisma)

- `PalletTrackingCamera`: id, name(画面の名前、一意), sourceKind(`rtsp` | `http_jpeg`), addressCiphertext(暗号化した住所。API の応答に出さない), enabled, intervalSec(既定 5), floorCalibration(Json?, 画像の点と床の mm の対応 4 点以上), createdAt, updatedAt, lastCaptureAt?, lastErrorCode?(名前だけ), lastErrorAt?
- `PalletTrackingFrame`: id, cameraId, capturedAt, fileKey, byteSize, width, height, status(`pending` | `analyzed` | `skipped` | `failed`), analyzedAt?
- `PalletTrackingObject`: id, seq(通し番号), cameraId(最後に見えたカメラ。カメラを消すと null になり、物は残る), firstSeenAt, lastSeenAt, lastBox(Json, 0〜1 の正規化), lastXmm?, lastYmm?, embedding(Bytes, float32 正規化), hits, confirmed, state(`active` | `lost`)
- `PalletTrackingDetection`: id, frameId, cameraId, capturedAt, objectId?, box(Json, 0〜1 正規化 x1,y1,x2,y2), score, load, xMm?, yMm?

住所は `PALLET_CAMERA_SECRET_KEY`(32 バイトを base64)があればそれ、無ければ `JWT_ACCESS_SECRET` から HKDF(info `pallet-camera-address-v1`)で作った鍵で AES-256-GCM。鍵が変わって読めなくなったら、そのカメラは `lastErrorCode = address_unreadable` にして管理画面で登録し直す。住所・ffmpeg の stderr・引数はログ、例外、API 応答に出さない。

## 追跡(`apps/api/src/services/pallet-tracking/tracker.ts`、純粋関数)

固定カメラなので位置の連続性を主に、見た目は再登場の照合に使う。

1. 直近に見えた物(同じカメラで `ACTIVE_KEEP_SEC` 以内)と検出を、中心の距離(画像の対角を 1 とした値)と見た目の類似で結ぶ。距離が `MATCH_DIST` 以下を候補にし、`距離 - 0.5 × (類似 - 0.5)` の小さい順に1対1で決める。
2. 残った検出は、`REID_KEEP_SEC` 以内に見失った物と見た目で照合。類似が `REID_MIN_SIM` 以上で、2番目との差が `REID_MIN_MARGIN` 以上なら同じ物。同じ場所(距離 `MATCH_DIST` 以内)で見失った物は類似の条件を緩める(人が前を横切って隠れた場合)。
3. それでも残った検出は新しい物(未確定)。`MIN_HITS` 回続けて見えたら確定し、画面に出す。未確定のまま見えなくなった物は記録から外す。
4. 見た目の記憶は指数移動平均(0.9 / 0.1)で更新し、正規化して保存。

## 出来事(`apps/api/src/services/pallet-tracking/events.ts`、純粋関数)

床合わせが無いカメラは画像の正規化座標、あるときは床の mm で計算する(しきい値は両方持つ)。

- 停止: 位置が動かない時間が `STOP_MIN_SEC`(60 秒)以上。
- 移動: 前後のサンプルの位置の差が `MOVE_EPS` を超える時間が 5 秒以上(5 秒以内のすき間はつなぐ)。
- 置かれた: 確定した物の最初のサンプル。運び出し: 最後のサンプルの後 `GONE_SEC` 見えない。
- 載せ替え: `TRANSFER_WINDOW_SEC`(既定 300 秒)の間に A の載り具合が `TRANSFER_MIN_CHANGE` 以上減り、B が同じだけ増え、A と B が近い(画像 0.35 / 床 2500mm 以内)。載り具合は前後 `SMOOTH_SEC` の中央値。続いている窓は1件にまとめる。

## キオスク API(端末の鍵で認証)

- `GET /kiosk/pallet-tracking/cameras` → `{ cameras: [{ id, name, calibrated, enabled }] }`
- `GET /kiosk/pallet-tracking/timeline?from=ISO&to=ISO`(最大 12 時間)→

```json
{ "from": "ISO", "to": "ISO",
  "cameras": [{ "id": "...", "name": "...", "calibrated": false }],
  "objects": [{ "id": "...", "label": "P1", "firstSeenAt": "ISO", "lastSeenAt": "ISO" }],
  "frames":  [[cameraIndex, tSec, "frameId"], ...],
  "samples": [[objectIndex, cameraIndex, tSec, x1, y1, x2, y2, load, xMm|null, yMm|null], ...],
  "events": {
    "stops":     [{ "object": 0, "s": 12, "e": 340, "zone": null }],
    "moves":     [{ "object": 0, "s": 340, "e": 372 }],
    "placed":    [{ "object": 0, "t": 12 }],
    "removed":   [{ "object": 0, "t": 1200 }],
    "transfers": [{ "from": 0, "to": 1, "s": 400, "e": 700 }] } }
```

tSec は from からの秒。`objects` の並びは時間帯の中で最初に見えた順。label は通し番号(seq)から作る `P<seq>` で、時間帯を変えても同じ物は同じ名前。

- `GET /kiosk/pallet-tracking/frames/:id` → JPEG(`Cache-Control: private, max-age=86400`)

`PALLET_VISION_URL` は社内のホスト(localhost、私設 IPv4、Tailscale の 100.64/10、`*.ts.net`、写真持出の埋め込み口と同じホスト)だけ許す。違えば解析を始めない。リダイレクトは追わない。鍵は、同じホストのときだけ `PHOTO_TOOL_EMBEDDING_API_KEY` を使う。

管理 API(ADMIN): カメラの一覧・追加・変更・削除(住所は書き込みだけ)、`POST /pallet-tracking/admin/cameras/:id/snapshot`(その場で1枚取って返す。つながるかの確認用)。

## 保存の上限

- 長辺 1280px・JPEG 品質 80 で1枚 約 100KB。5 秒ごと・1 台で約 1.7GB/日。コマは専用の名前空間 `pallet-tracking/YYYY/MM/DD/<id>.jpg` に置く(Pi5 では専用ボリューム `pallet-tracking-storage`)。写真(`photos/`)の画像バックアップと復旧用バックアップには入れない。
- `PALLET_TRACKING_RETENTION_DAYS`(既定 30)を過ぎたコマと検出を毎日 03:50 に消す。同じ処理で、`reidKeepSec` を過ぎて見えない物を lost にする。`PALLET_TRACKING_MAX_BYTES`(既定 80GB)に達したら、新しいコマを断らず、古いコマから(ファイル→行の順に)上限の 90% まで消す。80% と上限で警告を1時間に1回。

## 画面(キオスク「パレット追跡」タブ)

モックの配置のまま: 上に名前・時間帯・対象(P1…)、左にカメラ画像(実際のコマ、枠と選んだ物の丸、カメラ名と時刻)、右に真上の地図(床合わせ前はカメラ画像の座標で描く)、下に操作(今の時刻、前/再生/次、速さ、カメラ切替、軌跡)と時間軸(停止・移動・載せ替え・部品の量)。作業者の行と説明文はカメラ1台のうちは出さない。時間帯は「直近1時間 / 4時間 / 今日」と日付で選ぶ。今日を見ているときは 30 秒ごとに新しい記録を足す。

## 確かめ方

- DGX の口: `scripts/dgx-local-llm-system/tests` に単体テスト(モデルを差し替えて形と NMS と load を見る)。
- 追跡: lab の実写の机上写真から作った検出(OWLv2+DINOv3 の出力)を fixture にし、TS の追跡で同じトレーが同じ番号に戻ることを確かめる。載せ替えは作り物の系列で確かめる(実写で2つのトレーが同時に写った録画は無い。火曜の現場で初めて実映像に当たる)。
- 画面: ローカルで API・Web を立ち上げ、作り物の記録を入れて表示を見る(ui-review)。

## 反映と火曜の手順

1. Pi5 とキオスクは標準のローリング更新。新しいタブは試す端末 kensaku-stonebase01 から。
2. DGX は runbook(`docs/runbooks/pallet-tracking-dgx.md`)の手作業。モデルを DGX の HF キャッシュに置き、`embedding-server.py` と gateway を差し替え、`PALLET_VISION_ENABLED=true` とメモリ上限で埋め込みコンテナを作り直す。写真持出の `/embed` が同じ値を返すことを前後で確かめる。
3. 火曜: ATOM Cam 2 を工場の Wi-Fi(2.4GHz)に入れ、RTSP を有効にし、管理画面でカメラを登録し「1枚撮る」で写ることを確かめる。

## 進み具合

- [x] DGX の口と gateway、runbook(2026-12-13。Mac で実モデルを通して確認。DGX への配置は未実施)
- [x] Pi5: 記録、取り込み、解析、追跡、出来事、API、保存の上限(Mac で作り物カメラ→実モデル→画面まで通し。トレー A は2回目も同じ番号、B は別番号)
- [x] 管理画面のカメラ登録
- [x] キオスクのタブ
- [ ] 反映(Pi5)、DGX の手作業、火曜の現場確認
