# 業務Hermesの独立運用

業務Hermesは、組立キオスクの案内と管理者向けNG提案だけを処理する、業務Pi5上の専用Dockerサービスです。Private Pi5 Hermes、`LOCAL_LLM_*`、`INFERENCE_PROVIDERS_JSON`、Privateの起動停止API、履歴、記憶、skills、認証情報は共有しません。業務APIの専用設定が揃わない場合は案内を `unavailable` とし、締付操作を継続します。本番mockはありません。

APIはHermesを呼ぶ前に、手順本文のボルトの呼びとトルクを作業中のボルトの正式値と照らし合わせます。呼びがあるときは、一致した呼びに付くトルクだけを比べます。その呼びにトルクがなければ案内を続けます。呼びがないときは本文中に一致するトルクが必要です。単独の値は基準値、範囲は両端がそれぞれ下限・上限と一致するかを見ます。一致しないときはHermesに送信せず、`unknown`（理由 `PROCEDURE_TARGET_MISMATCH`）を返します。

案内の文に、作業中のボルトの正式値で裏付けられないトルクが含まれるときは、APIが文を捨てて `unknown`（理由 `HERMES_TORQUE_MISMATCH`）を返します。手順本文だけにあるトルクは、基準値と並べて示すときだけ認めます。通すのは、正式値と等しい数、「2回」「5 mm」のような数え方やトルク以外の量、案内役に渡した番号と名前だけで、ほかの数を含む文は捨てます。力の「500 N」や重さの「2 kg」も、トルクの書き損じと区別できないので捨てます。画面には「根拠を確認できないため案内を表示できません」と出ます。捨てた文はAPIのログの `rejectedMessage` で確かめられます。

業務相談チャットは `business-hermes-chat` という別の固定digestコンテナで提供します。DGX選択時の組立の案内も、このコンテナの別プロフィール `guide` が専用のAPIキーと会話履歴で答えます。独立した `business-hermes` を使うのは、`business_hermes_guide_in_chat: false` に戻したときとOpenAI選択時だけです。相談チャットは専用のAPI_SERVER_KEY、DGXトークン、MCP APIキー、volumeを使います。業務Pi5では承認済みの相談機能を有効にしています。`vault_business_hermes_chat_enabled` で明示的に上書きできます。専用APIキーとMCPキーは、個別のVault値がなければ既存のVault配信済み業務キーから異なる用途ラベルで導出します。秘密値はGitへ保存しません。

## DGX 案内を相談用 Hermes にまとめる手順

両機能を有効にし、各段階で別の新しいリリースを標準ローリング更新で反映する。同一リリースの再実行では候補 API が作り直されない。

1. inventory の `business_hermes_guide_in_chat: false` で反映する。相談は default、案内の予備は guide。案内 API は従来の独立コンテナを使う。相談起動後に `/p/guide/v1/models` が案内鍵で 200、鍵なし・相談鍵で 401、案内鍵で相談側が 401 になることを自動確認する。同時実行の上限は受け口全体で数えるので、まとめた形では 4（案内2＋相談2）にする。
2. `true`（現在の inventory の値）で反映する。初めて切り替えるときは、切り替え前に稼働中の API の鍵で guide を再確認し、実際に1回答えさせる。答えられなければ切り替え前に止まる。まとめた後の反映ではこの確認を省き、相談起動後の確認だけにする（相談用が停止中の復旧や、案内鍵の交換を止めないため）。確認後、案内を `http://business-hermes-chat:8642/p/guide` に切り替える。反映の commit 後に旧案内本体と旧 proxy を外し、volume は残す。
3. 戻すときは `false` で反映する。旧案内本体と proxy が再作成される。OpenAI 選択時も独立構成を使う。

統合時は CPU 2 コア、メモリ 1 GiB を共有する。プロセスが異常終了すると両機能が止まり、相談設定の変更による再作成中も案内が一時停止する。埋め込みは段階1から相談側 proxy を使う。

## 構成

この節の `business-hermes` は、案内を独立させる構成（`business_hermes_guide_in_chat: false` のときとOpenAI選択時）で使います。まとめた構成では動いていません。

`business-hermes` は公式 `nousresearch/hermes-agent` ARM64イメージをdigest固定で起動し、専用volume `/opt/data` に設定と業務セッションを保持します。設定で `memory_enabled`、`user_profile_enabled` を無効化し、`skills`、`memory`、`session_search` toolsetも無効化するため、Private Pi5の記憶・skills・過去会話検索を共有しません。Docker socket、ホストの作業ディレクトリ、Private Pi5のパスはマウントしません。ルートファイルシステムはread-only、capabilityは全drop、CPU 1 core、メモリ1 GiB、PID 128に制限します。

Hermes本体と業務APIは内部Docker networkだけで接続し、Hermesにhost portを公開しません。Hermesは公式CLIをentrypointにして `gateway run --no-supervise` をUID 10000でforeground実行します。新規専用volumeは公式imageの `/opt/data` 所有権をcopy-upしてそのまま使うため、initコンテナや追加capabilityを必要としません。外向き通信は専用egress proxyを経由します。DGX選択時は `<DGX Spark の Tailscale IP>:38081` の `POST /v1/chat/completions` だけをHTTP absolute-formで許可し、`/start`・`/stop`・別host・redirectは拒否します。OpenAI選択時は `api.openai.com:443` のCONNECTだけを許可し、DGX HTTP経路は拒否します。Hermesの設定は `terminal.backend: local` とし、Docker実行ソケットを要求しません。

モデルは公式Hermesの `providers` 設定と `HERMES_INFERENCE_PROVIDER` で明示選択します。初期値は `business-dgx`、`system-prod-primary` です。DGXの推論トークンは既存業務LocalLLMの `vault_api_local_llm_shared_token` を再利用し、Hermesには推論用トークンだけを渡します。OpenAIを選ぶ場合だけ専用 `business_hermes_openai_api_key` を要求します。どちらも選択先が失敗した時にもう一方へfallbackしません。資格情報はAnsible Vault変数から業務Pi5上のroot専用 `/etc/raspi-business-hermes/runtime.env` へ `0600` で生成します。

DGXの起動・ready待ち・leaseは既存APIの`photo_label` provider runtimeを`business_hermes`用途で共有します。業務用途のreleaseでは既存stop抑止ポリシーを使うため、通常の案内ごとにDGXを停止しません。初回cold startや他用途の解放直後の待ち時間をゼロにはせず、専用prewarm loopやPrivate Pi5のkeep-warm timerは業務サービスへ持ち込みません。

初回cold startや他用途の解放後の予熱は、DGX Control PlaneのLease対応中央keep-warm (`dgx-control-keep-warm.timer`) の責務です。中央runnerはDGX側Arbiterのmaintenance LeaseでPrivate Leaseや業務要求を確認し、競合時は延期、状態不明時はfail-closedにします。中央設定・有効状態は `denkoushi/DGXSparkControlPlane` リポジトリ の管理範囲であり、このリポジトリのAPI起動時処理から直接開始しません。中央の既定profile IDと業務APIのmodel alias (`system-prod-primary`) の対応、および実機timerの有効状態は実機受入時に確認します。

## 有効化

Ansibleのserver inventoryで次のVault変数を設定します。秘密値は問い合わせやログに出さず、既存のVault運用へ登録します。

```yaml
vault_business_hermes_enabled: true
vault_business_hermes_api_key: <専用Hermes API server bearer key>
vault_api_local_llm_shared_token: <既存業務DGX推論トークン>
# 初期値はdgx。OpenAIへ切り替える場合だけopenaiを明示する。
# vault_business_hermes_provider: openai
# OpenAIを明示選択する場合だけ必要
# vault_business_hermes_openai_api_key: <業務Hermes専用OpenAI API key>
# OpenAIを明示選択する場合はモデルIDも必須（既定値なし）
# vault_business_hermes_model: <OpenAI APIで利用するモデルID>
```

通常の業務API向け変数はinventoryで内部値へ解決されます。

```yaml
api_business_hermes_base_url: http://business-hermes-chat:8642/p/guide # まとめた構成（現在）。独立させる構成では http://business-hermes:8642
api_business_hermes_model: system-prod-primary # DGX選択時は既存photo_labelモデル。OpenAI選択時はVaultで明示したモデルID。
```

相談チャットを有効にする場合は、既存ガイド用とは別に次のVault変数を設定します。`vault_business_hermes_chat_mcp_url` はチャットコンテナから到達できる内部APIのMCPエンドポイントに合わせます。既定値は `http://api:3000/api/internal/business-hermes/mcp` です。

```yaml
vault_business_hermes_chat_enabled: true
vault_business_hermes_chat_api_key: <相談チャット専用API server bearer key>
vault_business_hermes_chat_mcp_api_key: <業務MCP専用API key>
# 必要な環境では内部APIの実サービス名/ポートへ上書きする。
# vault_business_hermes_chat_mcp_url: http://api:3000/api/internal/business-hermes/mcp
```

相談チャットは既存ガイドと別 profile（`business-hermes-chat`）で、標準 release（下記「相談用Hermesの標準リリース手順」）が起動する。手動で Compose を起動しない。

このprofileを指定しない通常のCompose起動では相談チャットは起動しません。MCP接続は業務Hermes内部ネットワーク上のAPIだけに向け、DGX推論は専用egress sidecarの許可済み `/v1/chat/completions` 経路を通します。既存ガイド用サービスのprofile、設定、volumeはそのままです。

イメージは `nousresearch/hermes-agent:v1.0.7@sha256:23c880e74ba785f7a6a39455a712bf2a1d4c798d63aa29034919a1464383c68f`、egress proxyは `node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54` を使用します。更新時は公式multi-arch indexとPi5上のARM64 manifestを確認し、digestを差し替えてCIを通します。

2026-12-14 に両Hermesサービスのpinを v0.22.5 から v1.0.3 へ更新しました（比較は `docs/plans/hermes-retrieval-accuracy-log.md`）。v0.22.5 は CVE-2026-111497 への対応で入れた版です。

2026-12-18 に JPCERT 注意喚起 JPCERT-AT-2026-0041（Node.js 26.15.1 より前の 26 系の JSON.parse の脆弱性、CVE-2026-143945）への対応で、両Hermesサービスのpinを v1.0.3（Node 26.12.1）から v1.0.7（Node 26.15.1）へ更新しました。v1.0.7 の回答精度は測っていません。

v1.0.3 は chat の `mcp_servers.business_api.connect_timeout` を廃止予定と警告します。置き換え先のキーは無く、消すと Hermes 内部の既定（60秒）になります。今は 10 秒の指定がまだ効くので残しています。

Hermes本体の更新では、旧pinを `roles/release_pi5/defaults/main.yml` の `release_pi5_business_hermes_replaceable_images` に登録してから、guide/chatの現行pinを変更します。標準リリースはこのリストの旧イメージだけを置換し、その他の異なるイメージは拒否します。候補が失敗した場合は旧pinと元の稼働・停止状態へ戻します。revertする場合も、その時点の現行pinを同リストに登録する必要があります。替わる前の版をPi5に残す決まりは [Pi5 Docker旧リリースイメージ整理](./pi5-local-file-storage.md#pi5-docker旧リリースイメージ整理) にあります。

今回のNode 24 pinは上記multi-arch OCI indexを使用し、linux/arm64/v8 manifestは `sha256:398bcf38afb035ae76feb9ad3c7493a93feff4751351c65310811761e37bbfc7` です。次回のegress更新では、旧pinを `roles/release_pi5/defaults/main.yml` の `release_pi5_business_hermes_egress_replaceable_images` に登録してから、guide/chatの現行pinを変更し、indexとARM64 manifestのdigestを記録します。標準リリースはこのリストの旧イメージだけを置換し、その他の異なるイメージは拒否します。revertする場合も、その時点の現行pinを同リストに登録する必要があります。

## ローカル検証

proxyの実socket契約は次で確認します。

```bash
node --test infrastructure/docker/business-hermes-egress/proxy.test.mjs
```

Composeは、通常profile（業務Hermes無効）と `business-hermes` profile（runtime envをテスト用に差し込む）の両方を `docker compose config --quiet` で検証します。固定imageの新規volumeで本体health、未認証APIの401、正常停止とcleanupまで確認し、実OpenAIキーは使いません。

## 標準deployとrollback

Private Pi5へは接続しません。標準の変更分類、CI必須ジョブ、正確なSHAの成功を確認した後、監督レビューを経て業務Pi5だけを対象にします。

```bash
scripts/update-all-clients.sh <branch> infrastructure/ansible/inventory.yml --print-plan --limit raspberrypi5
scripts/update-all-clients.sh <branch> infrastructure/ansible/inventory.yml --detach --limit raspberrypi5
scripts/update-all-clients.sh <branch> infrastructure/ansible/inventory.yml --status <RUN_ID>
```

release_pi5は業務Hermesのdigestイメージを先にpullし、proxyとHermesのhealthを待ってから候補APIを切り替えます。Hermesの起動またはhealthが失敗した場合は候補トラフィックを切り替えず、従来のAPI/Webを残します。切替後にAPI/Webまたはスケジューラが失敗した場合は、標準release_pi5の旧slot復旧を使います。Hermesは独立サービスなので、業務案内が停止しても締付業務は継続します。

fresh releaseの開始時には既存の業務Hermesコンテナ状態を取得します。既存コンテナのdigestが今回のreleaseと違い、承認済み旧pinリストにもない場合は置換せず、API/Webのreleaseを失敗させて旧Hermesを保持します。既存コンテナが停止中だった場合、候補API/Webの検証失敗で新たに起動したHermesを停止して元の停止状態へ戻します。既存コンテナがない状態で新規起動した場合は、同じ失敗経路で新コンテナを削除します。API/Webのrollbackは業務Hermesのrollback済みを意味せず、Hermesの状態復旧はこの専用処理で確認します。

有効化フラグを無効にする場合、既存の業務Hermesは自動削除・停止せず現在状態を保ちます。停止・再開は業務Pi5だけを対象に、同じ標準Compose/release手順で明示的に実施し、Private Pi5へは操作しません。

## 確認項目

実機確認では、管理者がテスト専用作業セッションで締付NGイベントを1件作り、キオスクに提案本文が表示されないこと、管理画面のADMINだけが根拠文書・ページ・対象・短文を確認できることを確認します。業務操作を止めた状態でAIコンテナを停止し、案内が利用不可になって締付操作が成功することも確認します。別端末キー、別作業者、画面revision変更の応答が混ざらないことを確認します。実データのNG履歴を品質記録へ作る手順は使用せず、テスト用データだけを使います。

現時点ではVaultパスワード、Luna/OpenAIキー、Pi5へのdeploy、実OpenAI推論、実端末の複数利用者検証、DGX中央timerの実機有効状態、中央keep-warmのprofile IDと`system-prod-primary`の対応確認は未実施です。ローカル固定imageの本体healthと未認証拒否は検証済みです。


## フェーズ1の相談チャット検証状況（2026-09-07）

既存ガイドと分離した固定Hermes・DGX・実装API・分離DBで、自然文の検索、
訂正、担当者を変えた再開、案件分離、確認ボタン、認証付き写真、停止後の
復帰を検証した。業務データは合成fixtureを使用し、本番反映はまだ行っていない。
最新の検証記録と残条件は[フェーズ1計画](../plans/business-hermes-butler-phase1-execplan.md)を参照する。

対話姿勢はSOUL、項目の意味・正式な根拠はContext、調査方法はSkillで管理する。
API側は構造化応答・案件保存・認証・根拠カードを担う。model.max_tokensは
回答と案件状態の途中切れを避けるため当初1600とした（現行テンプレートは4000）。画像能力の合成probeは成功したが、
業務チャットは付随本文と写真カードを利用し、画像の視覚的読取りは行わない。
応答速度の最適化は利用者の実機体感後に判断する。

### 質問の型と先読みの試用（2026-09-13）

新しい相談では既存APIが元の質問を埋め込んだ「記録から回答」「原因と確認点」「公開要領の手順」と自由文補足を表示する。
候補表示と並行して先頭候補１件の読み取り回答を別Hermesセッションで準備する。
一致する選択だけ採用し、補足・別候補・相談状態の変更では破棄する。完成済みの先読みは30秒で失効する。
既存の `confirmation` / `selection` と取消APIを使い、閉じる・相談切替でも先読みを取り消す。
型の版、セッション隔離、検証と未達条件の詳細は[質問の型と先読みの実行計画](../plans/hermes-question-prefetch.md)を正本とする。

相談用SOULは `business-consultation` Skillをテンプレート展開時に含む。
APIのtoolsetはbusiness_apiのみ、`agent.max_turns` は試用時2、現行テンプレートは12。試用時も、上限時の要約が別途呼ばれるためLLM総呼出し２回の保証ではなかった。
`questionRecipe.speculative=true` では未選択でも候補の用件を実行し、結果の採否はアプリが決める。
通常は根拠のある短い本文で回答し、不足時は条件を確認する。Skillの改善は試用結果の評価後にレビューして反映する。
候補表示・利用者の選択待ち・選択後の回答完了・全体の時間を分けて記録し、先読みだけで10秒達成とはしない。

復帰には標準releaseで以前のAPI、Hermes設定、SOUL・Skillを一緒に戻す。

### 相談用Hermesの標準リリース手順

`release_pi5` が専用設定と永続candidate envを準備し、新APIへの切替後に
相談用egressとHermesを起動します。安定gatewayは専用bridgeへ `gateway`
のDNS alias付きで接続し、MCPはこのgateway経由で公開中APIへ届きます。
設定は変更前のバックアップを保持し、失敗時は設定・既存コンテナの稼働状態を
復旧します。新規コンテナだけを除去し、相談volumeは削除しません。
復旧処理が失敗した場合も既存APIのrollbackを続け、調査用バックアップを保持します。

実行は通常と同じ `scripts/update-all-clients.sh` の `--print-plan` と
`--limit raspberrypi5 --detach` を使います。独立した手動Compose起動は不要です。
