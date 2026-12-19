# DGX system-prod LocalLLM 雛形

Nemotron 3.5 Lightning + DSparkの検証候補追加は、[段階導入Runbook](../../docs/runbooks/dgx-system-prod-local-llm.md#nemotron-35-lightning--dspark-の段階導入)を参照。

DGX Spark 上で `system-prod` 用 LocalLLM を **host build の `llama-server`** で動かしつつ、外部公開は `tailscale + nginx` 側へ閉じ込めるための雛形です。

## ねらい

- 推論本体は、すでに DGX / GB10 で実測済みの host binary を使う
- 外部入口は Ubuntu 現行構成に寄せて `38081`
- on-demand 起動制御は `39090` の control server で受ける
- 写真持出の `/embed` も同じ入口 `38081` に同居できるようにする

## 含まれるもの

- `control-server.py`
  - `LLM_RUNTIME_START_CMD` / `LLM_RUNTIME_STOP_CMD` を実行する最小 HTTP サーバ
  - **`DGX_LLM_SINGLE_ACTIVE_GUARD`**（既定 ON）: `/start` 前に非アクティブ backend を実停止。詳細は [`dgx_llm_single_active_guard.py`](./dgx_llm_single_active_guard.py)
- `model_profiles.py` / `active_model_state.py`
  - DGX 正本のモデルプロファイル manifest と active state を管理する。Pi5/Web は `modelProfileId` だけを渡し、backend と表示名は DGX 側で解決する
- `runtime_stop_policy.py`
  - blue 向け `/stop` の挙動（`on_demand` / `keep_warm` / `always_on`）を解決。環境変数: **`BLUE_LLM_RUNTIME_STOP_MODE`（推奨）**、**`BLUE_LLM_RUNTIME_KEEP_WARM`（非推奨・互換）** — 前者が優先
- `gateway-server.py`
  - `/healthz` / `/start` / `/stop` / `/v1/*` / `/embed` を localhost 上で束ねる軽量 gateway（補助経路: `/private-comfyui/*`・`/experiment-lab/*`・`/agent-container/*` の start/stop/health）。`/system/model-profiles` と `/system/model-profile` で DGX 正本のモデル情報を返す
- `embedding-server.py`
  - `jpegBase64 -> embedding[]` を返す最小 image embedding server
- `control-server.mjs`
  - Node がある環境向けの同等実装
- `start-llama-server.sh`
  - `llama-server` を PID ファイル付きで起動
- `stop-llama-server.sh`
  - PID ファイルを使って停止
- `start-trtllm-server.sh`
  - OpenAI 互換 HTTP を出す blue backend container / host process を起動
- `stop-trtllm-server.sh`
  - blue backend container / host process を停止
- `start-embedding-server.sh`
  - PyTorch container を使って embedding server を起動
- `stop-embedding-server.sh`
  - embedding server container を停止
- `start-control-server.sh`
  - token file を読み、`control-server.py` を常駐起動（`ACTIVE_LLM_BACKEND=green|blue` で active backend を切替）
- `start-gateway-server.sh`
  - token file を読み、`gateway-server.py` を常駐起動（active backend の `/v1/*` upstream を切替）
- `probe-photo-label-vlm.py`
  - `photo_label` の current payload をそのまま `/v1/chat/completions` へ送る単体疎通スクリプト
- `compose.yaml.example`
  - `tailscale` と `nginx` だけを持つ sidecar 例
- `nginx.default.conf.template.example`
  - `/healthz`、`/v1/*`、`/start`、`/stop` の最小 reverse proxy 例

## 想定パス

- `llama-server` binary:
  `/srv/dgx/lab-experiments/data/llama-cpp/llama.cpp/build-sm121/bin/llama-server`
- model:
  `/srv/dgx/shared-models/llm/gguf/Qwen3.5-35B-A3B-UD-Q4_K_XL.gguf`
- mmproj (VLM 用。`start-llama-server.sh` は同じディレクトリの `mmproj-F16.gguf` などを自動検出):
  `/srv/dgx/shared-models/llm/gguf/mmproj-F16.gguf`
- logs:
  `/srv/dgx/system-prod/logs/`
- Hugging Face cache:
  `/srv/dgx/system-prod/data/hf-cache/`
- model profile registry:
  `/srv/dgx/shared-models/registry/<modelProfileId>/manifest.json`
- active model state:
  `/srv/dgx/system-prod/state/active-model-profile.json`

## 最小の使い方

```bash
export LLM_RUNTIME_CONTROL_TOKEN='...'
export LLM_RUNTIME_START_CMD='bash /srv/dgx/system-prod/bin/start-llama-server.sh'
export LLM_RUNTIME_STOP_CMD='bash /srv/dgx/system-prod/bin/stop-llama-server.sh'
export LLM_RUNTIME_LISTEN_HOST='0.0.0.0'
python3 ./control-server.py
```

gateway の起動例:

```bash
export LLM_SHARED_TOKEN='...'
export LLM_RUNTIME_CONTROL_TOKEN='...'
python3 ./gateway-server.py
```

再起動後の自動復帰を簡単に確保したい場合の起動例:

```bash
./start-control-server.sh
./start-gateway-server.sh
./start-embedding-server.sh
```

旧運用（systemd 移行前）では、`sudo` や `loginctl enable-linger` を前提にしない最小構成として、DGX ユーザーの `crontab` に次を入れていた。移行後は外す:

```cron
@reboot /srv/dgx/system-prod/bin/start-control-server.sh
@reboot /srv/dgx/system-prod/bin/start-gateway-server.sh
@reboot /srv/dgx/system-prod/bin/start-embedding-server.sh
```

embedding server の起動例:

```bash
./start-embedding-server.sh
```

既定では次を使う:

- model id: `clip-ViT-B-32`
- Hugging Face model: `openai/clip-vit-base-patch32`
- listen: `127.0.0.1:38100`

この構成は、Pi5 API の `PHOTO_TOOL_EMBEDDING_*` 契約

- `POST /embed`
- body: `{ "jpegBase64": "...", "modelId": "clip-ViT-B-32" }`
- response: `{ "embedding": number[], "modelId": "clip-ViT-B-32" }`

と揃えるための最小構成です。

`photo_label` の単体疎通例:

```bash
export LLM_BASE_URL='http://127.0.0.1:38081'
export LLM_SHARED_TOKEN='...'
export LLM_MODEL='system-prod-primary'
export LLM_RUNTIME_CONTROL_TOKEN='...'
python3 ./probe-photo-label-vlm.py ./sample-tool.jpg --start-runtime --stop-runtime
```

このスクリプトは `RoutedVisionCompletionAdapter` と同じ shape の payload を送る:

- `messages[0].content = [{ type: "image_url", image_url: { url: data:...base64 } }, { type: "text", text: ... }]`
- `chat_template_kwargs.enable_thinking = false`
- 既定 prompt は `PhotoToolLabelingService` の `DEFAULT_PHOTO_TOOL_VISION_USER_PROMPT` と同文

`start-llama-server.sh` の主な環境変数:

- `LLAMA_SERVER_MODEL`
  - ローカル GGUF を使うときの model path
- `LLAMA_SERVER_MMPROJ`
  - 明示的に projector を指定したい場合の path。未指定時は model と同じディレクトリの `mmproj-F16.gguf` / `mmproj-BF16.gguf` / `mmproj-F32.gguf` などを探す
- `LLAMA_SERVER_HF_MODEL`
  - `llama-server -hf ...` を使いたい場合の Hugging Face model tag。指定時は `LLAMA_SERVER_MODEL` より優先
- `LLAMA_SERVER_EXTRA_ARGS`
  - `--chat-template-kwargs '{"enable_thinking":false}'` など、追加で渡したい引数

`start-trtllm-server.sh` の主な環境変数:

- `BLUE_SERVER_*`
  - 新しい推奨 alias。blue backend の実体が TRT-LLM でなくても意味が通る
- `TRTLLM_SERVER_IMAGE`
  - 互換 alias。blue backend で起動する container image。必須
- `TRTLLM_SERVER_PORT`
  - host 側 bind port。既定: `38083`
- `TRTLLM_SERVER_CONTAINER_PORT`
  - container 内の OpenAI 互換 HTTP listen port。既定: `8000`
- `TRTLLM_SERVER_ENTRYPOINT`
  - image 既定 entrypoint が shell でない場合だけ上書きする。`vllm/vllm-openai:*` を `bash -lc "..."` で起動するときは `bash`
- `TRTLLM_MODEL_DIR`
  - 必要なら model repository / engine ディレクトリを read-only mount する
- `TRTLLM_SERVER_COMMAND`
  - legacy override。未指定かつ `BLUE_MODEL_DIR` / `TRTLLM_MODEL_DIR` がある場合、`vllm_command_builder.py` が Hugging Face cache の `refs/main` から snapshot path を解決して `vllm serve` を生成する
  - profile 指定の blue 起動では `profile_launcher.py` が `BLUE_SERVER_COMMAND` / `TRTLLM_SERVER_COMMAND` を空で上書きし、manifest の `BLUE_MODEL_DIR` と runtimeProfile を優先する
- `TRTLLM_EXTRA_DOCKER_ARGS`
  - `--shm-size=32g` など追加の `docker run` 引数

`start-embedding-server.sh` / `embedding-server.py` の主な環境変数:

- `EMBEDDING_SERVER_IMAGE`
  - 既定: `lmsysorg/sglang:latest`。DGX で既に取得済みなら初回起動が速い
- `EMBEDDING_MODEL_ID`
  - Pi5 API に返す `modelId`。既定: `clip-ViT-B-32`
- `EMBEDDING_HF_MODEL`
  - 実際にロードする Hugging Face model。既定: `openai/clip-vit-base-patch32`
- `EMBEDDING_SERVER_PORT`
  - host 側 bind port。既定: `38100`
- `EMBEDDING_DEVICE`
  - 既定は `cpu`。現状の `lmsysorg/sglang:latest` では GB10 の CUDA capability 警告を避けるため、まず CPU 動作を正とする
- `EMBEDDING_NORMALIZE`
  - 既定 `true`。cosine 距離を使う前提で画像特徴を L2 normalize する
- `EMBEDDING_BACKEND`
  - 既定 `clip`。`embeddinggemma2` は `EMBEDDING_HF_MODEL=google/embeddinggemma-2` と sentence-transformers 6.1.0 以上が必要
- `EMBEDDING_TRUNCATE_DIM`
  - 既定は空（切り詰めなし）。先頭 N 次元を取り、`EMBEDDING_NORMALIZE=true` なら再正規化する（例: `512`）

## systemd（推奨・再起動耐性）

`@reboot` 運用の代替として、`systemd` ユニットを同梱している。

- ユニット: [`systemd/`](./systemd/)（`dgx-llm-embedding.service` → Docker、`dgx-llm-control.service`、`dgx-llm-gateway.service`）
- 秘密: `secrets/control-server.env` / `secrets/gateway-server.env`（`.example` を参照。値は既存 token ファイルと Pi5 vault と一致させる）
- 導入: root で [`systemd/install-systemd-units.sh`](./systemd/install-systemd-units.sh)（既定では `/srv/dgx/system-prod` の owner/group を実行ユーザーに自動採用。必要なら `DGX_LLM_RUN_USER` / `DGX_LLM_RUN_GROUP` で上書き可）
- 注意: `systemd` で root のまま起動すると `logs/` や PID などの所有者が崩れやすい。installer が owner/group を埋め込むのはその事故防止のため

### Blue/Green backend 切替

`POST /start` に `{"modelProfileId":"..."}` がある場合は、manifest の `backend` が `ACTIVE_LLM_BACKEND` より優先される。未指定時だけ従来互換として `ACTIVE_LLM_BACKEND=green|blue` を使う。

- `business_qwen36_27b_nvfp4`
  - blue / vLLM / `sakamakismile/Qwen3.6-27B-NVFP4` / alias `system-prod-primary` / text only
- `business_qwen38_flash_next_nvfp4`(2026-11-16 に無効化)
  - blue / pinned MiaAI-Lab Qwen3.8 Flash Next NVFP4 adapter / alias `system-prod-primary` / text + vision
- `business_glm53_flash_fp4_tp2`: blue / GLM-5.3-Flash-FP4 / 2台 TP2 / alias `system-prod-primary` / text + vision（[切替・ロールバック](../../docs/runbooks/dgx-system-prod-local-llm.md#glm53-flash-tp2)）
- `business_ornith_35b_nvfp4`
  - blue / vLLM / `sakamakismile/Ornith-1.0-35B-NVFP4` / alias `system-prod-primary` / text + vision（VLM smoke 後に有効化）
- `business_qwen35_35b_gguf`
  - green / llama.cpp / `Qwen3.5-35B-A3B-UD-Q4_K_XL.gguf` / alias `system-prod-primary`
- `qwen36_35b_uncensored`
  - green / llama.cpp / `Qwen3.6-35B-A3B-Uncensored-HauhauCS-Aggressive-Q8_K_P.gguf` / alias `system-prod-primary` / **text only**（私用テキスト向け・業務キオスク非対象）

manifest 例は [`model-registry.examples/`](./model-registry.examples/) に置いている。実機では各ディレクトリを `/srv/dgx/shared-models/registry/` へコピーし、HF 実体は `/srv/dgx/shared-models/hf/sakamakismile/<model>` へ寄せる。既存 HF cache は manifest の `currentStorageLocation` に残し、実ファイル移動は手動検証で実施する。

### manifest ストレージパスと UI 可視性

- **`storageLocation`**: 移行**先**（正規配置）。未移行なら存在しないことがある。
- **`currentStorageLocation`**: **現配置**。HF cache 利用時は **`/srv/dgx/system-prod/data/hf-cache/hub/models--<org>--<model>`**（**`hub/` 配下**）。`hub` を抜いたパスは実在チェックに失敗し、`status: unavailable` になる。
- **`profile_storage_available()`**（[`model_profiles.py`](./model_profiles.py)）: `currentStorageLocation` と `storageLocation` の **OR 存在チェック**。どちらか一方でもディレクトリがあれば `GET /system/model-profiles` では `available`。
- **管理 UI**: 業務復帰ドロップダウンは `businessOrchestrationEligible !== false` かつ `status === 'available'` の profile のみ（Pi5 は overview の `businessReturnSelectable` を正本）。`START_MODEL_PROFILE` 固定ボタンは別契約。manifest パスがずれると **API は複数件返るが UI は一部のみ**になり得る。切り分けは [KB-365 §storage availability](../../docs/archive/knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md#dgx-model-profile-storage-availability)。
- **`businessOrchestrationEligible`**（manifest・既定 `true`）: `false` の profile は業務復帰 orchestration では選択不可（例: `qwen36_35b_uncensored`）。
- **`runtimeProfile`**: profile 別の運用予算。vLLM は `vllm.gpuMemoryUtilization` / `maxModelLen` / `maxNumSeqs` / `quantization` / `disableCustomAllReduce` / `tensorParallelSize`、llama.cpp は `llamaCpp.ctxSize` / `parallel` / `nGpuLayers` を持つ。`0.65` は各 profile の known-good default であり、グローバル値ではない。
- **resource-state**: `control-server.py` は `/start` / `/stop` / `/stop-force` 後に `/srv/dgx/system-prod/state/dgx-resource-state.json` を更新する。`GET /system/resource-state` と `GET /system/model-profiles` の `resourceState` で、業務Pi5 UI と Private Pi5 直通 route が同じ owner/state を見られる。
- **業務 Qwen3.8 の実行確認の ssh**: `business_qwen38._run` は node2 への ssh を ControlMaster で使い回す(ソケットは `~/.ssh/dgx-mux`、`DGX_BUSINESS_SSH_CONTROL_DIR` で変更可、0700・本人所有でなければ素の ssh)。観測は毎回新しく取る。多重化経由で ssh 自体が失敗したらマスターを落として素の ssh で1回だけ再試行し、それも失敗なら従来どおり fail-closed。

```bash
TOKEN="$(cat /srv/dgx/system-prod/secrets/api-token)"
curl -sS -H "X-LLM-Token: ${TOKEN}" http://127.0.0.1:38081/system/model-profiles
curl -sS -H "X-LLM-Token: ${TOKEN}" http://127.0.0.1:38081/system/model-profile
curl -sS -H "X-LLM-Token: ${TOKEN}" http://127.0.0.1:38081/system/resource-state
curl -sS -X POST http://127.0.0.1:38081/start \
  -H "X-Runtime-Control-Token: $(cat /srv/dgx/system-prod/secrets/runtime-control-token)" \
  -H "Content-Type: application/json" \
  -d '{"modelProfileId":"business_qwen36_27b_nvfp4","reason":"manual_profile_smoke"}'
```

この構成では、Pi5 から見える契約はそのまま固定する。

- 外部入口: `38081`
- token: 既存の `api-token` / `runtime-control-token`
- model alias: `system-prod-primary`

したがって、Pi5 側は alias を変えずに、DGX 側だけで green / blue の backend を切り替えられる。

### Business Qwen3.8 Flash の段階導入

業務 Qwen3.8 FP8 TP2 の画像対応と、既定 off の `DGX_PRIVATE_SHARED_QWEN38_ENABLED` による
業務優先・交代制の共用、および DeepSeek V4.1 Flash 1214 の独立した共用フラグ
`DGX_PRIVATE_SHARED_DS41F_1214_ENABLED`（既定 off）と両 rank の照合条件は [運用正本](../../docs/runbooks/dgx-system-prod-local-llm.md#業務-glm--deepseek--qwen38-切替既定-off) を参照。

**2026-11-16 に重みを削除し、`business_qwen38_flash_next_nvfp4` は無効にした。以下の NVFP4 の導入・cache 準備・`/start` 手順は履歴として残すもので、今は使えない。**

`business_qwen38_flash_next_nvfp4` は既存 `business_qwen36_27b_nvfp4` を上書きせず、別 profile として追加する。DGX の live checkout は git 管理されていないため、通常の DGX 反映手順（この runbook の profile 反映節にある `scp` と、実機の control/gateway 管理方式に応じた再読込）で、次の runtime ファイルを `/srv/dgx/system-prod/bin/` へ配置する。

- `profile_launcher.py`
- `start-trtllm-server.sh`
- `qwen38-flash-next-adapter.sh`
- `prepare-qwen38-flash-next-cache.sh`

manifest は `/srv/dgx/shared-models/registry/business_qwen38_flash_next_nvfp4/manifest.json` に配置する。upstream recipe は [`MiaAI-Lab/Qwen3.8-Flash-Next-Single-DGX-Spark`](https://github.com/MiaAI-Lab/Qwen3.8-Flash-Next-Single-DGX-Spark) を `/srv/dgx/system-prod/third-party/qwen38-flash-next` に固定 revision `b8439110eec0230facbe4ddf0dffe01b8f769be0` で checkout し、`.env` は同じ実行ユーザーの管理下で `.env.sample` から作成する。`HF_TOKEN` はその remote `.env` にだけ置く。image は manifest の arm64 digest、model cache は Hub commit `925d7be6c14c6c9442ef83e8f05b5a3c39304f69` に固定する。

業務adapterは公開元b843の高速化を固定設定として有効化する。起動時に `ABLIT=0`、`BIND=127.0.0.1`、`MTP_DISABLE_BLOCK_DROP=1`、`CHAT_TEMPLATE=`（checkpoint標準template）、`MAMBA_SSM_CACHE_DTYPE=bfloat16`、`MTP_DRAFT_VOCAB=files/draft_vocab_en_code_47k.txt` を明示し、`BLUE_EXTRA_DOCKER_ARGS`（または互換の `TRTLLM_EXTRA_DOCKER_ARGS`）を維持したまま `-e VLLM_USE_V2_MODEL_RUNNER=1` を追加する。これによりBF16 SSM・reduced draft vocabulary・V2 model runnerを同じ固定model/image、max seq=1、GMU=0.71、KV target=16、HOST reserve=26、localhostの業務制約で使う。ABLIT、dynamic schedule、YaRN、compile mode変更は有効化しない。47kファイルはrecipeの `SCRIPT_DIR` 相対で解決されるため、recipe checkoutがb843であることをverifyしてから起動する。上流の起動行 `--host $BIND` はremote `.env` の `BIND` に関係なく `--host 127.0.0.1` へ書き換える。既存remote `.env`にこれらの設定があってもadapterの固定値を優先する。d038からb843への更新はPLE staging bufferの幅の修正（上流 `00300aa`、公表値は平均NLL 1.397→1.344）とMTP block dropの抑止（2ターン目TTFT短縮）を取り込むためで、model revisionとimage digestは変えない。既存PLE packed tableはそのまま使えるが、準備markerがrecipe revisionを含むため、recipe更新後に `prepare-ple` → `verify` を再実行する。不完全な固定snapshotは、通常起動と `prepare-ple` のどちらでも上流launcher実行前に停止する。

**起動短縮（instanttensor）**: 上流 [#82](https://github.com/MiaAI-Lab/Qwen3.8-Flash-Next-Single-DGX-Spark/issues/82) に従い、adapterは `--load-format instanttensor` で重みを読み、Tritonのカーネルキャッシュを `~/.cache/vllm/triton` に残す。パッケージは `prepare-qwen38-flash-next-cache.sh prepare-fast-load` が、sha256固定の `instanttensor` 0.2.0（cp312 aarch64 wheel）を固定imageの中で取得・照合し、`~/.cache/vllm/pylib/instanttensor-0.2.0` へ `--no-deps` で入れる。未配置なら従来のsafetensors読み込みのまま起動する（`BLUE_QWEN38_FAST_LOAD=0` でも同じ）。PLE offload workerは同じload configでcheckpoint全体をCPU側で読むため、instanttensorのままだと重みをGPUへ二重に載せてSparkがメモリ不足になる。起動のたびに上流が作り直す `files/ple_offload/worker.py` へ、launch直前に `qwen38_ple_loader_guard.py` でsafetensorsへ戻すガードを当てる（該当行が1か所でなければ起動しない）。2026-09-29の実測（b843、max seq=1、GMU=0.71）: start→/health 703秒 → 214秒（Tritonキャッシュ空）/ 163秒（2回目以降）。メイン重み 489秒 → 45秒、MTP重み 62秒 → 24秒、engine init 69秒 → 26秒。KVは約44万〜48万トークン（従来約50万）、起動中のNV_ERR_NO_MEMORYは1件（上流READMEの良性パターン）。

**MTP draft vocabulary**: `BLUE_QWEN38_DRAFT_VOCAB` で切り替える（既定は同梱の `qwen38-draft-vocab-ja-en-code-56k.txt`、上流の `files/draft_vocab_en_code_47k.txt` へ戻せる、`full` で248k全体）。日本語の応答では47kの採用率が低い（2026-09-29、日本語5問・temperature 0: 23.2 tok/s、draft採用率11.7%）。候補として、47kを丸ごと残して日本語の頻出9,089 idを足した `qwen38-draft-vocab-ja-en-code-56k.txt`（56,262 id）を同梱する。材料はこのリポジトリの `docs/**/*.md` と、業務モデル自身の日本語出力30件（重み20）で、上流 `files/build_draft_vocab_extend.py` を固定imageの中で実行して作った。既定を56kへ切り替え、実機で速度と採用率を47kと比べる。遅くなった場合は47kへ戻す。

Hermes の受入完了後、同じ実行ユーザーで `prepare-qwen38-flash-next-cache.sh plan` → `fetch` → `prepare-ple` → `verify` を順に実行する。`fetch` は固定 model revision を取得し、`prepare-ple` は upstream `start.sh --no-launch` による生成を行うため、いずれも明示的な変更操作である。verify が model shard、PLE artifact、upstream preparation marker、revision/image identity を確認してから、標準 DGX control route の `/start` に `modelProfileId=business_qwen38_flash_next_nvfp4` を渡して blue を切り替える。Pi5 は alias `system-prod-primary` を維持する。

切替に失敗した場合は新しい cache/PLE を削除せず、標準 control route で `business_qwen36_27b_nvfp4` を再選択する。Private Pi5 の playbook、Private keep-warm default、手動 Docker 操作はこの導入手順に含めない。

**blue ランタイムの温存（検証用）**: `ACTIVE_LLM_BACKEND=blue` のとき、`BLUE_LLM_RUNTIME_STOP_MODE=keep_warm`（または互換 `BLUE_LLM_RUNTIME_KEEP_WARM=true`）にすると `POST /stop` が**実 stop を実行せず** no-op になり、**vLLM の cold start を繰り返さない**。本番の常時占有方針は [docs/runbooks/dgx-system-prod-local-llm.md](../../docs/runbooks/dgx-system-prod-local-llm.md) および [ADR-20260427](../../docs/decisions/ADR-20260427-blue-llm-runtime-stop-policy.md) と併せて判断する。

### 単一アクティブ運用ガード（`DGX_LLM_SINGLE_ACTIVE_GUARD`）

- **概要**: `control-server.py` は既定で、`POST /start` の直前に **非アクティブ側（green/blue のもう一方）へ実 stop** を掛けてから、アクティブ側を起動する。これにより **両 backend が同時に GPU を占有する状態**をコード側で抑止する。
- **既定**: 未設定でも **有効**（`true`）。無効化する場合のみ `DGX_LLM_SINGLE_ACTIVE_GUARD=false` を `secrets/control-server.env` 等に明示する（検証環境で stop を片側だけ用意するとき等）。
- **配置**: ポリシー実装は [`dgx_llm_single_active_guard.py`](./dgx_llm_single_active_guard.py)。詳細と切替後チェックリストは Runbook「Blue/Green backend での安全な差し替え」を参照。

最小の確認コマンド（DGX 実機）:

```bash
sed -n '/^ACTIVE_LLM_BACKEND=/p' /srv/dgx/system-prod/secrets/control-server.env /srv/dgx/system-prod/secrets/gateway-server.env
TOKEN="$(cat /srv/dgx/system-prod/secrets/api-token)"
curl -sS -H "X-LLM-Token: ${TOKEN}" http://127.0.0.1:38081/v1/models
ss -ltnp | awk '/:38081|:38082|:38083|:39090|:38100/'
ps -eo pid,cmd | awk 'BEGIN{IGNORECASE=1} /llama-server|vllm|system-prod-trtllm/ {print}'
docker ps --format '{{.Names}}\t{{.Image}}\t{{.Status}}' | awk 'BEGIN{IGNORECASE=1} /system-prod|trtllm|vllm/ {print}'
```

systemd 用の最小例:

```dotenv
# /srv/dgx/system-prod/secrets/control-server.env
LLM_RUNTIME_CONTROL_TOKEN=replace-me
ACTIVE_LLM_BACKEND=blue
BLUE_SERVER_IMAGE=ghcr.io/aeon-7/vllm-spark-omni-q36:v1.2
BLUE_SERVER_PORT=38083
BLUE_SERVER_CONTAINER_PORT=8000
# BLUE_SERVER_ENTRYPOINT=bash
BLUE_MODEL_DIR=/srv/dgx/system-prod/data/hf-cache/hub/models--sakamakismile--Qwen3.6-27B-NVFP4
VLLM_GPU_MEMORY_UTILIZATION=0.65
VLLM_MAX_MODEL_LEN=8192
VLLM_MAX_NUM_SEQS=4
VLLM_MAX_NUM_BATCHED_TOKENS=16384
VLLM_KV_CACHE_DTYPE=fp8
VLLM_LANGUAGE_MODEL_ONLY=true
VLLM_QUANTIZATION=compressed-tensors
# BLUE_SERVER_COMMAND は通常空。start-trtllm-server.sh が vllm_command_builder.py で snapshot path を解決する。
BLUE_EXTRA_DOCKER_ARGS='--ipc host --ulimit memlock=-1 --ulimit stack=67108864'
```

```dotenv
# /srv/dgx/system-prod/secrets/gateway-server.env
LLM_SHARED_TOKEN=replace-me
LLM_RUNTIME_CONTROL_TOKEN=replace-me
ACTIVE_LLM_BACKEND=blue
GREEN_LLM_BASE_URL=http://127.0.0.1:38082
BLUE_LLM_BASE_URL=http://127.0.0.1:38083
```

この例のポイントは、**Pi5 から見える `38081` / token / alias を固定したまま**、DGX 内部だけで green / blue を切り替えることにある。

`TRTLLM_*` という env 名は歴史的な互換のため残しているだけで、blue backend の実体は TRT-LLM に限らない。`start-trtllm-server.sh` は **任意 image + 任意 command** を受けるため、Spark 向け `vLLM` + NVFP4 モデルを起動できる。`BLUE_SERVER_COMMAND` が空で `BLUE_MODEL_DIR` がある場合は、`vllm_command_builder.py` が `${BLUE_MODEL_DIR}/refs/main` から snapshot path を解決して `vllm serve` を生成する。profile 指定の blue 起動では legacy command を launcher が空上書きするため、既存 env に fallback command が残っていても manifest 側のモデルが優先される。image 既定 entrypoint が shell でない場合は、`BLUE_SERVER_ENTRYPOINT=bash` を併用する。

**Hermes `/task` 向けメモ（2026-06-05）**: repo id 直指定は HF metadata で失敗し得るため **snapshot path** を使う。現在は builder が `refs/main` を読んで snapshot path を生成する。トラブルシュート: [Runbook §blue 502](../../docs/runbooks/dgx-system-prod-local-llm.md#トラブルシュート--blue-backend-起動失敗--v1models-5022026-06-05) · [KB-366 §8.1](../../docs/knowledge-base/KB-366-dgx-spark-operational-understanding.md#81-blue-27b-起動失敗と-hermes-task-5022026-06-05)。

### Blue backend の優先順

- 既存 `Qwen3.6-27B-NVFP4` は blue backend の text-only known-good として維持する
- Ornith 追加時の到達点は **`business_ornith_35b_nvfp4` を blue backend として起動し、`system-prod-primary` alias で `/v1/models` と text / small image chat の疎通を取ること**
- 最初から DFlash や TRT-LLM を同時に持ち込まない
- まずは `vLLM` 単体で起動成立を確認し、その後に必要なら `z-lab/Qwen3.6-27B-DFlash` を追加する
- blue backend の起動確認が取れるまでは `ACTIVE_LLM_BACKEND=green` を維持し、内部 port `38083` を直接叩いて検証する

### 業務 lifecycle の上限と復旧

control と gateway には同じ値を設定する。秒数は正の有限値のみ。

| 環境変数 | 既定値（秒） | 対象 |
| --- | ---: | --- |
| `LLM_RUNTIME_COMMAND_TIMEOUT_SEC` | 120 | control の各コマンドの上限（request の残り予算以内）。超過時は同じ process group を停止して reap |
| `LLM_RUNTIME_REQUEST_BUDGET_SEC` | 360 | control の `/start`・`/stop`・`/stop-force` 全体の予算。lock 待ちと各コマンドで共有 |
| `LLM_RUNTIME_FORWARD_MARGIN_SEC` | 30 | gateway の `/start`・`/stop`・`/stop-force` 転送で request budget に足す余裕（既定の転送 timeout は 390 秒） |
| `BUSINESS_STATE_LOCK_TIMEOUT_SEC` | 30 | lifecycle の通常 lock 待ち |
| `BUSINESS_FORCE_STOP_DRAIN_SEC` | 30 | `/stop-force` の drain・排他 lock 待ち |
| `BUSINESS_REQUEST_MAX_LIFETIME_SEC` | 300 | gateway の業務リクエスト・stream 全体 |
| `BUSINESS_RESPONSE_WRITE_TIMEOUT_SEC` | 10 | gateway の業務レスポンス socket 書き込み |

`/stop-force` は期限付き `.drain` で新規リクエストを拒否する。期限内に reader が完了しなければ
`503 business_drain_timeout` を返し、稼働中の業務 runtime を維持する。期限切れの drain は新規受付を妨げない。
DeepSeek の launch marker は `pending` → `confirmed` の二段階。pending の停止後は両 rank の
container・GPU 解放・launcher・watchdog・listener を確認し、曖昧な状態では marker を保持する。
選択 state が欠落・破損していても `/stop-force` は両 backend を停止する。復旧用 state は
`failed` / `business_selection_recovery_required` となり、operator が正しい選択 state を復旧するまで `/start` を拒否する。

GLM の検査・readiness・業務転送は adapter と同じ `BLUE_CONTAINER_NAME` → `TRTLLM_CONTAINER_NAME`
→ `system-prod-trtllm`、`BLUE_SERVER_PORT` → `TRTLLM_SERVER_PORT` → `38083` を使用する。
container 名と port（1–65535）は検証する。`BLUE_LLM_BASE_URL` の通常転送契約は従来どおり。

## 優先順

- まずは **既存の `system-prod-primary` を単一 VLM endpoint として成立**させる
- 具体的には、現在の `Qwen3.5-35B-A3B-UD-Q4_K_XL.gguf` に **`mmproj` を足して** `text + image` の両入力を同じ alias で受ける
- Pi5 側は alias `system-prod-primary` を固定し、モデル差し替えは DGX 側だけで閉じる
- その構造が安定したあとに、必要なら `Qwen3.6` 系へ **1 対 1 で置き換える**

## 注意

- DGX 実機では `node` が未導入だったため、まずは `python3 ./control-server.py` を正とする
- tailnet 参加前の localhost smoke では `python3 ./gateway-server.py` で `38081` を再現できる
- 常駐は `systemd/` の unit（`dgx-llm-control` / `dgx-llm-gateway` / `dgx-llm-embedding`）を正とする。`@reboot` からの移行と戻し方は [runbook の systemd 移行節](../../docs/runbooks/dgx-system-prod-local-llm.md)
- この雛形は **実値なし** のテンプレートです。秘密は別ファイルで注入してください
- `DOCKER_BRIDGE_GATEWAY` は tailscale sidecar から見た host gateway を実機で確認して設定してください
- `photo_label` の vision 互換は、まず **現行 `Qwen3.5-35B` + `mmproj` の単体疎通**で確認する
- `/embed` を Ubuntu から DGX へ移したら、既存 gallery は **同一 embedding 空間ではなくなる**可能性があるため、Pi5 側で `pnpm backfill:photo-tool-gallery:prod` を再実行する前提で扱う
- どうしても現行 `Qwen3.5-35B` の VLM 化で詰まる場合に限り、別 VLM や別 provider を中間到達点として検討する
