---
title: トラブルシューティングナレッジベース - セキュリティ関連
tags: [トラブルシューティング, インフラ]
audience: [開発者, 運用者]
last-verified: 2026-03-30
related: [../index.md, ../../guides/deployment.md]
category: knowledge-base
update-frequency: medium
---

# トラブルシューティングナレッジベース - セキュリティ関連

**カテゴリ**: インフラ関連 > セキュリティ関連  
**件数**: 27件  
**索引**: [index.md](../index.md)

**個別KB（監査・是正）**:
- [KB-393](../KB-393-security-hardening-audit-2026-07.md): セキュリティ堅牢化監査（2026-07）
- [KB-415](../KB-415-ai-security-scan-2026-10.md): リポジトリ全体の AI セキュリティスキャンとアクセス制御修正（2026-10）
- [KB-416](../KB-416-outside-intrusion-resilience-2026-10.md): 外部侵入による業務停止リスクの低減（2026-10）
- [KB-417](../KB-417-security-audit-fixes-2026-10-10.md): 2026-10-10 監査の修正（ログ秘匿化・バックアップ経路・PIN カウンタ・依存更新）

セキュリティ対策と監視に関するトラブルシューティング情報

---

### [KB-317] Ubuntu LocalLLM を Tailscale sidecar + `tag:llm` で分離公開する

**状況**: Ubuntu PC は実験用途でも使い続けつつ、本システム専用の LocalLLM だけを **tailnet に安全に参加**させたい。既存の手動運用 `~/llama.cpp` + `--host 0.0.0.0 --port 8081` は残すが、業務系は完全分離したい。

**事象**:
- 既存の `llama-server` は **ホストOS直起動**で、`0.0.0.0:8081` のため LAN 到達範囲へそのまま待ち受けていた。
- Ubuntu ホスト全体を tailnet に載せると、実験用の他プロセスまで tailnet 側へ露出する恐れがある。
- `docker compose config` や `tailscale` コンテナの起動ログに **`TS_AUTHKEY` が展開表示**され、漏えい時は revoke が必要になる。
- `tailscale up --advertise-tags=tag:llm` 後に `TS_EXTRA_ARGS` へ同じタグ設定を残さないと、**`requires mentioning all non-default flags`** で再起動ループした。

**有効だった対策**:
- ✅ **専用ユーザー/専用領域**を分離（`localllm`、`/home/localllm/local-llm-system`）
- ✅ **モデル実体も専用コピー**へ分離し、既存ユーザーのホームを直接読ませない
- ✅ **Tailscale sidecar + `network_mode: service:tailscale`** で `llama-server` / `nginx` を 1 ノード化
- ✅ 推論本体は **`127.0.0.1:38082`**、tailnet 入口は **`38081`** のみへ分離
- ✅ `nginx` で **`X-LLM-Token`** を検査し、認証なしは **403**
- ✅ Tailscale ACL を **`tag:server -> tag:llm: tcp:38081` のみ**にし、Pi5 以外からの直接到達を禁止

**実装のポイント**:
- tailnet ノード名: `ubuntu-local-llm-system`
- tailnet IP（2026-03-28時点）: `<Ubuntu LocalLLM の Tailscale IP>`
- タグ: `tag:llm`
- 入口: `nginx:38081`
- 内部推論: `llama-server:38082`
- 既存の実験用 `~/llama.cpp` / `8081` は **別系統として維持**
- Pi5 API 側の入口: `GET /api/system/local-llm/status` / `POST /api/system/local-llm/chat/completions`
- Pi5 API は **`Authorization: Bearer ...`** を受け、Ubuntu 側には **`X-LLM-Token`** を付けて代理呼び出しする
- Pi5 API の返り値は upstream の生JSONではなく、`model` / `content` / `finishReason` / `usage` に正規化する

**学んだこと / 再発防止**:
- live secret 入りの状態で **`docker compose config` を実行しない**
- auth key は **参加後に revoke + ローカル削除** し、平常運用では残さない
- `tailscale up` で追加した **非デフォルト設定は `TS_EXTRA_ARGS` にも永続化**する
- 実験用ポートと業務用ポートは **分ける**（今回は `8081` と `38081`）
- Mac から Ubuntu LocalLLM へ直接 `curl` しても、ACL 上 **`tag:server -> tag:llm` のみ許可**なので到達しない。最終確認は **Pi5 API 経由**で行う
- Mac ローカルの Docker 検証では、本番用 `docker-compose.server.yml` の `/opt/...` bind mount をそのまま使わず、**`docker-compose.mac-local.override.yml`** でワークスペース配下 `.docker/local/` へ逃がす
- Pi5 **本番 API コンテナ**に `LOCAL_LLM_*` が入らないときは、Ubuntu 側より先に **Docker Compose の `env_file` 経路**を疑う（`apps/api/.env` のみ更新では届かないことがある。詳細は [KB-318](./ansible-deployment.md#kb-318-pi5-local-llm-via-docker-env)）
- **オンデマンド制御の入口も `38081` に同居**させる。tailnet IP `<Ubuntu LocalLLM の Tailscale IP>` は Ubuntu ホストそのものではなく **`local-llm-system` の sidecar** なので、Pi5 からホスト nginx の `39091` を直接叩く設計は不整合になりやすい
- `compose-nginx-1` で `${LLM_RUNTIME_CONTROL_TOKEN}` を使うなら、`compose.yaml` の nginx `envsubst` 対象に **`LLM_RUNTIME_CONTROL_TOKEN`** を入れないと **`unknown "llm_runtime_control_token" variable`** で再起動ループする
- `network_mode: service:tailscale` の nginx からホスト側 `control-server.mjs` を叩くとき、`127.0.0.1` は **コンテナ自身**を指す。`control-server.mjs` は **`0.0.0.0:39090`** で待受し、nginx は **Docker bridge gateway**（例: `172.19.0.1`）へ `proxy_pass` する

**関連ファイル**:
- `/home/localllm/local-llm-system/compose/compose.yaml`
- `/home/localllm/local-llm-system/config/nginx/default.conf.template`
- `/home/localllm/local-llm-system/config/runtime.env`
- `/home/localllm/.config/local-llm-system/api-token`
- `apps/api/src/plugins/local-llm-gateway.ts`
- `apps/api/src/routes/system/local-llm.ts`
- `apps/api/src/services/system/local-llm-proxy.service.ts`
- `infrastructure/docker/docker-compose.mac-local.override.yml`
- `infrastructure/ansible/templates/docker.env.j2`（Pi5 API 向け `LOCAL_LLM_*` の実効出力先。理由は [KB-318](./ansible-deployment.md#kb-318-pi5-local-llm-via-docker-env)）
- `docs/runbooks/local-llm-tailscale-sidecar.md`
- `docs/security/tailscale-policy.md`
- `docs/security/system-inventory.md`
- `docs/decisions/ADR-20260328-ubuntu-local-llm-tailnet-sidecar.md`

---

### [KB-357] DGX（`tag:llm`）への制御層ファイル反映と Tailscale / SSH 経路

**状況**: リポジトリの `scripts/dgx-local-llm-system/`（例: `control-server.py` + 同梱 `runtime_stop_policy.py`）を DGX 本番パス `/srv/dgx/system-prod/bin/` へ反映する必要がある。通常の allowlist は **`tag:server -> tag:llm: tcp:38081`** のみであり、**API 疎通と「ホストへ SSH で配置」は別問題**である。

**事象・切り分け**:
- **Mac (`tag:admin`) から `<DGX Spark の Tailscale IP>:38081` が timeout**: ACL 上 **想定どおり**（`tag:admin -> tag:llm` は閉じている）。`tailscale status` に DGX が出ない場合は、**制御プレーン未同期**（`offline` / network map 未受信）も疑う → Tailscale の再接続や端末側のオン/オフを試す。
- **Pi5 (`tag:server`) から `:38081` は通るが `:22` が timeout**: 既定の grants では **Pi5→DGX の SSH が許可されていない**ため。**一時的に** `tag:server -> tag:llm` に `tcp:22` を足し、作業後に **元に戻す**（台帳: [tailscale-policy.md](../../security/tailscale-policy.md)）。
- **`:22` が開いても `Permission denied`**: 経路はあるが **DGX 側 `authorized_keys` に Pi5 / 運用端末の公開鍵がない**。LAN 上の DGX（例: `<DGX Spark 1 の LAN IP>`）へ既存鍵（例: `~/.ssh/id_ed25519_raspi`）で入れる場合は、**同じ鍵を `ubudgxkoushi@<DGX Spark の Tailscale IP>` 側にも登録**する必要がある（tailnet 越しのユーザーは環境に合わせる）。
- **運用端末では SSH 成功するのに AI 実行環境だけ失敗**: AI 側は通常 `BatchMode`（非対話）で走るため、**パスワード入力前提の経路は使えない**。AI 側が提示する公開鍵を DGX `authorized_keys` に追加し、`ssh -o BatchMode=yes ...` で疎通確認する。
- **反映後 `GET /v1/models` が `502` / `Connection reset`**: 多くは **vLLM（blue）の cold start**（重み load・`torch.compile`・FlashInfer autotune 等）で、**`docker logs system-prod-trtllm` が `Application startup complete` まで待つ**。`/healthz` だけ早くても推論系は未 ready になり得る。

**2026-04-27 実施した手順（要約）**:
1. 必要なら一時 grant: `{"src":["tag:server"],"dst":["tag:llm"],"ip":["tcp:22"]}` → 作業完了後 **削除**。
2. 運用端末 → DGX（LAN または上記 SSH が通る経路）で `/srv/dgx/system-prod/bin` に `control-server.py` / `runtime_stop_policy.py` / `start-control-server.sh` 等を配置（旧版は `backup-YYYYMMDD-...` へ退避）。
3. `start-control-server.sh` 相当で **control プロセスを再起動**（PID 管理のため **kill してから起動**が安全）。
4. 検証: `127.0.0.1:39090` に `X-Runtime-Control-Token` 付き `GET /healthz` → `ok`。Pi5 から `http://<DGX Spark の Tailscale IP>:38081/healthz` と、トークン付き `GET /v1/models`。blue かつ `BLUE_LLM_RUNTIME_KEEP_WARM=true`（または `BLUE_LLM_RUNTIME_STOP_MODE=keep_warm`）のとき **`POST /stop` 後も** `v1/models` が生存し、コンテナが落ちなければ **keep-warm no-op** が有効。

**学んだこと / 再発防止**:
- `control-server.py` は **`runtime_stop_policy.py` 同梱**が必須。片方だけ配置すると import 失敗。
- チャットの最小疎通では `chat_template_kwargs: { "enable_thinking": false }` を付けないと **`message.content` が空**になりやすい（vLLM / Qwen3.6 系の既知挙動と整合）。
- 運用方針の正本: [dgx-system-prod-local-llm.md](../../runbooks/dgx-system-prod-local-llm.md)・[ADR-20260427-blue-llm-runtime-stop-policy.md](../../decisions/ADR-20260427-blue-llm-runtime-stop-policy.md)。
- ホスト名（例: `gx10-5ef3`）が端末ごとに引けない場合がある。**最初は tailnet IP（`100.x.x.x`）を正本**として扱い、必要ならローカル `~/.ssh/config` へ alias を追加する。

**関連**:
- [tailscale-policy.md](../../security/tailscale-policy.md)
- [dgx-system-prod-local-llm.md](../../runbooks/dgx-system-prod-local-llm.md)

---

### [KB-309] GitHub 開発者アカウントの衛生チェック（ForceMemo / GlassWorm 系サプライチェーン対策）

**状況**: 2026-03 時点で公開されている調査（例: StepSecurity の ForceMemo、GlassWorm 系 VS Code / Cursor 拡張経由のトークン窃取）を踏まえ、**本リポジトリのメンテナ**が実施した予防的確認と、その後のトラブルシュート要点を記録する。

**背景（要約）**:
- **侵入の典型**: 悪意あるエディタ拡張等から **GitHub トークン**が窃取され、アカウントが乗っ取られる。
- **ForceMemo 系の特徴（報告ベース）**: デフォルトブランチへの **force-push**、末尾への **難読化 Python**（`setup.py` / `main.py` 等）、**author 日付を偽装**しつつ **committer** で改ざんが露呈するケース、オンチェーン **Solana memo** 経由の C2 など。
- **検索用 IOC（報告例）**: 変数名 `lzcdrtfxyqiplpd`（GitHub Code Search で既知侵害の横断調査に使われる）。

**本プロジェクトでの実施結果（2026-03-20 時点）**:
1. **2FA**: GitHub アカウントで **二要素認証（認証アプリ）を有効化**。リカバリコードはオフライン保管。
2. **PAT**: **Classic** / **Fine-grained** とも、**期限切れトークンを削除**（実運用上は既に失効済み）。今後は用途が明確なものだけを **最小権限・期限付き**で再発行する方針。
3. **セッション**: `https://github.com/settings/sessions` で一覧確認。**同一 IP の複数 active** はブラウザ/クライアント別セッションで起こり得るため、国・端末が不審なものだけを失効。
4. **SSH keys**: 登録は **1 本のみ**で、用途と一致を確認。
5. **GPG**: 署名未運用のため **鍵なし**（Vigilant mode は任意）。
6. **Cursor 拡張**: インストール済みは **日本語 Language Pack のみ**（拡張表面は最小）。
7. **リポジトリ調査（ローカルクローン）**: マーカー文字列 `lzcdrtfxyqiplpd` **ヒットなし**。`git push --dry-run` で **認証成功**（期限切れ PAT 削除後も **GitHub CLI / OS 資格情報**側の認証が有効な構成）。

**トラブルシューティング**:
| 症状 | 確認・対処 |
|------|------------|
| 2FA 後に `git push` が失敗 | HTTPS で **アカウントパスワード**を使っていた場合は不可。**PAT** 再発行、`gh auth login`、または **SSH** へ切替。 |
| 期限切れ PAT を消したら push できない | `gh auth status` を確認。必要なら `gh auth login`。CI やスクリプトに貼っていた PAT は **該当 Secrets も更新**。 |
| 履歴が「見た目変わらない」のにコード末尾が増えている | `git log` で **author date と committer date の大きな乖離**、committer が `null` 等の報告あり。疑わしければ **直近のデフォルトブランチとタグ/リリース**を再確認し、GitHub Security / メンテナに連絡。 |
| 依存インストールで怪しいネットワーク | `setup.py` 実行で **Solana RPC** や **nodejs.org への異常 DL** が混ざる報告あり。CI では egress 制限・監査（例: allowlist）を検討。 |

**参考（外部・一次に近い調査）**:
- [StepSecurity: ForceMemo](https://www.stepsecurity.io/blog/forcememo-hundreds-of-github-python-repos-compromised-via-account-takeover-and-force-push)
- [Truesec: GlassWorm](https://www.truesec.com/hub/blog/glassworm-self-propagating-vscode-extension)
- [GitHub Blog: supply chain hardening（一般対策）](https://github.blog/security-2/supply-chain-security/strengthening-supply-chain-security-preparing-for-the-next-malware-campaign/)

**再発防止（運用）**:
- メンテナは **四半期に一度**、上記 1〜5 を棚卸し（拡張は随時）。
- **`pip install git+https://github.com/...`** 利用時は、**デフォルトブランチの差分**を人間が確認するか、タグ/リリース固定を優先。

---

### [KB-259] 本番JWT秘密鍵のFail-fast化とkioskレート制限のRedis共有化

**EXEC_PLAN.md参照**: コード品質改善フェーズ4後続（2026-02-13）

**事象**:
- `NODE_ENV=production`でもJWT秘密鍵が未設定・弱値のまま起動し得る状態だった
- `/api/kiosk/*` はグローバルレート制限の広い除外に含まれており、共有IP環境で制御が粗かった

**要因**:
1. 環境変数スキーマが開発互換のデフォルト値を本番でも許容していた
2. kiosk専用のレート制御がインメモリMapで、複数プロセス/将来の水平分散で一貫性が保てない

**有効だった対策**:
- ✅ `apps/api/src/config/env.ts` に本番限定Fail-fastを追加（弱いJWT秘密鍵は起動時に拒否）
- ✅ kioskレート制限をサービス層へ抽出し、`RateLimiterStore`を導入
- ✅ Redis利用時は共有カウンタ、障害時はInMemoryフォールバックで可用性を維持
- ✅ `apps/api/src/plugins/rate-limit.ts` で `/api/kiosk` 一括除外を廃止し、`support/power`のみ個別制御へ整理

**実装のポイント**:
- **秘密鍵強度**: 最小長（32文字）+ 弱いパターン（`change-me`, `dev-`, `test-`等）を禁止
- **キー粒度**: `kiosk:{scope}:{clientKey}:{ip}` でカウントし、同一IP配下でも端末キー単位で制御
- **依存分離**: `routes -> services/security -> infra(store)` の方向を維持

**運用設定（追加）**:
- クライアントIPは Fastify の `trustProxy: trustImmediateProxy`（`hop === 0`、5.12.5では数値指定が無効なため1段を関数で指定） と API 宛て Caddy の `header_up X-Forwarded-For {remote_host}` で直前1段から取得し、ログイン・PIN試行をIP別に計数する。内部APIのlocalhost判定はソケットIPを維持する。
- `/storage/thumbnails/*` の gateway → slot → API 経路ではIPがgatewayになる（レート制限対象外）。API直結では転送ヘッダーを偽装できるため、この信頼境界はCaddy経由が前提。
- `RATE_LIMIT_REDIS_URL`（任意）: 設定時はRedis共有レート制限を使用
- `KIOSK_SUPPORT_RATE_LIMIT_MAX`, `KIOSK_SUPPORT_RATE_LIMIT_WINDOW_MS`
- `KIOSK_POWER_RATE_LIMIT_MAX`, `KIOSK_POWER_RATE_LIMIT_WINDOW_MS`

**再発防止**:
- 本番用シークレットをデプロイ前チェックに追加（未設定・弱値を禁止）
- kiosk系新規エンドポイントは「グローバル制限 + 端末単位制限」の二層方針で統一

**関連ファイル**:
- `apps/api/src/config/env.ts`
- `apps/api/src/services/security/rate-limiter-store.ts`
- `apps/api/src/services/security/kiosk-rate-limit.service.ts`
- `apps/api/src/plugins/rate-limit.ts`
- `apps/api/src/routes/kiosk/shared.ts`
- `apps/api/src/routes/kiosk/support.ts`
- `apps/api/src/routes/kiosk/power.ts`
- `apps/api/src/routes/backup/config-write.ts`
- `apps/api/src/routes/backup/oauth.ts`
- `apps/api/src/routes/gmail/oauth.ts`

---

### [KB-071] Tailscale導入とSSH接続設定

**⚠️ 更新（2026-01-30）**: 本KBの結論は [ADR-20260130-tailscale-primary-operations](../../decisions/ADR-20260130-tailscale-primary-operations.md) により**置き換え**られました。現在の正本は「Tailscale主（通常運用）、localは緊急時のみ」です。

**EXEC_PLAN.md参照**: Phase 2（旧: メンテナンス時の安全化/Tailscale導入, 2025-12-04）、[security-hardening-execplan.md](../../plans/security-hardening-execplan.md)

**事象**: 
- メンテナンス時にインターネット経由でAnsible実行・GitHubからpullする際、SSHポートをインターネットに公開する必要がある
- 動的IPアドレスで接続が不安定になる可能性がある
- 自宅と会社の両方から接続する際、IPアドレスが異なる

**要因**: 
1. **VPNの未導入**: TailscaleなどのVPNが導入されていなかった
2. **SSHポートの公開**: SSHポート（22）をインターネットに公開する必要があった
3. **動的IPの問題**: 動的IPアドレスで接続が不安定になる可能性がある

**試行した対策**: 
- [試行1] 固定IPアドレスを取得 → **失敗**（コストが高い、設定が複雑）
- [試行2] ポート転送を設定 → **失敗**（セキュリティリスクがある）

**有効だった対策**: 
- ✅ **解決済み**（2025-12-04）:
  1. Tailscaleアカウントを作成（無料プランで100デバイスまで利用可能）
  2. MacにTailscaleクライアントをインストール・認証
  3. Pi5、Pi4、Pi3にTailscaleクライアントをインストール
  4. 各デバイスで`sudo tailscale up`を実行して認証
  5. Tailscale IPアドレスを`group_vars/all.yml`に設定
  6. Mac側の`~/.ssh/config`に2つの接続設定を追加:
     - `raspi5-tailscale`: 通常運用（Tailscale経由 `<Pi5 の Tailscale IP>`）
     - `raspi5-local`: 緊急時のみ（ローカルネットワーク `<Pi5 の LAN IP>`）
  7. Ansibleタスク（`roles/common/tasks/tailscale.yml`）を作成し、自動インストール可能にする

**実装の詳細**:
- Tailscaleインストール:
  - Pi5: `curl -fsSL https://tailscale.com/install.sh | sh`
  - Pi4: Pi5経由でSSH接続してインストール
  - Pi3: Pi5経由でSSH接続してインストール（サイネージサービスを停止してから実行）
- Tailscale認証:
  - 各デバイスで`sudo tailscale up`を実行
  - 認証URLが表示されるので、Macのブラウザで開いて承認
  - `tailscale status`でIPアドレスを確認
- SSH接続設定:
  - `~/.ssh/config`に`raspi5-local`と`raspi5-tailscale`を追加
  - `IdentityFile`に正しいSSH鍵（`id_ed25519`）を指定
  - `StrictHostKeyChecking no`でホストキーチェックを無効化（初回接続時）

**学んだこと**: 
- Tailscaleは無料で利用でき、設定が簡単
- WireGuardベースで暗号化が強固
- 動的IPアドレスでも固定IPのように接続可能
- SSHポートをインターネットに公開する必要がない
- **Tailscaleを通常運用の標準**とし、**localは緊急時のみ**に限定するのが適切
- Pi3はリソースが限られているため、サイネージサービスを停止してからインストールする必要がある

**解決状況**: ✅ **解決済み**（2025-12-04）

**関連ファイル**: 
- `infrastructure/ansible/group_vars/all.yml`
- `infrastructure/ansible/roles/common/tasks/tailscale.yml`
- `infrastructure/ansible/roles/common/tasks/main.yml`
- `~/.ssh/config`（Mac側）
- `docs/security/requirements.md`
- `docs/plans/security-hardening-execplan.md`

---

---

### [KB-072] Pi5のUFW適用とHTTPSリダイレクト強化

**EXEC_PLAN.md参照**: Phase 4 通常運用時のセキュリティ対策（2025-12-05）

**事象**: 
- Pi5のポート80/443/22以外も開放されており、SSHがインターネット側から到達可能だった
- HTTPアクセスがそのまま提供され、HTTPS強制が徹底されていなかった

**要因**: 
1. UFWが未導入で、iptablesのデフォルト許可状態だった
2. HTTP→HTTPSリダイレクトはCaddyfile.localに存在したが、設定がコード化されておらず再現性が低かった

**試行した対策**: 
- [試行1] iptablesで手動設定 → **失敗**（再起動で消える、Ansible未管理）
- [試行2] Caddyでヘッダー追加のみ → **部分的成功**（HTTPSは使用できるがHTTPが残る）

**有効だった対策**: 
- ✅ UFWをAnsibleで導入し、デフォルトdeny/allow構成に設定
- ✅ HTTP(S)のみ許可、SSHはローカルLANとTailscaleのサブネットからのみ許可
- ✅ Caddyfile（dev/local/production）にHTTP→HTTPSリダイレクトとセキュリティヘッダーを明記
- ✅ `docker-compose.server.yml`で`/var/log/caddy`をホストにマウントして設定を一元化

**学んだこと**: 
- 工場LANとTailscaleネットワークだけを明示的に許可する事で、SSH暴露を避けられる
- WebサーバーのHTTPSリダイレクトはCaddyレイヤーで完結させるとシンプル
- ファイアウォールとリバースプロキシの設定はAnsible管理に統一しておくと再現性が高い

**関連ファイル**: 
- `infrastructure/ansible/group_vars/all.yml`
- `infrastructure/ansible/roles/server/tasks/security.yml`
- `infrastructure/docker/Caddyfile*`
- `infrastructure/docker/docker-compose.server.yml`
- `docs/security/requirements.md`

---

---

### [KB-073] Caddyアクセスログとfail2ban（SSH/HTTP）の連携

**EXEC_PLAN.md参照**: Phase 4 通常運用時のセキュリティ対策（2025-12-05）

**事象**: 
- fail2banでHTTP/APIの不正アクセスを検知したかったが、Caddyのログがstdoutのみで参照できない
- SSHブルートフォースも検知できていなかった

**要因**: 
1. Caddyコンテナのログがファイルに出力されておらず、ホスト上でfail2banが読めない
2. fail2banのjail/filterが未構成

**試行した対策**: 
- [試行1] docker logsをfail2banで読み込む → **失敗**（ファイルではないため不可）
- [試行2] journalctlでCaddyログを拾う → **失敗**（コンテナがjournaldに書き込んでいない）

**有効だった対策**: 
- ✅ `/var/log/caddy`をホストで作成し、コンテナにマウント
- ✅ Caddyの`log`ディレクティブでCLF形式をファイル出力
- ✅ fail2banに`factory.conf`（sshd + caddy-http-auth）と専用filterを追加
- ✅ Ansibleでテンプレート化し、サービス再起動まで自動化

**学んだこと**: 
- fail2banは標準でCLF（common log format）を解析できるため、CaddyでもCLFを採用すると流用しやすい
- コンテナのセキュリティログはホストへバインドマウントし、OS側ツールと連携させると管理が単純化する
- SSH/HTTP双方の閾値をAnsible変数化しておくと、リスクレベルに応じた調整が容易

**関連ファイル**: 
- `infrastructure/ansible/roles/server/tasks/security.yml`
- `infrastructure/ansible/templates/fail2ban.local.j2`
- `infrastructure/ansible/templates/fail2ban-filter-caddy-http.conf.j2`
- `infrastructure/docker/Caddyfile*`
- `docs/plans/security-hardening-execplan.md`

---

### [KB-074] Pi5のマルウェアスキャン自動化（ClamAV/Trivy/rkhunter）

**EXEC_PLAN.md参照**: Phase 5 マルウェア対策（2025-12-05）

**事象**: 
- Pi5にウイルス/ルートキット検知の仕組みがなく、感染を検知できない
- スキャンログが分散し、監視フェーズで再利用しづらかった

**有効だった対策**: 
- ✅ ClamAV/Trivy/rkhunterをAnsibleで導入し、`/usr/local/bin/*-scan.sh`を配置
- ✅ 03:00/03:30/04:00のcronで夜間スキャンを自動化し、ログを`/var/log/{clamav,trivy,rkhunter}`へ集約（2026-12-23に23:30からの1本へ変更。下の項目）
- ✅ TrivyはGitHub公式ARM64 `.deb`をダウンロードしてdpkgでインストール（APTリポジトリが無いため）

**学んだこと**: 
- Debian bookworm系ではTrivyのAPTパッケージが提供されていないため、公式リリースを直接導入するのが確実
- `freshclam`デーモンに任せれば手動`freshclam`は不要で、ログロックエラーも避けられる
- 2026-10-17: 夜間スキャン（03:00〜04:17）がDBバックアップと同じUSB SSDを奪い合い、キオスクの応答が10秒を超えていた。Pi5の`/dev/sda`は`mq-deadline`で`ionice`が効かないため、各スキャンスクリプトはスキャン本体を`systemd-run --scope`（cgroup v2の`io.max`、スケジューラに依存しない）で読み書き各`security_scan_io_bandwidth_max`（既定30MB/秒、`security_scan_io_device`の裏のディスク）に制限し、`nice -n 19`で動かす。systemdが無い環境では`nice`だけ。ClamAVは14GBを約77分（平均3MB/秒）で読むので、上限で延びるのは瞬間的な読み込みの山だけ。`/opt/backups`はClamAV対象のまま。標準ローリング更新はserverロールを通らず`malware.yml`も当たらないため([届かない変更の一覧](../../guides/deployment.md#標準の反映で届かない変更))、スキャンスクリプト・cron・`security_scan_*`を変えたときは、Pi5のcheckoutが対象コミットになった後に`ansible-playbook -i inventory.yml playbooks/prepare-pi5-security-scans.yml --limit raspberrypi5 --check --diff`で差分を確かめてから`--check --diff`を外して当てる
- 2026-11-14: Pi5の`clamav-daemon`(clamd)を停止・無効化した。日次・週次のスキャンはどちらも`clamscan`を直接使い、clamdに接続する処理は無かった。clamdは定義ファイル約1GBを常駐させ、ほぼ全量がzramのスワップに出ていた(実メモリで約250MB)。`clamav-freshclam`は残す。あわせて、手で置かれていた`/etc/cron.d/clamav-weekly`と`/usr/local/bin/clamav-weekly-scan.sh`(日曜03:00、日次と同じ時刻に日次対象の一部を低優先度なしで約71分スキャン)を削除した。反映は上と同じく`prepare-pi5-security-scans.yml`で当てる
- 2026-12-23: 4つの別々のcron(03:00/03:30/04:00/04:00)をやめ、23:30 JSTからcron 1本(`Nightly security scans`)で順に流す。前が失敗や検出でも次へ進み、`flock`で二重起動しない。最初の夜は 2026-12-23 23:30:02 開始、2026-12-24 01:32:46 JST 終了(約123分)。02:00からの控えの前に終えるため。手で置かれた日曜04:00の`/etc/cron.d/trivy-weekly`と`trivy-weekly-scan.sh`は日次と重なるので消した。logrotateは00:00〜01:00 JSTに動くため、検査中に回って開始行と終了行が別ファイルに分かれても、夜のレビューの収集が対にして読めるようにした。検査スクリプトも、始めたときのログを開いたまま読み返すので、回っても検出の通知が抜けない。`clamav-scan.log`は今logrotateの対象外。標準反映で届く。2026-12-24: Trivy の検出の読み取りを今の表示に合わせ、イメージ検査は検出があっても全部のイメージを見て完了の行を残す。

- Pi5はrkhunterから`dpkg --verify`へ移行。検査直前の`--propupd`で基準を作り直すとプログラムの改ざんを検知できず、rkhunterの開発も2018年で停止しているため。Pi4キオスクも週次（日曜02:30）のパッケージ整合性確認へ移行し、rkhunterを削除する。
- 正常な管理者編集やOSイメージ調整は、内容と由来を確認してから`group_vars/all.yml`と`group_vars/staging.yml`の`package_integrity_allowed_paths`へ絶対パスを追加する。完全一致のみ除外し、ワイルドカードは使わない。
- 検査は`package-integrity-scan.sh`で実行し、差分・実行エラーは既存のアラートファイルへ、ログは夜間セキュリティレビューへ渡す。
- 標準ローリング更新は`kiosk/tasks/security.yml`を実行しないため、PR #2378だけでは既存キオスクの置換が配布されなかった。共通タスク`kiosk/tasks/package-integrity.yml`をフル構築と`release_kiosk`から呼び、標準更新ではヘルス確認後に`terminal_release_mode: full`で適用する。適用失敗は警告として報告し、アプリのロールバック対象にしない。タスクとスキャン・logrotateテンプレートはCIのPi4配布対象に登録する。
- Pi4の週次ClamAVエラーは、存在しないスキャン先・未更新DB・標準更新が`security.yml`を飛ばすことが原因。対象を`/home`・`/tmp`・`/var/tmp`・`/usr/local/bin`へ変更し、共通`kiosk/tasks/clamav.yml`を標準更新からも適用する。freshclamサービスは停止・無効化し、週次スキャン直前だけ低優先度・15分制限で更新する（更新失敗時も既存DBで続行、欠落パスは除外）。
- キオスクのみNetworkManager設定を追加除外し、`/etc/sudoers.d/010_pi-nopasswd`はログインユーザーの初期設定と末尾改行まで完全一致する場合だけ除外する。
- `generate-alert.sh`は複数行の詳細をJSONエスケープし、同秒の通知には連番を付ける。従来は複数行の通知が不正JSONとなり、取り込み時に捨てられていた。

**関連ファイル**: 
- `infrastructure/ansible/roles/server/tasks/malware.yml`
- `infrastructure/ansible/templates/clamav-scan.sh.j2`
- `infrastructure/ansible/templates/trivy-scan.sh.j2`
- `infrastructure/ansible/templates/package-integrity-scan.sh.j2`
- `docs/security/requirements.md`
- `docs/plans/security-hardening-execplan.md`

---

---

### [KB-075] Pi4キオスクの軽量マルウェア対策

**EXEC_PLAN.md参照**: Phase 5 マルウェア対策（2025-12-05）

**事象**: 
- Pi4（キオスク）はリソースが限られており、Pi5と同じ対象・頻度でスキャンするとUIレスポンスが低下する

**有効だった対策**: 
- ✅ ClamAVとrkhunterのみを導入し、対象を`/opt/RaspberryPiSystem_002/storage`に限定
- ✅ 週1回（日曜02:00開始）のcronを設定し、低負荷時間帯だけスキャン
- ✅ Pi5と同じスクリプト/ログ命名に揃え、監視・アラートの共通化を容易にした

**学んだこと**: 
- リソースが限られた端末では、対象フォルダと頻度を絞ることでセキュリティとUXの両立が可能
- Pi5を経由したscp→sshの配布フローを整備すると、再デプロイが容易になる

**関連ファイル**: 
- `infrastructure/ansible/roles/kiosk/tasks/security.yml`
- `infrastructure/ansible/templates/clamav-scan.sh.j2`
- `infrastructure/ansible/templates/rkhunter-scan.sh.j2`（削除済み。rkhunterは撤去済みで、後継は `infrastructure/ansible/templates/package-integrity-scan.sh.j2`。KB-074参照）
- `docs/security/requirements.md`
- `docs/plans/security-hardening-execplan.md`

---

---

### [KB-076] fail2ban連携のセキュリティ監視タイマー

**EXEC_PLAN.md参照**: Phase 6 監視・アラート（2025-12-05）

**事象**: 
- ローカル運用では外部通知サービス（Slack等）が使えず、fail2banログを目視しないと侵入試行に気付けない
- 既存の`alerts/`ファイルベース通知と連携できていなかった

**有効だった対策**: 
- ✅ `/usr/local/bin/security-monitor.sh`を追加し、fail2banログのBan行を15分間隔で走査
- ✅ systemd timer（`security-monitor.timer`）で常時起動し、stateファイルで重複通知を防止
- ✅ Banイベントを検知すると`generate-alert.sh`を呼び、管理コンソールのアラートバナーへ自動表示

**学んだこと**: 
- 初回実行時は既存ログを基準化してから監視を開始しないと、過去のBanが大量通知になる
- `logger`タグを付与しておくと、journalctlでも監視スクリプトの動作状況を追跡しやすい

**関連ファイル**: 
- `infrastructure/ansible/templates/security-monitor.sh.j2`
- `infrastructure/ansible/templates/security-monitor.service.j2`
- `infrastructure/ansible/templates/security-monitor.timer.j2`
- `infrastructure/ansible/roles/server/tasks/monitoring.yml`
- `docs/security/requirements.md`
- `docs/plans/security-hardening-execplan.md`

---

---

### [KB-177] `ports-unexpected` が15分おきに発生し続ける（Pi5の不要ポート露出/監視ノイズ）

**EXEC_PLAN.md参照**: 2026-01-18（ポート露出削減 + `security-monitor` 改善）

**事象**:
- 管理コンソール（`/admin`）に **同一内容の `ports-unexpected`** が15分間隔で出続ける
- 例: `許可されていないLISTENポートを検出: 111 25 ... 5353 ... 631 ... 5900 ...` のように、OS/常駐サービス由来のポートが混在してノイズ化

**調査（再現/確認コマンド）**:
- Pi5上でLISTEN/UNCONNの実態を確認:
  - `sudo ss -H -tulpen`
- UFWの許可状況を確認:
  - `sudo ufw status verbose`
- Docker公開の有無を確認（`db`/`api`がホストへpublishされていないこと）:
  - `docker compose -f /opt/RaspberryPiSystem_002/infrastructure/docker/docker-compose.server.yml ps`（現行: API/Web は blue/green の `docker-compose.phase3.yml` で動くため、このコマンドで見えるのは `db` だけ）
- ベースライン（証跡）: `docs/archive/knowledge-base/infrastructure/ports-baseline-20260118.md`

**根本要因**:
1. **`security-monitor.sh` が「ポート番号だけ」で判定**していたため、
   - `127.0.0.1` だけのサービス（exim4/cups 等）や、
   - Tailscale由来のソケット（`tailscaled`）や、
   - OS標準の常駐（rpcbind/avahi 等）
   まで一律に「危険」と判定し、運用上ノイズになっていた
2. UFWで遮断していても **サービス自体がLISTENしている**ため、監視としては検知され続ける（＝通知が止まらない）

**有効だった対策（恒久化）**:
- ✅ 不要サービスを **stop + disable + mask** して、LISTEN自体を消す（UFW依存を減らす）
  - 対象: `rpcbind.socket` / `rpcbind.service` / `avahi-daemon.service` / `exim4.service` / `cups.service`
  - 実装: `infrastructure/ansible/roles/server/tasks/security.yml`
  - 変数: `infrastructure/ansible/group_vars/all.yml`
    - `server_disable_unused_services: true`
    - `server_unused_systemd_units_to_mask: [...]`
- ✅ `security-monitor.sh` のポート監視を改善（**外部露出 + プロセス込み**）
  - `ss -H -tulpen` を使い `addr:port(process,proto)` をdetailsに含める
  - 監視から除外:
    - `127.0.0.1` / `::1`（ループバックのみ）
    - `tailscaled` および Tailscaleアドレス帯（`100.*`, `fd7a:*`）
    - link-local（`fe80:*`、DHCPv6クライアント等）
  - VNC運用を踏まえ `ALLOWED_LISTEN_PORTS` のデフォルトに `5900` を追加
  - 既存の重複抑止（state比較）は維持
  - 実装: `infrastructure/ansible/templates/security-monitor.sh.j2`

**適用手順（Pi5）**:
- `inventory.yml` の `server` は `ansible_connection: local` のため、**Pi5上でAnsibleを実行**するのが前提。
- 例:
  - `cd /opt/RaspberryPiSystem_002/infrastructure/ansible`
  - `ansible-playbook playbooks/harden-server-ports.yml`

**実機検証結果（2026-01-18）**:
- ✅ デプロイ成功: `feat/ports-hardening-20260118`ブランチをPi5にデプロイし、`harden-server-ports.yml`を実行
- ✅ 設定維持確認: Gmail/Dropboxの設定（`backup.json`）が維持されていることを確認
- ✅ アラート解消: `ports-unexpected`アラートの新規発生なし（ノイズが解消）
- ✅ ポート状態確認: 期待ポート（22/80/443/5900）のみ外部露出、Docker内部ポート（5432/8080）は非公開
- ✅ サービス状態確認: 不要サービス（rpcbind/avahi/exim4/cups）がmask/inactive状態
- ✅ 監視稼働確認: `security-monitor.timer`が有効化・稼働中、環境変数が正しく注入されていることを確認

**トラブルシューティング**:
- `security-monitor` のアラートに `(...unknown,udp)` のようにプロセス名が出ない:
  - `ss -H -tulpen` の `users:(("proc",pid=...))` 抽出が崩れている可能性。
  - `sed` の正規表現は **basic regex** と **グルーピングの `\(...\)`** が必要（`\\1` のエスケープ違いで失敗しやすい）。
- コントローラ（Mac）側から `ansible-playbook` を実行すると `role 'server' not found` になる:
  - `ansible.cfg` の `roles_path = ./roles` は **`infrastructure/ansible` をCWDにして実行**する前提。
- デプロイ時に`harden-server-ports.yml`が未追跡ファイルとして存在すると、git checkoutで上書き警告が出る:
  - エビデンス: `error: The following untracked working tree files would be overwritten by checkout`
  - 対応: Pi5上で未追跡ファイルを削除してから再デプロイ（`rm infrastructure/ansible/playbooks/harden-server-ports.yml`）。次回以降はmainブランチにマージ済みのため発生しない。
- `deploy.sh`のヘルスチェックがタイムアウトしても、実際にはAPIは正常起動していることがある:
  - エビデンス: デプロイスクリプトが10分タイムアウトしたが、手動で`curl`すると`/api/system/health`が`ok`を返す。
  - 対応: Dockerサービス起動に時間がかかる場合があるため、タイムアウト後も手動でヘルスチェックを実施し、必要に応じてコンテナ再起動を確認。

**関連ファイル**:
- `infrastructure/ansible/templates/security-monitor.sh.j2`
- `infrastructure/ansible/roles/server/tasks/security.yml`
- `infrastructure/ansible/group_vars/all.yml`
- `infrastructure/ansible/playbooks/harden-server-ports.yml`
- `docs/security/port-security-audit.md`
- `docs/security/port-security-verification-results.md`
- `docs/archive/knowledge-base/infrastructure/ports-baseline-20260118.md`
- `docs/runbooks/ports-unexpected-and-port-exposure.md`

---

---

### [KB-077] マルウェアスキャン結果の自動アラート化

**EXEC_PLAN.md参照**: Phase 6 監視・アラート（2025-12-05）

**事象**: 
- ClamAV/Trivy/rkhunterが感染や秘密情報を検出しても、ログを開かなければ気づけなかった
- rkhunterの既知警告やTrivyの秘密鍵検出など、誤検知を抑制しつつ通知したかった

**有効だった対策**: 
- ✅ 各スキャンスクリプトで終了コード／警告行を判定し、`generate-alert.sh`に詳細を渡すよう改修
- ✅ Trivyの`--skip-dirs`とignoreパターン、rkhunterの除外リストをAnsible変数にして誤検知を抑制
- ✅ アラート種別（`clamav-detection`、`trivy-detection`、`rkhunter-warning`）を分け、管理画面で原因を特定しやすくした

**学んだこと**: 
- `clamscan`はexit code=1で感染ファイル、2でエラーなので、両ケースを分けて通知する必要がある
- Trivyの秘密鍵検出は証明書ディレクトリを`--skip-dirs`対象にすることでノイズを大幅に減らせる

**関連ファイル**: 
- `infrastructure/ansible/templates/clamav-scan.sh.j2`
- `infrastructure/ansible/templates/trivy-scan.sh.j2`
- `infrastructure/ansible/templates/rkhunter-scan.sh.j2`（削除済み。rkhunterは撤去済みで、後継は `infrastructure/ansible/templates/package-integrity-scan.sh.j2`。KB-074参照）
- `infrastructure/ansible/group_vars/all.yml`
- `docs/security/requirements.md`
- `docs/plans/security-hardening-execplan.md`

---

---

### [KB-078] 複数ローカルネットワーク環境でのVNC接続設定

**EXEC_PLAN.md参照**: Phase 7 テスト・検証（2025-12-05）

**事象**: 
- 会社のネットワーク（<社内 LAN のアドレス帯>）と自宅のネットワーク（<社内 LAN のアドレス帯>）で異なるIPアドレスを使用
- UFWでVNCポート（5900/tcp）が `<社内 LAN のアドレス帯>` からのみ許可されていたため、自宅からRealVNC ViewerでPi5に接続できなかった

**有効だった対策**: 
- ✅ UFWのVNC許可ネットワークに `<社内 LAN のアドレス帯>` を追加（`sudo ufw allow from <社内 LAN のアドレス帯> to any port 5900`）
- ✅ Ansibleの `group_vars/all.yml` の `ufw_vnc_allowed_networks` に両方のネットワークを定義し、次回デプロイ時に自動反映されるように設定
- ✅ 複数のローカルネットワークに対応できるよう、リスト形式で管理

**学んだこと**: 
- 異なるネットワーク環境（会社/自宅）で運用する場合、ファイアウォール設定も複数のネットワークを許可する必要がある
- UFWのルールは `ufw_vnc_allowed_networks` のようなリスト変数で管理することで、環境ごとの追加が容易になる
- Tailscale経由での接続は別途設定されているため、ローカルネットワークの追加設定は必要ない

**関連ファイル**: 
- `infrastructure/ansible/group_vars/all.yml` (ufw_vnc_allowed_networks)
- `infrastructure/ansible/roles/server/tasks/security.yml` (VNCポート許可タスク)
- `docs/plans/security-hardening-execplan.md`
- `docs/security/requirements.md`

---

---

### [KB-079] Phase7セキュリティテストの実施結果と検証ポイント

**EXEC_PLAN.md参照**: Phase 7 テスト・検証（2025-12-05）

**事象**: 
- Phase1-6で実装したセキュリティ対策が正しく動作するか、包括的なテストが必要だった
- ネットワーク環境の切り替え、Tailscale経路、ファイアウォール、HTTPS強制、fail2ban、バックアップ復元、マルウェアスキャンの各機能を検証する必要があった

**実施した検証**:
- ✅ **IPアドレス管理の切り替え**: `ansible ... -e network_mode={local,tailscale}` で server/kiosk/signage IP が正しく切り替わることを確認
- ✅ **Tailscale接続**: Mac → Pi5 への Tailscale SSH/HTTPS が機能し、インターネット経由でも安全に接続できることを確認
- ✅ **ファイアウォール設定**: UFWで許可されたポート（80/443/22/5900）のみ通過し、その他が遮断されることを確認
- ✅ **HTTPS強制**: HTTPアクセスが301リダイレクトでHTTPSに転送されることを確認
- ✅ **fail2ban動作**: 意図的なBanイベントで `security-monitor.sh` がアラートを生成し、解除後に正常に戻ることを確認
- ✅ **バックアップ暗号化・復元**: GPG暗号化バックアップからテストDBへ復元し、データ整合性（Loan 436件）を確認
- ✅ **マルウェアスキャン**: ClamAV/Trivy/rkhunterの手動スキャンでログとアラート生成を確認

**学んだこと**: 
- ネットワークモードの切り替えは `-e network_mode=` で動的に変更でき、Ansible変数が正しく展開されることを確認
- Tailscale経由での接続はローカルネットワークが変わっても安定して機能する
- fail2banのBanイベントは `security-monitor.sh` で自動的にアラート化され、管理画面で確認可能
- バックアップ復元テストは本番DBとは別のテストDBを使用することで、安全に検証できる
- Trivyの秘密鍵検出は `--skip-dirs` で抑制できるが、ログには過去の検出履歴も残るためタイムスタンプで判断する必要がある
- rkhunterの既知警告（PermitRootLogin等）はアラート経由で把握できるため、運用上問題なし

**残課題**:
- オフラインUSBメディアを実際にマウントした状態でのバックアップコピー/削除テストは未実施（USB接続時に実施予定）
- TrivyのDockerイメージ単位のスキャンは未実装（今後の課題）

**バックアップ・復旧時の確認**:
- ローカル保存では `scripts/server/lib/local-backup.sh` を併せて配置する。世代整理は直下の所定の名前とAPIの日時別フォルダのDB・環境設定ファイルを対象とする。ローカルのアーカイブ失敗時は他の控えを保存し、世代整理をせず異常終了する。
- 復旧前に一時領域の空き容量を確認する。展開したSQLとGPG復号分が必要。展開後に単一トランザクションで読み込み、終了コードと復旧先の状態を確認する。
- オフラインDRコピーはログ末尾の `RESULT=OK` を確認する。失敗時はマウント状態も確認する。

**関連ファイル**: 
- `docs/plans/security-hardening-execplan.md` (Phase 7 進捗)
- `docs/security/requirements.md` (テスト状況)
- `scripts/server/backup-encrypted.sh`
- `scripts/server/restore-encrypted.sh`
- `infrastructure/ansible/roles/server/tasks/security.yml`
- `infrastructure/ansible/roles/server/tasks/monitoring.yml`

---

---

### [KB-178] ログの機密情報保護実装（x-client-keyの[REDACTED]置換）

**EXEC_PLAN.md参照**: 2026-01-18（セキュリティ評価・緊急対策実装）

**事象**: 
- `x-client-key`（キオスクAPI認証キー）がログに平文で出力されていた
- ログファイルが漏洩した場合、`x-client-key`が悪用され、キオスクAPIへの不正アクセスが可能になる
- セキュリティ評価で中優先度だが影響が大きい脆弱性として特定された

**要因**: 
1. **ログ出力時の機密情報フィルタリング未実装**: リクエストロガーや各ルートハンドラーで、`x-client-key`をそのままログに出力していた
2. **機密情報の定義が不明確**: どの情報が機密情報として扱うべきか、明確な基準がなかった

**有効だった対策**: 
- ✅ **ログ出力時の機密情報フィルタリング実装**（2026-01-18）:
  1. `request-logger.ts`: `x-client-key`を`[REDACTED]`に置換
  2. `kiosk.ts`: `clientKey`、`rawClientKey`、`client.apiKey`を`[REDACTED]`に置換、`headers`から`x-client-key`を除外
  3. `tools/loans/cancel.ts`: `headerKey`と`headers`から`x-client-key`を除外
  4. `tools/loans/return.ts`: `headerKey`と`headers`から`x-client-key`を除外
  5. `webrtc/signaling.ts`: `headers`から`x-client-key`を除外
  6. `tools/loans/delete.ts`: `headers`から`x-client-key`を除外

**実装の詳細**:
- **修正パターン1**: ヘッダーから直接除外
  ```typescript
  // 修正前
  'x-client-key': request.headers['x-client-key'],
  
  // 修正後
  'x-client-key': request.headers['x-client-key'] ? '[REDACTED]' : undefined,
  ```

- **修正パターン2**: ヘッダーオブジェクト全体をサニタイズ
  ```typescript
  // 修正前
  app.log.info({ headers: request.headers }, 'Request received');
  
  // 修正後
  const sanitizedHeaders = { ...request.headers };
  if ('x-client-key' in sanitizedHeaders) {
    sanitizedHeaders['x-client-key'] = '[REDACTED]';
  }
  app.log.info({ headers: sanitizedHeaders }, 'Request received');
  ```

- **修正パターン3**: 変数自体を`[REDACTED]`に置換
  ```typescript
  // 修正前
  app.log.info({ clientKey, rawClientKey }, 'Kiosk config request');
  
  // 修正後
  app.log.info({ 
    clientKey: clientKey ? '[REDACTED]' : undefined, 
    rawClientKey: '[REDACTED]' 
  }, 'Kiosk config request');
  ```

**実機検証結果（2026-01-18）**:
- ✅ CI成功: GitHub Actions CIで全テストが成功（lint-and-test、e2e-smoke、e2e-tests、docker-build）
- ✅ デプロイ成功: `feat/ports-hardening-20260118`ブランチをPi5にデプロイし、正常に動作
- ✅ ログ確認: ログに`x-client-key`が`[REDACTED]`として出力されることを確認
- ✅ 機能確認: キオスクAPIが正常に動作し、認証も正常に機能

**学んだこと**: 
- ログ出力時は機密情報（認証キー、パスワード、トークン等）を必ずフィルタリングする
- `[REDACTED]`という明確なマーカーを使用することで、機密情報が意図的に隠されていることを示す
- ログの可読性は低下するが、セキュリティを優先する
- デバッグ時は必要に応じて、デバッグモードでのみ値を出力する機能を追加することを検討できる

**副作用**: 
- **ログの可読性**: `x-client-key`が`[REDACTED]`に置換されるため、ログの可読性が低下する可能性があるが、セキュリティを優先
- **デバッグ**: `x-client-key`の値がログに出力されないため、デバッグ時に値の確認が困難になる可能性がある

**再発防止**: 
- 新しいAPIエンドポイントを追加する際は、ログ出力時に機密情報をフィルタリングすることを徹底
- コードレビュー時に、ログ出力箇所で機密情報が含まれていないか確認するチェックリストを追加
- CIでログ出力に機密情報が含まれていないか検証するテストを追加することを検討

**関連ファイル**: 
- `apps/api/src/plugins/request-logger.ts`
- `apps/api/src/routes/kiosk.ts`
- `apps/api/src/routes/tools/loans/cancel.ts`
- `apps/api/src/routes/tools/loans/return.ts`
- `apps/api/src/routes/webrtc/signaling.ts`
- `apps/api/src/routes/tools/loans/delete.ts`
- `docs/security/log-redaction-implementation.md`
- `docs/security/urgent-security-measures.md`
- `docs/security/evaluation-report.md`

---

### [KB-264] Tailscale ACL grants形式でのポート指定エラー（tag:server:22形式が無効）

**EXEC_PLAN.md参照**: Tailscaleハードニング段階導入（2026-02-16）

**事象**:
- Tailscale管理画面のJSON editorでACLポリシーを設定する際、`"dst": ["tag:server:22"]` のような形式でエラーが発生
- エラーメッセージ: `Error: dst="tag:server:22": tag not found: "tag:server:22"`

**要因**:
- Tailscaleの新しい`grants`形式では、ポート指定を`dst`フィールドに含めることができない
- `grants`形式では、`dst`はタグのみを指定し、ポートは`ip`フィールドで`tcp:22`のように指定する必要がある
- 旧形式の`acls`では`tag:server:22`形式が有効だが、`grants`形式では無効

**有効だった対策**:
- ✅ `grants`形式では`ip`フィールドでポートを指定:
  ```json
  {
    "src": ["tag:admin"],
    "dst": ["tag:server"],
    "ip": ["tcp:22", "tcp:443"]
  }
  ```
- ✅ `dst`フィールドにはタグのみを指定（ポートを含めない）

**実装のポイント**:
- **grants形式**: `"ip": ["tcp:22", "tcp:443"]` のようにプロトコルとポートを明示
- **acls形式（旧）**: `"dst": ["tag:server:22"]` のようにポートを含める形式が可能
- Tailscale管理画面のデフォルトは`grants`形式のため、新しい設定では`grants`形式を使用する

**再発防止**:
- `docs/security/tailscale-policy.md`に`grants`形式の正しい雛形を追加
- ポート指定は`ip`フィールドで行うことを明記

**関連ファイル**:
- `docs/security/tailscale-policy.md`
- Tailscale管理画面のAccess Controls → JSON editor

---

### [KB-265] Tailscaleハードニング段階導入完了（横移動面削減）

**EXEC_PLAN.md参照**: Tailscaleハードニング段階導入（2026-02-16〜2026-02-17）

**事象**:
- Tailscale VPN内で端末間の横移動（lateral movement）が可能な状態だった
- Pi4キオスクのNFC Agent（`0.0.0.0:7071`）がTailnet上でアクセス可能で、認証なしの制御API（`reboot`、`poweroff`）が暴露されていた

**要因**:
1. **NFC Agentの広いバインド**: Pi4のNFC Agentが`0.0.0.0:7071`でバインドされ、Tailnet上の任意の端末からアクセス可能
2. **認証なしの制御API**: `/api/agent/reboot`、`/api/agent/poweroff`が認証なしで公開
3. **ACL未適用**: Tailscaleのデフォルト設定（Allow all）で、端末間の通信が全て許可されていた

**有効だった対策**:
- ✅ **Phase 1: NFC WebSocketのlocalhost優先化**
  - `apps/web/src/hooks/useNfcStream.ts`を修正し、`VITE_AGENT_WS_MODE=local`時に`ws://localhost:7071/stream`を優先
  - 失敗時は従来の`wss://<Pi5>/stream`（Caddy経由）へフォールバック
  - `infrastructure/ansible/templates/web.env.j2`に`VITE_AGENT_WS_MODE`を追加
  - `infrastructure/ansible/inventory.yml`でkiosk端末に`web_agent_ws_mode: "local"`を設定
- ✅ **Phase 2-0: タグ付け**
  - Tailscale管理画面で各端末にタグを付与（`tag:admin`、`tag:server`、`tag:kiosk`、`tag:signage`）
- ✅ **Phase 2-1: ACL最小化（grants形式）**
  - `tag:admin → tag:server: tcp:22, tcp:443`
  - `tag:kiosk/tag:signage → tag:server: tcp:443`
  - `tag:server → tag:kiosk/tag:signage: tcp:22`
  - 互換期間として`tag:server → tag:kiosk: tcp:7071`を一時的に許可
- ✅ **Phase 2-2: kiosk:7071閉塞**
  - `tag:server → tag:kiosk: tcp:7071`のgrantを削除
  - Tailnet上の`kiosk:7071`へのアクセスを遮断

**実装のポイント**:
- **NFC WebSocket**: kiosk端末は`localhost:7071`を優先し、Pi5経由のプロキシはフォールバックのみ
- **ACL形式**: Tailscaleの新しい`grants`形式を使用（`ip`フィールドでポート指定）
- **段階適用**: タグ付け→ACL最小化→7071閉塞の順で段階的に適用し、各段階で動作確認

**検証結果**:
- ✅ Mac→Pi5 SSH: 正常
- ✅ APIヘルスチェック: `status=ok`
- ✅ サイネージ配信: `200 OK`
- ✅ Pi5→Pi4/Pi3（Ansible ping）: 正常
- ✅ Mac→Pi4:7071: タイムアウト（到達不可、期待通り）
- ✅ Pi4 localhost:7071: 正常応答（NFC Agent動作確認）
- ✅ Mac→Pi4 SSH: ブロック（期待通り）
- ✅ NFC読み取り: 正常動作（実機検証）
- ✅ WebRTC通話: 正常動作（実機検証、工場LAN内）

**再発防止**:
- `docs/security/tailscale-policy.md`に`grants`形式の正しい雛形を追加
- `docs/security/system-inventory.md`にTailscale運用（ロールと最小通信）を記録
- 新規端末追加時は、適切なタグを付与し、ACLポリシーに反映

**関連ファイル**:
- `apps/web/src/hooks/useNfcStream.ts`
- `infrastructure/ansible/templates/web.env.j2`
- `infrastructure/ansible/inventory.yml`
- `docs/security/tailscale-policy.md`
- `docs/security/system-inventory.md`
- `docs/guides/deployment.md`

---

### [KB-266] NFCストリーム端末分離の実装完了（ACL維持・横漏れ防止）

**EXEC_PLAN.md参照**: Tailscaleハードニング段階導入 Phase 2-2完了（2026-02-18）

**事象**:
- Tailscale ACLポリシー導入後、Pi4でNFCタグをスキャンすると、Macで開いたキオスク画面でも動作が発動する問題が発生
- NFCイベントが端末間で横漏れし、意図しない画面遷移が発生していた

**要因**:
1. **Pi5経由の共有購読**: Webアプリが`wss://<Pi5>/stream`（Caddy経由）に接続し、Pi5がPi4のNFC Agentをプロキシしていた
2. **NFC Agentの全端末配信**: Pi4のNFC AgentがWebSocket接続している全クライアントにイベントを配信していた
3. **ポリシー未実装**: Webアプリに端末分離ポリシーが実装されておらず、MacでもNFCストリームを購読していた

**有効だった対策**:
- ✅ **NFCストリームポリシーの実装**
  - `apps/web/src/features/nfc/nfcPolicy.ts`を新設し、`resolveNfcStreamPolicy()`でポリシーを解決
  - Mac環境では`disabled`（NFC無効）、Pi4では`localOnly`（localhostのみ）を返す
  - `apps/web/src/features/nfc/nfcEventSource.ts`を新設し、`getNfcWsCandidates()`でWebSocket候補を生成
  - `localOnly`ポリシー時は`ws://localhost:7071/stream`のみ、フォールバックなし
- ✅ **useNfcStreamフックの更新**
  - `apps/web/src/hooks/useNfcStream.ts`を修正し、`resolveNfcStreamPolicy()`と`getNfcWsCandidates()`を使用
  - Pi5経由の`wss://<Pi5>/stream`へのフォールバックを削除
- ✅ **Caddyfileの更新**
  - `infrastructure/docker/Caddyfile.local.template`から`/stream`プロキシ設定を削除
  - Pi5経由のNFCストリームプロキシを廃止
- ✅ **CI設定の更新**
  - `.github/workflows/ci.yml`の`on.push.branches`に`chore/**`パターンを追加

**実装のポイント**:
- **ポリシー解決**: User-AgentとlocalStorageの`kiosk-client-key`から端末種別を判定
- **Mac環境の無効化**: Mac環境ではNFCストリームを`disabled`にし、誤発火を防止
- **Pi4のlocalOnly**: Pi4では`ws://localhost:7071/stream`のみに接続し、端末分離を実現
- **Caddyプロキシ削除**: Pi5経由の`/stream`プロキシを削除し、共有購読面を撤去

**検証結果**:
- ✅ Pi4キオスク画面: NFCスキャンがローカル端末のみで動作（実機検証完了）
- ✅ Macキオスク画面: NFCスキャンが発動しない（実機検証完了）
- ✅ Caddyfile: `/stream`プロキシ設定が削除済み（確認済み）
- ✅ ビルド済みWebアプリ: `wss://.../stream`への参照が存在しない（確認済み）
- ✅ Pi5からPi4のNFC Agent: アクセス不可（正常、端末分離が機能）

**再発防止**:
- `docs/security/tailscale-policy.md`にNFCストリーム分離の実装完了を記録
- `docs/troubleshooting/nfc-reader-issues.md`にNFC WebSocket接続ポリシーの説明を追加
- 新規端末追加時は、適切なポリシーが適用されることを確認

**関連ファイル**:
- `apps/web/src/features/nfc/nfcPolicy.ts`（新規）
- `apps/web/src/features/nfc/nfcEventSource.ts`（新規）
- `apps/web/src/hooks/useNfcStream.ts`（修正）
- `apps/web/src/hooks/useNfcStream.test.ts`（新規、テスト）
- `infrastructure/docker/Caddyfile.local.template`（修正）
- `infrastructure/docker/Caddyfile.local`（修正）
- `.github/workflows/ci.yml`（修正）
- `docs/security/tailscale-policy.md`
- `docs/troubleshooting/nfc-reader-issues.md`

---

### [KB-277] Tailscale経由でのVNC接続問題（ACL設定不足）

**発生日**: 2026-02-28

**事象**: 
- MacからPi5のVNCポート（5900）に接続できない（`nc -zv <Pi5 の Tailscale IP> 5900`がタイムアウト）
- Pi5側のwayvncは起動しており、ポート5900で待ち受けている
- Pi5側のUFW設定も正しく設定されている（`100.64.0.0/10`からのアクセスを許可）
- Pi5自身からは`127.0.0.1:5900`と`<Pi5 の Tailscale IP>:5900`に接続できる

**調査過程**:
1. **UFW設定の確認**: `sudo ufw status verbose`で`5900/tcp ALLOW IN 100.64.0.0/10`が設定されていることを確認
2. **wayvncサービスの確認**: `systemctl status wayvnc`でサービスが起動していることを確認
3. **ポート待ち受けの確認**: `sudo ss -tlnp | grep 5900`で`0.0.0.0:5900`で待ち受けていることを確認
4. **UFW無効化テスト**: UFWを無効化しても接続がタイムアウトすることを確認（UFWが原因ではない）
5. **wayvnc設定の確認**: `/etc/wayvnc/config`で`address=::`（IPv6のみ）になっていることを確認
6. **wayvnc設定の修正**: `address=0.0.0.0`に変更してIPv4でも待ち受けられるように修正
7. **Tailscale ACL設定の確認**: Tailscale管理画面でACL設定を確認し、`tag:admin` → `tag:server`の`tcp:5900`が許可されていないことを確認

**根本原因**: 
- TailscaleのACL（Access Control List）で`tag:admin` → `tag:server`の`tcp:5900`（VNC）が許可されていなかった
- ACLで許可されていない通信はタイムアウトに見える（接続拒否ではなくタイムアウト）
- UFW設定やwayvnc設定は正しかったが、TailscaleのACLが先にブロックしていた

**有効だった対策**: 
- ✅ Tailscale ACLの`grants`配列に`tcp:5900`を追加
  ```json
  {
    "src": ["tag:admin"],
    "dst": ["tag:server"],
    "ip":  ["tcp:22", "tcp:443", "tcp:5900"]
  }
  ```
- ✅ wayvnc設定を`address=0.0.0.0`に変更（IPv4/IPv6両方で待ち受け）
- ✅ UFW設定に`100.64.0.0/10`を追加（既に実施済み）

**学んだこと**: 
- TailscaleのACLは、UFWやアプリケーション設定よりも先に評価される
- ACLで許可されていない通信は接続拒否ではなくタイムアウトに見える
- 複数のネットワーク層（Tailscale ACL → UFW → アプリケーション）を順番に確認する必要がある
- wayvncの`address=::`はIPv6のみを意味し、IPv4接続を受け付けるには`address=0.0.0.0`が必要

**セキュリティ影響**:
- `tag:admin`（管理者のみ）から`tag:server`への接続のみ許可
- 既にSSH（22）とHTTPS（443）が許可されているため、VNC（5900）追加による新規リスクは小さい
- wayvncは認証あり（`enable_auth=true`, `enable_pam=true`）
- Tailscale経由での通信は暗号化されている

**再発防止**:
- 新規ポートを追加する際は、Tailscale ACL設定も確認・更新する
- 接続がタイムアウトする場合は、Tailscale ACL設定を最初に確認する
- `docs/guides/mac-ssh-access.md`にTailscale ACL設定の説明を追加

**関連ファイル**: 
- `infrastructure/ansible/group_vars/all.yml` (ufw_vnc_allowed_networks)
- `infrastructure/ansible/roles/server/tasks/security.yml` (VNCポート許可タスク)
- `/etc/wayvnc/config` (wayvnc設定)
- Tailscale管理画面のACL設定
- `docs/guides/mac-ssh-access.md` (VNC接続手順)
- `docs/security/port-security-audit.md` (ポートセキュリティ監査)

---

<a id="kb-442-tailscale経由で-https-admin-にアクセスできないtagadmin-欠落"></a>
<a id="kb-278-tailscale経由で-https-admin-にアクセスできないtagadmin-欠落"></a>

### [KB-442] Tailscale経由で HTTPS/admin にアクセスできない（`tag:admin` 欠落）

**発生日**: 2026-06-03（本番デプロイ後の Mac 運用確認）

**Context**: 運用 Mac は Tailscale **Connected**（例: `<Mac の Tailscale IP>`）。ブックマーク `https://<Pi5 の Tailscale IP>/admin` で管理画面を開く。Pi5 は `tag:server`（`<Pi5 の Tailscale IP>`）で稼働中。Pi4 キオスクは Pi5 API 経由で正常。

**Symptoms**:

- ブラウザで `https://<Pi5 の Tailscale IP>/admin` が **タイムアウト**（または長時間待って失敗）
- `ping <Pi5 の Tailscale IP>` が **100% loss**（ICMP 自体が ACL で通らない場合あり）
- Mac: `/Applications/Tailscale.app/Contents/MacOS/Tailscale ping <Pi5 の Tailscale IP>` → **`no matching peer`**
- Mac: `tailscale status` の peer 一覧に **`raspberrypi` / `<Pi5 の Tailscale IP>` が出ない**
- 同一 LAN では `https://<Pi5 の LAN IP>/admin` は **開ける**（Pi5 本体は正常）

**Investigation**:

| 仮説 | 検証 | 結果 |
|------|------|------|
| Pi5 ダウン | LAN SSH / Pi5 上 `curl https://<Pi5 の Tailscale IP>/api/system/health` | **REJECTED**（Pi5 は応答） |
| Mac の Tailscale 未接続 | メニューバー Connected | **REJECTED** |
| Mac に `tag:admin` なし | Mac `status --json` → `Self.Tags: null` · Pi5 `Self.Tags: ['tag:server']` | **CONFIRMED** |
| UFW / Caddy 障害 | Pi5 上 443 listen · LAN から `/admin` 200 | **REJECTED** |

**Root cause**:

- [tailscale-policy.md](../../security/tailscale-policy.md) の **最小 Allowlist** により、**`tag:admin` → `tag:server`** の **`tcp:443`**（および `22`）のみ Mac から Pi5 へ許可される。
- 運用 Mac の端末タグ **`tag:admin` が外れていた**（再インストール・再ログイン・管理画面での誤操作・端末再登録など）。Tailscale は接続済みでも **peer として Pi5 とマップ上で結ばれず**、HTTPS は ACL 層で実質ブロック（タイムアウトに見える）。KB-277（VNC 5900）と同型。

**Fix**:

1. [Tailscale 管理画面](https://login.tailscale.com/admin/machines) → 運用 Mac → **Tags** に **`tag:admin`** を付与
2. Mac の Tailscale を **オフ→オン** またはアプリ再起動
3. `tailscale status` で **`<Pi5 の Tailscale IP>` / `raspberrypi` が peer に出る**こと · `tailscale ping <Pi5 の Tailscale IP>` が成功することを確認
4. `https://<Pi5 の Tailscale IP>/admin` を再試行

**Prevention**:

- 管理画面アクセス不能時は **UFW より先に** `tailscale status` / **`Self.Tags`** / **`ping <Pi5 の Tailscale IP>`** を確認する（[mac-ssh-access.md](../../guides/mac-ssh-access.md) 追補）
- Mac の Tailscale 再セットアップ後は **`tag:admin` 付与**をチェックリストに含める
- 新規ポート追加時は KB-277 と同様 **grants に `tcp:<port>` を追加**する

**References**:

- [KB-277](#kb-277-tailscale経由でのvnc接続問題acl設定不足)（ACL タイムアウトの先例）
- [tailscale-policy.md](../../security/tailscale-policy.md)
- [KB-320 §仕様拡張 本番](../KB-320-kiosk-part-measurement.md#自主検査-検査図面-仕様拡張-本番-2026-06-03)
- [deployment.md §2026-06-03](../../archive/deployments/2026-06.md#kiosk-self-inspection-four-modes-and-tolerance-2026-06-03)

---

<a id="kb-443-pi4-キオスク非表示tailscale-再認証後の-netmap-未同期"></a>
<a id="kb-384-pi4-キオスク非表示tailscale-再認証後の-netmap-未同期"></a>

### [KB-443] Pi4 キオスク非表示（Tailscale 再認証後の netmap 未同期・LAN 暫定迂回）

**発生日**: 2026-06-03（仕様拡張本番後 · **研削メイン `raspberrypi4`**）

**Context**:

- キオスク端末: inventory **`raspberrypi4`** · LAN **`<raspberrypi4 の LAN IP>`**（`<raspberrypi4 のユーザー名>`）· Tailscale **`<raspberrypi4 の Tailscale IP>`**（DNS **`raspberrypi-1`** · `tag:kiosk`）
- Pi5 API/Web: **`<Pi5 の Tailscale IP>`**（`tag:server`）
- `/usr/local/bin/kiosk-launch.sh` の正本 URL は **`https://<Pi5 の Tailscale IP>/kiosk?clientKey=client-key-raspberrypi4-kiosk1`**（Ansible テンプレ `kiosk-launch.sh.j2` と同型）
- 同一日に Mac **`tag:admin` 欠落**（[KB-442](#kb-442-tailscale経由で-https-admin-にアクセスできないtagadmin-欠落)）と Pi5 **`NeedsLogin` / node key expired**（下記 [KB-385](#kb-385-pi5-tailscale-needslogin-と-node-key-失効)）も発生 — 切り分けを混同しないこと

**Symptoms**:

- 現場で **キオスク画面が真っ白 / 表示されない**
- Pi4 上 Firefox は `https://<Pi5 の Tailscale IP>/kiosk?...` を開いているが **読み込めない**
- Pi4: `curl -sk -o /dev/null -w "%{http_code}" "https://<Pi5 の Tailscale IP>/kiosk?..."` → **`000`**
- Pi4: `curl -sk ... "https://<Pi5 の LAN IP>/kiosk?..."` → **`200`**（Pi5 は LAN では正常）
- `tailscale status`（Pi4）で **`Logged out`** または、管理画面で **再ログイン承認直後**でも Pi5 が peer に出ない
- 承認直後の `tailscale status --json` で **`BackendState: Running`** かつ **`InNetworkMap: true`** だが **`InMagicSock: false` / `InEngine: false`** · peer が **1 件程度** · `tailscale ping <Pi5 の Tailscale IP>` → **`no matching peer`**

**Investigation**:

| 仮説 | 検証 | 結果 |
|------|------|------|
| Pi5 ダウン | LAN `curl` Pi5 `/kiosk` | **REJECTED** |
| Pi4 `kiosk-browser` 停止 | `systemctl is-active kiosk-browser` | **REJECTED**（active） |
| Firefox クラッシュのみ | プロセスあり・URL は TS IP | **REJECTED**（到達性） |
| Pi4 Tailscale 未接続 / ログアウト | `tailscale status` · `curl` TS vs LAN | **CONFIRMED** |
| 承認だけでは netmap 同期完了 | `InMagicSock` / peer 数 / ping Pi5 | **CONFIRMED**（再認証直後の中間状態） |
| `kiosk-launch.sh` が LAN 固定のまま | `grep KIOSK_TARGET_URL` | **暫定対処時 CONFIRMED**（復旧後は TS URL に戻す） |
| Pi5 に誤って `tag:kiosk` で `tailscale up` | Pi5 は **`tag:server`** 必須 | **運用ミス**（Pi4 と混同しない） |

**Root cause**:

1. **Pi4 の Tailscale セッション失効**（`Logged out` 相当）により、Pi5 の Tailscale IP へルーティングできず、キオスク URL が開けない。
2. **再ログイン承認だけ**では、一時的に **コントロールプレーンとの netmap / MagicSock が未同期**のまま残り、Pi5（`<Pi5 の Tailscale IP>`）が peer 一覧に現れないことがある。
3. 調査中の **暫定**として `kiosk-launch.sh` の URL を **`<Pi5 の LAN IP>`（LAN）** に手変更すると LAN 経由では表示できるが、**標準運用（Tailscale URL + `tag:kiosk` ACL）から外れる**。

**Fix（Pi4 · 標準復旧）**:

```bash
# Pi5 経由 LAN SSH（例）
ssh <Pi5 のユーザー名>@<Pi5 の LAN IP>
ssh <raspberrypi4 のユーザー名>@<raspberrypi4 の LAN IP>

# 1) 再認証（未ログイン時は URL を表示して管理画面で承認）
sudo tailscale up --advertise-tags=tag:kiosk

# 2) 承認後も ping 不可なら daemon 再起動 + 全フラグ明示（--reset）
sudo systemctl restart tailscaled
sleep 4
sudo tailscale up --advertise-tags=tag:kiosk --reset

# 3) 疎通確認（Pi5 が peer に出る · ping 成功）
tailscale status | head -5
tailscale ping -c 2 <Pi5 の Tailscale IP>
curl -sk -o /dev/null -w "ts:%{http_code}\n" \
  "https://<Pi5 の Tailscale IP>/kiosk?clientKey=client-key-raspberrypi4-kiosk1" \
  -H "x-client-key: client-key-raspberrypi4-kiosk1"

# 4) kiosk-launch を標準 URL に戻す（手変更していた場合）
sudo sed -i 's|https://<Pi5 の LAN IP>/kiosk|https://<Pi5 の Tailscale IP>/kiosk|' /usr/local/bin/kiosk-launch.sh
# または .bak.202606031139 等から復元
sudo systemctl restart kiosk-browser.service
```

**Fix（コード・リポジトリ同期）**:

- Pi4 `/opt/RaspberryPiSystem_002` で **ローカル `git pull` は避ける**（未コミット変更・古い HEAD が残り `_appRef` がずれる）。
- **`main` + Ansible 標準デプロイ**で Pi5 と揃える（実績: [deployment.md §2026-06-03](../../archive/deployments/2026-06.md#kiosk-self-inspection-four-modes-and-tolerance-2026-06-03) の `raspberrypi4` 行）。

```bash
./scripts/update-all-clients.sh main infrastructure/ansible/inventory.yml --print-plan --limit raspberrypi4
./scripts/update-all-clients.sh main infrastructure/ansible/inventory.yml --limit raspberrypi4 --detach
./scripts/update-all-clients.sh --status RUN_ID --inventory infrastructure/ansible/inventory.yml
```

（現行手順の正本: [deployment.md](../../guides/deployment.md)。旧記載の `--follow` と `RASPI_SERVER_HOST` は現行CLIにない）

**本番再デプロイ実績（`raspberrypi4` · 2026-06-03）**:

| 項目 | 値 |
|------|-----|
| Detach Run ID | **`20260603-115435-29435`** |
| Git HEAD（Pi4） | **`b787c273`**（`main` · docs 先頭だが Pi5 と同 SHA） |
| PLAY RECAP | `ok=122` `changed=11` **`failed=0`** |
| Ansible サマリ | **`Git: changed`** · `kiosk-browser.service` 再起動 **ok** |
| 実機 | Firefox `https://<Pi5 の Tailscale IP>/kiosk?...&_appRef=b787c273` · **現場正常化 OK** |

**Prevention**:

- キオスク真っ白時は **Firefox より先に** Pi4 の `tailscale ping <Pi5 の Tailscale IP>` と `curl`（TS vs LAN）で層を切る。
- Tailscale **承認後**も ping 不可なら **`tailscaled` 再起動 + `tailscale up --advertise-tags=tag:kiosk --reset`** を手順化する（承認だけでは不十分なことがある）。
- **Pi5 では `tag:server`**、**Pi4 では `tag:kiosk`** — `tailscale up` のタグを端末ごとに固定（Pi5 に `tag:kiosk` は誤り）。
- LAN URL への手変更は **`.bak.<timestamp>` を残し**、TS 復旧後は **必ず `<Pi5 の Tailscale IP>` に戻す**。
- inventory の **`<raspberrypi4 の Tailscale IP>`（raspberrypi-1）** と **`<raspberrypi3 の Tailscale IP>`（raspberrypi-2）** は別ノード。研削メインの到達確認は **LAN `<raspberrypi4 の LAN IP>`** または Pi5 から `tailscale status` の **`active; direct <raspberrypi4 の LAN IP>`** を正とする。

**References**:

- [KB-442](#kb-442-tailscale経由で-https-admin-にアクセスできないtagadmin-欠落)（Mac 管理画面）
- [KB-385](#kb-385-pi5-tailscale-needslogin-と-node-key-失効)（Pi5）
- [KB-320 §仕様拡張 本番](../KB-320-kiosk-part-measurement.md#自主検査-検査図面-仕様拡張-本番-2026-06-03)
- [Runbook §仕様拡張](../../runbooks/kiosk-part-measurement.md#自主検査-検査図面-仕様拡張-2026-06-03)
- `infrastructure/ansible/group_vars/all.yml`（`kiosk_ip` / `network_mode: tailscale`）

---

<a id="kb-385-pi5-tailscale-needslogin-と-node-key-失効"></a>

### [KB-385] Pi5 Tailscale `NeedsLogin` と node key 失効

**発生日**: 2026-06-03（KB-442 対応後の Mac 管理画面再確認）

**Context**: Pi5 **`raspberrypi`** · **`<Pi5 の Tailscale IP>`** · 正しい advertise タグは **`tag:server`**（`tag:kiosk` ではない）

**Symptoms**:

- Mac で `tag:admin` 復旧後も **`https://<Pi5 の Tailscale IP>/admin` が不通**になることがある
- Pi5: `tailscale status` → **`NeedsLogin`** または netmap 更新失敗ログ
- ログ例: **node key expired** · control plane への **netmap 更新が約 10 分失敗** → 自動ログアウト

**Fix**:

```bash
ssh <Pi5 のユーザー名>@<Pi5 の LAN IP>   # または LAN
sudo tailscale up --advertise-tags=tag:server
# 表示された https://login.tailscale.com/a/... を管理画面で承認 → Success
tailscale status | head -3
```

**Prevention**: Pi5 の Tailscale 状態をデプロイ前チェックに含める。Pi4 復旧手順（[KB-443](#kb-443-pi4-キオスク非表示tailscale-再認証後の-netmap-未同期)）と **タグ取り違え**を混同しない。

**References**: [mac-ssh-access.md §admin 不通](../../guides/mac-ssh-access.md#tailscale-接続済みなのに-https1001061582admin-が開けない場合2026-06-03) · [KB-442](#kb-442-tailscale経由で-https-admin-にアクセスできないtagadmin-欠落)

---

<a id="kb-387-常時稼働端末の-tailscale-key-expiry-無効化全端末-disable-key-expiry"></a>

### [KB-387] 常時稼働端末の Tailscale Key expiry 無効化（全端末 Disable key expiry）

**発生日**: 2026-06-04（Pi3 サイネージ障害の恒久対策）

**Context**: 2026-06-03〜04 に Pi3（`raspberrypi-2`・Expired）・Pi4 キオスク・Pi5 管理で Tailscale 起因の疎通不良が連続。Key expiry は [Tailscale 公式仕様](https://tailscale.com/docs/features/access-control/key-expiry)。

**Decision**: Tailscale 管理画面で **本番の常時稼働端末すべて**に **`Disable key expiry`** を適用（ユーザー実施）。

**Consequences**:

- **良い**: 定期 Expired によるサイネージ／キオスク／リモート運用の突然停止を抑制
- **注意**: 端末紛失・侵害時は自動ローテーションに頼れない → ACL（`tag:*`）・端末削除で無効化

**関連**: [KB-386 サイネージ詳細](./signage.md#kb-386-pi3サイネージ非表示tailscale-key-expiryとネットワーク経路) · [tailscale-policy.md §Key expiry](../../security/tailscale-policy.md#key-expiry-常時稼働端末) · [KB-443](#kb-443-pi4-キオスク非表示tailscale-再認証後の-netmap-未同期) · [KB-385](#kb-385-pi5-tailscale-needslogin-と-node-key-失効)

**解決状況**: ✅ **運用決定・適用済み**（2026-06-04）

---

### [KB-293] Pi4/Pi3のRealVNC接続復旧（Pi5経由SSHトンネル方式）

**発生日**: 2026-03-06

**事象**: 
- MacからRealVNC ViewerでPi5は接続できるが、Pi4×2とPi3は接続できない
- Pi5のVNCはKB-277で解決済みだが、Pi4/Pi3は別途対応が必要

**調査過程**:
1. Pi5で `tailscale status` を実行し、Pi4/Pi3が `online` であることを確認
2. Pi5から `nc -vz -w 3 <各端末IP> 5900` を実行。ACL未設定時はタイムアウト
3. Tailscale ACLに `tag:server -> tag:kiosk: tcp:5900` と `tag:server -> tag:signage: tcp:5900` を追加後、Pi5からPi4/Pi3の5900に到達可能に
4. MacからはPi5経由のSSHトンネル（`-L 5904:<Pi4_IP>:5900` 等）で `localhost:5904` 等に接続し、RealVNCで表示可能を確認

**根本原因**: 
- Tailscale ACLで `tag:admin -> tag:kiosk/signage` の直接許可は行わない方針のため、MacからPi4/Pi3への5900は直接到達しない
- `tag:server -> tag:kiosk/signage: tcp:5900` も未設定だったため、Pi5からも5900が到達しなかった

**有効だった対策**: 
- ✅ Tailscale ACLの`grants`に `tag:server -> tag:kiosk: tcp:5900` と `tag:server -> tag:signage: tcp:5900` を追加
- ✅ MacからはPi5経由のSSHトンネルで接続（`admin -> kiosk/signage` を直接開けない）
- ✅ 運用: VNC接続するたびにSSHトンネルを張る（永続化しない）

**セキュリティ影響**:
- `tag:admin -> tag:kiosk/signage` を直接開けるより安全（攻撃面をPi5入口に集約）
- Pi5が侵害された場合、Pi4/Pi3のVNC面への横移動が可能になる（微減）

**関連ファイル**: 
- `docs/runbooks/vnc-tailscale-recovery.md` (復旧手順)
- `docs/guides/mac-ssh-access.md` (Pi4/Pi3接続手順)
- `docs/security/tailscale-policy.md` (ACLポリシー)

---

### [KB-278] クライアント端末管理の重複登録（inventory未解決テンプレキー混入）

**発生日**: 2026-02-28

**事象**:
- 管理コンソールの「クライアント端末管理」で、実機台数より多いクライアントが表示される
- `raspberrypi3` / `raspberrypi4` / `raspberrypi5` のAPIキー欄に `{{ vault_status_agent_client_key ... }}` がそのまま登録される
- 同一実機に対応する別名レコードが混在し、運用上の識別が困難になる

**根本原因**:
- `scripts/register-clients.sh` が `inventory.yml` をYAMLとして直接読み、`status_agent_client_key` のJinjaテンプレート（`{{ ... }}`）を解決せず文字列のまま扱っていた
- API側の `ClientDevice` は `apiKey` を一意キーとしてupsertするため、未解決テンプレ文字列が「別キー」として新規登録された

**有効だった対策**:
- ✅ `scripts/register-clients.sh` に未解決テンプレキー検知ガードを追加
  - `{{`, `}}`, `vault_` を含むキーを無効としてスキップ
  - 空値/短すぎるキー（8文字未満）もスキップ
- ✅ `DRY_RUN=1` モードを追加し、API登録前に対象と判定結果を確認可能にした
- ✅ 既存の誤登録レコードは、`Loan` / `Transaction` 参照が0件であることを確認した上でバックアップ後に削除
  - 退避先: `ClientDevice_backup_20260228_dupfix`
  - 削除件数: 3件（`raspberrypi3` / `raspberrypi4` / `raspberrypi5` のテンプレキー行）

**学んだこと**:
- inventoryの未解決テンプレートをそのまま業務キーとして扱うと、upsertでも重複汚染が発生する
- 「再発防止（入力ガード）」を先に適用してから「既存データ是正（削除/統合）」を行うと安全に復旧できる
- 誤登録削除時は参照整合性（取引/貸出の紐づき）確認を必須化するべき

**再発防止**:
- `register-clients.sh` 実行前に `DRY_RUN=1` で判定ログを確認する
- inventoryに固定キーを置けない場合は、将来的にAnsible解決済み変数経由で登録する方式へ移行する

**次のフェーズの検討タイミング（2026-02-28見解）**:
- **現時点では次のフェーズに進まないことを推奨**
- **理由**:
  1. 最小スコープで再発防止は達成済み（未解決テンプレートの検知とスキップにより、重複登録は防止できている）
  2. 現状の運用で十分機能している（`raspi4-robodrill01`は固定キーで正常に登録済み、既存端末は`status-agent`のheartbeatで自動登録）
  3. 次のフェーズの実装コストが高い（Ansible playbook統合には設計・実装・テストが必要、vaultパスワード管理の追加が必要になる可能性）
- **次のフェーズを検討すべきタイミング**:
  1. 新規端末追加が頻繁になる（月1台以上）
  2. vault管理のキーを`register-clients.sh`で直接登録する必要が出る
  3. `status-agent`のheartbeat自動登録では不十分になる

**将来の実装方針（Phase 1-3）**:
- **Phase 1: Ansible経由での変数解決**
  - `ansible`コマンドの`debug`モジュールで変数を解決
  - 例: `ansible all -i inventory.yml -m debug -a "var=status_agent_client_key" --vault-password-file .vault-pass`
  - 解決済み値をJSONで出力し、`register-clients.sh`で読み込む
- **Phase 2: Ansible playbook統合**
  - `register-clients.sh`をAnsible playbookに統合
  - `register-clients.yml`を作成し、変数解決とAPI登録を一括実行
  - vaultパスワード管理を統合
- **Phase 3: 完全自動化**
  - デプロイ時に自動的にクライアント登録を実行
  - `deploy.yml`に`register-clients`タスクを追加

**現時点での運用方針**:
- `DRY_RUN=1`での事前確認を徹底する
- 新規端末追加時は固定キーを使用する（例: `raspi4-robodrill01`の`client-key-raspi4-robodrill01-kiosk1`）
- 既存端末（`raspberrypi3`, `raspberrypi4`, `raspberrypi5`）はvaultで管理されているが、`register-clients.sh`はスキップされ、`status-agent`がheartbeatで自動登録している
- （現行: `register-clients.sh` は Pi5 上で `REGISTER_CLIENT_HOST` を指定すると `ansible.cfg` の Vault 設定で変数を解決して登録する（`DRY_RUN=1` でも Vault は解決する）ため、Phase 1 相当は実装済み。Phase 3 の `deploy.yml` は現存しない。手順は [client-initial-setup.md](../../guides/client-initial-setup.md) を参照）

**関連ファイル**:
- `scripts/register-clients.sh`
- `apps/api/src/services/clients/client-telemetry.service.ts`
- `apps/api/prisma/schema.prisma`
- `docs/guides/client-initial-setup.md`
- `infrastructure/ansible/inventory.yml`（`status_agent_client_key`の定義）
- `infrastructure/ansible/templates/pi5-power-dispatcher.sh.j2`（`extract_default_value()`関数の実装例）

---

### [KB-280] Pi4追加時のkiosk-browser.service起動エラー（chromium-browserコマンド未検出）

**発生日**: 2026-02-28

**事象**:
- raspi4-robodrill01（Pi4）で`kiosk-browser.service`を起動しようとすると、`chromium-browser: not found`エラーが発生
- エラーログ: `/usr/local/bin/kiosk-launch.sh: line 48: exec: chromium-browser: not found`
- サービス状態: `failed (exit-code)`

**根本原因**:
- Debian Trixie（Debian 13）では`chromium-browser`パッケージが存在せず、`chromium`パッケージのみが利用可能
- `kiosk-launch.sh`は`chromium-browser`コマンドを実行しようとしているが、実際には`/usr/bin/chromium`がインストールされている
- Ansibleロール（`roles/kiosk/tasks/main.yml`）に`chromium-browser`のインストールタスクが存在しない

**有効だった対策**:
- ✅ `/usr/bin/chromium-browser` → `/usr/bin/chromium`のシンボリックリンクを作成
- ✅ `systemctl daemon-reload`でsystemdを再読み込み
- ✅ `systemctl enable kiosk-browser.service`で自動起動を有効化
- ✅ `systemctl start kiosk-browser.service`でサービスを起動

**実装のポイント**:
- Debian Trixieでは`chromium-browser`パッケージ名が`chromium`に変更されている
- シンボリックリンク作成コマンド: `sudo ln -sf /usr/bin/chromium /usr/bin/chromium-browser`
- 既存の`kiosk-launch.sh`テンプレートは`chromium-browser`を想定しているため、シンボリックリンクで互換性を維持

**検証結果**:
- ✅ シンボリックリンク作成後、`chromium-browser --version`が正常に動作
- ✅ `kiosk-browser.service`が正常に起動（`active (running)`）
- ✅ chromiumプロセスが実行中で、キオスクURL（`https://<Pi5 の Tailscale IP>/kiosk`）を開いている
- ✅ 実機検証でキオスクが正常動作することを確認

**再発防止**:
- ✅ **2026-02-28に恒久化を実装済み**: Ansibleロール（`roles/kiosk/tasks/main.yml`）に`chromium-browser`シンボリックリンク作成タスクを追加し、自動化
- Debian Trixie以降のOSでは`chromium`パッケージ名を前提とした設定を検討
- 新規Pi4追加時は、`kiosk-browser.service`起動前に`chromium-browser`シンボリックリンクの存在を確認

**解決状況**: ✅ **解決済み（2026-02-28）**

**関連ファイル**:
- `/usr/local/bin/kiosk-launch.sh`（`chromium-browser`コマンドを実行）
- `/usr/bin/chromium-browser`（シンボリックリンク）
- `/etc/systemd/system/kiosk-browser.service`（サービス定義）
- `infrastructure/ansible/templates/kiosk-launch.sh.j2`（テンプレート）
- `infrastructure/ansible/roles/kiosk/tasks/main.yml`（Ansibleロール）

**関連ドキュメント**:
- [guides/client-initial-setup.md](../../guides/client-initial-setup.md)（Pi4追加手順）

---

### [KB-281] Pi4 kiosk-browser対策のAnsible恒久化と実機デプロイ検証（到達不可端末の切り分け含む）

**発生日**: 2026-02-28

**事象**:
- KB-280で手動復旧していた`chromium-browser: not found`対策を、再発しない形で恒久化する必要があった
- 全台デプロイ開始時、`raspberrypi4`（`<raspberrypi4 の Tailscale IP>`）がSSH到達不可（`port 22 timeout`）でプリフライト停止した

**根本原因**:
- Debian Trixie環境では`chromium-browser`コマンド前提のままだと、端末追加時に再発余地が残る
- 既存Pi4（`raspberrypi4`）はTailscale上で`offline, last seen 19h ago`の状態で、標準スクリプトの到達性チェックに失敗した

**有効だった対策**:
- ✅ `infrastructure/ansible/roles/kiosk/tasks/main.yml` に以下を追加
  - `/usr/bin/chromium` の存在確認（`stat`）
  - 未存在時は明示的に停止（`fail`）
  - `/usr/bin/chromium-browser` 互換シンボリックリンクを自動作成（`file state=link`）
- ✅ ローカル検証でAnsible構文チェックを実施
  - `playbooks/deploy.yml --syntax-check` 成功
  - `playbooks/deploy-staged.yml --syntax-check` 成功
- ✅ CI成功（Run ID: `22513820001`）
- ✅ 標準デプロイスクリプトで実運用検証
  - 初回全台実行で到達不可を検出（fail-fast）
  - `tailscale status`でオフライン端末を切り分け
  - 到達可能ホストへ`--limit "server:raspberrypi3:raspi4-robodrill01"`で継続デプロイ（Run ID: `20260228-141511-7945`、成功）

**実機検証結果**:
- ✅ `raspi4-robodrill01` で `/usr/bin/chromium-browser -> /usr/bin/chromium` を確認
- ✅ `chromium-browser --version` 正常
- ✅ `kiosk-browser.service` は `enabled` かつ `active`
- ✅ `status-agent.timer` は `active`
- ✅ Pi5 APIヘルスチェック `status: ok`

**学んだこと**:
- 端末依存の手動復旧は、Ansibleタスク化して「前提確認 + 自動修復 + fail-fast」を揃えると再発率が下がる
- 標準デプロイのプリフライト停止は不具合ではなく安全機能であり、`tailscale status`で到達不可端末を先に切り分けるのが有効
- オフライン端末がある場合、到達可能端末へ`--limit`で段階展開し、復帰後に追いデプロイする運用が安全

**再発防止**:
- 新規Pi4追加時は`kiosk`ロール適用後に`chromium-browser --version`と`kiosk-browser.service`状態を確認
- 全台デプロイ前にPi5から`tailscale status`を確認し、オフライン端末有無を先に把握する
- オフライン端末復帰後は`--limit <host>`で追いデプロイを実施する

**関連ファイル**:
- `infrastructure/ansible/roles/kiosk/tasks/main.yml`
- `scripts/update-all-clients.sh`
- `docs/guides/deployment.md`
- `docs/guides/client-initial-setup.md`

---
