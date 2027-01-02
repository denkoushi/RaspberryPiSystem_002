# ドキュメント索引
- Mac を閉じたまま、iPhone の画面の承認で本番へ反映する(専用の鍵、パスキーの署名、戻し方): [ExecPlan](./plans/mac-less-release-approval-execplan.md)
- 指で入力の再現試験と短いつまみの確認 [ExecPlan](./plans/finger-pointer-replay.md)
- 検査図面の矢視先端に付随するX/Y寸法線: [Plan](./plans/2026-11-17-inspection-drawing-callout-dims.md)

- **製番ボードの同型機の品番の値共有**: site別の組、代表機への値統合、管理設定と共有値シート。正本: [ExecPlan](./plans/same-model-resource-minutes.md)

- 生産日程・負荷調整ボードの標準工数入力忘れ表示: [ExecPlan](./plans/grinding-planning-board-missing-standard-hours.md)

- 日程会議議事録の2形式取込・種類別自動登録: [ExecPlan](./plans/2026-11-09-d-schedule-second-excel.md)

- 切削021/022の1台ずつ分割・工程定義と完了記録（PR1）: [Plan](./plans/2026-11-09-sessaku-unit-split-ops-pr1.md)
- 切削の片操作・障害時のrequestId追跡・監査ログ: [Plan](./plans/2026-11-05-sessaku-split-pieces.md#不具合時に操作を追う)
- 在庫の準備（取込エラー取消・検索・タグ交換・課別選択肢）: [Plan](./plans/kiosk-inventory-setup-seigi.md)

- 10年安定稼働に向けた予防の計画（保守期限と更新の習慣、機械の寿命、データの増え方、期限のあるもの、100台の性能、担当の引き継ぎ）: [ExecPlan](./plans/ten-year-prevention-lifecycle-execplan.md)
- 端末100台規模に向けた不足点と改善計画（サーバーの予備機、全台の監視、停止中の記録、更新の並列化、使い捨て端末、SD保護、非力な機種）: [ExecPlan](./plans/fleet-100-scale-gap-execplan.md)
- 業務用 Pi5 の予備機と PostgreSQL 18 の複製、手動切り替え（100台計画の M2）: [ExecPlan](./plans/pi5-standby-replication-execplan.md)
- [治具配置ガイド（段取場カメラ・治具台帳・配置登録）](./plans/jig-placement-guide-execplan.md)
- キオスクのパレットバーコード送信待ち・重複防止: [Plan](./plans/2026-11-04-kiosk-pallet-offline-queue.md)
- 計画停電と停電明けの立ち上げ(停止タイマー、時刻合わせ、復電後の確認): [Runbook](./runbooks/power-outage-and-restart.md)
- 機種ごとの役割と資源（Pi5・Pi4・Pi3・Zero W / Zero 2W、搭載制限とM0実測）: [Runbook](./runbooks/device-model-roles.md)
- Pi Zero棚スキャナーの独立配備・運用: [Runbook](./runbooks/zero-edge-agent.md)
- Pi Zero 2 W 監視カメラ(人が来たときだけ静止画を保存): [Runbook](./runbooks/watch-camera.md)
- キオスクのポータル画面・端末別カード選択: [Plan](./plans/kiosk-portal.md)
- フローティングChatの操作ガイド（組立の登録・編集、固定案内の最初のスライス）: [ExecPlan](./plans/hermes-operation-guide-execplan.md)
- フローティングChatをシステム全体の案内役にする（操作の問い合わせ、不具合の受付、入口の一本化、計測）: [ExecPlan](./plans/kiosk-chat-system-guide-execplan.md)
- キオスク操作ガイド(現場向け。全画面の基本操作とよくある困りごと、Chat の案内役の知識の正本): [書き方](./kiosk-operation-guide/README.md) / [共通: 困ったとき](./kiosk-operation-guide/common/troubleshooting.md)
- 機種×工程ごとの要領書（組立手順書を正本に、型番×工程の割り当てと閲覧、Gmail素材取込、ナレッジ連携）: [ExecPlan](./plans/procedure-manuals-execplan.md)
- 要領書の作業動画を自動編集（映像から場面の区切りと字幕の案、人が確定して記録）: [ExecPlan](./plans/procedure-video-auto-edit-execplan.md)
- Chatに投げ込んだ素材をAIが手順書に仕立てる（種類別の承認・段階的な写真への書き込み・DocJev評価）: [ExecPlan](./plans/hermes-knowledge-procedures-execplan.md)
- 端末の拠点を明示設定へ移行（Mac代理操作の設定化・誤拠点データの統合）: [ExecPlan](./plans/explicit-site-scope-execplan.md)
- Hermes横断レコード検索（ソースカタログ・検索計画・手元評価・5秒目標）: [ADR](./decisions/ADR-20260923-hermes-cross-source-retrieval.md) / [ExecPlan](./plans/hermes-cross-source-retrieval-execplan.md)
- Hermes横断検索の土台（ソース追加の共通口・PostgreSQL索引・ページ文脈。2つ目のソースは公開済み手順書）: [ExecPlan](./plans/hermes-cross-source-foundation-execplan.md)
- Hermesトルクレンチ訓練の検索ソース（セッション・従業員・チーム集計、既定OFF）: [ExecPlan](./plans/hermes-torque-training-source-execplan.md)
- Hermes検索のオフラインDGXエンリッチメント（既定OFF、照会時は呼ばない）: [Plan](./plans/hermes-dgx-retrieval-enrichment.md)
- Hermes検索の精度改善の履歴（採用・不採用とも数値つき）: [Log](./plans/hermes-retrieval-accuracy-log.md)
- キオスク操作案内（Chat の「画面の操作方法を見る」）の当たり率の履歴: [Log](./plans/kiosk-operation-guide-accuracy-log.md)
- DGX Sparkを夜間の仕込み役にする（夜に下ごしらえ・索引・紐づけ、昼は質問だけ）: [ExecPlan](./plans/dgx-night-preparation-execplan.md)
- Hermes retrieval hybrid and enrichment aliases: [ADR-20260924](./decisions/ADR-20260924-hermes-retrieval-hybrid-enrichment.md)
- Hermes/JEV不適合検索の引き継ぎ・達成範囲・未検証事項: [Handoff Plan](./plans/hermes-jev-search-handoff-20260923.md)
- 生産日程スナップショットの所有境界: [ExecPlan](./plans/production-schedule-snapshot-boundary-execplan.md)
- 生産日程検索の所有境界と互換性維持: [ExecPlan](./plans/production-schedule-lookup-boundary-execplan.md)

- [Business Hermes signage live data](./plans/business-hermes-signage-live-data.md)
- [Signage admin unification, web page capture, data boards](./plans/signage-admin-unification-execplan.md)

> **注意**: このINDEX.mdは、各種ドキュメント（docs/）の「入口」として機能します。
> - プロジェクト管理ドキュメント（EXEC_PLAN.md）は [EXEC_PLAN.md](../EXEC_PLAN.md) を参照してください。
> - ドキュメント体系の基本思想については [README.md](../README.md) の「ドキュメント体系の基本思想」セクションを参照してください。

---

## 🎯 目的別インデックス

- 製番ボードの即時表示と順次保存: [ExecPlan](./plans/planning-board-background-writes.md)
- 製番ボードの読み取りを、変わった製番だけの読み直しに替える: [ExecPlan](./plans/planning-board-incremental-read-execplan.md)
- キオスクの画面を端末内のデータで動かし、変わった分だけを同期する(仙台01、ほかの Pi4、新しい画面): [ExecPlan](./plans/kiosk-local-data-sync-execplan.md)
- 生産日程の行が何倍に増えても画面の待ち時間を増やさない（状態の比べ方、1工程1行の保証、整えた表）: [ExecPlan](./plans/production-schedule-growth-execplan.md)

- SharePoint作業要領の受信・ラズパイ側統合・参照API: [ExecPlan](./plans/sharepoint-work-instructions-execplan.md)
- 段取写真の端末同期: [ExecPlan](./plans/setup-photo-local-sync-execplan.md)
- 自主検査 作業要領UI/UX: [ExecPlan](./plans/self-inspection-work-instruction-uiux.md)
- 減らせる検査（自主検査の記録から検査を1段ずつ減らす判定・Cpk基準切替・変化点・承認記録）: [ExecPlan](./plans/self-inspection-reduction-insights-execplan.md)
- 設備稼働（信号灯センサーの日報から停止・異常・悪化傾向を出すキオスク画面と、センサー設定・過去分取り込み）: [ExecPlan](./plans/machine-signal-uptime-execplan.md)
- SCAW不適合の日次取込・current/revision・安全な検証と運用: [ExecPlan](./plans/scaw-nonconformity-self-inspection-execplan.md) · [Operations Runbook](./runbooks/scaw-nonconformity-self-inspection.md)

### 自主検査一覧・記録確認UI/UX（2026-08-21・実装中）

- **固定ペイン内の情報優先度と、閲覧／操作認証の分離**: 製番・機種名・品名、資源日本語名、分までの最終更新を優先し、記録確認を未完了／完了記録／削除履歴へ整理する。閲覧はclient-key、承認はNFC、設定変更は操作時共有パスワードとする。**正本**: [ExecPlan](./plans/kiosk-self-inspection-record-view-uiux-execplan.md) · [ADR](./decisions/ADR-20260821-self-inspection-record-view-uiux.md) · [KB-320](./knowledge-base/KB-320-kiosk-part-measurement.md) · [Runbook](./runbooks/kiosk-part-measurement.md)

### 業務Pi 5 Google Drive暗号化DR（2026-08-20・ローカル実装／検証中）

- **全損復旧用の独立resticスナップショット**: Dropboxは個別復元、Google DriveはPi 5全損DR。**正本**: [ExecPlan](./plans/google-drive-disaster-recovery-execplan.md) · [ADR](./decisions/ADR-20260820-google-drive-disaster-recovery.md) · [Runbook](./runbooks/google-drive-disaster-recovery.md) · [バックアップ・リストアガイド](./guides/backup-and-restore.md)
- **Pi5 復旧訓練（切り替えなし）**: 予備機で復旧時間を測り、許容停止時間・許容損失を決めるための [Runbook・記録表](./runbooks/pi5-restore-drill.md)。
- **本番 API を止めて戻す練習**: 端末と見張りが停止に気づき、戻った後につなぎ直すかを確かめる [Runbook・記録表](./runbooks/pi5-api-stop-drill.md)。
- **Pi4 SDカードの週次バックアップと交換**: Pi5がPi4のSDを週1回Pi5 SSDへ暗号化保存しGoogle Driveへも複製、故障時はPi5から同じ端末用の新しいSDへ復元。**正本**: [Runbook](./runbooks/pi4-sd-card-backup.md) · [ADR](./decisions/ADR-20260930-pi4-sd-card-backup.md) · [ExecPlan](./plans/pi4-sd-card-backup-execplan.md)
- **Pi4 キオスクの予備機差し替え**: SD・本体・両方の故障時の手順、旧識別の隔離と30分目標の訓練。[Runbook](./runbooks/pi4-spare-swap.md)

### キオスクお問い合わせ受信箱（2026-10-09）

- **Mac から業務用 Pi5 の健康確認と復旧通知**: [Runbook](./runbooks/mac-pi5-watchdog.md)
- **自宅の PC から業務用 Pi5 の反映の状態と健康確認を読む**(読むだけ): [Runbook](./runbooks/pc-pi5-watch.md)
- **自宅の PC からアプリの PR をマージする道具**(切り替えの日まで `merge` は使わない): [Runbook](./runbooks/pc-merge-gate.md)
- **自宅の PC から業務用 Pi5 へ反映する**(検証場の3本→反映→版の確認。設置は Mac): [Runbook](./runbooks/pc-release.md)
- **自宅の PC から Pi5 経由で DeepSeek に質問する**(質問だけ。設置は Mac): [Runbook](./runbooks/pc-ask-deepseek.md)
- **お問い合わせを端末で受けて返信**: 指定した端末の丸ボタンが未読でオレンジになり、社員証タッチで読んで返信できる。**正本**: [Runbook](./runbooks/kiosk-inquiry-inbox.md)

### Deployワークフロー安全短縮 Phase 1–2（2026-07-29 · Phase 2実装済み）

- **リスクベース4段階品質ゲート**: PR Deploy影響表と不足申告validatorを既存schemaVersion 6分類へ軽量接続。**正本**: [ExecPlan](./plans/risk-based-four-stage-quality-gates-execplan.md) · [ADR](./decisions/ADR-20260810-risk-based-deploy-impact-contract.md) · [CI Guide](./guides/ci-branch-protection.md#pr-deploy影響表4段階品質ゲート)
- **本番設定漏れと端末周辺機器のfail-closed化**: 全`VITE_*`経路の型付きCI監査、NFC readiness、NFC／Barcode／Torqueの1分監視とSlack通知。**正本**: [ExecPlan](./plans/fail-closed-production-config-and-terminal-health-execplan.md) · [ADR](./decisions/ADR-20260729-fail-closed-production-config-and-terminal-health.md) · [KB-403](./knowledge-base/KB-403-production-config-contract-and-nfc-health.md)
- **安全ゲートを維持したCI／対象分類／build cache短縮**: 安全なmain pushだけを変更認識型にし、Pi5 Web設定を`server-app`として所有、Kioskは再読込のみ・Pi3は対象外とする。**正本**: [ExecPlan](./plans/deploy-workflow-safe-shortening-execplan.md) · [ADR](./decisions/ADR-20260728-change-aware-main-ci-and-server-web-ownership.md) · [CI Guide](./guides/ci-branch-protection.md) · [Deploy Guide](./guides/deployment.md)
- **署名済みARM64 API/Web pairの事前buildとPi5昇格**: exact main SHAと設定hashへ結合し、欠落時は既存local build、整合性不一致は停止する。共有既定OFF・本番Pi5だけ明示ON。**正本**: [ExecPlan](./plans/deploy-workflow-artifact-promotion-execplan.md) · [ADR](./decisions/ADR-20260728-attested-arm64-release-artifact-promotion.md)
- **成果物取得timeoutとcanary承認handoffの修正**: 処理別上限・30秒heartbeat・構造化timeoutを追加し、`--status`からrun固有の人承認操作を明示する。**正本**: [ExecPlan](./plans/deploy-artifact-timeout-canary-handoff-execplan.md) · [Deploy Guide](./guides/deployment.md)
- **Pi5 API成果物の有界runtime化と単一SSD保存安全化**: API pull 1200秒・全体1500秒の有界運用を維持し、API専用依存・Ansible Core・headless shellでARM64 OCIを32.98%削減。業務ファイルは既存SSD上のまま、原子的保存・SHA-256 catalog・容量guard・leader backfillを追加する。**正本**: [Image ADR](./decisions/ADR-20260730-bounded-api-runtime-artifact.md) · [Storage ADR](./decisions/ADR-20260731-single-ssd-durable-file-storage.md) · [Storage Runbook](./runbooks/pi5-local-file-storage.md) · [KB-404](./knowledge-base/KB-404-pi5-ghcr-api-image-pull-timeout.md) · [ExecPlan](./plans/pi5-api-image-local-storage-scalability-execplan.md)

### 検査図面 取説の実コード生成・自動保守（2026-08-01 · ローカル実装）

- **本番Reactルートから9シートを決定的生成**: 固定Playwrightコンテナで実画面・注釈済みPNG・自己完結HTML・manifestを生成し、関連実装変更で成果物が古ければCIを停止する。必須は橙実線、任意は控えめなスレート破線。**正本**: [ExecPlan](./plans/kiosk-sop-generated-maintenance-execplan.md) · [表示補正Plan](./plans/kiosk-sop-visual-layout-correction-execplan.md) · [ADR](./decisions/ADR-20260801-kiosk-sop-generated-from-production-ui.md) · [Preview](./design-previews/kiosk-inspection-drawing-edit-existing-sop.html)
- **旧手書きSOP（履歴）**: [Superseded Plan](./plans/kiosk-inspection-drawing-edit-existing-sop.md) · [Viewer ExecPlan](./plans/kiosk-sop-popup-viewer-execplan.md) · [Step-rail ADR](./decisions/ADR-20260728-inspection-drawing-sop-step-rail.md)
- **レイアウト見本（寸法・公差6手順・単画面）**: [Plan](./plans/kiosk-inspection-drawing-dimension-tolerance-sop-1page.md) · [Preview](./design-previews/kiosk-inspection-drawing-dimension-tolerance-sop-1page.html)

### 組立V3承認UI/UX 回帰復旧（2026-07-27 · main正式統合）

- **右ペイン・空白帯・状態色・機種名候補選択を現行ステップUIへ復元**: 7月25日承認版を履歴ごと現在の矩形／共通マーカー／NFC／新viewerへ統合し、feature branch直接配備による再発を防ぐ。**正本**: [Recovery ExecPlan](./plans/assembly-approved-uiux-regression-recovery-execplan.md) · [KB-402](./knowledge-base/KB-402-assembly-approved-uiux-feature-branch-overwrite.md) · [ADR](./decisions/ADR-20260725-kiosk-assembly-work-uiux-and-machine-name-picker.md)

### 組立手順 矩形フォーカス・独立ステップ・全体俯瞰（2026-07-27 · 新ステップUI完全移行follow-up）

- **複数文書の任意ページ／矩形を最大300の表示ステップへ構成**: 元画像とページ座標の丸数字・チェック・矢視を共有し、ストーリーボード、指示・重要度、cropミニマップ、平坦な前後手順を追加する。旧テンプレートも動的展開したステップを常に新UIで表示し、旧作業Canvasへ戻さない。**正本**: [ExecPlan](./plans/assembly-procedure-step-storyboard-execplan.md) · [共通マーカーFollow-up](./plans/assembly-crop-shared-marker-followup-execplan.md) · [新UI完全移行Follow-up](./plans/assembly-work-sequence-viewer-only-execplan.md) · [ADR](./decisions/ADR-20260726-assembly-template-procedure-steps.md)

### 組立テンプレート・文書順統合エディター（2026-07-26 · ローカル実装・検証）

- **文書順・工程・締付/チェックマーカーを一画面・一版へ統合**: テンプレート版が1～50文書の順序を所有し、作業セッションは開始時の版を再現する。単一文書では文書/工程ペインを閉じてcanvasを最大化する。旧機種名別閲覧順の外部APIは廃止し、既存DB行だけを未改版テンプレートのread-only fallbackにする。旧UI URLはテンプレート一覧へredirectする。表示単位をページ／矩形ステップへ拡張する後継は上記「矩形フォーカス」計画を参照。**正本**: [ExecPlan](./plans/assembly-unified-template-editor-execplan.md) · [ADR](./decisions/ADR-20260726-assembly-template-owned-procedure-sequence.md)

### 標準Deploy release identity監査（2026-07-21 · 調査完了・offline実装Go・実機No-Go）

- **Pi5 Web・browser・terminal Git・Local artifact/runtimeのidentity分離**: approved read-only evidenceでstale browser原因を確認。typed release claimsとmutation/activation/verification target分離はoffline実装Go、bootstrap・Local実行・再配布は新しい実機承認までNo-Go。**正本**: [KB-401](./knowledge-base/KB-401-deploy-release-identity-runtime-audit.md) · [ADR](./decisions/ADR-20260721-deploy-release-identity-and-activation.md) · [Ready ExecPlan](./plans/deploy-release-identity-architecture-execplan.md) · [Completed evidence manifest](./plans/deploy-release-identity-readonly-evidence-manifest.md)

### デプロイ全経路の事前検証（2026-07-19 · 実装・検証中）

- **停止要因の一括検出と全ルート証明**: local、Pi5、Kiosk、Signage、rollback、cancel、中断復旧、最終証跡の23段階を機械可読な契約へ集約し、全件収集型preflightと既存障害注入試験へ結合する。**正本**: [ExecPlan](./plans/deployment-exhaustive-preflight-execplan.md) · [Guide](./guides/deployment.md#実行前確認)

### AIエージェント運用

- **Codex/Cursor agmsg連携**: Codex主導・Cursor実行役のローカル協調手順。**記録**: [Guide](./guides/agmsg-codex-cursor-collaboration.md)
- **タスク用Git branch/worktreeライフサイクル（2026-08-21・実装中）**: mainの無関係なWIPやdivergenceで対象taskを止めず、merged taskだけを安全にcleanupする。**正本**: [ADR](./decisions/ADR-20260821-repository-task-lifecycle-automation.md) · [Operations Guide](./guides/git-task-lifecycle.md) · [ExecPlan](./plans/repository-task-lifecycle-automation-execplan.md)

### 最新アップデート（2026-07-17 · 組立トルクレンチ締付トレーサビリティ · ローカル実装済・実機parser待ち）

- **型番別の登録設定照合・接続1操作（2026-08-27）**: 設定履歴を保持し、照合不要の型番はボルト条件を正本として毎接続の現物確認で使用する。**正本**: [ADR](./decisions/ADR-20260827-torque-wrench-optional-settings.md) · [ExecPlan](./plans/torque-wrench-optional-settings-execplan.md)
- **トルク訓練の標準14メニューとワンタッチレンチ準備（2026-08-26・ローカル実装済）**: 対応レンチ未登録を含む標準メニューを表示し、サーバー確定値の設定履歴・現物確認・agent接続を1操作で進める。**正本**: [ADR](./decisions/ADR-20260826-torque-training-one-touch-wrench-preparation.md) · [API](./modules/measuring-instruments/api.md#組立トルク訓練) · [UI](./modules/measuring-instruments/ui.md#組立トルク訓練ui)
- **共用トルクレンチの複数端末排他接続（2026-07-22）**: Pi5/PostgreSQLリース、世代fence、外付けBluetoothガード、明示的な使用開始・終了・現物引継ぎをRelease AとしてPi5・StoneBase・Assembly-01へ配備済み。通常移動と非重複の現物引継ぎは実機確認済みで、二段階確認の連続入力インターロック是正と逆方向受入を継続中。enforcementは未有効。**正本**: [ExecPlan](./plans/assembly-torque-wrench-connection-lease-execplan.md) · [Runbook](./runbooks/assembly-torque-agent.md) · [ADR](./decisions/ADR-20260722-assembly-torque-wrench-connection-lease.md)
- **組立・訓練を横断するトルクレンチ所有権共通化（2026-08-18・実装中）**: 1台のレンチを全端末・全機能で0または1所有者に限定し、訓練からの二段階引継ぎ、旧画面releaseの安全なno-op、同一token通信復旧を共通化する。**正本**: [ExecPlan](./plans/torque-wrench-global-ownership-execplan.md) · [ADR](./decisions/ADR-20260818-torque-wrench-global-ownership.md) · [Runbook](./runbooks/assembly-torque-agent.md)
- **署名済みrelease-set v2によるトルクレンチatomic cutover（2026-08-18・実装中）**: API/Webと別main commitの検証済みtorque-agent digestを署名付きadoption・組合せ互換証跡で採用し、全対象への事前staging後だけ停止する。**正本**: [ExecPlan](./plans/release-set-v2-torque-cutover-execplan.md) · [ADR](./decisions/ADR-20260818-release-set-v2-component-adoption.md) · [Deploy Guide](./guides/deployment.md)
- **トルクレンチ現物確認の全作業ID間再利用（2026-07-23）**: 作業開始元端末を監査情報として残しつつ、現在端末の接続リースが採用した確認を、同一レンチ・最新設定・締付条件・状態・校正を満たす別作業ID／別ロットで再利用する。別端末移動では新規確認と取得／二段階引継ぎが必須で、enforcementは未有効。**正本**: [ExecPlan](./plans/assembly-torque-cross-work-id-reuse-execplan.md) · [ADR](./decisions/ADR-20260723-assembly-torque-cross-work-id-confirmation-reuse.md) · [Runbook](./runbooks/assembly-torque-agent.md)

- **物理トルクレンチと締付実績の追跡**: `MeasuringInstrument`を物理資産の正本として再利用し、型番・製造番号・適合グループ・追記専用設定履歴、REQUIREDテンプレート、現物確認、誤レンチ拒否監査、冪等agent入力、管理者例外入力を追加。丸数字の同一条件反映と確認引継ぎを実装。CEM3-BTLA正式parserは実機fixture承認待ちで、未デプロイ。**正本**: [ExecPlan](./plans/assembly-torque-wrench-traceability-execplan.md) · [Assembly Plan](./plans/kiosk-assembly-torque-management-mvp.md) · [Torque Runbook](./runbooks/assembly-torque-agent.md) · [Client-agent Runbook](./runbooks/client-agent-addition.md) · [ADR](./decisions/ADR-20260717-assembly-torque-wrench-traceability.md)
- **組立 作業用ID・製品構成・正式ID**: 作業開始IDを作業用IDとして扱い、完成済みサブアセンブリの階層構成と最上位正式IDの履歴付与を実装。2026-07-26からロットは`${製番}-${3桁連番}`を自動発行し、開始／再開NFC履歴と不可逆な論理無効化を採用。**正本**: [自動採番等ExecPlan](./plans/assembly-auto-id-nfc-invalidation-execplan.md) · [新ADR](./decisions/ADR-20260726-assembly-auto-id-operator-access-invalidation.md) · [作業用ID ADR](./decisions/ADR-20260720-assembly-work-id-genealogy-and-formal-id.md)

### 最新アップデート（2026-07-14 · Deploy事前案内 + 組立ライブラリ／テンプレート編集UI · 実装済・未デプロイ）

- **非遮蔽Deployカード・組立ズーム／矢視・2行ライブラリ・全件候補**: 実装・ローカル検証済み、未デプロイ。**正本**: [Plan](./plans/kiosk-deploy-notice-assembly-ui.md) · [Assembly Plan](./plans/kiosk-assembly-torque-management-mvp.md) · [ADR](./decisions/ADR-20260714-assembly-marker-callout-and-shared-image-canvas.md)

### 最新アップデート（2026-07-14 · 組立トップ 個体別3ペインカード · 実装済・未デプロイ）

- **製番・機種・S/N・進捗を個体カードで統一表示**: `着手前` はロット内S/Nを個別カード化、`仕掛中` / `完了・承認` も同一の閉じた1.5行カードへ統一。上部に登録ロット・仕掛中・承認待ちKPI、カード内の状態ラベルは廃止。右ロット登録とAPI/DBは不変。**正本**: [Plan](./plans/kiosk-assembly-home-unit-cards.md) · [ADR Decision 8](./decisions/ADR-20260707-assembly-kiosk-record-approval-and-ui-consistency.md) · [Preview](./design-previews/kiosk-assembly-home-unit-cards-preview.html)

### Terminal profile static data（2026-08-08 · 現行）

- **Pi3/Pi4の静的な影響分類とclient agent契約**: `terminal-profile-registry.json` はprofile ID、path mapping、component mapping、host selector、clientAgentsだけを保持する。配布と切替の実行は標準Ansible routeが所有する。**正本**: [Architecture](./architecture/deployment-modules.md) · [Guide](./guides/deployment.md) · [Runbook](./runbooks/client-agent-addition.md)

### 計画（2026-07-12 · デプロイ対象最小化 / カナリア・ホールド · 実装済・本番 shadow 評価待ち）

- **対象最小化・カナリア・ホールド・Pi5冪等スキップ**: [ADR](./decisions/ADR-20260712-deploy-target-minimization-canary-hold.md) · [Plan](./plans/rolling-terminal-bluegreen-deploy.md) · [Refactor ExecPlan](./plans/deployment-foundation-refactor-execplan.md) · [速度改善ExecPlan](./plans/deploy-speed-optimization-execplan.md) · [deployment](./guides/deployment.md#標準更新入口)

### 計画（2026-07-11 · 自主検査 confirm guard / 下書き仕掛中 · 本番反映済）

- **CONFIRMED 降格防止 + 下書きも仕掛中表示**: [Plan](./plans/self-inspection-confirm-guard-wip-draft.md) · [ADR](./decisions/ADR-20260710-self-inspection-draft-confirmed.md) · [KB-320](./knowledge-base/KB-320-kiosk-part-measurement.md#自主検査-confirm-guard-wip-draft-2026-07-11) · [deployment](archive/deployments/2026-07.md#self-inspection-confirm-guard-wip-draft-2026-07-11)

### 計画（2026-07-10 · 自主検査自動保存 / 指差し / テンプレ新規制限 · 実装済・未デプロイ）

- **自主検査 NFCゲート+下書き自動保存+確定 / 検査図面指差し+密度 / 同一キー新規UI封鎖**: フェーズ実装済（stacked branch）。**正本**: [Plan](./plans/self-inspection-autosave-callout-template-lock.md) · [ADR callout](./decisions/ADR-20260710-inspection-drawing-callout-tip.md) · [ADR draft](./decisions/ADR-20260710-self-inspection-draft-confirmed.md) · [Preview 指差し](./design-previews/kiosk-inspection-drawing-callout-pointer-preview.html) · [Preview 概要](./design-previews/kiosk-self-inspection-autosave-callout-preview.html) · [KB-320 指差し](./knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-指差し-密度-新規封鎖-2026-07-10) · [KB-320 自動保存](./knowledge-base/KB-320-kiosk-part-measurement.md#自主検査-nfcゲート-下書き自動保存-2026-07-10)

### 最新アップデート（2026-07-10 · 検査図面 全件数字検索 + 無効モード · Pi5/StoneBase先行）

- **検査図面名の全件数字検索と安全な無効操作**: 図面名ASCII数字による全件PostgreSQL検索。行の「無効」は常時表示し、無効化済み項目は既定非表示、`無効ON/OFF`で表示を切り替える。実機確認OK後、Pi5 + Pi4全5台へ反映済み。Pi3は対象外。**正本**: [Plan](./plans/kiosk-inspection-drawing-server-digit-search-retire-mode.md) · [Deployment](archive/deployments/2026-07.md#inspection-drawing-server-digit-search-retire-mode-2026-07-10)

### 最新アップデート（2026-07-09 · 組立トップ 3ペイン表形式 · Pi5+StoneBase 反映済）

- **組立トップ左列をカード→表へ**: 登録済みロット（グループ行＋シリアル行）/ 仕掛中（進捗バー）/ 完了。Web only · HEAD **`a78a36d5`** · Detach **`20260709-145104-6472`** / **`20260709-145454-28187`** · Phase12 **45/0/0**。**正本**: [Plan](./plans/kiosk-assembly-home-table-layout.md) · [ADR Decision 6](./decisions/ADR-20260707-assembly-kiosk-record-approval-and-ui-consistency.md) · [Preview](./design-previews/kiosk-assembly-home-table-layout-preview.html) · [Deployment](archive/deployments/2026-07.md#kiosk-assembly-home-table-layout-2026-07-09)
- **組立トップ密度改善（3列・開閉・行高0.75）**: 左 `xl:grid-cols-3` · 既定閉じ · 操作は `min-h-11` · Web only · HEAD **`726cb100`** · Detach Pi5/StoneBase **`20260709-160731-25664`** / **`20260709-161147-1963`** · 残Pi4 **`20260709-161935-49`** · Phase12 **45/0/0** · 実機OK。**正本**: [Plan](./plans/kiosk-assembly-home-dense-3col.md) · [ADR Decision 7](./decisions/ADR-20260707-assembly-kiosk-record-approval-and-ui-consistency.md) · [Preview](./design-previews/kiosk-assembly-home-table-dense-3col-preview.html) · [Deployment](archive/deployments/2026-07.md#kiosk-assembly-home-dense-3col-2026-07-09)

### 最新アップデート（2026-07-09 · 組立作業画面オペレータ向けレイアウト + contain-fit · 本番反映済 · 実機OK）

- **組立作業セッション UI**: タイトル「組立作業」・1行ヘッダー・テンプレ/Excel ボタン削除（API は維持）・左見出し帯削除・手順書 contain-fit 最大表示。Web only · Pi5+Pi4×5 反映済 / Pi3 対象外。**正本**: [ADR](./decisions/ADR-20260709-assembly-work-session-operator-layout.md) · [Preview](./design-previews/kiosk-assembly-work-session-operator-layout-preview.html) · [Deployment](archive/deployments/2026-07.md#kiosk-assembly-work-session-operator-layout-2026-07-09)

### 最新アップデート（2026-07-09 · 検査図面 作成/改版レイアウト修正 · 本番反映済 · 実機OK）

- **検査図面レイアウト修正（KB-399）**: toolbar-slot `shrink-0` + aside `overflow-hidden`。Web only · Pi5+Pi4×5 反映済 / Pi3 対象外。**正本**: [KB-399](./knowledge-base/KB-399-inspection-drawing-create-layout-regression.md) · [Deployment](archive/deployments/2026-07.md#inspection-drawing-create-layout-regression-2026-07-09)

### 最新アップデート（2026-07-08 · 検査図面 工程変更/品番サジェスト/ボタン右寄せ + 組立トップ 製番検索高速化/指示数ロット数 · 本番反映済）

- **検査図面ライブラリ UX + 通し**: 数字テンキー絞り込み・無効ボタン・右ペイン密度・深さ通し（depthMode）。**正本**: [Plan](./plans/kiosk-inspection-drawing-library-ux-and-depth-through.md) · [ADR](./decisions/ADR-20260709-inspection-drawing-depth-through-mode.md) · [Preview テンキー](./design-previews/kiosk-inspection-drawing-library-retire-and-keypad-preview.html) · [Preview 通し](./design-previews/kiosk-inspection-drawing-depth-through-mode-preview.html)
- **検査図面と組立トップの改修**: 工程（切削/研削）の系譜一括変更API、品番の生産日程サジェスト、ツールバー右寄せ、製番候補検索の winner 条件除去+式インデックス、ロット数を指示数最頻値（実績フォールバック付き）へ変更。**正本**: [ADR](./decisions/ADR-20260708-kiosk-inspection-drawing-and-assembly-start-improvements.md) · [Deployment](archive/deployments/2026-07.md#kiosk-inspection-drawing-process-change-assembly-start-speedup-2026-07-08)

### 計画・設計（2026-07-08 · 組立統合ワークフロー Phase 1 · schema + 設計正本 · 未デプロイ）

- **組立統合ワークフロー ExecPlan（Phase 1–4）**: 公開ゲート・複数ページ手順書・ページ単位ボルト/チェックマーカー・完了条件。**正本**: [Plan](./plans/assembly-unified-workflow-execplan.md)
- **ページ単位マーカーと公開ゲート ADR**: ADR-20260707 閲覧順限定をテンプレートマーカー配置で部分 supersede。**正本**: [ADR](./decisions/ADR-20260708-assembly-page-level-markers-and-publish-gate.md)
- **組立手順書 Gmail 取込**: 件名 `DocumentASM` のPDF/JPEG添付を下書き登録し、成功後だけ処理済みラベル付きでゴミ箱へ移動。**正本**: [Plan](./plans/assembly-procedure-gmail-import-execplan.md) · [ADR](./decisions/ADR-20260724-assembly-procedure-gmail-import.md) · [Gmail setup](./guides/gmail-setup-guide.md#3b-組立手順書ライブラリgmailpdf--jpeg-添付)

### 最新アップデート（2026-07-07 · 組立キオスク改良 第2弾（記録確認+NFC承認 / プレビュー認証修正 / トップUI統一） · 本番反映済）

- **組立記録確認とトップUI統一**: 完了した製品のクリック閲覧+NFC承認ページ `/kiosk/assembly/record-approvals` を新設（`AssemblyWorkSessionApproval` 追加・非破壊migration）。閲覧順設定プレビューの壊れ画像（認証付き `<img src>` 401）を保護画像フック経由に修正。トップの3ヘッダボタンを `ghostOnDark` に統一し、仕掛中/完了ペインを複数列カード化。main **`be576f8c`** · CI **`28846859941` success** · Deploy **`20260707-155652-23773`** · Phase12 **45/0/0**。**正本**: [ADR](./decisions/ADR-20260707-assembly-kiosk-record-approval-and-ui-consistency.md) · [Deployment](archive/deployments/2026-07.md#kiosk-assembly-record-approval-2026-07-07)

### 最新アップデート（2026-07-07 · 組立キオスク改良（閲覧順の組立ライブラリ限定 + プレビュー / 完了ペイン + ロット数 + NFC作業者入力） · 本番反映済）

- **組立キオスク機能改良**: 閲覧順設定の対象を組立ライブラリ手順書（`AssemblyProcedureDocument`）に変更（非破壊migration・既存PDF参照は互換維持）し3ペイン化（プレビュー追加）。組立トップに完了した製品ペイン・ロット数（生産実績 `FSEIBAN`×`lotQty`）・NFC作業者入力を追加。ライブラリ画面の「検査図面へ」「新規」「作業」ボタンと旧 `/kiosk/assembly/work/start` を削除。main **`c81f40c3`** · CI **`28841340246` success** · Deploy **`20260707-133922-15040`** · Phase12 **45/0/0**。**正本**: [ADR](./decisions/ADR-20260707-assembly-procedure-order-library-scope.md) · [Deployment](archive/deployments/2026-07.md#kiosk-assembly-improvements-2026-07-07)

### 最新アップデート（2026-07-06 · キオスク表示性能最適化（図面派生画像 / gzip / 要領書summary） · 未デプロイ）

- **キオスク表示速度の最適化**: 図面のリサイズ済みWebP派生配信（`?w=`）、APIレスポンスgzip圧縮、順位ボードhydrate SQLのLATERAL化、`GET /api/kiosk-documents` の `fields=summary`+`limit`（件数非依存化）。ローカル実測で図面転送 −93%、順位ボードJSON −93%、要領書一覧 35MB/473ms→208KB/12ms（1500件時）。**正本**: [ADR](./decisions/ADR-20260706-kiosk-display-performance-optimizations.md)

### 最新アップデート（2026-07-06 · 組立キオスク PDF閲覧順設定 + ページ送りビューア · 本番反映済）

- **機種名ごとのPDF要領書閲覧順設定**: 既存 `KioskDocument` PDF を正本にし、組立側は機種名キーごとの閲覧順と任意ラベルだけを保持。`/kiosk/assembly/procedure-order-settings` は2520共有パスワードで認証し、作業画面は設定済みならPDFページ送りビューア、未設定/無効/ページ無しなら従来の単一手順画像へfallback。**`ad6eaa00`** · PR **#957** · CI **`28789861728` success** · Deploy **`20260706-212700-28308`** · Phase12 **45/0/0**。**正本**: [Plan](./plans/kiosk-assembly-torque-management-mvp.md) · [Deployment](archive/deployments/2026-07.md#kiosk-assembly-procedure-order-viewer-2026-07-06)

### 最新アップデート（2026-07-06 · 組立キオスク 製番起点開始導線 + 仕掛中可視化）

- **組立開始を製番起点へ変更**: `/kiosk/assembly` を作業者向けの製番検索・機種名表示・シリアルソフトテンキー・開始/再開・仕掛中一覧に変更し、既存の手順書ライブラリ/組立テンプレート管理は `/kiosk/assembly/library` へ退避。`FSEIBAN + serialNo` の仕掛中は既存セッションへ再開する。**`b2ddbbd9`** · PR **#956** · CI **`28782487173` success** · Deploy **`20260706-185942-11851`** · Phase12 **45/0/0**。**正本**: [Plan](./plans/kiosk-assembly-torque-management-mvp.md) · [Deployment](archive/deployments/2026-07.md#kiosk-assembly-seiban-start-flow-2026-07-06)

### 最新アップデート（2026-07-06 · キオスク端末別 起動先 + 持出タブ回帰修正）

- **端末ごとのキオスク起動先**: `起動先` で `2タグスキャン` / `写真撮影持出` / `順位ボード` / `組立` を選択。`組立` 起動先で `持出` タブが戻される回帰も修正し、Pi5 + Pi4 全5台へ反映済み。**正本**: [Runbook](./runbooks/kiosk-device-initial-route.md)

### 最新アップデート（2026-07-06 · キオスク検査図面 公差入力 実機フィードバック対応）

- **公差入力の実機フィードバック対応**: 幾何公差候補に `0` を追加し、候補選択後も再フォーカスで別候補を選び直せるようにした。基準値・上限公差・下限公差は白背景 + 黒文字、名称ドロップダウンの空表示は `選択`。Web/shared のみで DB/API/migration 変更なし。**`becb6e7c`** · CI **`28760895857` success** · Deploy **`20260706-100018-28681`** · Phase12 **45/0/0**。**正本**: [KB-320](./knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-公差入力-実機フィードバック-2026-07-06) · [Runbook](./runbooks/kiosk-part-measurement.md#検査図面-公差入力-実機フィードバック-2026-07-06) · [Deployment](archive/deployments/2026-07.md#inspection-drawing-tolerance-input-usability-fixes-2026-07-06)

### 最新アップデート（2026-07-06 · キオスク検査図面 名称・公差種別設定）

- **測定点名称ごとの寸法公差/幾何公差設定 + 上下限公差候補**: 初期ルールは「名称に `度` を含むなら幾何公差、それ以外は寸法公差」。管理コンソール `/admin/tools/part-measurement-templates` で名称ごとに上書きでき、キオスク検査図面の上限/下限公差入力に候補を出す。**`20e90160`** · CI **`28758193791` success** · Deploy **`20260706-082903-1300`** · Phase12 **45/0/0**。**正本**: [KB-320](./knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-名称-公差種別設定-2026-07-06) · [Runbook](./runbooks/kiosk-part-measurement.md#検査図面-名称-公差種別設定-2026-07-06) · [Deployment](archive/deployments/2026-07.md#inspection-drawing-tolerance-kind-settings-2026-07-06)

### 最新アップデート（2026-07-05 · StackChan Spark 再開計画 · repo計画）

- **StackChanをSpark前提の音声対話端末として再開**: 最新コミュニティ情報（`AI_StackChan_Ex` OpenAI互換endpoint / M5Unified更新）を踏まえ、private Pi5 bridgeへOpenAI互換入口を足す安全順で計画化。**正本**: Plan（DGXSparkControlPlane `docs/private-history/plans/stackchan-spark-voice-assistant-restart-2026-07.md`）

### 最新アップデート（2026-07-05 · SOLID リファクタ第6弾 · 本番反映済）

- **route層のPrisma直import完全解消（残6ファイル→0）**: kiosk 4ルートを `services/kiosk/` の小サービス4つへ、rigging タグCRUDを `RiggingGearTagService`（置換セマンティクス保持）へ、統合在庫リストを `UnifiedInventoryListService` へ委譲。テストゼロだった rigging タグ / unified list に characterisation 統合テスト11件を先行追加（挙動不変）。main **`d669dc53`** · CI **`28723350855` success** · Deploy **`20260705-102444-13837`** · Phase12 **45/0/0**。**正本**: [Plan](./plans/solid-refactor-phase6-execplan-202607.md) · [Deployment](archive/deployments/2026-07.md#solid-refactor-phase6-2026-07-05)

### 最新アップデート（2026-07-05 · SOLID リファクタ第5弾 · 本番反映済）

- **route層のPrisma直import解消（19ファイル）+ loan共有トランザクションヘルパー抽出（挙動不変）**: 重複していた x-client-key 認証を `services/clients/client-device-auth.service.ts` へ集約（12ファイル）・Tier-1ワンライナー7ファイルをサービス層へ移動（route の prisma 直 import 26→6ファイル）・measuring/rigging loan の borrow/return トランザクション核を `services/loan/loan-transaction.helpers.ts` へ抽出（characterisation テスト24件を先行追加）。main **`d5c26eb1`** · CI **`28720917749` success** · Deploy **`20260705-071343-12926`** · Phase12 **45/0/0**。**正本**: [Plan](./plans/solid-refactor-phase5-execplan-202607.md) · [Deployment](archive/deployments/2026-07.md#solid-refactor-phase5-ci-stabilization-2026-07-05)

### 最新アップデート（2026-07-04 · SOLID リファクタ第4弾）

- **API `config/env.ts` ドメイン分割 + 管理ダッシュボード2ページの features 分割（挙動不変）**: env スキーマを10ドメイン断片+dotenv初期化モジュールへのファサード化（554→104行、公開APIは `env` のみ不変）・`CsvDashboardsPage`（916→74行）と `VisualizationDashboardsPage`（700→37行）を `features/admin/csv-dashboards|visualization-dashboards/` へ分解（純モデル関数の新規テスト39件追加）。**正本**: [Plan](./plans/solid-refactor-phase4-execplan-202607.md)

### 最新アップデート（2026-07-04 · SOLID リファクタ第3弾）

- **API `production-schedule-query.service.ts` 分解 + 管理画面2ページの features 分割（挙動不変）**: production-schedule クエリを12サブモジュールへのファサード化（2,052→78行）・`SignageSchedulesPage`（1,618→41行）と `CsvImportSchedulePage`（1,568→56行）を `features/admin/signage|csv-import/` へ分解（純モデル関数の新規テスト27件追加）。公開API・ルートは不変。main `72ff6550` · CI success · Pi5 + Pi4×5 + Pi3 反映済 · Phase12 45/0/0。**正本**: [Plan](./plans/solid-refactor-phase3-execplan-202607.md)

### 最新アップデート（2026-07-04 · SOLID リファクタ第2弾）

- **web `api/hooks.ts` ドメイン分割 + API `self-inspection.service.ts` 分解（挙動不変）**: hooks.ts を12ドメインモジュールへのファサード化（2,946→15行）・self-inspection サービスを7サブモジュール+クラスファサードに分解（4,386→1,685行）。公開API・import経路は不変、全テストがベースライン一致。**正本**: [Plan](./plans/solid-refactor-phase2-execplan-202607.md)

### 最新アップデート（2026-07-03 · SOLID リファクタ第1弾）

- **API/Web の god module 分割（挙動不変）**: `routes/auth.ts` の `AuthService` 抽出・`routes/part-measurement/index.ts` サブレジストラ分割・web `api/client.ts` ドメイン分割ファサード化・`api/errors.ts` 共通エラーヘルパー。残課題（self-inspection.service 分解ほか）含む。**正本**: [Plan](./plans/solid-refactor-execplan-202607.md)

### 最新アップデート（2026-07-03 · キオスク/DGX UI ブラッシュアップ）

- **キオスク4画面（持出/順位ボード/自主検査/検査図面）+ DGXリソースのデザイン統一**: ダークテーマ一本化・グラデーション/装飾shadow全廃・ボタン文法統一・44pxタッチターゲット。**正本**: [Plan](./plans/kiosk-admin-ui-brushup-202607.md)

### 最新アップデート（2026-07-03 · 組立トルク管理 MVP + 管理UI）

- **組立トルク管理**: 組立専用DB/API、手順書ライブラリ、テンプレート別画面編集、作業開始/締付記録、Pi5 + `raspi4-sessaku-01` 限定デプロイ済。**正本**: [Plan](./plans/kiosk-assembly-torque-management-mvp.md)

### 最新アップデート（2026-10-03 · 検査図面 原本保持と夜間寸法解析計画）

- **図面原本の保持**: PDF/TIFF 取込時に原本を `part-measurement-drawings/sources/` へ別保存（表示画像・丸数字座標は不変）。夜間 DGX 寸法解析と丸数字先回り配置は DGX 空き待ち。**正本**: [Plan](./plans/inspection-drawing-dgx-dimension-map-execplan.md)

### 最新アップデート（2026-07-09 · キオスク検査図面 OCR 局所候補）

- **局所再OCR + 深さROI**: 既存 v3 キャッシュ契約を維持し、候補取得時のランキング改善・マーカー局所クロップ・深さ名称ROIを追加。**`09a1fe66`** · PR [#964](https://github.com/denkoushi/RaspberryPiSystem_002/pull/964) · Pi5+Pi4×5 反映済 / Pi3 対象外 · Phase12 **45/0/0**。**正本**: [Plan](./plans/inspection-drawing-ocr-local-candidates.md) · [ADR-20260709](./decisions/ADR-20260709-inspection-drawing-ocr-local-candidates.md) · [KB-320](./knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-ocr局所候補-2026-07-09) · [Deployment](archive/deployments/2026-07.md#inspection-drawing-ocr-local-candidates-2026-07-09)
- **RapidOCR 局所第2エンジン**: 弱い候補のときだけ常駐 RapidOCR worker を追加。flag 既定 OFF。Pi5 のみ反映済 HEAD **`9811d39a`** · PR [#965](https://github.com/denkoushi/RaspberryPiSystem_002/pull/965)。**正本**: [Plan](./plans/inspection-drawing-ocr-rapidocr-local.md) · [ADR-20260710](./decisions/ADR-20260710-inspection-drawing-ocr-rapidocr-local.md) · [KB-320](./knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-ocr-rapidocr局所-2026-07-10) · [Deployment](archive/deployments/2026-07.md#inspection-drawing-ocr-rapidocr-local-2026-07-10)

### 最新アップデート（2026-07-02 · キオスク検査図面 OCR キャッシュ）

- **丸数字配置時の基準値候補**: `PartMeasurementVisualTemplate` の保存済み図面は複製せず、OCR由来の座標付き数値トークンだけを `PartMeasurementDrawingOcrCache` に保持。UIは候補提示のみで自動確定しない。**記録**: [ADR-20260702](./decisions/ADR-20260702-part-measurement-drawing-ocr-cache.md)

### 最新アップデート（2026-07-01 · キオスク検査図面 複数資源兄弟グループ · repo実装）

- **複数資源作成 + 兄弟テンプレまとめて改版**: `PartMeasurementTemplateSiblingGroup` を追加し、資源CD別テンプレの正本キーは維持したまま兄弟グループで束ねる。個別改版はグループから外す。図面ライブラリはグループを1カード表示、資源CDはチップ表示。**記録**: [ADR-20260701](./decisions/ADR-20260701-part-measurement-template-sibling-groups.md) · [KB-320 §複数資源兄弟グループ](./knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-複数資源兄弟グループ-2026-07-01) · [Runbook](./runbooks/kiosk-part-measurement.md#検査図面-複数資源兄弟グループ-2026-07-01) · [`EXEC_PLAN`](../EXEC_PLAN.md)

### 最新アップデート（2026-06-17 · キオスク順位ボード deferTotals 性能回復 · Pi5 先行）

- **現仕様正本**: [KB-392](./knowledge-base/KB-392-kiosk-leaderboard-spec-source-of-truth.md)
- **関連Plan**: [`+人` 人工数表示切替](./plans/kiosk-leaderboard-labor-minutes-toggle.md) · [生産指示分割](./plans/production-schedule-split-orders.md) · [deferTotals 性能回復](./plans/leaderboard-defer-totals-performance-recovery.md)

### 最新アップデート（2026-06-15 · キオスク検査帳票 OCR 向け測定値ボックス）

- **検査帳票 記録欄 OCR レイアウト** · Web only · **Pi5 のみ本番 OK** · **`e0b3703d`** · Detach **`20260615-161806-4705`** · Phase12 **43/0/0**。**記録**: [KB-390](./knowledge-base/KB-390-kiosk-leaderboard-inspection-workflow.md)

### 最新アップデート（2026-06-15 · キオスク順位ボード 検査方法選択 + plannedQuantity 印刷）

- **検査導線正本**: [KB-390](./knowledge-base/KB-390-kiosk-leaderboard-inspection-workflow.md)。順位ボード現仕様の読み分けは [KB-392](./knowledge-base/KB-392-kiosk-leaderboard-spec-source-of-truth.md)。

### 最新アップデート（2026-06-12 · キオスク順位ボード 追補完了後の更新中残留）

- **調査・修正正本**: [KB-384](./knowledge-base/KB-384-kiosk-leaderboard-append-pagesize-scope-stuck-sync.md)。現行 pageSize / 鮮度値の読み分けは [KB-392](./knowledge-base/KB-392-kiosk-leaderboard-spec-source-of-truth.md)。

### 最新アップデート（2026-06-17 · キオスク順位ボード 基準時間余り帯）

- **Gantt 正本**: [kiosk-leaderboard-gantt-mode](./plans/kiosk-leaderboard-gantt-mode.md)。現仕様の読み分けは [KB-392](./knowledge-base/KB-392-kiosk-leaderboard-spec-source-of-truth.md)。

### 最新アップデート（2026-06-11 · キオスク順位ボード ガント表示）

- **Gantt 正本**: [kiosk-leaderboard-gantt-mode](./plans/kiosk-leaderboard-gantt-mode.md)。8H/10H・累積境界の現仕様は [KB-392](./knowledge-base/KB-392-kiosk-leaderboard-spec-source-of-truth.md)。

### 最新アップデート（2026-06-07 · DGX resource runtimeProfile / resourceState）

- **DGX リソース**: `runtimeProfile` + `resourceState` + **業務復帰 async UX** + **モダン UI**（view model・状態/保守/ログタブ）本番 Pi5 反映済（**`95b4b0e4`**）。**記録**: [KB-389](./knowledge-base/KB-389-dgx-resource-runtime-profile-resource-state.md)

### 最新アップデート（2026-06-06 · Hermes Life Pilot）

- KB Life Pilot（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-private-pi5-hermes-life-pilot.md`） — D13 `f782f59d` · D12 Obsidian · 再開正本

### 最新アップデート（2026-06-06 · 私用 Pi5 Hermes D6-pre · **Discord `/daily` Ansible sync 合格**）

- **D6-pre 完了**: Discord global `/daily` を **Ansible `present`/`absent` 管理**（`discord_command_sync.py`）· **標準 deploy 収束** · 安全 `/daily 今日の作業メモを作って` · 危険 `/daily git pushしてdeployして` rejected · unittest **149 OK** · `/task` `/novel` 維持。**スコープ**: 私用 Pi5 のみ。**記録**: KB daily pilot（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-private-pi5-hermes-daily-pilot.md`） · Runbook §D6-pre（DGXSparkControlPlane `docs/private-history/runbooks/private-pi5-hermes-deploy.md`） · ExecPlan D6-pre（DGXSparkControlPlane `docs/private-history/plans/private-pi5-hermes-daily-pilot-execplan.md`） · [`EXEC_PLAN`](../EXEC_PLAN.md#private-pi5-hermes-discord-2026-05-24)

### 最新アップデート（2026-06-06 · Mac Cursor `state.vscdb` 破損復旧 · **ドキュメント記録**）

- **Cursor 状態DB復旧（開発端末）**: `state.vscdb` 約 42GB + backup 35GB · `SQLITE_CORRUPT` 大量 · **退避 76GB 後に新 DB 正常化**（integrity_check ok）· **プロジェクト/Git/WIP は無傷** · チャット/Agent 履歴は初期化。**外部SSD運用は継続**しサイズ監視。**記録**: [KB-388](./archive/knowledge-base/KB-388-cursor-state-db-corruption-external-ssd-recovery.md) · [mac-storage-migration §state.vscdb](./guides/mac-storage-migration.md#cursor-statevscdb-の破損肥大化2026-06-06-追記) · [development §Agent復旧後](./guides/development.md#cursor-状態db復旧後の-agent-作業2026-06-06) · [`EXEC_PLAN` §Cursor復旧](../EXEC_PLAN.md#cursor-state-db-recovery-2026-06-06) · [AGENTS.md](../AGENTS.md)

### 最新アップデート（2026-06-06 · 私用 Pi5 Hermes `/daily` D6-pre · **実機検証完了**）

- **D6-pre 私用 Pi5 受け入れ完了**: `/daily 今日の作業メモを作って` → **Daily Pilot Draft** · `/daily git pushしてdeployして` → **daily rejected**。**policy regex 修正** + **Discord `/daily` Ansible command sync**（`discord_command_sync.py`）· **標準 Ansible deploy 収束** · unittest **149 OK**。**記録**: KB daily pilot（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-private-pi5-hermes-daily-pilot.md`） · Runbook §D6-pre（DGXSparkControlPlane `docs/private-history/runbooks/private-pi5-hermes-deploy.md`） · [`EXEC_PLAN`](../EXEC_PLAN.md#private-pi5-hermes-discord-2026-05-24)

### 最新アップデート（2026-06-05 · 私用 Pi5 Hermes `/daily` 普段遣いパイロット · **repo 実装**）

- **Discord `/daily` を追加**: `private_pi5_hermes_daily_pilot_enabled: true` の時だけ `daily-pilot.policy.yaml` を配備し、Cursor指示書・Codexレビュー依頼・CI/Deploy確認リストの **Markdownだけ** を返す（deterministic · LLM/worker 未呼び出し）。**自動実行なし**: Cursor/Codex CLI、terminal、git、deploy、秘密読取は拒否。**検証**: unittest **142 OK** · `--validate-daily-pilot` OK · smoke OK。**実機デプロイは次回**。**記録**: KB daily pilot（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-private-pi5-hermes-daily-pilot.md`） · D6-pre ExecPlan（DGXSparkControlPlane `docs/private-history/plans/private-pi5-hermes-daily-pilot-execplan.md`） · Runbook §D6-pre（DGXSparkControlPlane `docs/private-history/runbooks/private-pi5-hermes-deploy.md`） · `daily-pilot.policy.yaml`

### 最新アップデート（2026-06-05 · 私用 Pi5 Hermes `/task` 安全枠 · **repo 明文化**）

- **`/task` の許可/保留境界を policy に固定**: `allowed_task_classes` / `deferred_task_classes` / `deny_prompt_patterns`（Codex/Cursor/git/deploy/terminal/秘密読取/tailnet scan は **D6+ worker まで deferred**）。**検証**: unittest **131 OK** · boundary validate OK · smoke OK · **Pi5 デプロイは次回**。**次**: D6 設計（memory）と並行で **Codex/Cursor worker 境界**（1 task = 1 worktree）。**記録**: KB D5 §安全枠（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-private-pi5-hermes-phase-d5-production.md`） · 脅威モデル（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-private-pi5-hermes-tools-security-threat-model.md`） · 執事ロードマップ（DGXSparkControlPlane `docs/private-history/plans/private-pi5-hermes-butler-vision-and-roadmap.md`） · [`EXEC_PLAN`](../EXEC_PLAN.md#private-pi5-hermes-discord-2026-05-24)

### 最新アップデート（2026-06-05 夜 · 私用 Pi5 Hermes `/task` write E2E · **Discord 受け入れ完了**）

- **承認 `yes` が割り込みに吸われる問題を解消**: repo は **`channel:<channel_id>` 承認キー** + plugin hook 強化 · Pi5 実機は Hermes **`gateway/platforms/base.py` hotfix**（承認短文本を interrupt より先に `pre_gateway_dispatch` へ）。**E2E**: `/task Create test-20260605-2.txt …` → `yes` → workspace 作成 OK · unittest **129 OK**。**記録**: KB D5 §yes 最終修正（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-private-pi5-hermes-phase-d5-production.md`） · Runbook §base.py hotfix（DGXSparkControlPlane `docs/private-history/runbooks/private-pi5-hermes-deploy.md`） · [`EXEC_PLAN`](../EXEC_PLAN.md#private-pi5-hermes-discord-2026-05-24)

### 最新アップデート（2026-06-05 · 私用 Pi5 Hermes `/task` 復旧 · **repo + 実機 hotfix 済**）

- **二段障害の復旧**: (1) Discord 承認通知 **`403` / Cloudflare `1010`** → `discord_relay.py` に **Bot User-Agent** · (2) DGX blue 27B 起動失敗 → **`/v1/models` 502** → snapshot path · **`gpu-memory-utilization 0.65`** · **`language_model_only`**（secret は Git 禁止、example/runbook/KB のみ）。**検証**: unittest **127 OK** · smoke OK · Pi5 read-only `/task` 相当 OK · Discord write E2E **手動推奨**。**記録**: KB D5 §2026-06-05（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-private-pi5-hermes-phase-d5-production.md`） · KB `/task` blue 502（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-private-pi5-hermes-task-dgx-profile-restore.md`） · Hermes Runbook（DGXSparkControlPlane `docs/private-history/runbooks/private-pi5-hermes-deploy.md`） · [dgx Runbook](./runbooks/dgx-system-prod-local-llm.md) · [`EXEC_PLAN`](../EXEC_PLAN.md#private-pi5-hermes-discord-2026-05-24)

### 最新アップデート（2026-06-05 · キオスク順位ボード・資源カード行 強調レイアウト · **Pi5→Pi4×4 本番・実機 OK**）

- **UI履歴正本**: [KB-297 §カード行強調](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-card-row-emphasis-layout-2026-06-05)。関連: [deployment](archive/deployments/2026-06.md#kiosk-leaderboard-card-row-emphasis-layout-2026-06-05) · [verification](./guides/verification-checklist.md#kiosk-leaderboard-card-row-emphasis-layout-verification-2026-06-05)。

### 最新アップデート（2026-06-10 · キオスク UX 設定 · 仕掛中ハブ + ヘッダータブ順 · **Pi5+Pi4×4 本番**）

- **ブランチ**: **`feat/kiosk-self-inspection-wip-and-tab-order`** · **`c9b265a9`** · Phase12 **43/0/0** · **記録**: [Runbook §キオスク UX 設定](./runbooks/kiosk-part-measurement.md#kiosk-ux-settings-wip-and-tab-order-2026-06-10)

### 最新アップデート（2026-06-05 · キオスク自主検査・セッション ボタンUI統一 + 操作誘導 · **Pi5 本番・実機 OK**）

- **見た目統一**（押せる/押せない 1 形 · 白枠なし）+ **`入力を保存` / `自主検査を完了` のみ** 押せるとき **青外枠**（`highlighted` = 既存 `enabled` · 文言追加なし）。**ブランチ**: **`feat/kiosk-self-inspection-button-ui`** · **`f2b374f5`** / **`ffdaebda`** · **CI** **`26990244892`** success · **本番**: Pi5 Detach **`20260605-105452-27065`** · Phase12 **43/0/0** · **Pi5 目視 OK** · Pi4×4 **未**。**将来**: 他画面への横展開は別機会。**記録**: [deployment §ボタンUI](archive/deployments/2026-06.md#kiosk-self-inspection-session-button-ui-2026-06-05) · [KB-320 §ボタンUI](./knowledge-base/KB-320-kiosk-part-measurement.md#自主検査-セッション-ボタンui統一-2026-06-05) · [Runbook §ボタンUI](./runbooks/kiosk-part-measurement.md#自主検査-セッション-ボタンui統一-2026-06-05) · [要件](./design-previews/kiosk-self-inspection-session-buttons-requirements.md)

### 最新アップデート（2026-06-04 · キオスク自主検査・セッション操作ボタン活性 · **Pi5→Pi4×4 本番・Phase12 OK**）

- **保存 / 自主検査を完了 / 再開**の活性を `selfInspectionSessionActionState` に集約。完了は **required slot** + 未保存ドラフトなし（公差最終は API 正本）。**ブランチ**: **`feat/kiosk-self-inspection-button-actions`** · **`4f44dbb9`** · **CI** **`26949777126`** success · **本番**: Pi5 **`20260604-205746-21197`** → Pi4×4 順次（各 `failed=0`）· Phase12 **43/0/0** · Pi3 **対象外**。**記録**: [deployment §ボタン活性](archive/deployments/2026-06.md#kiosk-self-inspection-session-button-actions-2026-06-04) · [KB-320 §ボタン活性](./knowledge-base/KB-320-kiosk-part-measurement.md#自主検査-セッション操作ボタン活性-2026-06-04) · [Runbook §ボタン活性](./runbooks/kiosk-part-measurement.md#自主検査-セッション操作ボタン活性-2026-06-04)

### 最新アップデート（2026-06-04 · Pi3 サイネージ・Tailscale Key expiry · **復旧・Disable key expiry 全端末**）

- **事象**: 現場 Pi3（`raspberrypi-2`）で **デスクトップのみ**・管理画面 **Expired**・Pi5 の `current-image` は **200**。**復旧**: オフィス移設後 tailnet 復旧 → 現場戻し後もサイネージ表示 OK（Pi3 上コマンド未実行の例あり）。**恒久**: Tailscale **Disable key expiry** を全常時稼働端末に適用。**記録**: [KB-386](./knowledge-base/infrastructure/signage.md#kb-386-pi3サイネージ非表示tailscale-key-expiryとネットワーク経路) · [KB-387](./knowledge-base/infrastructure/security.md#kb-387-常時稼働端末の-tailscale-key-expiry-無効化全端末-disable-key-expiry) · [Runbook](./runbooks/pi3-signage-tailscale-recovery.md) · [deployment §2026-06-04](archive/deployments/legacy-operator-guide-through-2026-07.md#pi3-signage-tailscale-key-expiry-2026-06-04) · `scripts/ops/recover-pi3-signage-remote.sh`

### 最新アップデート（2026-06-02 · キオスク順位ボード・過去納期滞留調査 · **調査中断・ドキュメントのみ**）

- **調査正本**: [KB-383](./knowledge-base/KB-383-kiosk-leaderboard-stale-past-due-investigation.md)。関連: [KB-297 §調査](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-stale-past-due-investigation-2026-06-01)。

### 最新アップデート（2026-06-01 · キオスク順位ボード・完了後フッタ工程チップ装飾の再同期 · **Pi5 本番・実機 OK（自動）**）

- **完了整合正本**: [KB-375 §2026-06-01](./knowledge-base/KB-375-kiosk-leaderboard-completion-integrity.md#production-2026-06-01-completion-decoration-resync)。関連: [KB-374](./knowledge-base/KB-374-leaderboard-board-continue-cursor-contract.md) · [verification](./guides/verification-checklist.md#kiosk-leaderboard-completion-decoration-resync-verification-2026-06-01)。

### 最新アップデート（2026-05-29 · 私用 Pi5 Hermes `/novel` slash `args_hint` · **本番反映済**）

- **Discord `/novel` slash 引数欄 + verify 境界**: `args_hint="<creative prompt>"` · 日本語 usage · approval-relay verify は task 系のみ必須 · smoke が args_hint 退行検知。**ブランチ**: **`feat/private-pi5-hermes-novel-slash-args-hint`** · **`66c1ff79`** · CI **`26637722184`** success · **本番**: **私用 Pi5 のみ** · **`PLAY RECAP` ok=138 changed=5 failed=0**（約 **191s**）· plugin `args_hint` **OK** · Discord sync **updated=1** · D4 **OK** · Discord E2E **手動待ち**（Arguments 欄 or 1行テキスト）。**記録**: KB §args_hint（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-private-pi5-hermes-novel-profile-production.md`） · Runbook §args_hint デプロイ（DGXSparkControlPlane `docs/private-history/runbooks/private-pi5-hermes-deploy.md`）

### 最新アップデート（2026-05-29 · 私用 Pi5 Hermes Novel profile · **本番反映済**）

- **Hermes 第3プロファイル `novel` + Discord `/novel`**: 雑談（128 token）・作業（`/task`）と分離し、長文創作は isolated `~/.hermes-novel` + DGX **`qwen36_35b_uncensored`** on-demand。**ブランチ**: **`feat/private-pi5-hermes-novel-profile`** · **`8a8b43f6`** · CI **`26634375437`** success · **本番**: **私用 Pi5 のみ**（`raspi5-private`）· **`PLAY RECAP` ok=138 failed=0**（約 **371s**）· DGX/業務 Pi5/Pi3/Pi4 **未実施** · verify: novel paths · plugin **`/novel`** · chat **128** / novel **2048** · D4 **OK**。**記録**: KB Novel 本番（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-private-pi5-hermes-novel-profile-production.md`） · Runbook §Novel 本番（DGXSparkControlPlane `docs/private-history/runbooks/private-pi5-hermes-deploy.md`） · ExecPlan Novel（DGXSparkControlPlane `docs/private-history/plans/private-pi5-hermes-novel-profile-execplan.md`）

### 最新アップデート（2026-05-29 · DGX 業務モデル意図の Pi5 伝播 · **本番反映済**）

- **業務復帰で選んだ modelProfileId を職場 Pi5 業務機能へ共有**: `BusinessProfileIntentStore` + `INFERENCE_BUSINESS_RUNTIME_START_PROFILE_ID`。photo_label / document_summary / admin_console_chat / stackchan_chat が同一 profile 意図を参照。`INFERENCE_RUNTIME_START_PROFILE_ENABLED` は既定 `false`（shadow 維持）。**ブランチ**: **`feat/dgx-business-profile-propagation`** · **`fd16b711`** / **`1edebd70`** · CI **`26618352572` success** · **本番**: **`raspberrypi5` のみ** Detach **`20260529-141701-10018`**（**`failed=0`** · 約 **930s**）· DGX/Pi4/Pi3 **未実施** · Phase12 **43/0/0**（約 **30s**）· api **`business-profile-intent*.js`** · env **`INFERENCE_RUNTIME_START_PROFILE_ENABLED=false`** · Web **「Pi5 業務意図」**。**記録**: [deployment §業務モデル意図](archive/deployments/2026-05.md#dgx-business-profile-intent-propagation-2026-05-29) · [KB-365 §本番](./archive/knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md#production-2026-05-29-dgx-business-profile-intent-propagation) · [Runbook §本番](./runbooks/dgx-system-prod-local-llm.md#本番反映2026-05-29-business-profile-intent-propagation) · [KB-366 §2](./knowledge-base/KB-366-dgx-spark-operational-understanding.md#2-写真ラベル要領書hermes-は別モデルか)

### 最新アップデート（2026-05-28 · DGX 業務復帰 Strict Ready profile 一致 · **本番反映済**）

- **DGX 業務復帰 Strict Ready と model profile 一致**: 27B 選択なのに 35B が稼働したまま execute が success になる不具合を修正。**`/v1/models` に加え `activeProfileId` / `state.backend` 一致を Strict Ready 必須**。**ブランチ**: **`fix/dgx-strict-ready-profile-match`** · **`90ba94d9`** · CI **`26575185778` success** · **本番**: **`raspberrypi5` のみ** Detach **`20260528-221349-13434`**（**`failed=0`** · 約 **932s**）· DGX/Pi4/Pi3 **未実施** · Phase12 **43/0/0**（約 **110s**）。**記録**: [deployment §Strict Ready profile](archive/deployments/2026-05.md#dgx-strict-ready-profile-match-2026-05-28) · [KB-365 §本番](./archive/knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md#production-2026-05-28-dgx-strict-ready-profile-match) · [Runbook §本番](./runbooks/dgx-system-prod-local-llm.md#本番反映2026-05-28-strict-ready-profile-match) · [KB-366 §KPI 不一致](./knowledge-base/KB-366-dgx-spark-operational-understanding.md#dgx-strict-ready-model-profile-mismatch-2026-05-28)。

### 最新アップデート（2026-05-28 · DGX activeProfileId null · Pi5 API 契約修正 · **本番反映済**）

- **DGX activeProfileId null の Pi5 API 契約修正**: 業務復帰でモデル 2 件選べるのに **503 `DGX_MODEL_PROFILES_UNAVAILABLE`** となる不具合を修正。**`activeProfileId: null` でも allowlist 取得成功時は `overview.modelProfiles.status: ok`**。**ブランチ**: **`fix/dgx-active-profile-null-contract`** · **`f4ec13dc`** · CI **`26572037918` success** · **本番**: **`raspberrypi5` のみ** Detach **`20260528-204344-14223`**（**`failed=0`** · 約 **903s**）· DGX/Pi4/Pi3 **未実施** · **検証**: Pi5 api **`status:ok` + assert 成功** · Phase12 **43/0/0**。**記録**: [deployment §activeProfileId null](archive/deployments/2026-05.md#dgx-active-profile-null-contract-2026-05-28) · [KB-365 §本番 activeProfileId null](./archive/knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md#production-2026-05-28-dgx-active-profile-null-contract) · [Runbook §本番 activeProfileId null](./runbooks/dgx-system-prod-local-llm.md#本番反映2026-05-28-activeprofileid-null-pi5-api)。

### 最新アップデート（2026-05-28 · DGX 27B model profile ストレージパス · **本番反映済**）

- **DGX 27B `currentStorageLocation` 修正（UI でモデル 2 件選択）**: 業務復帰ドロップダウンが **1 件のみ**だった原因は 27B manifest の **`hub/` 欠落**（`status: unavailable`）。**DGX registry のみ `scp` 反映**·再起動不要。**ブランチ**: **`fix/dgx-model-profile-current-storage-path`**·**`ff5947c8`**·CI **`26569969639` success**·**本番**: **DGX Spark のみ**（Pi5/Pi4/Pi3 **未実施**）·**検証**: `GET /system/model-profiles` → **2 件とも `available`**。**記録**: [deployment §storage path](archive/deployments/2026-05.md#dgx-model-profile-storage-path-2026-05-28)·[KB-365 §本番 storage path](./archive/knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md#production-2026-05-28-dgx-model-profile-storage-path)·[KB-366 §storage path](./knowledge-base/KB-366-dgx-spark-operational-understanding.md#production-2026-05-28-dgx-model-profile-storage-path)·[Runbook](./runbooks/dgx-system-prod-local-llm.md#本番反映2026-05-28-27b-model-profile-storage-path)。

### 最新アップデート（2026-05-28 · DGX 業務復帰モデル選択 · **本番反映済**）

- **DGX 業務復帰モデル選択**: 私用/実験→業務ガイドで `modelProfileId` を選択。DGX が allowlist と active state の正本（`/system/model-profiles` / `/system/model-profile`）、Pi5/Web は ID のみ。`planFingerprint` は ID 差分で変化。初期 profile は `business_qwen36_27b_nvfp4`（blue 推奨）と `business_qwen35_35b_gguf`（green）。**ブランチ**: **`feat/dgx-business-model-selection`**·**`91be7dcf`**·CI **`26566270315`**（`lint-build-unit` / `e2e-*` / `api-db-and-infra` **success** · `security-docker` **failure** — 本変更と無関係）·**本番**: **① `raspberrypi5` のみ** Detach **`20260528-184011-18178`**（**`failed=0`**·**`--follow` 約 1195s**）→ **② DGX Spark**（`scp` + PID 再起動·Ansible 対象外）·**Phase12 43/0/0**（約 **111s**）·DGX **`GET /system/model-profiles` → profiles 2**。**記録**: [deployment §2026-05-28](archive/deployments/2026-05.md#dgx-business-return-model-selection-2026-05-28)·[KB-365 §本番](./archive/knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md#production-2026-05-28-dgx-business-return-model-selection)·[KB-366](./knowledge-base/KB-366-dgx-spark-operational-understanding.md#production-2026-05-28-dgx-business-return-model-selection)·[Runbook](./runbooks/dgx-system-prod-local-llm.md#本番反映2026-05-28-業務復帰モデル選択)·[`scripts/dgx-local-llm-system/README.md`](../scripts/dgx-local-llm-system/README.md)。

### 最新アップデート（2026-05-26 · キオスク完了判定の正常化 · **本番反映済**）

- **キオスク順位ボード・完了正本の正常化**: 実効完了を **手動完了 + FKOJUNST_Status `C`/`X`** に限定し、**生産日程CSV差分消失による完了**を廃止。**ブランチ**: **`fix/kiosk-completion-status-only`**·**`a970e795`**·CI **`26429750347` success**·**本番**: **`raspberrypi5` のみ**·Detach **`20260526-121604-8450`**（**`failed=0`**·**`--follow` 約 769s**）·migration **`20260526030000_disable_schedule_csv_disappearance_completion`**·**Phase12 43/0/0**（約 **30s**）·DB **消失フラグ true = 0 件**。**記録**: [deployment §2026-05-26](archive/deployments/2026-05.md#kiosk-completion-status-only-2026-05-26)·[ADR-20260526](./decisions/ADR-20260526-production-schedule-completion-status-only.md)·[KB-370](./knowledge-base/KB-370-production-schedule-external-completion-triple-source.md#production-2026-05-26-schedule-csv-disappearance-disabled)·[KB-375](./knowledge-base/KB-375-kiosk-leaderboard-completion-integrity.md#production-2026-05-26-completion-status-only)·[KB-377](./knowledge-base/KB-377-kiosk-leaderboard-resource-chip-completion-verification.md#production-2026-05-26-completion-status-only)。

### 🆕 最新アップデート（2026-05-24 · 私用 Pi5 Hermes Agent · Discord 雑談 E2E）

- **業務 Hermes 執事 v1（2026-09-07 · 設計 accepted／技術ゲート検証中）**: 目的理解・業務背景・自主探索・対話訂正・案件継続を軸に、SOUL/Context/Memory/Skills/Tools-MCPの責務と固定imageのread-only gateを定義。**正本**: [ADR](./decisions/ADR-20260907-hermes-business-butler-design-policy-v1.md) · [Phase1 ExecPlan](./plans/business-hermes-butler-phase1-execplan.md) · [Technical gate](./plans/business-hermes-butler-gate-execplan.md)。
- **私用 Pi5 Hermes — AI執事ビジョン（2026-05-25）**: 最終的には **Discord から裏で tools**（メモ/リマインド・X 定時・簡易アプリ・HA/カメラ）。**いまはセキュア基盤優先**（chat 雑談はツール無効 · tools は file+web まで本番）。**正本**: 執事ロードマップ（DGXSparkControlPlane `docs/private-history/plans/private-pi5-hermes-butler-vision-and-roadmap.md`）·[`EXEC_PLAN`](../EXEC_PLAN.md#private-pi5-hermes-discord-2026-05-24)。
- **私用 Pi5 Hermes Agent — Phase D3 本番（2026-05-25）**: D2 の **file** に **`web`** を追加 · `website_blocklist` 同期 · 私用 Pi5 のみデプロイ・`HERMES_TOOLS_PHASE=d3` **OK**。**記録**: KB Phase D3 本番（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-private-pi5-hermes-phase-d3-production.md`）·ExecPlan D3（DGXSparkControlPlane `docs/private-history/plans/private-pi5-hermes-tools-security-phase-d3-execplan.md`）·Runbook §D3 本番（DGXSparkControlPlane `docs/private-history/runbooks/private-pi5-hermes-deploy.md`）。
- **私用 Pi5 Hermes Agent — Phase D4 本番（2026-05-25）**: D3 に **`browser`**（ローカル agent-browser symlink · `AGENT_BROWSER_ARGS`）· **私用 Pi5 のみデプロイ・検証済**。**記録**: KB Phase D4 本番（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-private-pi5-hermes-phase-d4-production.md`）·ExecPlan D4（DGXSparkControlPlane `docs/private-history/plans/private-pi5-hermes-tools-security-phase-d4-execplan.md`）·Runbook §D4（DGXSparkControlPlane `docs/private-history/runbooks/private-pi5-hermes-deploy.md`）。
- **私用 Pi5 Hermes Agent — Phase D5.1 承認中継（2026-05-25）**: Discord `/task` write 時の **manual 承認**を file IPC で中継 · **私用 Pi5 デプロイ済**（2026-05-25 22:36 JST session context fix 含む · handler 直呼び OK · Discord UI E2E は手動未）。**記録**: ExecPlan D5.1（DGXSparkControlPlane `docs/private-history/plans/private-pi5-hermes-tools-security-phase-d5-1-execplan.md`）·KB D5 §D5.1 本番（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-private-pi5-hermes-phase-d5-production.md`）·Runbook §D5.1（DGXSparkControlPlane `docs/private-history/runbooks/private-pi5-hermes-deploy.md`）。
- **私用 Pi5 Hermes Agent — Phase D5 本番（2026-05-25）**: Discord **`/task`** plugin → tools（file+web+browser）· chat ツール直結なし · **私用 Pi5 デプロイ済**。**記録**: KB Phase D5 本番（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-private-pi5-hermes-phase-d5-production.md`）·Runbook §D5（DGXSparkControlPlane `docs/private-history/runbooks/private-pi5-hermes-deploy.md`）·ExecPlan D5（DGXSparkControlPlane `docs/private-history/plans/private-pi5-hermes-tools-security-phase-d5-execplan.md`）·ADR D5（DGXSparkControlPlane `docs/private-history/decisions/ADR-20260525-private-pi5-hermes-discord-tools-bridge-d5.md`）。
- **私用 Pi5 Hermes Agent — Novel profile（2026-05-29 · 本番反映済）**: 第3プロファイル **`novel`** · Discord **`/novel`** · DGX **`qwen36_35b_uncensored`** on-demand · **slash `args_hint` 修正デプロイ済**（2026-05-29 21:56 JST）。**記録**: KB Novel 本番（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-private-pi5-hermes-novel-profile-production.md`） · ExecPlan Novel（DGXSparkControlPlane `docs/private-history/plans/private-pi5-hermes-novel-profile-execplan.md`） · Runbook §Novel 本番（DGXSparkControlPlane `docs/private-history/runbooks/private-pi5-hermes-deploy.md`）。
- **私用 Pi5 Hermes Agent（セキュリティ先行・DGX 雑談・Discord DM E2E 成功）**: 専用 **`hermes`**・**Docker 隔離**・**UFW**・**v0.14.0**・**`hermes-gateway` active**。**雑談プロファイル**: ツール無効・`compression: false`・**`max_tokens: 128`**・**簡潔 `system_prompt`**・thinking 注入（DGX gateway）・keep-warm。**Phase C 完了**（実用レベル）: keep-warm + thinking 注入 + max_tokens 128 → **8.7〜10.7 s/通**。**skills/memory 無効**（会話から自動では賢くならない）。主因 **DGX 推論**（KB E2E（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-private-pi5-hermes-discord-e2e-and-latency.md`）·KB スキル/フォーラム/設計（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-private-pi5-hermes-skills-community-architecture.md`））。**記録**: plan（DGXSparkControlPlane `docs/private-history/plans/private-pi5-hermes-agent-plan.md`）·Runbook（DGXSparkControlPlane `docs/private-history/runbooks/private-pi5-hermes-deploy.md`）·KB Discord E2E（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-private-pi5-hermes-discord-e2e-and-latency.md`）·ADR-20260524（DGXSparkControlPlane `docs/private-history/decisions/ADR-20260524-private-pi5-hermes-security-profile.md`）·[`EXEC_PLAN.md`](../EXEC_PLAN.md#private-pi5-hermes-discord-2026-05-24)。

### 🆕 最新アップデート（2026-05-25 · DGXリソース `private_ok` 強制メモリ解放 · 本番反映済）

- **DGXリソース `private_ok` 強化（Comfy 向けに業務 LLM を強制退避）·本番 Pi5→DGX 順次·実機 OK（自動）**: `private_ok` は **experiment-lab / agent-container 停止**に加え、**`system-prod-gateway` を `POST /stop-force`** で **blue keep-warm を上書き**。**通常 `/stop` と分離**。**ブランチ `feat/dgx-resource-strong-private-ok`**·代表 **`7fe1ca15`** / **`2d91d032`**·CI **`26386720859` success**·Detach Pi5 **`20260525-162034-25035`**（`failed=0`）·DGX **`control-server.py` + `gateway-server.py`（`/stop-force` 転送）**·`verify-phase12-real.sh` **43/0/0**（約 **68s**）。**知見**: **`38081/stop-force` は gateway 転送必須**（control-server のみでは 404）。**記録**: [deployment §2026-05-25](archive/deployments/2026-05.md#dgx-resource-private-ok-strong-stop-force-2026-05-25)·[KB-365 §本番](./archive/knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md#production-2026-05-25-dgx-private-ok-stop-force)·[KB-366 運用理解](./knowledge-base/KB-366-dgx-spark-operational-understanding.md)·[Runbook](./runbooks/dgx-system-prod-local-llm.md)·[ADR-20260428](./decisions/ADR-20260428-dgx-active-backend-prod-default.md)·[`EXEC_PLAN.md`](../EXEC_PLAN.md)。

### 🆕 最新アップデート（2026-05-22 · 順位ボード・製番左縁全件無色）

- **UI履歴正本**: [KB-297 §全件無色](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-seiban-accent-no-color-all-items-2026-05-22)。関連: [deployment](archive/deployments/2026-05.md#kiosk-leaderboard-seiban-accent-no-color-all-items-2026-05-22) · [verification](./guides/verification-checklist.md#kiosk-leaderboard-seiban-accent-no-color-all-items-verification-2026-05-22)。

### 🆕 最新アップデート（2026-05-22 · 順位ボード・行内順位ピッカー）

- **UI履歴正本**: [KB-297 §行内順位ピッカー](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-row-order-rank-picker-2026-05-22)。関連: [deployment](archive/deployments/2026-05.md#kiosk-leaderboard-row-order-rank-picker-2026-05-22) · [verification](./guides/verification-checklist.md#kiosk-leaderboard-row-order-rank-picker-verification-2026-05-22)。

### 🆕 最新アップデート（2026-05-22 · 順位ボード・手動順位行ハイライト — 履歴）

- **履歴正本**: [KB-297 §手動順位行](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-manual-order-row-highlight-2026-05-22)。サイネージ側の履歴は [KB-335](./knowledge-base/infrastructure/signage.md)。

### 🆕 最新アップデート（2026-05-22 · 順位ボード・手動順位行ハイライト — 旧索引）

- **旧履歴参照**: [KB-297 §手動順位行](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-manual-order-row-highlight-2026-05-22)。関連: [deployment](archive/deployments/2026-05.md#kiosk-leaderboard-manual-order-row-highlight-2026-05-22) · [verification](./guides/verification-checklist.md#kiosk-leaderboard-manual-order-row-highlight-verification-2026-05-22)。

### 🆕 最新アップデート（2026-05-22 · 順位ボード・スロット「順位」ボタン）

- **UI履歴正本**: [KB-297 §スロット順位](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-slot-auto-rank-2026-05-22)。関連: [deployment](archive/deployments/2026-05.md#kiosk-leaderboard-slot-auto-rank-2026-05-22) · [verification](./guides/verification-checklist.md#kiosk-leaderboard-slot-auto-rank-verification-2026-05-22)。

### 🆕 最新アップデート（2026-05-22 · 吊具点検サイネージカード chrome 統一）

- **吊具点検サイネージカード chrome 統一（点検のみも青·API のみ·Pi5 本番反映済）**: Gmail CSV **点検のみ**従業員も **キオスク持出と同じ青カード**（`resolveRiggingHasVisibleLoanState`）·**ヘッダ `貸出中/返却` は Loan 実績のまま**·**MI は従来**。**ブランチ**: **`fix/rigging-inspection-card-chrome-unify`**（**`cf8c13bf`**·CI **`26275892524` success**）·**本番**: **`raspberrypi5` のみ**·Detach **`20260522-174718-22503`**·**Phase12** **43/0/0**（約 **85s**）。**記録**: [KB-381](./knowledge-base/KB-381-rigging-slings-inspection-gmail-signage.md)·[deployment §chrome 統一](archive/deployments/2026-05.md#rigging-inspection-card-chrome-unify-2026-05-22)·[`EXEC_PLAN.md`](../EXEC_PLAN.md)。**運用デプロイ（マージ後）**: **`./scripts/update-all-clients.sh main … --limit raspberrypi5`**。

### 🆕 最新アップデート（2026-05-22 · 吊具点検 dedup refresh / サイネージデザイン分離）

- **吊具点検 dedup refresh · idNum 登録 · サイネージデザイン分離（API のみ·Pi5 本番反映済）**: 投影 dedup 時 **`inspectedAt` refresh**·idNum **80/73/69/82** マスタ登録·**吊具 active 複数のみ ` ・ ` 結合**（MI は従来 1 行/機器）。**ブランチ**: **`fix/loan-inspection-card-combined-mgmt-numbers`**（**`49386387`**）·**本番**: **`raspberrypi5` のみ**·Detach **`20260522-160832-6784`** / **`20260522-163138-380`**·**Phase12** **43/0/0**·backfill **103 created / 7 refreshed**·加工担当 **5/22 暦日 18 件/10 名**。**記録**: [KB-381](./knowledge-base/KB-381-rigging-slings-inspection-gmail-signage.md)·[deployment §dedup refresh](archive/deployments/2026-05.md#rigging-inspection-dedup-refresh-signage-layout-2026-05-22)·[`EXEC_PLAN.md`](../EXEC_PLAN.md)。**運用デプロイ（マージ後）**: **`./scripts/update-all-clients.sh main … --limit raspberrypi5`**。

### 🆕 最新アップデート（2026-05-22 · キオスク下端リビール）

- **キオスク沉浸式ヘッダー・右下24×24pxリビール（コード正本）**: 2026-07-26に反応域を下端中央1/3から**右下24×24pxだけ**へ縮小。DOM、純粋幾何モデル、E2Eヘルパーを統一した。2026-05-22の下端中央1/3（`cbeb6bbc`・Pi5+Pi4×4本番）は履歴として保持。**正本**: [KB-311](./knowledge-base/KB-311-kiosk-immersive-header-allowlist.md) · [今回ExecPlan](./plans/assembly-auto-id-nfc-invalidation-execplan.md) · [過去deployment](archive/deployments/2026-05.md#kiosk-bottom-center-header-reveal-2026-05-22)。

### 🆕 最新アップデート（2026-05-21 · shell 初回最適化 第1弾）

- **性能履歴正本**: [KB-374](./knowledge-base/KB-374-leaderboard-board-continue-cursor-contract.md) §shell 第1弾。関連: [deployment](archive/deployments/2026-05.md#kiosk-leaderboard-shell-initial-opt-phase1-2026-05-21)。現行の初回/continue仕様は [KB-392](./knowledge-base/KB-392-kiosk-leaderboard-spec-source-of-truth.md)。

### 🆕 最新アップデート（2026-05-21 · continue chunk 80/80）

- **性能履歴正本**: [KB-374](./knowledge-base/KB-374-leaderboard-board-continue-cursor-contract.md) §continue 80/80。関連: [deployment](archive/deployments/2026-05.md#kiosk-leaderboard-continue-chunk-80-2026-05-21)。現行continueサイズは [KB-392](./knowledge-base/KB-392-kiosk-leaderboard-spec-source-of-truth.md)。

### 🆕 最新アップデート（2026-05-20 · 順位割当 A+α）

- **順位割当正本**: [KB-297 §A+α](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-order-assignment-auto-release-a-alpha-2026-05-20)。関連: [deployment](archive/deployments/2026-05.md#kiosk-leaderboard-order-assignment-auto-release-a-alpha-2026-05-20) · [verification](./guides/verification-checklist.md#kiosk-leaderboard-order-assignment-auto-release-verification-2026-05-20)。

### 🆕 最新アップデート（2026-05-18）

- **生産日程CSV消滅・`FKOJUNST_Status` `X` を母集団外へコード整合（本番反映済）**: 文書上は従来 **`C`/`X` はメール完了・消滅母集団外** としていたが、実装の重複条件で **`X` が母集団に残り得た**ため、**`buildFkojunstMailStatusEligibleForScheduleDisappearanceScalarSql`** に **一覧・母集団双方を寄せ** **`NOT IN ('C','X')`** を単一正本化。**ブランチ**: **`fix/kiosk-completion-exclude-x-from-disappearance`**（**`49d19dce`**）·**CI**: **`2170bb18`**（**`.trivyignore` `CVE-2026-4878`** + **`ci.yml` API scan `trivyignores`**）·**本番**: **`raspberrypi5` のみ**·**Detach `20260518-175005-7497`**（**`ok=134` `changed=4` `failed=0`**·`--follow` **約 987s**·**Docker 再起動 `ok`**）·**Phase12** **43/0/0**（**`real` 約 81s**）·Pi4／Pi3 **no hosts matched**。**記録**: [deployment §2026-05-18](archive/deployments/2026-05.md#schedule-csv-disappearance-exclude-x-code-alignment-2026-05-18)·[KB-370 §2026-05-18](./knowledge-base/KB-370-production-schedule-external-completion-triple-source.md#production-2026-05-18-schedule-csv-disappearance-exclude-x-code-alignment)·[`EXEC_PLAN.md`](../EXEC_PLAN.md)。**`main`**: [PR #294](https://github.com/denkoushi/RaspberryPiSystem_002/pull/294) **squash** **`e2abadce`**。**運用デプロイ**: **`./scripts/update-all-clients.sh main … --limit raspberrypi5`**。

### 🆕 最新アップデート（2026-05-16 / 2026-05-17）

- **生産日程CSV「消滅」外部完了・正本Cの current keys（2026-05-16 本番反映）**: **本体 dedupe winner のみ**を入力に採り、**メール FK 欠落だけでは現側から落とさない**。**本番**: ブランチ **`feat/canonical-schedule-disappearance-current-keys`**（**`09f06ebf`**）·**`raspberrypi5` のみ**·**Detach `20260516-181817-25397`**（**`PLAY RECAP` `ok=131` `changed=3` `failed=0`**）·**Phase12 `verify-phase12-real.sh` 43/0/0**（約 **140s**）·Pi4／Pi3 play **no hosts matched**。**CI**: **`25956906908` success**（**Trivy Caddy/stdlib HIGH** は **`.trivyignore`**·**`0e327378`**）。**記録**: [deployment §2026-05-16](archive/deployments/2026-05.md#schedule-csv-disappearance-canonical-current-keys-2026-05-16)·[KB-370 §Production 2026-05-16](./knowledge-base/KB-370-production-schedule-external-completion-triple-source.md#production-2026-05-16-schedule-csv-disappearance-canonical-current-keys)。

- **2026-05-17 · 2CSV 交差で消滅 current keys（本番反映）**: **本体 dedupe winner** と **`tB <= tA` の最新完了 `FKOJUNST_Status` ingest run 原本CSV 1件** の **ADR-20260509 系3キー交差**を正本にする。**ブランチ**: **`fix/kiosk-completion-csv-pairing`**（**`ed733bfe`**）·**`main`**: [PR #290](https://github.com/denkoushi/RaspberryPiSystem_002/pull/290) **squash** **`f252793d`**·**本番**: **`raspberrypi5` のみ**·**Detach `20260517-151209-29249`**（**`PLAY RECAP` `ok=131` `changed=3` `failed=0`**）·**Docker 再起動 `skipping`**·**新規マイグレなし**·**Phase12** `./scripts/deploy/verify-phase12-real.sh` → **最終 43/0/0**（約 **140s**·1 回目は Pi5 SSH **`Connection closed`** で **`backup.json` 存在**のみ FAIL → **再実行で全 PASS**）。Pi4／Pi3 **no hosts matched**。**参照**: [deployment §2026-05-17](archive/deployments/2026-05.md#schedule-csv-disappearance-2csv-intersection-2026-05-17)·[KB-370 §Production 2026-05-17](./knowledge-base/KB-370-production-schedule-external-completion-triple-source.md#production-2026-05-17-schedule-csv-disappearance-2csv-current-keys)·[`EXEC_PLAN.md`](../EXEC_PLAN.md)。**会話整理（実装前メモ・旧）**: [KB-370 Follow-up 残留](./knowledge-base/KB-370-production-schedule-external-completion-triple-source.md#follow-up2026-05-17--未解決残留ケースの会話整理旧)。**運用（スケジュール正本・誤読防止）**: [KB-370 §2CSV 運用](./knowledge-base/KB-370-production-schedule-external-completion-triple-source.md#kb-370-2csv-schedule-operational-pairing)·[csv-import-export §FKOJUNST / 2CSV](./guides/csv-import-export.md#fkojunst-2csv-disappearance-schedule-notes)。

### 🆕 最新アップデート（2026-05-14）

- **StackChan 私用 Pi5 bridge: Home Assistant（読み取り context）、chat/SST 運用ノブ、実機フェーズアウトの引き継ぎ KB 反映**: **`home_assistant_client.py`** と env（`HOME_ASSISTANT_*`）、**chat 検証設定**（`STACKCHAN_CHAT_*`）、**`faster-whisper-local`** の **`STT_LOCAL_RETRY_WITHOUT_VAD` / `STT_LOCAL_FALLBACK_TO_UPSTREAM_ON_EMPTY`** を repo に反映。並行していた **上流 `AI_StackChan_Ex` のウェイクワード登録／オフライン（Smart Config 失敗）／USB 書き込み失敗／`pio device monitor` の termios 問題**は **KB §2026-05-14** と **text-only runbook §6.4** に集約。**正本リンク**: KB-stackchan-community-firmware-supply-chain.md §2026-05-14（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-stackchan-community-firmware-supply-chain.md`）·DGXSparkControlPlane `docs/private-history/runbooks/private-pi5-stackchan-bridge-deploy.md`·`scripts/private-pi5-stackchan-bridge/README.md`（DGXSparkControlPlane へ移動）·stackchan-community-text-only-e2e.md §6.4（DGXSparkControlPlane `docs/private-history/runbooks/stackchan-community-text-only-e2e.md`）。

### 🆕 最新アップデート（2026-05-31）

- **StackChan CoreS3 bring-up probe 全面停止（表示互換性未解決）**: 公式 **StackChan-UserDemo-V1.4.1** は full erase + write 後 **画面 OK**（ハード正常）。一方 Arduino/M5Unified probe（Step B〜E1）は **シリアル正常でも目視真っ黒** — Step B は **以前一度表示できた**が再確認でも黒。**E1**（m5stack-avatar なし・`M5Canvas` のみ）でも黒 → **avatar 単体が主因ではない**。疑いは PlatformIO / `esp32s3box` / M5Unified / LCD・backlight / partition と公式 **IDF+LVGL** 経路のギャップ。**禁止**: full `AI_StackChan_Ex`、safe mode、voice/utterance overlay、**probe 再 upload** — 実機は **公式ファーム保持**。**記録**: DGXSparkControlPlane `docs/private-history/runbooks/stackchan-cores3-bringup-probe.md`·KB §2026-05-31 CoreS3 表示（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-stackchan-community-firmware-supply-chain.md`）·ADR-20260531（DGXSparkControlPlane `docs/private-history/decisions/ADR-20260531-stackchan-cores3-probe-display-halt.md`）·`scripts/stackchan-ai-stackchan-ex/README.md`。

### 🆕 最新アップデート（2026-05-13）

- **StackChan 私用経路: 設定ドリフト・STT 読取タイムアウト・調査上の断定ルールを KB/Runbook へ追記**: **`CHATGPT_API_URL` をビルドフラグで毎回固定**しないと `pio run` が **OpenAI 既定へ戻り** private Pi5 bridge に **chat POST が来ない**ことがある。**`STACKCHAN_REQUEST_READ_TIMEOUT_SEC`**（**任意・未設定/0は読取無制限**）を**狭く**しすぎると **STT 生 WAV** で **`request read timeout` / `408`** や実機側 **read `-11`** が先に出る（**`STT_UPSTREAM_TIMEOUT` や whisper 推論とは別レイヤ**）。**OpenAPI のパス**と **`/api/stackchan/chat/simple`** の混同で「経路は合っている」錯覚が起きうるため、**WakeWord→STT→LLM→TTS の連続成功**まで原因を確定扱いしない。**記録**: KB-stackchan-community-firmware-supply-chain.md §2026-05-13（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-stackchan-community-firmware-supply-chain.md`）·DGXSparkControlPlane `docs/private-history/runbooks/stackchan-community-text-only-e2e.md`·DGXSparkControlPlane `docs/private-history/runbooks/private-pi5-stackchan-bridge-deploy.md`·`scripts/private-pi5-stackchan-bridge/README.md`（DGXSparkControlPlane へ移動）·`scripts/stackchan-ai-stackchan-ex/README.md`。

### 🆕 最新アップデート（2026-05-11）

- **StackChan Realtime 先行導入の仕様不整合を明文化し、Spark 正本へロールバック判断を固定**: Realtime（OpenAI/Gemini WebSocket）と現行 Spark 経路（`faster-whisper on private Pi5 -> Qwen3.6 on DGX Spark -> VOICEVOX`）の境界不整合を整理し、**本番は text/STT 正本を維持**する判断を文書化。CoreS3 実機では **左タッチ=WakeWord 有効化/無効化、右タッチ=WakeWord 登録** の復旧仕様も追記。**記録**: DGXSparkControlPlane `docs/private-history/knowledge-base/KB-stackchan-community-firmware-supply-chain.md`・DGXSparkControlPlane `docs/private-history/runbooks/stackchan-community-realtime-api-migration.md`・DGXSparkControlPlane `docs/private-history/runbooks/stackchan-community-text-only-e2e.md`・`scripts/stackchan-ai-stackchan-ex/README.md`。
- **StackChan private Pi5 bridge: 音声会話 E2E を成立（2026-05-11 実機）**: `ChatGPT.cpp` の `payload length: 0` 再発（client 寿命不整合）を修正し、さらに `M5Unified 0.2.7` への更新・`WebVoiceVoxTTS.cpp` の chunked MP3 保存対応・private Pi5 `POST /api/stackchan/stt`（`faster-whisper-local`）導入で、**WakeWord -> STT -> LLM(Qwen3.6 on DGX Spark) -> TTS(VOICEVOX)** を連続成功。**記録**: DGXSparkControlPlane `docs/private-history/knowledge-base/KB-stackchan-community-firmware-supply-chain.md`・DGXSparkControlPlane `docs/private-history/runbooks/stackchan-community-text-only-e2e.md`・DGXSparkControlPlane `docs/private-history/runbooks/private-pi5-stackchan-bridge-deploy.md`・`scripts/private-pi5-stackchan-bridge/README.md`（DGXSparkControlPlane へ移動）。
- **StackChan Realtime API 段階移行手順を追加（過去失敗を先に固定）**: 上流 `AI_StackChan_Ex` の Realtime 障害履歴（ヒープ不足、WebSocket優先度、Gemini修正副作用）を根拠に、**Realtime本体 -> 計測 -> TTS拡張**の安全順へ整理。既存 private Pi5 bridge 経路をロールバックとして維持しつつ、5秒級応答の検証導線を追加。**手順**: DGXSparkControlPlane `docs/private-history/runbooks/stackchan-community-realtime-api-migration.md`。**KB更新**: DGXSparkControlPlane `docs/private-history/knowledge-base/KB-stackchan-community-firmware-supply-chain.md`。**実装入口**: `scripts/stackchan-ai-stackchan-ex/README.md`。

### 🆕 最新アップデート（2026-05-20）

- **キオスク順位ボード・製番左縁アクセント 24 色（履歴 · 2026-05-20 · 全件ハッシュは 2026-05-22 撤回）**: [2026-05-02 常時化](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-seiban-accent-always-progress-resource-strip-2026-05-02) 以降、**OR フィルタ OFF** では **FNV-1a ハッシュ `% 8` → `% 24`** で左縁着色していた。**2026-05-22** に全件無色へ変更 — **現行は [§全件無色（2026-05-22）](#-最新アップデート2026-05-22--順位ボード製番左縁全件無色)**。**OR フィルタ向け 24 色パレット**は **維持**。**PR [#307](https://github.com/denkoushi/RaspberryPiSystem_002/pull/307)**·**`f8c1f6d2`**。**KB**: [KB-297 §24色](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-seiban-accent-palette-24-2026-05-20)·[KB-297 §全件無色](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-seiban-accent-no-color-all-items-2026-05-22)。

### 🆕 最新アップデート（2026-05-10）

- **DGX メインAI: Pi5 API 単一キュー・用途別停止抑止・実験優先時の gateway 自動停止除外（2026-05-10 本番済）**: 推論＋ `system-prod-gateway` 起停を **`enqueueMainLocalLlmRuntimeControl`** で直列化。業務/Agent用途は `release` でも `/stop` 抑止。**`SET_POLICY` 実験優先**の自動調停から **`system-prod-gateway` 停止を削除**（私用 Comfy のみ）。**本番**: ブランチ **`feature/dgx-single-queue-stop-policy`**（**`23bce3bf`**・**`4d658897`**）·**`raspberrypi5` のみ**·**Detach `20260510-114418-29512`**（`PLAY RECAP` **`ok=134` `changed=4` `failed=0`**）·**Phase12 `verify-phase12-real.sh` 43/0/0**（約 **130s**）。**記録**: [deployment §DGX 単一キュー](archive/deployments/2026-05.md#dgx-main-llm-single-queue-stop-policy-2026-05-10)。**Runbook**: [dgx-system-prod-local-llm.md §管理コンソール](./runbooks/dgx-system-prod-local-llm.md#管理コンソール-dgx-リソースpi5-api-経由)。**KB**: [KB-365 §2026-05-10 本番](./archive/knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md#production-2026-05-10-dgx-main-llm-single-queue)·[§Pi5 メインAI（仕様項）](./archive/knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md#pi5-メインai-単一キュー用途別停止実験優先時の-gateway-除外2026-05)。**実装**: [`local-llm-runtime-command-queue.ts`](../apps/api/src/services/inference/runtime/local-llm-runtime-command-queue.ts)·[`local-llm-runtime-schedule.policy.ts`](../apps/api/src/services/inference/runtime/local-llm-runtime-schedule.policy.ts)·`dgx-resource.policy-arbitrator.ts`。

- **DGX AgentContainer（Control Target `agent-container`・keep-warm・2026-05-10 本番済）**: Pi5 API に補助ランタイム **`agent-container`** を追加。**`agent_container_task`** は単一キューで **`business > agent`**、`release` でも **`/stop` 抑止**。ENV **`DGX_RESOURCE_AGENT_CONTAINER_RUNTIME_*`** / **`DGX_RESOURCE_AGENT_CONTAINER_HEALTH_URL`**（未設定時は従来互換・start/stop は設定時のみ）。**本番**: **`raspberrypi5` のみ**·**Detach `20260510-125420-15123`**（`PLAY RECAP` **`ok=139` `changed=8` `failed=0`**）→ **DGX** `scp` **`gateway-server.py`**·**PID 終了後 `start-gateway-server.sh`**（先行 tip **`9fd37c0a`**・**`main` squash PR [#284](https://github.com/denkoushi/RaspberryPiSystem_002/pull/284) `14f105c1`**）。**Phase12**: **`verify-phase12-real.sh` 43/0/0**（約 **57s**）。**記録**: [deployment §AgentContainer](archive/deployments/2026-05.md#dgx-agent-container-control-target-2026-05-10)·[KB-365 §AgentContainer 本番](./archive/knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md#production-2026-05-10-dgx-agent-container)·**Runbook**: [dgx-system-prod-local-llm.md](./runbooks/dgx-system-prod-local-llm.md)·**gateway README**: [`README.md`](../scripts/dgx-local-llm-system/README.md)。

- **StackChan / Pi5 API 経由対話（`POST /api/system/stackchan/chat`・詳説既定・単一キュー `stackchan_chat`）**: DGX 直叩きではなく Pi5 API で **`ADMIN`/`MANAGER` JWT** 認可。**upstream / runtimeControl は admin と同一**（`LOCAL_LLM_*`）。**`/stop` 抑止**は admin と同系。**本番（2026-05-10）**: **`feat/stackchan-interactive-chat-api`**（tip **`81fe4d2a`**）·**`raspberrypi5` のみ**·**Detach `20260510-134157-20990`**（**`PLAY RECAP` `ok=134` `changed=4` `failed=0`**）·**`verify-phase12-real.sh` 43/0/0**（約 **54s**）·**追加スモーク**: 未認証 POST が **`401`**。**記録**: [deployment §StackChan 本番](archive/deployments/2026-05.md#stackchan-production-2026-05-10)·[KB-365 §StackChan](./archive/knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md#production-2026-05-10-stackchan-pi5-api-chat)·[dgx-system-prod-local-llm §管理コンソール](./runbooks/dgx-system-prod-local-llm.md#管理コンソール-dgx-リソースpi5-api-経由)。**実装**: `stackchan.ts`·`stackchan-chat-request.ts`。

- **StackChan 私用 Pi5 分離ワークフロー計画（会話反映・進捗管理）**: 業務用 Pi5（職場）と私用 Pi5（自宅）を分離し、**私用 Pi5 を自宅デバイス集約ポイント**にする方針を計画化。構成は **faster-whisper + Qwen3.6 on DGX Spark + VOICEVOX + Home Assistant + StackChan**。**2系統の正本**: stackchan-private-pi5-tailnet-workflow-plan.md §2系統（DGXSparkControlPlane `docs/private-history/plans/stackchan-private-pi5-tailnet-workflow-plan.md`）。**私用 bridge 実装**: `bridge_server.py`（DGXSparkControlPlane へ移動）・`stackchan_chat_core.py`（DGXSparkControlPlane へ移動）・`dgx_runtime_client.py`（DGXSparkControlPlane へ移動）·[KB-365 §私用境界](./archive/knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md#private-pi5-stackchan-bridge-boundary-2026-05-10)。**標準デプロイ**: DGXSparkControlPlane `docs/private-history/runbooks/private-pi5-stackchan-bridge-deploy.md`・`private-pi5-stackchan-bridge.yml`（DGXSparkControlPlane へ移動）・`deploy-private-pi5-stackchan-bridge.sh`（DGXSparkControlPlane へ移動）。**2026-05-10 late**: StackChan の旧 bridge IP `<私用 Pi5 の LAN IP（互換 alias）>` と private Pi5 DHCP `<私用 Pi5 の LAN IP>` のズレを確認し、**compatibility alias を playbook 標準化**。フェーズ別チェックリストと Decision Log を含む。**計画全体**: DGXSparkControlPlane `docs/private-history/plans/stackchan-private-pi5-tailnet-workflow-plan.md`。

- **StackChan 私用 Pi5 `utterance` 一括 API・ファーム overlay（2026-05-23・作業中断）**: ESP32 の STT/LLM 多段 HTTP を **`POST /api/stackchan/utterance`**（Pi5 で STT→LLM）に集約。**repo**: `stackchan_utterance_core.py`（DGXSparkControlPlane へ移動）・`apply_chatgpt_private_bridge.py`・`apply_utterance_overlay.py`・`mac_usb_dev.sh`。**実機**: utterance ファーム書き込み後 **画面真っ黒・無音・USB 未認識**で E2E 未完了。**再開**: ハード復旧 → シリアル → Pi5 bridge → utterance スモーク。**KB**: KB-stackchan §2026-05-23（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-stackchan-community-firmware-supply-chain.md`）·text-only runbook §6.5（DGXSparkControlPlane `docs/private-history/runbooks/stackchan-community-text-only-e2e.md`）·計画 Decision Log（DGXSparkControlPlane `docs/private-history/plans/stackchan-private-pi5-tailnet-workflow-plan.md`）。

- **StackChan コミュニティファーム安全採用（`AI_StackChan_Ex`・供給鎖固定・トークン分離・実機 E2E 手順）**: 上流 **SHA 記録**・`platformio.ini` **GitHub 依存のコミット固定**・**`DGX_LLM_SHARED_TOKEN` は私用 Pi5 のみ**（任意 **`STACKCHAN_TOKEN` / `X-Stackchan-Token`**）。**2026-05-10〜11 実測**: SD 未挿入時の起動ループ、`wifi.txt`/YAML 併置、DHCP IP ドリフトと compatibility alias、`ChatGPT.cpp` payload 空化修正、`M5Unified 0.2.7` 更新、VOICEVOX chunked MP3 保存対応、private Pi5 STT endpoint + `faster-whisper-local` を反映し、**WakeWord 会話が成立**。**手順**: `scripts/stackchan-ai-stackchan-ex/README.md`。**KB**: DGXSparkControlPlane `docs/private-history/knowledge-base/KB-stackchan-community-firmware-supply-chain.md`。**Runbook**: DGXSparkControlPlane `docs/private-history/runbooks/stackchan-community-text-only-e2e.md`。**パッチ適用**: `apply_chatgpt_private_bridge.py`（**`ai_stackchan_ex_private_bridge.patch` は `git apply` 不可**）。

- **KB-376 順位ボード・装飾/フッタの表示スコープ整合（>900 `rowIds`・重複 winner）**: hydrate を **チャンク結合**し、フッタ DISTINCT ON に **`preferredDisplayRowIds`**（リクエスト境界）を明示。**KB**: [KB-376](./knowledge-base/KB-376-leaderboard-footer-display-scope-winner-alignment.md)。**実装**: [`leaderboard-display-row-scope.ts`](../apps/api/src/services/production-schedule/leaderboard/leaderboard-display-row-scope.ts)·[`leaderboard-shell-hydrate.service.ts`](../apps/api/src/services/production-schedule/leaderboard/leaderboard-shell-hydrate.service.ts) 他。

- **KB-377 順位ボード・資源CDフッタチップのグレーアウト検証と差分消失ロジック整合（`021`/OCR/`fkmail`/`C`・`X`以外は未完・winner 残留なら消失不立）**: チップ未完は **`row.isCompleted`（実効完了）へ帰約**。**`S`/`R` は可視未完**。**CSV消滅**は **[メール完了（`C`/`X`）以外 × `occurredAt` ±3ヶ月]** 母集団と現 winner の差のみ（[KB-370](./knowledge-base/KB-370-production-schedule-external-completion-triple-source.md)·[deployment 消滅窓](archive/deployments/2026-05.md#schedule-csv-disappearance-nonc-window-2026-05-09)）。過去スクショは **`tesseract-lang` の `jpn`** と前処理で製番読取→ **Pi5 Postgres** で **`"CsvDashboardRow"`** 突合。**Appendix**: **`PRODUCTION_SCHEDULE_DASHBOARD_ID` と `PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID` の別系統**、**JST 暦日境界 SQL**（誤クエリでの「当日0件」）**、`createdAt`/`updatedAt` と件数の読み替え**。**後工程完了から前工程自動完了へ伝播しない**（ユーザー合意）。**KB**: [KB-377](./knowledge-base/KB-377-kiosk-leaderboard-resource-chip-completion-verification.md#kb-377-appendix-counting)。**関連**: [KB-375](./knowledge-base/KB-375-kiosk-leaderboard-completion-integrity.md)·[KB-376](./knowledge-base/KB-376-leaderboard-footer-display-scope-winner-alignment.md)·[EXEC_PLAN.md](../EXEC_PLAN.md)。

- **KB-375 完了整合・本番ロールアウト（API+Web・キオスク 5 台順次・実機 Phase12）**: **`fix/leaderboard-completion-integrity`**（**`c063ab57`**）を **`raspberrypi5` → `raspberrypi4` → `raspi4-robodrill01` → `raspi4-fjv60-80` → `raspi4-kensaku-stonebase01`** へ **`update-all-clients.sh`・`--detach --follow`・1 台ずつ**反映（**Detach** **`20260510-074230-10392`** ほか 4 本・いずれも **`failed=0`**）。**`verify-phase12-real.sh`** **PASS 43 / WARN 0 / FAIL 0**（約 **74s**）。**Pi3** は **`skipping: no hosts matched`**（**本ロールアウトで Pi3 専用手順は不要／未実施で正**）。**記録**: [deployment.md §2026-05-10](archive/deployments/2026-05.md#kiosk-leaderboard-completion-integrity-2026-05-10)·[KB-375](./knowledge-base/KB-375-kiosk-leaderboard-completion-integrity.md)·[EXEC_PLAN.md](../EXEC_PLAN.md) **Progress** 先頭項。

### 🆕 直近アップデート（2026-05-09）

- **順位ボード・生産日程の完了整合（明示 `/completion`・CSV空progressで手動完了を落とさない・実効完了の共有）**: キオスク完了の **主経路**を `PUT …/completion` + `intent` に寄せ、**同じ intent の再適用は no-op**（`unchanged`）。従来 `PUT …/complete` は **トグル互換**として維持。**CSV→`ProductionScheduleProgress`** は `progress` 空を **手動完了済みへは適用しない**（[`progress-csv-sync-decision.policy.ts`](../apps/api/src/services/production-schedule/progress-csv-sync-decision.policy.ts)）。**KB**: [KB-375](./knowledge-base/KB-375-kiosk-leaderboard-completion-integrity.md)·[KB-297 順位ボード節](./knowledge-base/KB-297-kiosk-due-management-workflow.md#リーダー順位ボード納期ベース整列手動順-api-反映2026-04-01)。

- **生産日程CSV「消滅」外部完了の母集団を「FKOJUNST **メール完了（`C`/`X`）以外** × `occurredAt` ±3ヶ月」へ再定義（API のみ・Pi5）**: 生産日程本体 CSV は **日付窓取得**（運用 **±3ヶ月**）だが **FKOJUNST_Status CSV はより広い窓**のため、旧 **スナップショット差分**だけだと **窓外落下を誤って消滅完了**し得た。加えて **`C` は KB-373 のキー空間不一致**により **消滅母集団から除外**。**`X` は 2026-05-18 にコードで `C` と同列**（母集団外）へ揃えた（**本番** **`fix/kiosk-completion-exclude-x-from-disappearance`**·**Detach `20260518-175005-7497`**·**Phase12 43/0/0**・[deployment §2026-05-18](archive/deployments/2026-05.md#schedule-csv-disappearance-exclude-x-code-alignment-2026-05-18)）。当初の窓改訂デプロイは **Detach `20260509-170432-1808`**（**約 190s**）。**Fix**: 母集団を **メール完了以外・窓内 winner キー**にし **現 CSV winner と差分**・消滅候補 SQL は **`fkojunst-mail-status-completion.policy` と整合**（`UPPER(BTRIM(statusCode)) NOT IN ('C','X')` 相当）。**`main` マージ後**は **`main` をデプロイ引数に**。**ナレッジ**: [deployment.md §消滅窓](archive/deployments/2026-05.md#schedule-csv-disappearance-nonc-window-2026-05-09)·[KB-370 §2026-05-09](./knowledge-base/KB-370-production-schedule-external-completion-triple-source.md#production-2026-05-09-schedule-csv-disappearance-nonc-window)·代表 **`89086089`**（初期本番）·**`49d19dce`**（`X` コード整合）。

- **`FKOJUNST_Status` の完了（`C`）が `fkmail` にほぼ載らない理由（キー空間不一致）・照合方針 ADR（全面改稿）**: 2026-05-09 の調査を、**時系列（症状→仮説→棄却/確定）**・**観測値**（`801` 偏重、`FKOTEICD`/`FSIGENCD` 極小重複、選択資源 `C=12` の重複否定）・**最終意思決定**まで再構成。結論は「**実装バグより上流キー空間差**」。運用方針は [ADR-20260509](./decisions/ADR-20260509-fkojunst-status-completion-matching-policy.md)（厳密3キー、trim+upper、両取込再計算、`FUPDTEDT` 最新優先、未マッチ `C` 無視）。**詳細**: [KB-373](./knowledge-base/KB-373-fkojunst-status-c-key-domain-mismatch.md)・[KB-297 補遺](./knowledge-base/KB-297-kiosk-due-management-workflow.md#fkojunst-status-c-key-domain-mismatch-2026-05-09)・[api.md](./knowledge-base/api.md#kb-373-fkojunst_status-の-c-が-fkmail-にほぼ載らないキー空間不一致)。

- **FKOJUNST メール winner 解決の bind 上限 / 長時間化 / external completion timeout（Pi5 API のみ）**: `FKOJUNST_Status` 取込で **巨大 `IN` の bind 超過**を避けた後も、Pi5 実データでは **winner 再走査の長時間化**と **外部完了同期の transaction timeout** が残った事象。**Fix**: [`findFkojunstMailWinnerIdsByMailTriples`](../apps/api/src/services/production-schedule/fkojunst-mail-winner-by-triple.reader.ts) を **winner 1-pass 読込 + `Map` フィルタ**へ変更し、[`fkojunst-external-completion-sync.service.ts`](../apps/api/src/services/production-schedule/external-completion/fkojunst-external-completion-sync.service.ts) に **`timeout: 60000` / `maxWait: 15000`** を追加。**本番**: **`raspberrypi5` のみ**・**Detach `20260508-230134-12773`**・**Pi5 本処理 37.309s**・**Phase12 43/0/0**（約 **141s**）。**main 再検証（2026-05-09）**: `verify-phase12-real.sh` **42/1/0**（WARN は `auto-tuning schedulerログ確認` 0 件で `PUT global-rank/auto-generate=200` により代替正常判定）。**代表 `b6bb449a`**。**ナレッジ**: [KB-372](./knowledge-base/KB-372-fkojunst-mail-winner-triple-postgres-bind-chunk.md)·[deployment.md §mail winner チャンク](archive/deployments/2026-05.md#fkojunst-mail-winner-triple-tuple-in-chunk-2026-05-08)·[api.md](./knowledge-base/api.md)（§KB-372）。

- **CSVダッシュボード DEDUP 取込・PostgreSQL バインド上限（32767・チャンク照合・Pi5 API のみ）**: 大量 `dataHash` の一括 `IN` が Prisma / PostgreSQL の prepared statement 上限を超え **`too many bind variables` / `received 32768` 級**で落ちる事象。**Fix**: `findCsvDashboardRowsByDataHashes` を **チャンク分割＋重複排除**に隔離（[`csv-dashboard-existing-rows-by-hash.reader.ts`](../apps/api/src/services/csv-dashboard/csv-dashboard-existing-rows-by-hash.reader.ts)）。**本番**: **`raspberrypi5` のみ**・**Detach `20260508-202603-25493`**・**Phase12 43/0/0**（約 **134s**）。**`main`**: [PR #273](https://github.com/denkoushi/RaspberryPiSystem_002/pull/273)（squash **`95f32c2c`**）。**ナレッジ**: [KB-371](./knowledge-base/KB-371-csv-dashboard-dedup-postgres-bind-limit.md)·[deployment.md §DEDUP バインド上限](archive/deployments/2026-05.md#csv-dedup-ingest-postgres-bind-limit-2026-05-08)·[api.md §KB-371](./knowledge-base/api.md#kb-371-csvダッシュボード-dedup-取込の-postgresql-バインド上限too-many-bind-variables--32767)。

- **順位ボード・`FKOJUNST_Status` 完了行（`C`/`X`）の一覧再表示 + 既定完了フィルタ `all`（API+Web・Pi5→Pi4×4）**: 2026-05-08 の **`S`/`R` のみ**可視により **`C`/`X` 完了行が API から落ち**、キオスクで **グレーアウト確認ができない**状態だった。**Fix**: [`fkojunst-production-schedule-list-visibility.policy.ts`](../apps/api/src/services/production-schedule/policies/fkojunst-production-schedule-list-visibility.policy.ts) で **`S`/`R`/`C`/`X` 可視**・[`ProductionScheduleLeaderOrderBoardPage.tsx`](../apps/web/src/pages/kiosk/ProductionScheduleLeaderOrderBoardPage.tsx) で **`completionFilter` 初期 `all`**。**本番**: **`raspberrypi5` → `raspberrypi4` → `raspi4-robodrill01` → `raspi4-fjv60-80` → `raspi4-kensaku-stonebase01`**（**`--limit` 順次**）・**Detach `20260509-093716-30174` / `20260509-094901-17785` / `20260509-095434-23706` / `20260509-095842-2865` / `20260509-100237-8760`**・**Phase12 43/0/0**（約 **67s**）。**Pi3 除外**。**ナレッジ**: [deployment.md §2026-05-09](archive/deployments/2026-05.md#kiosk-leaderboard-fkojunst-cx-visible-2026-05-09)·[KB-297 §外部完了](./knowledge-base/KB-297-kiosk-due-management-workflow.md#fkojunst-status-external-completion-b-2026-05-02)·[EXEC_PLAN.md](../EXEC_PLAN.md)。

- **board/continue契約履歴正本**: [KB-374](./knowledge-base/KB-374-leaderboard-board-continue-cursor-contract.md)。関連: [deployment](archive/deployments/2026-05.md#leaderboard-board-continue-cursor-contract-2026-05-09)。
- **性能履歴正本**: [KB-374](./knowledge-base/KB-374-leaderboard-board-continue-cursor-contract.md) §装飾後取り。関連: [deployment](archive/deployments/2026-05.md#kiosk-leaderboard-deferred-decorations-fast-initial-2026-05-19)。`pageSize 80` / continue 40 は履歴値で、現行値は [KB-392](./knowledge-base/KB-392-kiosk-leaderboard-spec-source-of-truth.md)。

- **性能履歴正本**: [KB-374](./knowledge-base/KB-374-leaderboard-board-continue-cursor-contract.md) §continue COUNT再利用。関連: [KB-369](./knowledge-base/KB-369-leader-order-board-api-internal-latency.md) · [deployment](archive/deployments/2026-05.md#kiosk-leaderboard-continue-count-reuse-2026-05-19)。

- **端末キャッシュ履歴正本**: [ADR-20260519](./decisions/ADR-20260519-leaderboard-terminal-cache-phase1.md) · [KB-374](./knowledge-base/KB-374-leaderboard-board-continue-cursor-contract.md) §Phase 1。関連: [deployment](archive/deployments/2026-05.md#kiosk-leaderboard-terminal-cache-phase1-2026-05-19)。現行鮮度は [KB-392](./knowledge-base/KB-392-kiosk-leaderboard-spec-source-of-truth.md)。

- **端末キャッシュ履歴正本**: [ADR-20260520](./decisions/ADR-20260520-leaderboard-terminal-cache-phase2-swr.md) §操作即表示 · [KB-374](./knowledge-base/KB-374-leaderboard-board-continue-cursor-contract.md)。関連: [deployment](archive/deployments/2026-05.md#kiosk-leaderboard-mutation-instant-display-2026-05-20)。`120秒` は履歴値で、現行鮮度は [KB-392](./knowledge-base/KB-392-kiosk-leaderboard-spec-source-of-truth.md)。

- **端末キャッシュ履歴正本**: [KB-374](./knowledge-base/KB-374-leaderboard-board-continue-cursor-contract.md) §資源CDフッタチップ。関連: [deployment](archive/deployments/2026-05.md#kiosk-leaderboard-footer-chips-terminal-cache-2026-05-20)。
- **端末キャッシュ履歴正本**: [ADR-20260520](./decisions/ADR-20260520-leaderboard-terminal-cache-phase2-swr.md) §Phase 2 改訂 · [KB-374](./knowledge-base/KB-374-leaderboard-board-continue-cursor-contract.md)。関連: [deployment](archive/deployments/2026-05.md#kiosk-leaderboard-cache-120s-swr-lock-2026-05-20)。`120s` は履歴値で、現行鮮度は [KB-392](./knowledge-base/KB-392-kiosk-leaderboard-spec-source-of-truth.md)。

- **端末キャッシュ履歴正本**: [KB-374](./knowledge-base/KB-374-leaderboard-board-continue-cursor-contract.md) §製番ORクライアントキャッシュ。関連: [deployment](archive/deployments/2026-05.md#kiosk-leaderboard-seiban-or-client-cache-filter-2026-05-20)。
- **端末キャッシュ履歴正本**: [ADR-20260520](./decisions/ADR-20260520-leaderboard-terminal-cache-phase2-swr.md) · [KB-374](./knowledge-base/KB-374-leaderboard-board-continue-cursor-contract.md) §Phase 2。関連: [deployment](archive/deployments/2026-05.md#kiosk-leaderboard-terminal-cache-phase2-swr-2026-05-19)。現行鮮度は [KB-392](./knowledge-base/KB-392-kiosk-leaderboard-spec-source-of-truth.md)。

- **性能履歴正本**: [KB-374](./knowledge-base/KB-374-leaderboard-board-continue-cursor-contract.md) §初回10/追補40。関連: [deployment](archive/deployments/2026-05.md#kiosk-leaderboard-initial-10-continue-40-phase1-2026-05-19)。現行値は [KB-392](./knowledge-base/KB-392-kiosk-leaderboard-spec-source-of-truth.md)。
- **性能履歴正本**: [KB-374](./knowledge-base/KB-374-leaderboard-board-continue-cursor-contract.md) §deltaRows / pageSize 80。関連: [deployment](archive/deployments/2026-05.md#kiosk-leaderboard-continue-deltarows-dual-payload-2026-05-18)。`pageSize 80` は履歴値で、現行値は [KB-392](./knowledge-base/KB-392-kiosk-leaderboard-spec-source-of-truth.md)。
- **順位ボード追補の Network Error（API 未到達・transient と運用順序）**: Caddy **`502`/接続拒否**等で Axios が **応答なし**。**対策**: [docker-compose.server.yml](../infrastructure/docker/docker-compose.server.yml) の **`db` と `api` の healthcheck** と **`web` の `api` healthy 待ち**。クライアントは **`leaderboardContinueErrorPolicy`** で **transient を恒久的な `appendError` にしない**。**ナレッジ**: [KB-380](./knowledge-base/KB-380-kiosk-leaderboard-network-error-resilience.md)。

- **board集約API正本**: [ADR-20260508](./decisions/ADR-20260508-leaderboard-board-aggregate-api.md) · [KB-369](./knowledge-base/KB-369-leader-order-board-api-internal-latency.md)。関連: [deployment](./guides/deployment.md) 補足（2026-05-08）。

### 🆕 最新アップデート（2026-05-07）

- **カード単位 phased 履歴正本**: [KB-369](./knowledge-base/KB-369-leader-order-board-api-internal-latency.md) · [KB-297 §カード単位](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-resource-card-phased-scope-2026-05-07)。関連: [deployment](./guides/deployment.md) 2026-05-07項。現行仕様は [KB-392](./knowledge-base/KB-392-kiosk-leaderboard-spec-source-of-truth.md)。

- **サーバ内 snapshot 履歴正本**: [ADR-20260507](./decisions/ADR-20260507-leaderboard-shell-snapshot.md) · [KB-369](./knowledge-base/KB-369-leader-order-board-api-internal-latency.md)。関連: [deployment](./guides/deployment.md) 2026-05-07 snapshot項。

- **Mobile Placement Zero2W hardening 正本**: [KB-368](./knowledge-base/KB-368-zero2w-haizen-placement-tracking.md) · [mobile-placement smartphone](./runbooks/mobile-placement-smartphone.md) · [mobile-placement API](./api/mobile-placement.md) · [Zero2W setup](./runbooks/zero2w-tanaban-edge-setup.md)。関連: [deployment](./guides/deployment.md) 2026-05-06 late項。


- **snapshot+cursor 履歴正本**: [KB-369](./knowledge-base/KB-369-leader-order-board-api-internal-latency.md) · [ADR-20260507](./decisions/ADR-20260507-leaderboard-shell-snapshot.md)。関連: [PR #270](https://github.com/denkoushi/RaspberryPiSystem_002/pull/270) · [deployment](./guides/deployment.md) 2026-05-07 snapshot+cursor項。

### 🆕 最新アップデート（2026-05-06）

- **部品納期個数補助 `P2002` 履歴正本**: [KB-328 §P2002](./knowledge-base/KB-328-production-schedule-supplement-key-mismatch-investigation.md#order-supplement-sync-p2002-csv-dashboard-row-id) · [KB-297 §差分同期](./knowledge-base/KB-297-kiosk-due-management-workflow.md#order-supplement-incremental-sync-2026-05-01) · [CSV import/export](./guides/csv-import-export.md)。関連: [PR #256](https://github.com/denkoushi/RaspberryPiSystem_002/pull/256) · [deployment](./guides/deployment.md) 2026-05-06 部品納期個数補助項。

- **三島研削 CSV Gmail NON_RETRIABLE 履歴正本**: [KB-297 §空BOM・廃棄](./knowledge-base/KB-297-kiosk-due-management-workflow.md#mishima-grinding-empty-csv-bom-nonretriable-2026-05-06) · [CSV import/export](./guides/csv-import-export.md)。関連: [PR #259](https://github.com/denkoushi/RaspberryPiSystem_002/pull/259)。

- **Phase12 / Zero2W NOPASSWD 履歴正本**: [KB-367](./knowledge-base/KB-367-zero2w-tanaban-edge-tailscale-ansible.md) · [KB-368](./knowledge-base/KB-368-zero2w-haizen-placement-tracking.md) · [Zero2W setup](./runbooks/zero2w-tanaban-edge-setup.md)。関連: [deployment](./guides/deployment.md) 2026-05-06項。

- **FKOJUNST_Status 唯一正本（2026-05-08）履歴正本**: [ADR-20260508](./decisions/ADR-20260508-fkojunst-status-sole-source.md) · [KB-370 §Production 2026-05-08](./knowledge-base/KB-370-production-schedule-external-completion-triple-source.md#production-2026-05-08-fkojunst-sole-source) · [deployment](archive/deployments/2026-05.md#fkojunst-status-sole-source-2026-05-08)。関連: [ADR-20260526](./decisions/ADR-20260526-production-schedule-completion-status-only.md)。

### 🆕 最新アップデート（2026-05-05）

- **`FKOJUNST_Status` 外部完了（2026-05-08）·`fkmail` の C/X のみ・一覧正本はメール**: [ADR-20260508-fkojunst](./decisions/ADR-20260508-fkojunst-status-sole-source.md)·[KB-297 §外部完了](./knowledge-base/KB-297-kiosk-due-management-workflow.md#fkojunst-status-external-completion-b-2026-05-02)·[KB-370](./knowledge-base/KB-370-production-schedule-external-completion-triple-source.md)。**歴史**: dedupe キー消失差分は **2026-05-05 まで**（[deployment.md](./guides/deployment.md) 2026-05-04/05 項は **経緯**として残す）。
- **`FKOJUNST_Status` dedupe キー消失差分（2026-05-05まで）履歴正本**: [KB-297 §外部完了](./knowledge-base/KB-297-kiosk-due-management-workflow.md#fkojunst-status-external-completion-b-2026-05-02) · [deployment](./guides/deployment.md) 2026-05-04/05項。関連: [PR #250](https://github.com/denkoushi/RaspberryPiSystem_002/pull/250) · [ADR-20260508](./decisions/ADR-20260508-fkojunst-status-sole-source.md) · [ADR-20260526](./decisions/ADR-20260526-production-schedule-completion-status-only.md)。

- **Zero2W 棚番エッジ hardening 履歴正本**: [KB-368](./knowledge-base/KB-368-zero2w-haizen-placement-tracking.md) · [Zero2W setup](./runbooks/zero2w-tanaban-edge-setup.md) · [deployment](./guides/deployment.md) 2026-05-05 late項。関連: [KB-367](./knowledge-base/KB-367-zero2w-tanaban-edge-tailscale-ansible.md)。

### 🆕 最新アップデート（2026-05-04）

- **Zero 2 W 棚番エッジ導入・配膳連携正本**: [Zero2W setup](./runbooks/zero2w-tanaban-edge-setup.md) · [KB-367](./knowledge-base/KB-367-zero2w-tanaban-edge-tailscale-ansible.md) · [KB-368](./knowledge-base/KB-368-zero2w-haizen-placement-tracking.md) · [tailscale policy](./security/tailscale-policy.md) · [client setup](./guides/client-initial-setup.md)。配膳/API: [mobile-placement API](./api/mobile-placement.md) · [haizen-agent](../clients/haizen-agent/README.md)。

- **Zero2W 担当棚（キオスク + `haizen-target-devices` API）履歴正本**: [KB-368](./knowledge-base/KB-368-zero2w-haizen-placement-tracking.md) · [mobile-placement smartphone](./runbooks/mobile-placement-smartphone.md) · [mobile-placement API](./api/mobile-placement.md) · [deployment](./guides/deployment.md) 2026-05-04 evening項。

- **DGX リソース Phase11（進行中表示の持続化）履歴正本**: [KB-365 Phase 11](./knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md) · [DGX Runbook](./runbooks/dgx-system-prod-local-llm.md) · [deployment](./guides/deployment.md) 2026-05-04項。関連: [PR #246](https://github.com/denkoushi/RaspberryPiSystem_002/pull/246)。

- **キオスク順位ボード・製番順評価 / 登録製番ランクピッカー履歴正本**: [KB-297 §製番順評価](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-seiban-priority-eval-mode-2026-05-04) · [KB-297 §ランクピッカー](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-seiban-rank-picker-2026-05-04) · [deployment](./guides/deployment.md) 2026-05-04 late項。

### 🆕 最新アップデート（2026-05-03）

- **DGX KPI メトリクス（overview 数値・`GET /system/metrics`）履歴正本**: [KB-365 Phase 10](./knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md) · [DGX Runbook](./runbooks/dgx-system-prod-local-llm.md) · [deployment](./guides/deployment.md) 2026-05-03 KPIメトリクス項。

- **DGX リソース Phase9（Orchestration Strict Ready・安全ロールバック）履歴正本**: [KB-365 Phase9](./knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md) · [DGX Runbook](./runbooks/dgx-system-prod-local-llm.md) · [deployment](./guides/deployment.md) 2026-05-03 Phase9項。

- **DGX リソース Phase7（運用 UI 最小化・実験シナリオ post-policy・gateway ヘルス）履歴正本**: [KB-365 Phase7](./knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md) · [DGX Runbook](./runbooks/dgx-system-prod-local-llm.md) · [deployment](./guides/deployment.md) 2026-05-03 Phase7項。

- **DGX リソース Phase6（目的別ガイド / post-policy Comfy）履歴正本**: [KB-365 Phase6](./knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md) · [DGX Runbook](./runbooks/dgx-system-prod-local-llm.md) · [deployment](./guides/deployment.md) 2026-05-03 目的別ガイド項。

- **DGX リソース管理 UI 再設計（運用コンソール / `dgxResourceUi`）履歴正本**: [KB-365](./knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md) · [DGX Runbook](./runbooks/dgx-system-prod-local-llm.md) · [deployment](./guides/deployment.md) 2026-05-03 UI再設計項。

- **DGX Resource Phase5（`overview.operator`・ワークロード遷移分離）履歴正本**: [KB-365 Phase5](./knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md) · [ADR-20260503](./decisions/ADR-20260503-dgx-resource-operator-console.md) · [DGX Runbook](./runbooks/dgx-system-prod-local-llm.md) · [deployment](./guides/deployment.md) 2026-05-03 Phase5項。

- **DGX blue vLLM × 私用 ComfyUI GPU競合（`inference-backend` WARN / `/v1/models` 502）正本**: [KB-364](./knowledge-base/KB-364-dgx-blue-vllm-comfyui-gpu-contention.md) · [DGX Runbook](./runbooks/dgx-system-prod-local-llm.md) · [deployment](./guides/deployment.md) 2026-05-03 Control Targets項。

- **DGX Resource Phase4（`overview.monitoring`・複合シナリオ Preview/Execute）履歴正本**: [KB-365 Phase4](./knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md) · [DGX Runbook](./runbooks/dgx-system-prod-local-llm.md) · [deployment](./guides/deployment.md) 2026-05-03 Phase4項。

- **DGX Resource Phase3（experiment-lab・私用 Comfy補助起停・`SET_POLICY.applyWorkloadChanges`）履歴正本**: [KB-365 Phase3](./knowledge-base/KB-365-dgx-resource-phase3-workload-orchestration.md) · [DGX Runbook](./runbooks/dgx-system-prod-local-llm.md) · [deployment](./guides/deployment.md) 2026-05-03 Phase3項。

- **DGX Control Targets 本番反映（`overview.targets`・`EXECUTE_TARGET_ACTION`）履歴正本**: [ADR-20260502](./decisions/ADR-20260502-dgx-resource-control-targets.md) · [DGX Runbook](./runbooks/dgx-system-prod-local-llm.md) · [deployment](./guides/deployment.md) 2026-05-03 Control Targets項。

### 🆕 最新アップデート（2026-05-02）

- **DGX Control Targets（`overview.targets`・`EXECUTE_TARGET_ACTION`）設計正本**: [ADR-20260502](./decisions/ADR-20260502-dgx-resource-control-targets.md) · [DGX Runbook](./runbooks/dgx-system-prod-local-llm.md) · [deployment](./guides/deployment.md) 2026-05-03 Control Targets項。

- **FKOJUNST_Status 外部完了（2026-05-02履歴・現行は2026-05-08改訂）正本**: [KB-297 §外部完了](./knowledge-base/KB-297-kiosk-due-management-workflow.md#fkojunst-status-external-completion-b-2026-05-02) · [ADR-20260508](./decisions/ADR-20260508-fkojunst-status-sole-source.md) · [deployment](./guides/deployment.md) FKOJUNST_Status項。

- **DGX `sparkHost` 既定フォールバック（admin `LOCAL_LLM_BASE_URL` `/healthz`）正本**: [KB-363](./archive/knowledge-base/KB-363-dgx-resource-spark-status-fallback.md) · [DGX Runbook](./runbooks/dgx-system-prod-local-llm.md) · [deployment](./guides/deployment.md) 2026-05-02 `sparkHost`項。

- **DGX リソース管理画面タイポ改善（`/admin/tools/dgx-resource`）履歴正本**: [DGX Runbook](./runbooks/dgx-system-prod-local-llm.md) · [deployment](./guides/deployment.md) 2026-05-02 管理UI可読性項。

- **DGX リソース統合運用 Phase2（運用3プロファイル + Sparkホスト可視化）履歴正本**: [DGX Runbook](./runbooks/dgx-system-prod-local-llm.md) · [deployment](./guides/deployment.md) 2026-05-02 Phase2項。

- **順位ボード資源チップ結合粒度（`productNo`+`fhincd` / progress-overview整合）正本**: [KB-297 §結合粒度](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-resource-chips-part-key-overview-join-2026-05-02) · [deployment](./guides/deployment.md) 2026-05-02 結合粒度項。

- **キオスク順位ボード 行下辺・製番単位の資源進捗チップ帯 正本**: [KB-297 §行下辺](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-row-footer-resource-chips-2026-05-02) · [deployment](./guides/deployment.md) 2026-05-02 行下辺チップ項。

### 🆕 最新アップデート（2026-05-01）

- **DGX リソース管理コンソール Phase1（`/admin/tools/dgx-resource`・Pi5 API境界）正本**: [DGX Runbook](./runbooks/dgx-system-prod-local-llm.md) 管理コンソール節 · [deployment](./guides/deployment.md) 2026-05-01 Phase1項。

- **Gmail CSV PowerAutomate 日時互換（`FKOJUNST_Status` / CsvDashboard）正本**: [KB-297 §PowerAutomate 日時互換](./knowledge-base/KB-297-kiosk-due-management-workflow.md#powerautomate-csv-datetime-compat-2026-05-01) · [CSV guide](./guides/csv-import-export.md) 日付列・日時字句項 · [deployment](./guides/deployment.md) 2026-05-01 PowerAutomate日時項。

- **生産日程 三島研削 CSV 実日付なし仕様 正本**: [KB-297 §三島研削](./knowledge-base/KB-297-kiosk-due-management-workflow.md#mishima-grinding-csv-no-date-2026-05-01) · [CSV guide](./guides/csv-import-export.md) 三島研削項。

- **生産日程 部品納期個数補助 `plannedEndDate` 字句・空値維持・バックフィル正本**: [KB-297 §字句拡張](./knowledge-base/KB-297-kiosk-due-management-workflow.md#order-supplement-planned-end-date-parse-2026-05-01) · [KB-297 §空値維持](./knowledge-base/KB-297-kiosk-due-management-workflow.md#order-supplement-planned-end-date-retain-2026-05-01) · [CSV guide](./guides/csv-import-export.md) §D-補 · [KB-328](./knowledge-base/KB-328-production-schedule-supplement-key-mismatch-investigation.md)。

- **生産日程 部品納期個数・着手日補助 差分同期正本**: [KB-297 §着手日補助の差分同期](./knowledge-base/KB-297-kiosk-due-management-workflow.md#order-supplement-incremental-sync-2026-05-01) · [KB-328](./knowledge-base/KB-328-production-schedule-supplement-key-mismatch-investigation.md) · [Plan](./plans/order-supplement-incremental-sync-execplan.md)。

### 🆕 最新アップデート（2026-04-30）

- **キオスク順位ボード 完了フィルタ既定「未完」正本**: [KB-297 §完了フィルタ既定](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-default-completion-filter-incomplete-2026-04-30) · [deployment](./guides/deployment.md) 2026-04-30 完了フィルタ既定項。

- **キオスク 生産スケジュール 負荷調整（山崩し支援）**: `plannedEndDate` 月次集計・能力/分類/移管ルール（**`site` 優先 + `shared` 補完**）・**外注候補シミュ**・**部品推奨セット**（自動選定・契約上限 **`outsourcing-simulation.policy.ts` 正本**·**自動選定後の表示維持 `463aeabb`**）·社内移管サジェスト・**機種別月次負荷**・**着手日・平準化**（**総分のみ**·eligibility 統一）。**本番（2026-05-27）**: Pi5→Pi4×4 **`463aeabb`**（reset 境界·**実機+現場 OK**）·Pi5 **`cd42ebfe`** / **`37a7b6d4`** 系。ガイド: [kiosk-production-schedule-load-balancing.md](./guides/kiosk-production-schedule-load-balancing.md) / KB: [KB-362](./knowledge-base/KB-362-kiosk-load-balancing.md) / ADR: [外注上限](./decisions/ADR-20260527-load-balancing-outsourcing-limits.md) / デプロイ: [§表示維持](archive/deployments/2026-05.md#kiosk-load-balancing-auto-plan-reset-fix-2026-05-27) · [§集計](archive/deployments/2026-05.md#kiosk-load-balancing-aggregation-fix-2026-05-27) · [§外注契約](archive/deployments/2026-05.md#kiosk-load-balancing-ui-p0p1-contract-fix-2026-05-27) / 改善案: [load-balancing-outsourcing-improvement-proposal.md](./plans/load-balancing-outsourcing-improvement-proposal.md)。
- **負荷調整 × 生産システム突合（2026-05-27）**: 生産グラフは **`FSIGENSHOYOYMD`（資源所要量）**・キオスクは **着手日** 正本（一致非要件）。**実装済**: ×指示数廃止·eligibility·shared 能力 — PR [#350](https://github.com/denkoushi/RaspberryPiSystem_002/pull/350)。KB: [KB-437](./knowledge-base/KB-437-load-balancing-production-system-reconciliation.md) / 分析: [production-load-balancing-reconciliation-with-production-system-20260527.md](./analysis/production-load-balancing-reconciliation-with-production-system-20260527.md) / ADR: [ADR-20260527](./decisions/ADR-20260527-load-balancing-aggregation-axis-start-date.md)。

- **CustomerSCAW Gmail CSV（製番→顧客名・一覧 `customerName`・順位ボード）**: 件名 **`CustomerSCAW`**・固定ダッシュボード・スケジュール **`csv-import-productionschedule-customer-scaw`**（**`31 5 * * 0`**）・`ProductionScheduleFseibanCustomerScaw`。仕様・運用: [KB-361](./knowledge-base/KB-361-customer-scaw-gmail-csv.md) / [csv-import-export.md](./guides/csv-import-export.md)。

### 🆕 最新アップデート（2026-04-29）

- **キオスク順位ボード Pi4 向け再レンダー抑制（`order-usage` 波及削減）正本**: [KB-297 §Pi4 performance](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-pi4-performance-2026-04-24) · [deployment](./guides/deployment.md) 2026-04-29 Pi4 向け再レンダー抑制項。

- **キオスク順位ボード 製番一覧パネル UI改修（末尾削除／全解除・3列・9桁表示枠）正本**: [KB-297 §製番一覧パネル](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-board-seiban-list-panel-2026-04-29) · [deployment](./guides/deployment.md) 2026-04-29 製番一覧パネル UI改修項。

- **キオスク順位ボード 製番一覧パネル追補（接頭辞フィルタ・共有履歴優先ソート・コントラスト・横幅）正本**: [KB-297 §製番一覧パネル](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-board-seiban-list-panel-2026-04-29) · [deployment](./guides/deployment.md) 2026-04-29 製番一覧パネル追補項。

- **キオスク順位ボード 表示中製番一覧パネル（共有履歴トグル）正本**: [KB-297 §製番一覧パネル](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-board-seiban-list-panel-2026-04-29) · [deployment](./guides/deployment.md) 2026-04-29 表示中製番一覧パネル項。

- **キオスク順位ボード 備考モーダルから製番登録（共有履歴）正本**: [KB-297 §備考モーダル製番登録](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-note-modal-seiban-register-2026-04-29) · [deployment](./guides/deployment.md) 2026-04-29 備考モーダル製番登録項。

- **加工機点検状況 KPI とカード配色基準の統一 正本**: [KB-447](./knowledge-base/api.md#kb-447-加工機点検状況のkpiをカード配色基準と統一正常異常件数) · [deployment](./guides/deployment.md) 2026-04-29 加工機日次点検 KPI項。

- **キオスク持出一覧 本文末尾揃え・サムネ108px・カード外寸固定 正本**: [KB-323 追補](./knowledge-base/KB-323-kiosk-return-card-button-layout.md) · [deployment](./guides/deployment.md) 2026-04-29 末尾揃え・108pxサムネ項。

- **キオスク持出一覧 貸出日時（秒なし・24時間制・Asia/Tokyo）正本**: [KB-323 追補](./knowledge-base/KB-323-kiosk-return-card-button-layout.md) · [deployment](./guides/deployment.md) 2026-04-29 持出一覧貸出日時項。

- **キオスク順位ボード 製番登録と進捗一覧の共有履歴同期 正本**: [KB-297 §同期](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leaderboard-progress-overview-shared-history-sync-2026-04-29) · [deployment](./guides/deployment.md) 2026-04-29 順位ボード製番登録同期項。

- **システム固定 CSV インポートスケジュール不変条件 正本**: [CSV guide](./guides/csv-import-export.md) §システム固定スケジュール行 · [deployment](./guides/deployment.md) 2026-04-29 システム CSV スケジュール項。

- **キオスク順位ボード左パネル・納期アシスト不透明背景 正本**: [KB-297 §左パネル不透明化](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-opaque-left-panel-2026-04-29) · [deployment](./guides/deployment.md) 2026-04-29 順位ボード不透明化項。

### 🆕 最新アップデート（2026-04-28）

- **写真持出 VLM 初見厳格化 正本**: [KB-319](./knowledge-base/KB-319-photo-loan-vlm-tool-label.md) · [photo-loan](./modules/tools/photo-loan.md) · [deployment](./guides/deployment.md) 2026-04-28 初見厳格化項。
- **キオスク順位ボード `resolvedMachineName` 付与 正本**: [KB-350](./knowledge-base/KB-350-seiban-machine-name-supplement-fhinmei-mh-sh.md) · [deployment](./guides/deployment.md) 2026-04-28 leaderboard 機種名項。
- **生産日程一覧 FKOJUNST S/R 可視性 正本**: [KB-297 §FKOJUNST_Status](./knowledge-base/KB-297-kiosk-due-management-workflow.md#fkojunst_status-mail-from-gmail-csv-2026-04-28) · [deployment](./guides/deployment.md) 2026-04-28 一覧 S/R のみ項。
- **生産日程 FKOJUNST_Status Gmail 取込 正本**: [KB-297 §FKOJUNST_Status](./knowledge-base/KB-297-kiosk-due-management-workflow.md#fkojunst_status-mail-from-gmail-csv-2026-04-28) · [deployment](./guides/deployment.md) 2026-04-28 FKOJUNST_Status Gmail 項。
- **パレット可視化サイネJPEG 静的プレビュー整合 正本**: [api.md KB-355](./knowledge-base/api.md) · [deployment](./guides/deployment.md) 2026-04-28 preview parity 項 · [preview](./design-previews/pallet-board-teal-dual-vertical-preview.html)。
- **パレット可視化 サイネJPEG v3 正本**: [api.md KB-355](./knowledge-base/api.md) · [deployment](./guides/deployment.md) 2026-04-28 v3 項 · [preview](./design-previews/pallet-board-teal-dual-vertical-preview.html)。
- **パレット可視化サイネJPEG v3 追随修正 正本**: [api.md KB-355](./knowledge-base/api.md) · [deployment](./guides/deployment.md) 2026-04-28 `287c959e` 追随fix項。

- **VLM 画像 400 追加堅牢化 正本**: [deployment](./guides/deployment.md) 2026-04-28 VLM 画像 400 追加対策項 · [DGX local LLM runbook](./runbooks/dgx-system-prod-local-llm.md) upstream 400 切り分け項。

### 🆕 最新アップデート（2026-04-27）

- **PR #203 DGX/CI/運用ドキュメント収束 正本**: [ADR-20260427](./decisions/ADR-20260427-blue-llm-runtime-stop-policy.md) · [DGX local LLM runbook](./runbooks/dgx-system-prod-local-llm.md) 2026-04-27 項 · [deployment](./guides/deployment.md) 2026-04-27 PR #203 項 · [KB-357](./knowledge-base/infrastructure/security.md) · [KB-358/KB-359](./knowledge-base/ci-cd.md)。

### 🆕 最新アップデート（2026-04-25）

- **パレット可視化ボード スロット幾何・下段4明細 全幅 正本**: [api.md KB-355](./knowledge-base/api.md#kb-355-加工機パレット可視化キオスク管理可視化ボード2026-04-22) · [deployment](./guides/deployment.md) 2026-04-25 スロット幾何項。

- **パレット可視化ボード サイネージ JPEG 正本**: [api.md KB-355](./knowledge-base/api.md#kb-355-加工機パレット可視化キオスク管理可視化ボード2026-04-22) · [deployment](./guides/deployment.md) 2026-04-25 サイネージ JPEG 項 · [preview workflow](./design/preview-workflow.md)。

- **パレット可視化 部品カード UI 正本**: [KB-339 §V27](./knowledge-base/KB-339-mobile-placement-barcode-survey.md#v27-pallet-viz-item-card-ui-2026-04-25) · [api.md KB-355](./knowledge-base/api.md#kb-355-加工機パレット可視化キオスク管理可視化ボード2026-04-22) · [deployment](./guides/deployment.md) 2026-04-25 部品カード UI 項 · [preview](./design-previews/pallet-viz-card-layout-preview.html)。

### 🆕 最新アップデート（2026-04-24）

- **キオスク順位ボード Pi4 向け軽量取得 正本**: [KB-297 §Pi4 performance](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-pi4-performance-2026-04-24) · [deployment](./guides/deployment.md) 2026-04-24 Pi4 軽量取得項。

### 🆕 最新アップデート（2026-04-22）

- **加工機イラスト `pallet-machine-illustrations` Docker 永続化 正本**: [api.md KB-355](./knowledge-base/api.md#kb-355-加工機パレット可視化キオスク管理可視化ボード2026-04-22) · [KB-343 同系ストレージ永続化](./knowledge-base/infrastructure/ansible-deployment.md#kb-343-measuring-instrument-genre-image-persistence)。

- **キオスク パレット可視化 UI コンポーネント分割 正本**: [api.md KB-355](./knowledge-base/api.md#kb-355-加工機パレット可視化キオスク管理可視化ボード2026-04-22) · [KB-311](./knowledge-base/KB-311-kiosk-immersive-header-allowlist.md)。

### 🆕 最新アップデート（2026-04-21）

- **購買照会 履歴蓄積 upsert・着手日合成 正本**: [KB-297 §FKOBAINO](./knowledge-base/KB-297-kiosk-due-management-workflow.md#fkobaino-purchase-order-lookup-from-gmail-csv-2026-04-20) · [KB-307 Caddy dependency pin](./knowledge-base/ci-cd.md#kb-307-trivy-image-web-が-usrbincaddy-の-cve-を検出して-ci-が失敗する)。

### 🆕 最新アップデート（2026-04-19）

- **管理コンソール 貸出レポート supply ツリーマップ復旧 正本**: [KB-354 §E](./knowledge-base/KB-354-admin-loan-report-gmail-draft-deploy.md#e-supply-ツリーマップ復旧2026-04-19)。

- **貸出レポート API 本番衛生化 正本**: [KB-354 §D](./knowledge-base/KB-354-admin-loan-report-gmail-draft-deploy.md#d-テレメトリ除去回帰テスト2026-04-19)。

### 🆕 最新アップデート（2026-04-18）

- **管理コンソール 貸出レポート 実メトリクス・プレビュー幅 正本**: [KB-354 §C](./knowledge-base/KB-354-admin-loan-report-gmail-draft-deploy.md#c-実メトリクスプレビュー幅2026-04-18)。

- **管理コンソール 貸出レポート Gmail 送信・レイアウト 正本**: [KB-354 §B](./knowledge-base/KB-354-admin-loan-report-gmail-draft-deploy.md#b-gmail-送信レイアウト2026-04-18)。

- **管理コンソール 貸出レポート HTML プレビュー・Gmail 下書き 正本**: [KB-354 §A](./knowledge-base/KB-354-admin-loan-report-gmail-draft-deploy.md#a-下書き初版2026-04-18)。

### 🆕 最新アップデート（2026-04-16）

- **生産日程 FKOJUNST Gmail 工順ステータス 正本**: [KB-297 §FKOJUNST](./knowledge-base/KB-297-kiosk-due-management-workflow.md#fkojunst-status-from-gmail-csv-2026-04-16)。

- **FKOJUNST Gmail インポートスケジュール保証 正本**: [KB-297 §FKOJUNST](./knowledge-base/KB-297-kiosk-due-management-workflow.md#fkojunst-status-from-gmail-csv-2026-04-16)。

- **サイネージ可視化 業務日切替 JST 9:00 正本**: [KB-347](./knowledge-base/api.md#kb-347-サイネージ可視化の業務日切替jst-翌900自動表示のみ) · [modules/signage](./modules/signage/README.md)。

### 🆕 最新アップデート（2026-04-17）

- **キオスク順位ボード 資源カードレイアウト 正本**: [KB-297 §leader-order-card](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-resource-card-preview-alignment-2026-04-17) · [static preview](./design-previews/kiosk-rank-board-card-single-preview.html)。

- **生産日程 一覧API `resolvedMachineName` 共通化 正本**: [KB-350](./knowledge-base/KB-350-seiban-machine-name-supplement-fhinmei-mh-sh.md)。

- **Gmail 製番補完 固定 `CsvDashboard` ensure 正本**: [KB-350](./knowledge-base/KB-350-seiban-machine-name-supplement-fhinmei-mh-sh.md)。

- **生産日程 製番→機種名補完 固定 Gmail スケジュール保証 正本**: [KB-350](./knowledge-base/KB-350-seiban-machine-name-supplement-fhinmei-mh-sh.md)。

- **生産日程 製番→機種名補完 Gmail `FHINMEI_MH_SH` 正本**: [KB-350](./knowledge-base/KB-350-seiban-machine-name-supplement-fhinmei-mh-sh.md) · [CSV guide](./guides/csv-import-export.md)。

- **キオスク サイネージプレビュー 対象端末選択 正本**: [KB-349](./knowledge-base/frontend.md#kb-349-キオスクサイネージプレビューで端末を選択して画像を取得する) · [modules/signage](./modules/signage/README.md)。

- **管理コンソール サイネージプレビュー 端末別取得 正本**: [KB-348](./knowledge-base/frontend.md#kb-348-管理コンソールサイネージプレビューが端末別レンダ結果とずれるjwtのみでレガシーglobalキャッシュを参照) · [KB-192](./knowledge-base/frontend.md#kb-192-管理コンソールのサイネージプレビュー機能実装とjwt認証問題) · [modules/signage](./modules/signage/README.md)。

- **計測機器 OK 持出 点検記録API認可 正本**: [KB-346](./knowledge-base/frontend.md#kb-346-計測機器点検記録作成apiがキオスクのx-client-keyのみで401) · [measuring-instruments UI](./modules/measuring-instruments/ui.md) · [deployment](./guides/deployment.md)。

### 🆕 最新アップデート（2026-04-17）

- **キオスク「集計」UI バランス調整 正本**: [KB-334](./knowledge-base/KB-334-kiosk-rigging-loan-analytics-deploy.md) · [deployment](./guides/deployment.md)。

### 🆕 最新アップデート（2026-04-16）

- **計測機器持出 氏名NFC自動送信 race 修正 正本**: [KB-345](./knowledge-base/frontend.md#kb-345-計測機器持出で氏名nfcスキャン後に自動送信されない) · [measuring-instruments UI](./modules/measuring-instruments/ui.md) · [deployment](./guides/deployment.md)。

### 🆕 最新アップデート（2026-04-15）

- **キオスク「集計」4パネル・当日イベント 正本**: [KB-334](./knowledge-base/KB-334-kiosk-rigging-loan-analytics-deploy.md) · [deployment](./guides/deployment.md)。

### 🆕 最新アップデート（2026-04-14）

- **キオスク「集計」統合ローン分析 正本**: [KB-344](./knowledge-base/KB-344-unified-loan-analytics.md) · [measuring-instruments UI](./modules/measuring-instruments/ui.md) · [deployment](./guides/deployment.md)。
- **キオスク計測機器持出レイアウト align（タグUID横並び・点検2列・OK時カードフッター非表示・Vitest）本番: Pi5→Pi4×4 順次（Pi3 除外）・Phase12 43/0/0**: ブランチ **`feat/kiosk-instrument-borrow-layout-align`**・コミット **`702f7b83`**（[PR #141](https://github.com/denkoushi/RaspberryPiSystem_002/pull/141)）。**Detach Run ID**（ログ接頭辞 `ansible-update-`）: `20260414-180107-30581`（Pi5）→ `20260414-180552-4363`（`raspberrypi4`）→ `20260414-181042-26220`（`raspi4-robodrill01`）→ `20260414-181427-11297`（`raspi4-fjv60-80`）→ `20260414-182050-19017`（`raspi4-kensaku-stonebase01`）。**デプロイ前**に未コミットのプレビュー HTML があると `update-all-clients.sh` が停止するため **`git stash`** で退避。仕様は [modules/measuring-instruments/ui.md](./modules/measuring-instruments/ui.md)、運用は [deployment.md](./guides/deployment.md)、進捗は [EXEC_PLAN.md](../EXEC_PLAN.md)。
- **計測機器ジャンル画像ストレージ永続化 正本**: [KB-343](./knowledge-base/infrastructure/ansible-deployment.md) · [measuring-instruments UI](./modules/measuring-instruments/ui.md) · [deployment](./guides/deployment.md)。
- **計測機器持出 ジャンル点検画像枠の白背景（Web + デザインプレビュー）本番: Pi5→Pi4×4 順次（Pi3 除外）・Phase12 43/0/0**: ブランチ **`fix/kiosk-genre-images-white-bg`**・コミット **`46efc534`**。`InstrumentBorrowGenreImagesPanel` の `bg-white`、プレビュー [kiosk-instrument-borrow-current.html](./design-previews/kiosk-instrument-borrow-current.html)。**Detach Run ID** 例: `20260414-145222-5812`（Pi5）〜 `20260414-151852-9755`（StoneBase）。仕様は [modules/measuring-instruments/ui.md](./modules/measuring-instruments/ui.md)、運用は [deployment.md](./guides/deployment.md)、全体進捗は [EXEC_PLAN.md](../EXEC_PLAN.md)。
- **キオスク計測機器持出レイアウト（プレビュー準拠・API イメージ Pillow ピンで Trivy 回避）本番: Pi5→Pi4×4 順次（Pi3 除外）・Phase12 43/0/0**: ブランチ **`feat/kiosk-instrument-borrow-layout`**・コミット **`176fcc2a`**。Web `instrumentBorrow/*`、静的プレビュー [kiosk-instrument-borrow-current.html](./design-previews/kiosk-instrument-borrow-current.html)。**Detach Run ID** 例: `20260414-133528-20661`（Pi5）〜 `20260414-140948-26295`（StoneBase）。**CI ナレッジ**: [KB-342](./knowledge-base/ci-cd.md)（§KB-342）。仕様追記は [modules/measuring-instruments/ui.md](./modules/measuring-instruments/ui.md)、運用は [deployment.md](./guides/deployment.md)、全体進捗は [EXEC_PLAN.md](../EXEC_PLAN.md)。
- **計測機器ジャンル化 正本**: [plan](./plans/measuring-instrument-genres-execplan.md) · [module README](./modules/measuring-instruments/README.md) · [API](./modules/measuring-instruments/api.md) · [UI](./modules/measuring-instruments/ui.md)。

### 🆕 最新アップデート（2026-04-13）

- **配膳スマホ 照合・棚写真 実装計画**: [Plan](./plans/mobile-placement-verify-and-shelf-photo.md)。
- **配膳スマホ V22 正本**: [mobile-placement runbook](./runbooks/mobile-placement-smartphone.md) · [KB-339](./knowledge-base/KB-339-mobile-placement-barcode-survey.md)。
- **配膳スマホ V21 正本**: [mobile-placement runbook](./runbooks/mobile-placement-smartphone.md) · [KB-339](./knowledge-base/KB-339-mobile-placement-barcode-survey.md)。
- **配膳スマホ V20 正本**: [mobile-placement runbook](./runbooks/mobile-placement-smartphone.md) · [KB-339](./knowledge-base/KB-339-mobile-placement-barcode-survey.md) · [API](./api/mobile-placement.md)。
- **配膳スマホ V19 正本**: [mobile-placement runbook](./runbooks/mobile-placement-smartphone.md) · [KB-339](./knowledge-base/KB-339-mobile-placement-barcode-survey.md) · [API](./api/mobile-placement.md)。
- **配膳スマホ V17 正本**: [mobile-placement runbook](./runbooks/mobile-placement-smartphone.md) · [KB-339](./knowledge-base/KB-339-mobile-placement-barcode-survey.md) · [API](./api/mobile-placement.md)。
- **配膳スマホ V16 正本**: [mobile-placement runbook](./runbooks/mobile-placement-smartphone.md) · [KB-339](./knowledge-base/KB-339-mobile-placement-barcode-survey.md) · [API](./api/mobile-placement.md)。
- **配膳スマホ V15 正本**: [mobile-placement runbook](./runbooks/mobile-placement-smartphone.md) · [KB-339](./knowledge-base/KB-339-mobile-placement-barcode-survey.md) · [design preview](./design-previews/mobile-placement-verify-collapsible-preview.html)。
- **配膳スマホ V14 正本**: [mobile-placement runbook](./runbooks/mobile-placement-smartphone.md) · [KB-339](./knowledge-base/KB-339-mobile-placement-barcode-survey.md) · [API](./api/mobile-placement.md)。
- **配膳スマホ V13 正本**: [mobile-placement runbook](./runbooks/mobile-placement-smartphone.md) · [KB-339](./knowledge-base/KB-339-mobile-placement-barcode-survey.md) · [design preview](./design-previews/mobile-placement-shelf-register-layout-preview.html)。
- **配膳スマホ V12 正本**: [mobile-placement runbook](./runbooks/mobile-placement-smartphone.md) · [KB-339](./knowledge-base/KB-339-mobile-placement-barcode-survey.md) · [API](./api/mobile-placement.md)。
- **配膳スマホ V11 正本**: [mobile-placement runbook](./runbooks/mobile-placement-smartphone.md) · [KB-339](./knowledge-base/KB-339-mobile-placement-barcode-survey.md) · [API](./api/mobile-placement.md)。
- **配膳スマホ V9 正本**: [mobile-placement runbook](./runbooks/mobile-placement-smartphone.md) · [KB-339](./knowledge-base/KB-339-mobile-placement-barcode-survey.md) · [API](./api/mobile-placement.md)。
- **配膳スマホ V8 正本**: [mobile-placement runbook](./runbooks/mobile-placement-smartphone.md) · [KB-339](./knowledge-base/KB-339-mobile-placement-barcode-survey.md) · [API](./api/mobile-placement.md)。
- **配膳スマホ V7 正本**: [mobile-placement runbook](./runbooks/mobile-placement-smartphone.md) · [KB-339](./knowledge-base/KB-339-mobile-placement-barcode-survey.md) · [API](./api/mobile-placement.md)。
- **配膳スマホ V6 正本**: [mobile-placement runbook](./runbooks/mobile-placement-smartphone.md) · [KB-339](./knowledge-base/KB-339-mobile-placement-barcode-survey.md) · [API](./api/mobile-placement.md)。
- **API OCR/VLM 境界整理 正本**: [KB-340](./archive/knowledge-base/KB-340-api-ocr-vlm-boundary-refactor-deploy.md) · [ADR-20260402](./decisions/ADR-20260402-inference-foundation-phase1.md) · [deployment](./guides/deployment.md)。

### デザインプレビュー（静的 HTML）

- **手動順番リーダー俯瞰（静的プレビュー）**: [design-previews/manual-order-leader-overview-preview.html](./design-previews/manual-order-leader-overview-preview.html) — [design-previews/README.md](./design-previews/README.md) 参照。
- **手動順番 全端末横カード＋鉛筆／下ペイン（検討用静的プレビュー）**: [design-previews/manual-order-peek-accordion-schedule-preview.html](./design-previews/manual-order-peek-accordion-schedule-preview.html)
- **手動順番 編集中グレーアウト＋大きな端末名（検討用静的プレビュー）**: [design-previews/manual-order-edit-focus-gray-preview.html](./design-previews/manual-order-edit-focus-gray-preview.html)
- **手動順番フロー（全体把握 ↔ 生産スケジュール）**: [design-previews/manual-order-schedule-to-overview-flow-preview.html](./design-previews/manual-order-schedule-to-overview-flow-preview.html)
- **手動順番 上ペイン行明細（高密度・ラベルなし）**: [design-previews/manual-order-overview-pane-row-detail-preview.html](./design-previews/manual-order-overview-pane-row-detail-preview.html) — [design-previews/README.md](./design-previews/README.md)
- **手動順番 上ペイン端末カード（3行: 製番品番 / 工順部品名 / 機種名・本文は生産スケジュールと同じ text-xs）**: [design-previews/manual-order-device-card-location-machine-preview.html](./design-previews/manual-order-device-card-location-machine-preview.html) — [design-previews/README.md](./design-previews/README.md)
- **手動順番 帯分け → オペレーター確定順位（静的プレビュー）**: [design-previews/manual-order-band-to-operator-rank-preview.html](./design-previews/manual-order-band-to-operator-rank-preview.html) — [design-previews/README.md](./design-previews/README.md)
- **配膳スマホ 登録セクション重なり修正案（静的プレビュー）**: [design-previews/mobile-placement-register-section-stack-preview.html](./design-previews/mobile-placement-register-section-stack-preview.html) — [design-previews/README.md](./design-previews/README.md)
- **配膳スマホ 照合の折りたたみ（既定は閉じる・下半を広く）（静的プレビュー）**: [design-previews/mobile-placement-verify-collapsible-preview.html](./design-previews/mobile-placement-verify-collapsible-preview.html) — [design-previews/README.md](./design-previews/README.md)
- **配膳スマホ メイン画面（照合折りたたみ＋下半・高視認テーマ／本番整合メモ）**: [design-previews/mobile-placement-main-page-detail-preview.html](./design-previews/mobile-placement-main-page-detail-preview.html) — 整合: [plans/mobile-placement-main-page-preview-parity.md](./plans/mobile-placement-main-page-preview-parity.md) · [design-previews/README.md](./design-previews/README.md)
- **配膳スマホ 棚一覧・俯瞰（案A〜D・色分け9ゾーン含む・静的プレビュー）**: [design-previews/mobile-placement-placement-board-all-cases-preview.html](./design-previews/mobile-placement-placement-board-all-cases-preview.html) — [design-previews/README.md](./design-previews/README.md)
- **配膳スマホ 部品→棚を最少手数で探す（複数案・静的プレビュー）**: [design-previews/mobile-placement-part-find-min-steps-preview.html](./design-previews/mobile-placement-part-find-min-steps-preview.html) — [design-previews/README.md](./design-previews/README.md)
- **配膳スマホ 部品名の段階的絞り込み・口頭照会・ソースX/Y（静的プレビュー）**: [design-previews/mobile-placement-part-name-incremental-search-preview.html](./design-previews/mobile-placement-part-name-incremental-search-preview.html) — [design-previews/README.md](./design-previews/README.md)
- **配膳スマホ 五十音＋A–Z カーナビ風（よく使う語プリセット・ボタン消去・薄表示・次の1文字のみ）（静的プレビュー）**: [design-previews/mobile-placement-gojuon-prune-nav-preview.html](./design-previews/mobile-placement-gojuon-prune-nav-preview.html) — [design-previews/README.md](./design-previews/README.md)
- **配膳スマホ 登録済み部品を探す最終案（空白区切り AND・押下で即検索・登録済みのみ表示・不要ボタンは非表示）（静的プレビュー／実装は `@raspi-system/part-search-core` とキオスク UI で対応）**: [design-previews/mobile-placement-part-keyword-and-search-preview.html](./design-previews/mobile-placement-part-keyword-and-search-preview.html) — [design-previews/README.md](./design-previews/README.md)
- **リーダー順位ボード（納期ベース・本番 `/kiosk/production-schedule/leader-order-board` の静的プレビュー）**: [design-previews/leader-due-rank-board-preview.html](./design-previews/leader-due-rank-board-preview.html) — 運用・デプロイ記録は [KB-297](./knowledge-base/KB-297-kiosk-due-management-workflow.md)（「リーダー順位ボード」節）
- **部品測定・テンプレート選択（提案UI・静的）**: [design-previews/kiosk-part-measurement-template-picker.html](./design-previews/kiosk-part-measurement-template-picker.html) — [design-previews/README.md](./design-previews/README.md)
- **自主検査 NFCゲート＋自動保存／指差し記号／テンプレ新規制限（実装前・静的）**: [design-previews/kiosk-self-inspection-autosave-callout-preview.html](./design-previews/kiosk-self-inspection-autosave-callout-preview.html) — [design-previews/README.md](./design-previews/README.md)
- **検査図面 指差し記号（実機1280×17rem・余白配慮・実装前）**: [design-previews/kiosk-inspection-drawing-callout-pointer-preview.html](./design-previews/kiosk-inspection-drawing-callout-pointer-preview.html) — [design-previews/README.md](./design-previews/README.md)
- **検査図面 丸数字/矢視右ペイン1行 + ライブラリ文言整理（実装対象）**: [design-previews/kiosk-inspection-drawing-mode-row-and-library-copy-preview.html](./design-previews/kiosk-inspection-drawing-mode-row-and-library-copy-preview.html) — [design-previews/README.md](./design-previews/README.md)

### キオスク部品測定記録

- **設計判断**: [ADR-20260329-part-measurement-kiosk-record.md](./decisions/ADR-20260329-part-measurement-kiosk-record.md)（Phase1） / [ADR-20260401-part-measurement-phase2-resource-cd.md](./decisions/ADR-20260401-part-measurement-phase2-resource-cd.md)（Phase2: `resourceCd` キー・状態拡張・スケジュール起点） / [ADR-20260330-part-measurement-visual-template.md](./decisions/ADR-20260330-part-measurement-visual-template.md)（visual template・図面1枚・`displayMarker`） / [ADR-20260404-part-measurement-template-pick-kiosk.md](./decisions/ADR-20260404-part-measurement-template-pick-kiosk.md)（キオスク・候補一覧・`clone-for-schedule-key`・**`templateScope` / `candidateFhinmei`**・matchKind `two_key_fhincd_resource` / `one_key_fhinmei`・**`FHINMEI_ONLY` 照合は 2026-04-05 以降 正規化後 `includes` 部分一致**・レガシー `allowAlternateResourceTemplate`）
- **運用手順**: [kiosk-part-measurement.md](./runbooks/kiosk-part-measurement.md)
- **検査図面 測定点位置微調整（十字ボタン · 2026-06-05 · Web のみ · Pi5+stonebase 本番・実機 OK · `da9d2675`）**: [KB-320 §十字ボタン](./knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-測定点位置微調整-十字ボタン-2026-06-05) · [ExecPlan](./plans/inspection-drawing-point-nudge-execplan.md) · [deployment §2026-06-05](archive/deployments/2026-06.md#kiosk-inspection-drawing-point-nudge-2026-06-05) · [Runbook §十字ボタン](./runbooks/kiosk-part-measurement.md#検査図面-測定点位置微調整-十字ボタン-2026-06-05) · CI **`26996602603`**
- **検査図面 公差入力 実機フィードバック対応（2026-07-06 · Web/shared · Pi5+Pi4×5+Pi3本番OK · `becb6e7c`）**: [KB-320 §公差入力フィードバック](./knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-公差入力-実機フィードバック-2026-07-06) · [Runbook](./runbooks/kiosk-part-measurement.md#検査図面-公差入力-実機フィードバック-2026-07-06) · [Deployment](archive/deployments/2026-07.md#inspection-drawing-tolerance-input-usability-fixes-2026-07-06) · CI **`28760895857`** · Deploy **`20260706-100018-28681`** · Phase12 **45/0/0**
- **検査図面 名称・公差種別設定（2026-07-06 · API+Web+migration · Pi5+Pi4×5+Pi3本番OK · `20e90160`）**: [KB-320 §名称・公差種別設定](./knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-名称-公差種別設定-2026-07-06) · [Runbook](./runbooks/kiosk-part-measurement.md#検査図面-名称-公差種別設定-2026-07-06) · [Deployment](archive/deployments/2026-07.md#inspection-drawing-tolerance-kind-settings-2026-07-06) · [verification](./guides/verification-checklist.md) · CI **`28758193791`** · Deploy **`20260706-082903-1300`** · Phase12 **45/0/0**
- **検査図面 作成/改版ヘッダー フラット band（2026-06-04 · Web のみ · Pi5+Pi4×4 · `d96da485`）**: [KB-320 §フラット band](./knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-作成改版ヘッダー-フラット-band-2026-06-04) · [ExecPlan](./plans/inspection-drawing-create-layout-and-return-nav.md) · [deployment §2026-06-04](archive/deployments/2026-06.md#kiosk-inspection-drawing-create-header-flat-layout-2026-06-04) · [Runbook §フラット band](./runbooks/kiosk-part-measurement.md#検査図面-作成改版ヘッダー-フラット-band-2026-06-04) · CI **`26917349311`**
- **検査図面 作成/改版レイアウト + 戻り先ナビ（2026-06-03 · Web のみ · Pi5 先行 `5274f1ee`）**: [KB-320 §作成レイアウト](./knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-作成改版レイアウト-2026-06-03) · [KB-320 §戻り先](./knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-戻り先ナビ-2026-06-03) · [ExecPlan](./plans/inspection-drawing-create-layout-and-return-nav.md) · [deployment §2026-06-03](archive/deployments/2026-06.md#kiosk-inspection-drawing-create-layout-return-nav-2026-06-03) · [Runbook](./runbooks/kiosk-part-measurement.md#検査図面-作成-layout-return-nav-2026-06-03) · [layout preview](./plans/kiosk-inspection-drawing-layout-preview.html) · CI **`26883229358`**
- **検査図面 UI/UX（符号付き公差・名称候補・上辺一覧・自主検査候補 · 2026-06-03 · `main` マージ · Pi5+stonebase 先行）**: [KB-320 §UI/UX](./knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-uiux-符号付き公差-2026-06-03) · [ExecPlan](./plans/inspection-drawing-signed-tolerance-uiux.md) · [deployment §UI/UX](archive/deployments/2026-06.md#kiosk-inspection-drawing-signed-tolerance-uiux-2026-06-03) · [Runbook §UI/UX デプロイ](./runbooks/kiosk-part-measurement.md#検査図面-uiux-符号付き公差-デプロイ-2026-06-03) · [layout preview](./plans/kiosk-inspection-drawing-layout-preview.html) · **`6e436cfc`** · CI **`26867660917`**
- **順位ボード「検」→ 自主検査 図面空白修正（Web のみ · 2026-06-03 · Pi5+stonebase 実機 OK）**: [KB-320 §図面空白](./knowledge-base/KB-320-kiosk-part-measurement.md#self-inspection-session-drawing-blank-2026-06-03) · [deployment §図面空白](archive/deployments/2026-06.md#kiosk-self-inspection-session-drawing-blank-2026-06-03) · [Runbook §図面空白](./runbooks/kiosk-part-measurement.md#自主検査セッション図面空白-2026-06-03) · **`9f3f0bac`** · CI **`26863128347`**
- **キオスク自主検査 ガイド polish（倍率 2.0・保存 blur · 2026-06-04 · Web のみ · Pi5 `fb10f0e0` 目視 OK · Pi4 未）**: [KB-320 §ガイド polish](./knowledge-base/KB-320-kiosk-part-measurement.md#自主検査-ガイド-polish-倍率2-0-2026-06-04) · [Runbook §ガイド polish](./runbooks/kiosk-part-measurement.md#自主検査-ガイド-polish-倍率2-0-2026-06-04) · [deployment §polish](archive/deployments/2026-06.md#kiosk-self-inspection-guided-zoom-2-polish-2026-06-04) · Detach Pi5 **`20260604-191118-31485`** · CI **`26944967237`**
- **キオスク自主検査 ガイドフォーカス + フルリセット + 図面ガイド試行（2026-06-04 · API+Web+migration · Pi5 先行 `f16cb7ca` · Pi4 未）**: [KB-320 §ガイドフォーカス](./knowledge-base/KB-320-kiosk-part-measurement.md#自主検査-セッション-ガイド付きフォーカス-2026-06-04) · [KB-320 §リセット・試行](./knowledge-base/KB-320-kiosk-part-measurement.md#自主検査-フルリセット-ガイド試行-2026-06-04) · [Runbook §ガイドフォーカス](./runbooks/kiosk-part-measurement.md#自主検査-ガイド付きフォーカス-2026-06-04) · [Runbook §リセット・試行](./runbooks/kiosk-part-measurement.md#自主検査-フルリセット-ガイド試行-2026-06-04) · [deployment §2026-06-04](archive/deployments/2026-06.md#kiosk-self-inspection-guided-focus-reset-trial-2026-06-04) · Detach Pi5 **`20260604-155553-5452`** · CI **`26935485926`** · migration **`20260604120000_self_inspection_session_reset_audit`**
- **自主検査・検査図面 仕様拡張（4モード・公差・markerNo · 2026-06-03 · Pi5+Pi4×4 本番 OK）**: [KB-320 §仕様拡張 本番](./knowledge-base/KB-320-kiosk-part-measurement.md#自主検査-検査図面-仕様拡張-本番-2026-06-03) · [deployment §2026-06-03](archive/deployments/2026-06.md#kiosk-self-inspection-four-modes-and-tolerance-2026-06-03) · [Runbook §2026-06-03](./runbooks/kiosk-part-measurement.md#自主検査-検査図面-仕様拡張-2026-06-03) · [KB-442](./knowledge-base/infrastructure/security.md#kb-442-tailscale経由で-https-admin-にアクセスできないtagadmin-欠落)（Mac `tag:admin`）· [KB-443](./knowledge-base/infrastructure/security.md#kb-443-pi4-キオスク非表示tailscale-再認証後の-netmap-未同期)（Pi4 TS 復旧・`raspberrypi4` 再デプロイ **`20260603-115435-29435`**）· [KB-385](./knowledge-base/infrastructure/security.md#kb-385-pi5-tailscale-needslogin-と-node-key-失効) · **`2f3979ce`** / 研削メイン HEAD **`b787c273`**
- **検査図面 図面ライブラリ + 密度レイアウト（2026-06-08 · API+Web · Pi5 本番・実機 OK · Pi4×4 未 · `38b7583f`）**: [ExecPlan §visual library](./plans/kiosk-inspection-drawing-mvp-execplan.md) · CI **`27119651752`** · Detach Pi5 **`20260608-153118-7422`**
- **検査図面 図面ライブラリ 密度調整第2弾（2026-06-08 · Web のみ · Pi5 本番・実機 OK · Pi4×4 未 · `ddc3ce8b`）**: [ExecPlan](./plans/kiosk-inspection-drawing-mvp-execplan.md) · CI **`27122345564`** · Detach Pi5 **`20260608-164812-2511`**
- **検査図面（MVP + 一覧ハブ + プレビュー parity + フィルタ overflow + キャンバスズーム + **テンプレ編集図面読込・ズーム痙攣 2026-05-31**）**: [ExecPlan](./plans/kiosk-inspection-drawing-mvp-execplan.md) · [KB-320 §検査図面](./knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-mvp2026-05-30) · [KB-320 §認可付き図面読込](./knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-テンプレ編集-認可付き図面読込-2026-05-31) · [KB-320 §ズーム痙攣](./knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-キャンバスズーム痙攣修正-2026-05-31) · [KB-320 §プレビュー parity](./knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-preview-parity-2026-05-30) · [KB-320 §フィルタ overflow](./knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-library-filter-overflow-2026-05-30) · [KB-320 §キャンバスズーム](./knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-canvas-zoom-2026-05-30) · [deployment §2026-05-31](archive/deployments/2026-05.md#kiosk-inspection-drawing-edit-image-and-zoom-jitter-2026-05-31) · [ADR-20260530](./decisions/ADR-20260530-kiosk-inspection-drawing-dev-preview-parity.md) · [Runbook §図面読込](./runbooks/kiosk-part-measurement.md#検査図面-テンプレ編集-認可付き図面読込-2026-05-31) · [Runbook §parity](./runbooks/kiosk-part-measurement.md#検査図面--dev-プレビュー本番パリティ) · [Runbook §overflow](./runbooks/kiosk-part-measurement.md#検査図面-一覧フィルタ-overflow-2026-05-30) · [Runbook §キャンバスズーム](./runbooks/kiosk-part-measurement.md#検査図面-キャンバスズーム-2026-05-30) · [deployment §MVP](archive/deployments/2026-05.md#kiosk-inspection-drawing-mvp-2026-05-30) · [deployment §parity](archive/deployments/2026-05.md#kiosk-inspection-drawing-preview-parity-2026-05-30) · [deployment §overflow](archive/deployments/2026-05.md#kiosk-inspection-drawing-library-filter-overflow-2026-05-30) · [deployment §キャンバスズーム](archive/deployments/2026-05.md#kiosk-inspection-drawing-canvas-zoom-2026-05-30) — **Pi5**: 一覧ハブ `ef78f4dd` + parity **`ccacef85`** + overflow **`e19f9b07`** + ズーム **`364aa184`** + **図面読込/痙攣 `e12a5a9c`/`f6a9544a`**（`20260531-092334-26185` · **編集図面+拡大2回 OK 2026-05-31**）· **Pi4×4 未**。DEV: `/dev/kiosk-inspection-drawing-library` · `/dev/kiosk-inspection-drawing-create`。
- **トラブルシュート**: [KB-320](./knowledge-base/KB-320-kiosk-part-measurement.md)（図面ストレージは Docker 本番 compose で `part-measurement-drawings` をホストバインドし、rerun 時は `api/web` の `Created` 残留と summary 判定も確認。現行 UI はヘッダ 1 行優先・入力欄 5 桁幅・**編集画面上部帯**は [design-previews/kiosk-part-measurement-header-strip.html](./design-previews/kiosk-part-measurement-header-strip.html) 相当のレイアウト。**複数記録表**はセッション親子・上部カード・**別テンプレ追加**・API `{ sheet, session }`・CSV `sessionId` を KB 同一文書の「複数記録表」節参照。**管理テンプレ**は `POST …/templates/:id/revise` で版上げ（**`FHINMEI_ONLY` のみ `candidateFhinmei` 変更可**）・**削除**は `POST …/templates/:id/retire` で論理削除）
- **実機検証**: [verification-checklist.md](./guides/verification-checklist.md) 6.6.9・6.6.10、`./scripts/deploy/verify-phase12-real.sh`（`resolve-ticket`・**`templates/candidates`** スモーク含む）

### キオスク要領書（PDF）

- **仕様・トラブルシュート**: [KB-313](./knowledge-base/KB-313-kiosk-documents.md)
- **バーコードスキャン検索（ZXing・Firefox キオスク）**: [ADR-20260329](./decisions/ADR-20260329-kiosk-document-barcode-scan-zxing.md)
- **フリーワード検索（部分一致）の判断**: [ADR-20260326](./decisions/ADR-20260326-kiosk-document-free-text-substring-search.md)
- **詳細 API の React Query キャッシュ（チャタリング抑止）**: [ADR-20260327](./decisions/ADR-20260327-kiosk-document-detail-react-query-cache.md)
- **運用手順**: [kiosk-documents.md](./runbooks/kiosk-documents.md)
- **HTML Gmail 取り込み 検証計画**（単体・統合・手動・**2026-04-09 本番: 同名 HTML 別メール上書き実測**）: [kiosk-html-gmail-ingest-verification.md](./plans/kiosk-html-gmail-ingest-verification.md)

### 配膳スマホ（Android・Tailscale）

- **API・運用**: [api/mobile-placement.md](./api/mobile-placement.md) / [mobile-placement-smartphone.md](./runbooks/mobile-placement-smartphone.md)（… **V21 部品検索 UI モジュール化**（KB-339 V21）／**V22 棚レイアウトマスタ**: `/kiosk/mobile-placement/shelf-master`・`shelf-layout` API・`displayLabel`・[ADR-20260523](./decisions/ADR-20260523-mobile-placement-shelf-layout-master.md)／**V3**: `/kiosk/mobile-placement/shelf-register` 棚番3段階／**本番反映・検証手順は Runbook §0**）
- **Android ブラウザ殻（キオスク）方針（2026-04-18）**: **Chrome 継続 + Web UI/UX 改善**を当面の正とする。調査整理は [KB-351](./knowledge-base/KB-351-mobile-placement-android-browser-kiosk-research.md)、意思決定は [ADR-20260418](./decisions/ADR-20260418-mobile-placement-android-browser-shell.md)。**棚レイアウトマスタ（2026-05-23 機能本体 → 2026-05-24 Zero2W インライン + オーファン → 編集 Dialog ドック UX → 未使用→確定の結合解放）**: [KB-382](./knowledge-base/KB-382-mobile-placement-shelf-layout-master.md)（§[未使用解放](./knowledge-base/KB-382-mobile-placement-shelf-layout-master.md#unused-release-merged-cells-2026-05-24)·§[ドック UX](./knowledge-base/KB-382-mobile-placement-shelf-layout-master.md#layout-editor-dock-confirm-reset-2026-05)·§[インライン](./knowledge-base/KB-382-mobile-placement-shelf-layout-master.md#zero2w-inline-preset-2026-05-24)·§[オーファン](./knowledge-base/KB-382-mobile-placement-shelf-layout-master.md#orphan-zero2w-preset-clear-2026-05-24)）·[deployment.md §未使用解放](archive/deployments/2026-05.md#kiosk-shelf-master-unused-release-merged-cells-2026-05-24)·[deployment.md §ドック](archive/deployments/2026-05.md#kiosk-shelf-layout-editor-dock-confirm-reset-2026-05-24)·[deployment.md §Zero2W](archive/deployments/2026-05.md#kiosk-shelf-master-zero2w-inline-orphan-2026-05-24)·[ADR-20260523](./decisions/ADR-20260523-mobile-placement-shelf-layout-master.md)・[mobile-placement-shelf-layout-master.md](./plans/mobile-placement-shelf-layout-master.md)。進捗: [EXEC_PLAN.md](../EXEC_PLAN.md) Progress / [§棚マスタ follow-up](../EXEC_PLAN.md#shelf-master-follow-up-2026-05-24)。
- **バーコード調査ゲート**: [KB-339](./knowledge-base/KB-339-mobile-placement-barcode-survey.md)

### LocalLLM（Ubuntu / Tailscale）

- **運用手順**: [local-llm-tailscale-sidecar.md](./runbooks/local-llm-tailscale-sidecar.md)（**トークンローテーション**は同 Runbook の「共有トークンのローテーション」節）
- **DGX system-prod 段階切替 Runbook**: [dgx-system-prod-local-llm.md](./runbooks/dgx-system-prod-local-llm.md)（`green/blue` 差し替え、blue cold start・`BLUE_LLM_RUNTIME_STOP_MODE` / 互換 `BLUE_LLM_RUNTIME_KEEP_WARM`、**単一アクティブ強制**（`DGX_LLM_SINGLE_ACTIVE_GUARD`・[`dgx_llm_single_active_guard.py`](../scripts/dgx-local-llm-system/dgx_llm_single_active_guard.py)）、`INFERENCE_PROVIDERS_JSON` / `LOCAL_LLM_*`、**コンテナ隔離の限界**とトラブルシューティング / **管理コンソール DGX リソース**: `/admin/tools/dgx-resource`・`GET/POST /api/system/dgx-resource/*`・**`overview.targets` / `EXECUTE_TARGET_ACTION`**・**Spark ホスト監視は `DGX_RESOURCE_SPARK_HOST_STATUS_URL` 未設定時でも admin `LOCAL_LLM_BASE_URL/healthz` を既定使用**） / **DGX 起動雛形・systemd**: [scripts/dgx-local-llm-system/README.md](../scripts/dgx-local-llm-system/README.md) / **ADR（blue 停止ポリシー）**: [ADR-20260427-blue-llm-runtime-stop-policy.md](./decisions/ADR-20260427-blue-llm-runtime-stop-policy.md) / **ADR（本番既定 backend: green/blue）**: [ADR-20260428-dgx-active-backend-prod-default.md](./decisions/ADR-20260428-dgx-active-backend-prod-default.md) / **ADR（Control Targets）**: [ADR-20260502-dgx-resource-control-targets.md](./decisions/ADR-20260502-dgx-resource-control-targets.md)
- **DGX Spark 移行・多用途分離運用計画**: [dgx-spark-local-llm-migration-execplan.md](./plans/dgx-spark-local-llm-migration-execplan.md)（Ubuntu PC から DGX Spark への LocalLLM 置換、公式 NVIDIA スタック優先、業務/私用/実験用途の気密分離、巨大モデル共有、ストレージ運用、段階計画と進捗管理表）
- **DGX リソース管理ダッシュボード UI Phase8（KPI 先頭・説明削減・全文可読）**: [dgx-resource-dashboard-ui-phase8.md](./plans/dgx-resource-dashboard-ui-phase8.md)（ブランチ `feat/dgx-resource-dashboard-ui-phase8`・コミット前）
- **DGX Spark private ComfyUI（コンテナ雛形・FLUX.2 Klein 9B workflow）**: DGXSparkControlPlane `docs/private-history/runbooks/dgx-private-comfyui.md` / `scripts/dgx-private-comfyui/README.md` / KB-379（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-379-dgx-private-comfyui-nvfp4-migration-and-workflow-tuning.md`）（`private-personal` 専用・Mac **SSH `-L 8188`** 標準・Pi5 **`38081/private-comfyui/health`** 疎通。**2026-05-31**: 基準線 **`0531_flux2_klein_9b_DGXSpark_NEXT_standard_available_models.json`**（実在モデル整合・大幅改善）·レガシー `0525_…` は参照ずれ。**2026-05-25**: Enhancer 破綻除去・NVFP4 **3分台**。**2026-05-17**: KB-378（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-378-dgx-private-comfyui-mac-ssh-access.md`））
- **2026-04-27 追補（Pi5 整合）**: `manage-app-configs` + 必要な `apps/api` / Ansible 同期 + `api` 再ビルド後、開発端末で `./scripts/deploy/verify-phase12-real.sh` **PASS 42 / WARN 1 / FAIL 0**（Runbook ・ ExecPlan `Progress` 参照）
- **DGX Spark photo_label VLM 検証計画**: [dgx-spark-photo-label-validation-plan.md](./plans/dgx-spark-photo-label-validation-plan.md)（`photo_label` を Ubuntu fallback から Spark へ寄せるための互換性・安定性・品質・退役判断条件）
- **判断記録**: [ADR-20260328](./decisions/ADR-20260328-ubuntu-local-llm-tailnet-sidecar.md)（Ubuntu / Tailscale 側） / [ADR-20260329](./decisions/ADR-20260329-local-llm-pi5-api-operations.md)（Pi5 API 代理・ログ方針） / [ADR-20260402](./decisions/ADR-20260402-inference-foundation-phase1.md)（推論基盤フェーズ1・複数プロバイダ・text/vision・要領書要約オプション） / [ADR-20260403](./decisions/ADR-20260403-on-demand-local-llm-runtime-control.md)（オンデマンド llama-server・VRAM 共有）
- **トラブルシュート**: [KB-317](./knowledge-base/infrastructure/security.md#kb-317-ubuntu-localllm-を-tailscale-sidecar--tagllm-で分離公開する)（Ubuntu sidecar 側） / [KB-318](./knowledge-base/infrastructure/ansible-deployment.md#kb-318-pi5-local-llm-via-docker-env)（Pi5 API コンテナへの `LOCAL_LLM_*` は `docker.env` 経由） / [KB-360](./knowledge-base/KB-360-local-llm-warm-window-schedule.md)（**on_demand 昼間 warm ウィンドウ**） / [KB-319](./knowledge-base/KB-319-photo-loan-vlm-tool-label.md)（写真持出 VLM ラベル・**類似候補ギャラリー**） / [photo-tool-similarity-gallery.md](./runbooks/photo-tool-similarity-gallery.md)（**埋め込み Ansible 配線・GOOD バックフィル・シャドー観測**）
- **判断記録（類似候補）**: [ADR-20260330](./decisions/ADR-20260330-photo-tool-similarity-gallery-pgvector.md)（pgvector + 外部埋め込み HTTP、管理画面のみ候補表示） / [ADR-20260331](./decisions/ADR-20260331-photo-tool-label-good-assist-shadow.md)（VLM への条件付き GOOD 類似補助・**シャドーモード**先行） / [ADR-20260404](./decisions/ADR-20260404-photo-tool-label-assist-active-gate.md)（本番保存・アクティブ＋**ギャラリー行数ゲート**、既定 OFF） / [ADR-20261007](./decisions/ADR-20261007-photo-tool-gallery-embeddinggemma2.md)（埋め込みモデルを EmbeddingGemma 2 へ）
- **サイネージ（貸出グリッド描画エンジン）**: [ADR-20260405](./decisions/ADR-20260405-signage-loan-grid-render-engine.md)（`SIGNAGE_LOAN_GRID_ENGINE`: `svg_legacy` 既定・`playwright_html` オプトイン・Docker/Ansible 配線）
- **Tailnet ポリシー台帳**: [tailscale-policy.md](./security/tailscale-policy.md)

### 🆕 最新アップデート（2026-04-10）

- **Dropbox バックアップ推奨カタログ本番 正本**: [KB-338](./knowledge-base/infrastructure/backup-restore.md) · [deployment](./guides/deployment.md)。
- **Dropbox バックアップ coverage_gap 正本**: [KB-338](./knowledge-base/infrastructure/backup-restore.md) · [API](./api/backup.md)。

### 🆕 最新アップデート（2026-04-14）

- **キオスク「集計」月選択モーダル・タブ別資産フィルタ 正本**: [KB-334](./knowledge-base/KB-334-kiosk-rigging-loan-analytics-deploy.md) · [deployment](./guides/deployment.md)。

### 🆕 最新アップデート（2026-04-09）

- **キオスク「集計」写真タブ表示名集計 正本**: [KB-334](./knowledge-base/KB-334-kiosk-rigging-loan-analytics-deploy.md) · [deployment](./guides/deployment.md)。
- **キオスク要領書ビューア 縦スクロール安定化 正本**: [KB-313](./knowledge-base/KB-313-kiosk-documents.md) · [Runbook](./runbooks/kiosk-documents.md)。
- **写真持出 VLM アクティブ補助 正本**: [KB-319](./knowledge-base/KB-319-photo-loan-vlm-tool-label.md) · [deployment](./guides/deployment.md)。

### 🆕 最新アップデート（2026-04-08）

- **Android 軽量 `/signage-lite` 実機トラブルシュート（401・`heartbeat`・Chrome サイトデータ／キャッシュ）**: 手順は [signage-client-setup.md](./guides/signage-client-setup.md#android-signage-lite) の「トラブルシュート」節・[KB-337](./knowledge-base/infrastructure/signage.md#kb-337-android-signage-lite-401-chrome)。
- **Pi4 Firefox キオスク ブラウザ枠最小化 正本**: [KB-336](./knowledge-base/infrastructure/miscellaneous.md) · [Runbook](./runbooks/kiosk-wifi-panel-shortcut.md)。
- **サイネージ `mobile_placement_parts_shelf_grid` 正本**: [guide](./guides/signage-mobile-placement-parts-shelf-grid.md) · [KB-341](./knowledge-base/infrastructure/signage.md#kb-341-mobile-placement-parts-shelf-grid-deploy) · [deployment](./guides/deployment.md)。
- **サイネージ `kiosk_leader_order_cards` ヘッダ加工機名全文 正本**: [KB-335](./knowledge-base/infrastructure/signage.md#kb-335-キオスク順位ボード資源cdカードkiosk_leader_order_cardsサイネージ-jpeg) · [deployment](archive/deployments/2026-05.md#signage-leader-order-header-full-machine-name-2026-05-21)。
- **サイネージ `kiosk_leader_order_cards` 5列×2段 正本**: [KB-335](./knowledge-base/infrastructure/signage.md#kb-335-キオスク順位ボード資源cdカードkiosk_leader_order_cardsサイネージ-jpeg) · [deployment](archive/deployments/2026-05.md#signage-leader-order-cards-5x2-grid-10-2026-05-21)。
- **サイネージ `kiosk_leader_order_cards` 納期 Date 正規化 正本**: [KB-335](./knowledge-base/infrastructure/signage.md#kb-335-キオスク順位ボード資源cdカードkiosk_leader_order_cardsサイネージ-jpeg) · [deployment](archive/deployments/2026-05.md#signage-leader-order-due-date-prisma-date-2026-05-21)。
- **サイネージ `kiosk_leader_order_cards` コンパクト＋未完のみ 正本**: [KB-335](./knowledge-base/infrastructure/signage.md#kb-335-キオスク順位ボード資源cdカードkiosk_leader_order_cardsサイネージ-jpeg) · [deployment](archive/deployments/2026-05.md#signage-leader-order-cards-compact-incomplete-2026-05-21)。
- **サイネージ `kiosk_leader_order_cards` キオスク整合 正本**: [KB-335](./knowledge-base/infrastructure/signage.md#kb-335-キオスク順位ボード資源cdカードkiosk_leader_order_cardsサイネージ-jpeg) · [deployment](archive/deployments/2026-05.md#signage-leader-order-kiosk-aligned-2026-05-21)。
- **サイネージ `kiosk_leader_order_cards` 工場視認性・SOLID 分割 正本**: [KB-335](./knowledge-base/infrastructure/signage.md#kb-335-キオスク順位ボード資源cdカードkiosk_leader_order_cardsサイネージ-jpeg) · [deployment](./guides/deployment.md) · [preview](./design-previews/README.md)。
- **サイネージ `kiosk_leader_order_cards` 4×2・max8 正本**: [KB-335](./knowledge-base/infrastructure/signage.md#kb-335-キオスク順位ボード資源cdカードkiosk_leader_order_cardsサイネージ-jpeg) · [deployment](./guides/deployment.md) · [PR #95](https://github.com/denkoushi/RaspberryPiSystem_002/pull/95)。

### 🆕 最新アップデート（2026-04-07）

- **サイネージ `kiosk_leader_order_cards` 初回 JPEG 正本**: [KB-335](./knowledge-base/infrastructure/signage.md#kb-335-キオスク順位ボード資源cdカードkiosk_leader_order_cardsサイネージ-jpeg) · [deployment](./guides/deployment.md)。
- **型落ち Android タブレット向け軽量サイネージ `/signage-lite`・JPEG ポーリング・`current-image` の `key` クエリと端末キー整合**: セットアップと URL 例は [signage-client-setup.md](./guides/signage-client-setup.md#android-signage-lite)（`clientKey` 登録・`targetClientKeys`）。
- **サイネージ対象端末 管理UI 正本**: [ADR-20260407](./decisions/ADR-20260407-signage-target-client-keys.md) · [KB](./knowledge-base/infrastructure/signage.md) · [deployment](./guides/deployment.md) · [PR #89](https://github.com/denkoushi/RaspberryPiSystem_002/pull/89)。
- **サイネージ端末別スケジュール 正本**: [ADR-20260407](./decisions/ADR-20260407-signage-target-client-keys.md) · [KB](./knowledge-base/infrastructure/signage.md) · [deployment](./guides/deployment.md)。
- **サイネージ `splitCompact24` フッタ・取消視認性 正本**: [KB-333](./archive/knowledge-base/KB-333-signage-compact24-footer-kiosk-cancel-readability.md) · [deployment](./guides/deployment.md)。
- **キオスク「集計」正本**: [KB-334](./knowledge-base/KB-334-kiosk-rigging-loan-analytics-deploy.md) · [deployment](./guides/deployment.md)。

### 🆕 最新アップデート（2026-04-06）

- **キオスク持出一覧カード 面トークン 正本**: [KB-332](./archive/knowledge-base/KB-332-kiosk-active-loan-card-modern-surface.md) · [deployment](./guides/deployment.md)。
- **キオスク持出一覧 compact 表記 正本**: [KB-330](./knowledge-base/infrastructure/signage.md#kb-330-compact-kiosk-instrument-rigging-deploy) · [deployment](./guides/deployment.md)。

### 🆕 最新アップデート（2026-04-05）

- **キオスク部品測定 複数記録表 正本**: [KB-320](./knowledge-base/KB-320-kiosk-part-measurement.md) · [Runbook](./runbooks/kiosk-part-measurement.md)。
- **キオスク部品測定 測定値入力中一覧 正本**: [KB-320](./knowledge-base/KB-320-kiosk-part-measurement.md) · [Runbook](./runbooks/kiosk-part-measurement.md)。
- **キオスク部品測定 `FHINMEI_ONLY` 部分一致 正本**: [ADR-20260404](./decisions/ADR-20260404-part-measurement-template-pick-kiosk.md) · [KB-320](./knowledge-base/KB-320-kiosk-part-measurement.md) · [verification](./guides/verification-checklist.md)。

### 🆕 最新アップデート（2026-04-04）

- **Web/Caddy `go-jose` CVE-2026-34986 正本**: [KB-307](./knowledge-base/ci-cd.md#kb-307-trivy-image-web-が-usrbincaddy-の-cve-を検出して-ci-が失敗する) · [deployment](./guides/deployment.md) · [verification](./guides/verification-checklist.md)。
- **キオスク部品測定 テンプレ候補選択 正本**: [ADR-20260404](./decisions/ADR-20260404-part-measurement-template-pick-kiosk.md) · [KB-320](./knowledge-base/KB-320-kiosk-part-measurement.md) · [Runbook](./runbooks/kiosk-part-measurement.md) · [preview](./design-previews/kiosk-part-measurement-template-picker.html) · [verification](./guides/verification-checklist.md)。
- **キオスク部品測定 `clone-for-schedule-key` 自動複製 正本**: [ADR-20260404](./decisions/ADR-20260404-part-measurement-template-pick-kiosk.md) · [KB-320](./knowledge-base/KB-320-kiosk-part-measurement.md) · [Runbook](./runbooks/kiosk-part-measurement.md) · [verification](./guides/verification-checklist.md)。
- **キオスク部品測定 編集画面上部帯 正本**: [KB-320](./knowledge-base/KB-320-kiosk-part-measurement.md) · [preview](./design-previews/kiosk-part-measurement-header-strip.html) · [design previews](./design-previews/README.md) · [verification](./guides/verification-checklist.md)。

### 🆕 最新アップデート（2026-04-03）

- **キオスク部品測定 図面永続化・Pi5 rerun 復旧 正本**: [KB-320](./knowledge-base/KB-320-kiosk-part-measurement.md) · [KB-329](./knowledge-base/infrastructure/ansible-deployment.md#kb-329-部品測定図面ストレージ修正後の-pi5-rerun-で-api-が-created-のまま残りsummary-が失敗を-success-扱いした) · [deployment](./guides/deployment.md)。
- **キオスク リーダー順位ボード 子行レイアウト 正本**: [KB-297](./knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-child-row-layout--registered-seiban-panel-2026-04-02) · [verification](./guides/verification-checklist.md) · [deployment](./guides/deployment.md)。
- **サイネージ `splitCompact24` 貸出カード 正本**: [KB-325](./knowledge-base/infrastructure/signage.md#kb-325-split-compact24-loan-cards-pi5-git) · [preview](../apps/api/scripts/html-previews/signage-split-compact24-preview.html) · [deployment](./guides/deployment.md)。
- **サイネージ貸出グリッド描画エンジン 正本**: [KB-327](./knowledge-base/infrastructure/signage.md#kb-327-貸出グリッド-playwright--signage_loan_grid_engine-とデプロイ環境のずれ) · [ADR-20260405](./decisions/ADR-20260405-signage-loan-grid-render-engine.md) · [deployment](./guides/deployment.md)。
- **サイネージ Playwright 貸出グリッド HTML 組み立て 正本**: [KB-327](./knowledge-base/infrastructure/signage.md#kb-327-貸出グリッド-playwright--signage_loan_grid_engine-とデプロイ環境のずれ) · [verification](./guides/verification-checklist.md) · [deployment](./guides/deployment.md)。
- **サイネージ貸出グリッド HTML モダン外皮 正本**: [KB-331](./knowledge-base/infrastructure/signage.md#kb-331-signage-loan-grid-html-modern-chrome-stonebase-only) · [KB-327](./knowledge-base/infrastructure/signage.md#kb-327-貸出グリッド-playwright--signage_loan_grid_engine-とデプロイ環境のずれ) · [deployment](./guides/deployment.md)。

### 🆕 最新アップデート（2026-04-03）

- **写真持出: VLM ラベル出自（`Loan.photoToolVlmLabelProvenance`・`shared-types` 契約・labeling/review・管理 `/admin/photo-loan-label-reviews`）・本番5台順次・Phase12・`main` マージ**: ブランチ `feat/photo-tool-vlm-label-provenance-admin`。値は `UNKNOWN`（マイグレーション既定）/ `FIRST_PASS_VLM` / `ASSIST_ACTIVE_VLM`。**実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 41 / WARN 0 / FAIL 0**（**未認証 `GET …/photo-label-reviews` → 401** を追加）；Pi5 DB 列・集計例は [KB-319](./knowledge-base/KB-319-photo-loan-vlm-tool-label.md) provenance 節。**参照**: [photo-loan.md](./modules/tools/photo-loan.md) / [verification-checklist.md](./guides/verification-checklist.md) §6.6.6 / [deployment.md](./guides/deployment.md) / [EXEC_PLAN.md](../EXEC_PLAN.md)。

### 🆕 最新アップデート（2026-04-02）
- **キオスク リーダー順位ボード 共有 `search-state`・子行備考・機種名一括解決 正本**: [KB-297](./knowledge-base/KB-297-kiosk-due-management-workflow.md#順位ボード-共有登録製番子行備考機種名一括解決2026-04-02) · [verification](./guides/verification-checklist.md) · [deployment](./guides/deployment.md)。
- **キオスク リーダー順位ボード 納期アシスト左2段スタック UI 正本**: [KB-297](./knowledge-base/KB-297-kiosk-due-management-workflow.md#順位ボード-納期アシスト-ui左2段スタックモーダル-z-index2026-04-02-追補) · [verification](./guides/verification-checklist.md) · [deployment](./guides/deployment.md)。
- **キオスク リーダー順位ボード 納期アシスト製番検索・詳細シート 正本**: [KB-297](./knowledge-base/KB-297-kiosk-due-management-workflow.md#順位ボード-納期アシスト製番検索詳細シート2026-04-02) · [verification](./guides/verification-checklist.md) · [deployment](./guides/deployment.md)。
- **写真持出 VLM アクティブ補助ゲート 正本**: [KB-319](./knowledge-base/KB-319-photo-loan-vlm-tool-label.md#vlm-アクティブ補助本番保存ギャラリー行数ゲート) · [ADR-20260404](./decisions/ADR-20260404-photo-tool-label-assist-active-gate.md) · [verification](./guides/verification-checklist.md) · [deployment](./guides/deployment.md)。
- **写真持出 VLM アクティブ補助 Ansible 配線 正本**: [KB-319](./knowledge-base/KB-319-photo-loan-vlm-tool-label.md#ansible-配線photo_tool_label_assist_active_vaultinventorydocker-env2026-04-07) · [deployment](./guides/deployment.md)。
- **キオスク リーダー順位ボード UX polish 正本**: [KB-297](./knowledge-base/KB-297-kiosk-due-management-workflow.md#ux-polish-leader-order-board-2026-04-02) · [verification](./guides/verification-checklist.md) · [deployment](./guides/deployment.md)。
- **キオスク リーダー順位ボード 順位変更キャッシュ高速化 正本**: [KB-297](./knowledge-base/KB-297-kiosk-due-management-workflow.md#順位変更キャッシュ高速化leaderboardfastpath2026-04-02) · [verification](./guides/verification-checklist.md) · [deployment](./guides/deployment.md)。
- **キオスク リーダー順位ボード 行アクション・機種名フォールバック 正本**: [KB-297](./knowledge-base/KB-297-kiosk-due-management-workflow.md#行アクション機種名フォールバック2026-04-02) · [verification](./guides/verification-checklist.md) · [deployment](./guides/deployment.md)。

### 🆕 最新アップデート（2026-04-01）

- **生産スケジュール 表示用納期 `effectiveDueDate`・計画列 UI 正本**: [KB-297 §表示用納期](./knowledge-base/KB-297-kiosk-due-management-workflow.md#表示用納期-effectiveduedate計画列-ui2026-04-01) · [verification](./guides/verification-checklist.md) · [deployment](./guides/deployment.md)。
- **生産日程 部品納期個数（補助CSV）正本**: [KB-297 §部品納期個数CSV](./knowledge-base/KB-297-kiosk-due-management-workflow.md#部品納期個数csvの補助反映2026-04-01) · [CSV guide](./guides/csv-import-export.md) · [verification](./guides/verification-checklist.md)。
- **写真持出 ギャラリー教師登録 `photo-gallery-seed` 正本**: [KB-319 §photo-gallery-seed](./knowledge-base/KB-319-photo-loan-vlm-tool-label.md#管理コンソール-ギャラリー教師登録photo-gallery-seed2026-04-01) · [photo-loan](./modules/tools/photo-loan.md) · [verification](./guides/verification-checklist.md)。
- **サイネージ 管理スケジュール一覧（無効レコード再編集）正本**: [KB-322](./knowledge-base/infrastructure/signage.md#kb-322-管理コンソール-サイネージスケジュール一覧無効レコードの再編集api分離) · [verification](./guides/verification-checklist.md) · [deployment](./guides/deployment.md)。

### 🆕 最新アップデート（2026-03-31）

- **サイネージ キオスク進捗一覧 `kiosk_progress_overview` 正本**: [KB-321](./knowledge-base/infrastructure/signage.md#kb-321-キオスク進捗一覧スロットkiosk_progress_overviewのサイネージ表示デプロイ実機検証) · [verification](./guides/verification-checklist.md) · [deployment](./guides/deployment.md)。

### 🆕 最新アップデート（2026-03-30）

- **生産スケジュール 登録製番共有履歴 上限20→50 正本**: [KB-231](./knowledge-base/api.md#kb-231-生産スケジュール登録製番上限の拡張8件20件とサイネージアイテム高さの最適化) · [KB-297](./knowledge-base/KB-297-kiosk-due-management-workflow.md) · [deployment](./guides/deployment.md)。
- **LocalLLM オンデマンド起動・管理Chat制御 正本**: [ADR-20260403](./decisions/ADR-20260403-on-demand-local-llm-runtime-control.md) · [Runbook](./runbooks/local-llm-tailscale-sidecar.md) · [KB-318](./knowledge-base/infrastructure/ansible-deployment.md#kb-318-pi5-local-llm-via-docker-env) · [KB-313](./knowledge-base/KB-313-kiosk-documents.md)。
- **キオスク部品測定 visual template・図面再利用 正本**: [ADR-20260330](./decisions/ADR-20260330-part-measurement-visual-template.md) · [KB-320](./knowledge-base/KB-320-kiosk-part-measurement.md) · [Runbook](./runbooks/kiosk-part-measurement.md) · [verification](./guides/verification-checklist.md)。
- **写真持出 人レビュー・GOODギャラリー運用知見 正本**: [KB-319 §運用知見](./knowledge-base/KB-319-photo-loan-vlm-tool-label.md#運用知見人レビューとギャラリー2026-03-30) · [photo-loan](./modules/tools/photo-loan.md) · [Runbook](./runbooks/photo-tool-similarity-gallery.md)。

### 🆕 最新アップデート（2026-03-29）

- **写真持出 埋め込み本番配線・GOODバックフィル 正本**: [Runbook](./runbooks/photo-tool-similarity-gallery.md) · [KB-319 §類似候補ギャラリー](./knowledge-base/KB-319-photo-loan-vlm-tool-label.md#類似候補ギャラリーpgvector) · [deployment](./guides/deployment.md)。
- **キオスク要領書 バーコードスキャン検索 正本**: [KB-313](./knowledge-base/KB-313-kiosk-documents.md) · [ADR-20260329](./decisions/ADR-20260329-kiosk-document-barcode-scan-zxing.md) · [Runbook](./runbooks/kiosk-documents.md)。

### 🆕 最新アップデート（2026-03-28）

- **写真持出 VLM・人レビュー・類似候補ギャラリー 正本**: [photo-loan](./modules/tools/photo-loan.md) · [KB-319](./knowledge-base/KB-319-photo-loan-vlm-tool-label.md) · [ADR-20260330](./decisions/ADR-20260330-photo-tool-similarity-gallery-pgvector.md) · [Runbook](./runbooks/photo-tool-similarity-gallery.md)。
- **`docs/` 配置ポリシー（Pi5保持・Pi4/Pi3削除）正本**: [KB-446](./knowledge-base/infrastructure/ansible-deployment.md#kb-446-docs-placement-policy-by-host-role) · [deployment](./guides/deployment.md) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **管理コンソール LocalLLM・トークンローテーション 正本**: [Runbook](./runbooks/local-llm-tailscale-sidecar.md) · [KB-318](./knowledge-base/infrastructure/ansible-deployment.md#kb-318-pi5-local-llm-via-docker-env)。
- **Pi5 LocalLLM 可観測性ログ・運用ADR 正本**: [ADR-20260329](./decisions/ADR-20260329-local-llm-pi5-api-operations.md) · [Runbook](./runbooks/local-llm-tailscale-sidecar.md)。
- **Pi5 API LocalLLM Ansible配線 正本**: [KB-318](./knowledge-base/infrastructure/ansible-deployment.md#kb-318-pi5-local-llm-via-docker-env) · [deployment](./guides/deployment.md)。
- **Pi5 API → Ubuntu LocalLLM 代理疎通 正本**: [Runbook](./runbooks/local-llm-tailscale-sidecar.md) · [KB-317](./knowledge-base/infrastructure/security.md#kb-317-ubuntu-localllm-を-tailscale-sidecar--tagllm-で分離公開する)。
- **Ubuntu LocalLLM 専用ノード・Tailscale sidecar 正本**: [KB-317](./knowledge-base/infrastructure/security.md#kb-317-ubuntu-localllm-を-tailscale-sidecar--tagllm-で分離公開する) · [ADR-20260328](./decisions/ADR-20260328-ubuntu-local-llm-tailnet-sidecar.md) · [Runbook](./runbooks/local-llm-tailscale-sidecar.md) · [tailscale-policy](./security/tailscale-policy.md)。
- **Pi4 3台目 FJV60/80 追加 正本**: [KB-315](./knowledge-base/infrastructure/ansible-deployment.md#kb-315-pi4-fjv-third-kiosk) · [client setup](./guides/client-initial-setup.md) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **Pi4 4台目 StoneBase01 追加 正本**: [KB-316](./knowledge-base/infrastructure/ansible-deployment.md#kb-316-pi4-stonebase-fourth-kiosk) · [deploy-status](./runbooks/deploy-status-recovery.md) · [deployment](./guides/deployment.md)。

### 🆕 最新アップデート（2026-03-27）

- **キオスク要領書 ビューアツールバー折りたたみ・一覧要約 正本**: [KB-313](./knowledge-base/KB-313-kiosk-documents.md) · [Runbook](./runbooks/kiosk-documents.md)。
- **キオスク要領書 文書番号・要約・検索拡張 正本**: [KB-313](./knowledge-base/KB-313-kiosk-documents.md) · [Runbook](./runbooks/kiosk-documents.md)。
- **キオスク要領書 文書切替リセット・詳細キャッシュ 正本**: [KB-313](./knowledge-base/KB-313-kiosk-documents.md) · [ADR-20260327](./decisions/ADR-20260327-kiosk-document-detail-react-query-cache.md) · [Runbook](./runbooks/kiosk-documents.md)。

### 調査・分析

- **Raspberry Pi UX 改善（ベースライン採取の方法論・ブランチ `improve/pi-ux-phase-c`）**: [raspberry-pi-ux-baseline-methodology.md](./investigation/raspberry-pi-ux-baseline-methodology.md) — 起動・操作遅延・ポーリング負荷の計測観点と手順テンプレ。
- **総点検の効き目の試し（過去の不具合を戻す・画面を AI に見せる・画面を触る）**: [audit-effectiveness-trial-2027-01.md](./investigation/audit-effectiveness-trial-2027-01.md) — 捕まえた数、見逃しの理由、誤った指摘の数。
- **生産日程 `FSIGENSHOYORYO`（所要・総分）分析**: [analysis/production-schedule-fsigenshoyoryo-analysis-20260324.md](./analysis/production-schedule-fsigenshoyoryo-analysis-20260324.md) — current snapshot の分布、資源別偏り、外れ値、納期 coverage、帯算出への使い方を整理。再実行 SQL 付き。
- **表面処理（LSLH / カニゼン / 塗装）を工程コードで見分ける**: [analysis/surface-treatment-process-codes-20261105.md](./analysis/surface-treatment-process-codes-20261105.md) — `FKOTEICD` と手入力登録の突き合わせ。LSLH の2コードは意味未確認。再実行 SQL 付き。
- **手動順番ワークフロー・全体ランキング・所要データの議論まとめ**: [analysis/manual-order-workflow-and-ranking-discussion-summary-20260324.md](./analysis/manual-order-workflow-and-ranking-discussion-summary-20260324.md) — 手動順番画面のUI改善案、帯分けの位置づけ、`FSIGENSHOYORYO` 評価、個数/実績工数突合の意義を横断的に整理。
- **生産日程 補助CSV（部品納期個数）連携の実装方針と反映**: [KB-297](./knowledge-base/KB-297-kiosk-due-management-workflow.md#部品納期個数csvの補助反映2026-04-01) — 件名 `部品納期個数` を別CSVダッシュボードで取得し、`FKOJUN + FSIGENCD + ProductNo` で winner 行へ照合。`plannedQuantity` / `plannedStartDate` / `plannedEndDate` を補助テーブルで保持し、既存 winner ルールは据え置き。
- **生産日程 本体CSVと補助CSVのキーずれ・上流工程変更・運用トラブルシュート（2026-04 調査）**: [KB-328](./knowledge-base/KB-328-production-schedule-supplement-key-mismatch-investigation.md) — 補助 `unmatched`、本体 `FHINCD` ヘッダ不一致、winner と `ProductNo` の更新タイミング、管理画面の二重ファイル入力、上流（切削クエリの資源CD欠落等）とのギャップ、将来の無効フラグ／非表示案の**判断材料**。
- **Gmail 補助CSV同期の Prisma `Transaction not found`**: [KB-324](./knowledge-base/KB-324-gmail-order-supplement-prisma-transaction.md) — 補助同期のトランザクション設計・未読メールが残る条件（同期完了後のみ Gmail 後処理）。

### 🆕 最新アップデート（2026-03-26）

- **キオスク要領書 ビューア表示速度・スクロール改善 正本**: [KB-313](./knowledge-base/KB-313-kiosk-documents.md) · [Runbook](./runbooks/kiosk-documents.md)。

### 🆕 最新アップデート（2026-03-25）

- **工具貸出 active loan `clientId` 手動補正 API 正本**: [KB](./archive/knowledge-base/kb-kiosk-rigging-return-cancel-investigation.md#2026-03-25-追記-旧-active-loan-の-location-補正手段) · [deploy-status](./runbooks/deploy-status-recovery.md)。

### 🆕 最新アップデート（2026-03-24）

- **吊具マスタ `idNum`（旧番号）・持出一覧同一行表示 正本**: [KB-312](./knowledge-base/KB-312-rigging-idnum-deploy-verification.md) · [deploy-status](./runbooks/deploy-status-recovery.md)。

### 🆕 最新アップデート（2026-03-23）

- **実績基準時間 推定式見直し 正本**: [KB-297 §実績基準時間](./knowledge-base/KB-297-kiosk-due-management-workflow.md#実績基準時間-推定式見直し2026-03-23) · [ADR-20260323](./decisions/ADR-20260323-actual-hours-baseline-estimation.md)。
- **進捗一覧 納期・資源CDチップ重なり防止 正本**: [KB-297 §重なり防止](./knowledge-base/KB-297-kiosk-due-management-workflow.md#progress-overview-due-resource-no-overlap-2026-03-23) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **進捗一覧 納期列コンパクト・資源CDチップ余白詰め 正本**: [KB-297 §納期列コンパクト](./knowledge-base/KB-297-kiosk-due-management-workflow.md#progress-overview-due-column-compact-2026-03-23) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **手動順番 上ペイン 工順(FKOJUN)のみ表示 正本**: [KB-297 §工順FKOJUN](./knowledge-base/KB-297-kiosk-due-management-workflow.md#manual-order-overview-fkojun-display-only-2026-03-23) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **手動順番 上ペイン 端末カード2行ヘッダー・全体把握行ホバー格納 正本**: [KB-297 §2行カード](./knowledge-base/KB-297-kiosk-due-management-workflow.md#manual-order-overview-card-two-line-header-2026-03-23) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **生産スケジュール 登録製番・資源CDドロップダウン Portal 配置 正本**: [KB-297 §Portal](./knowledge-base/KB-297-kiosk-due-management-workflow.md#production-schedule-filter-dropdown-portal-2026-03-23) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **manual-order-overview 割当資源 siteKey 正本優先 正本**: [KB-297 §siteKey 優先](./knowledge-base/KB-297-kiosk-due-management-workflow.md#manual-order-overview-assigned-resource-sitekey-priority-2026-03-23) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **手動順番・全体ランキング 工場共有同期（siteKey 正本）正本**: [ADR-20260323](./decisions/ADR-20260323-sitekey-canonical-manual-order-and-global-rank.md) · [KB-297 §siteKey同期](./knowledge-base/KB-297-kiosk-due-management-workflow.md#manual-order-sitekey-canonical-sync-2026-03-23) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **手動順番 Pi4 下ペイン targetDeviceScopeKey 修正 正本**: [KB-297 §targetDeviceScopeKey](./knowledge-base/KB-297-kiosk-due-management-workflow.md#manual-order-pi4-target-device-scope-key-web-fix-2026-03-23) · [deploy-status](./runbooks/deploy-status-recovery.md)。

### 🆕 最新アップデート（2026-03-22）

- **進捗一覧 5列・ラベル削除・presentation 分割 正本**: [KB-297 §進捗一覧5列](./knowledge-base/KB-297-kiosk-due-management-workflow.md#progress-overview-five-cols-layout-2026-03-22) · [deploy-status](./runbooks/deploy-status-recovery.md)。

### 🆕 最新アップデート（2026-03-21）

- **生産スケジュール本体 検索・資源フィルタ帯ホバー展開 正本**: [KB-297 §本体帯ホバー](./knowledge-base/KB-297-kiosk-due-management-workflow.md#production-schedule-main-toolbar-hover-2026-03-21) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **キオスク沉浸式 allowlist 拡張・手動順番行 正本**: [KB-311](./knowledge-base/KB-311-kiosk-immersive-header-allowlist.md) · [KB-297 §沉浸式拡張](./knowledge-base/KB-297-kiosk-due-management-workflow.md#kiosk-immersive-allowlist-manual-order-row-2026-03-21) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **手動順番 下ペイン帯 右端ホバー展開 正本**: [KB-297 §下ペイン帯ホバー](./knowledge-base/KB-297-kiosk-due-management-workflow.md#manual-order-lower-pane-toolbar-hover-2026-03-21) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **手動順番 ペイン polish（割当のみ overview・ラベル短縮・下ペイン折りたたみ）正本**: [KB-297 §ペイン polish](./knowledge-base/KB-297-kiosk-due-management-workflow.md#manual-order-pane-polish-2026-03-21) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **手動順番 上ペイン 資源CD割り当て 正本**: [KB-297 §資源割り当て](./knowledge-base/KB-297-kiosk-due-management-workflow.md#manual-order-resource-assignment-2026-03-20) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **手動順番 overview UI（上端ヘッダーリビール・カード密度・グリッド）正本**: [KB-297 §overview UI](./knowledge-base/KB-297-kiosk-due-management-workflow.md#手動順番-overview-ui上端ヘッダーリビールカード密度グリッド2026-03-21) · [deploy-status](./runbooks/deploy-status-recovery.md)。

### 🆕 最新アップデート（2026-03-20）

- **手動順番 鉛筆時 登録製番チップ維持 正本**: [KB-297 §下ペインリセット](./knowledge-base/KB-297-kiosk-due-management-workflow.md#手動順番-下ペイン-鉛筆工場変更時のフィルタリセット2026-03-20) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **手動順番 下ペイン 鉛筆・工場変更フィルタリセット 正本**: [KB-297 §下ペインリセット](./knowledge-base/KB-297-kiosk-due-management-workflow.md#手動順番-下ペイン-鉛筆工場変更時のフィルタリセット2026-03-20) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **手動順番 overview 密度調整 + 機種名表示修正 正本**: [KB-297 §密度調整](./knowledge-base/KB-297-kiosk-due-management-workflow.md#手動順番-overview-密度調整--機種名表示修正2026-03-20) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **手動順番 上ペイン SOLID リファクタ 正本**: [KB-297 §SOLID](./knowledge-base/KB-297-kiosk-due-management-workflow.md#手動順番-上ペイン-solid-リファクタ2026-03-20) · [deploy-status](./runbooks/deploy-status-recovery.md) · [deployment](./guides/deployment.md)。
- **手動順番 overview 行明細 `rows[]` + 上ペイン高密度 正本**: [KB-297 §手動順番専用ページ](./knowledge-base/KB-297-kiosk-due-management-workflow.md#手動順番-専用ページキオスク追加2026-03-20) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **📝 デザインプレビュー: 手動順番 上ペイン行明細（高密度・項目ラベルなし）**: 本番 API 拡張前の見た目合意用。[manual-order-overview-pane-row-detail-preview.html](./design-previews/manual-order-overview-pane-row-detail-preview.html) / [design-previews/README.md](./design-previews/README.md)。
- **手動順番 専用ページ（キオスク）＋登録製番履歴共有・CI安定化 正本**: [KB-297 §手動順番専用ページ](./knowledge-base/KB-297-kiosk-due-management-workflow.md#手動順番-専用ページキオスク追加2026-03-20) · [KB-310](./knowledge-base/ci-cd.md#kb-310-trivy-action-の-github-actions-参照解決失敗unable-to-resolve-action) · [deploy-status](./runbooks/deploy-status-recovery.md) · [deployment](./guides/deployment.md)。
- **📝 GitHub メンテナ向け衛生チェックを KB 化（ForceMemo / GlassWorm 系を背景に整理）**: 2FA 有効化、期限切れ PAT 削除、セッション/SSH/GPG 確認、Cursor 拡張の最小化、ローカルクローンでの IOC 検索と `git push --dry-run` による認証確認の記録。手順・トラブルシュートは [KB-309（`infrastructure/security.md`）](./knowledge-base/infrastructure/security.md) を参照。

### 🆕 最新アップデート（2026-03-19）

- **📝 手動順番専用ページの登録製番履歴共有・機種名表示**: 仕様・デプロイ実績・Run ID は本ファイル **「最新アップデート（2026-03-20）」** 節へ集約（重複回避）。**参照**: [KB-297 手動順番専用ページ](./knowledge-base/KB-297-kiosk-due-management-workflow.md#手動順番-専用ページキオスク追加2026-03-20)。
- **手動順番の端末単位正規化（deviceScopeKey + siteKey 集計 + Mac targetDeviceScopeKey 必須）正本**: [KB-297 §Device-scope v2](./knowledge-base/KB-297-kiosk-due-management-workflow.md#device-scope-v2-manual-order-mac-proxy-pi4-scope-ui-hints-2026-03-20) · [ADR-20260319](./decisions/ADR-20260319-manual-order-device-scope-v2.md) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **生産順序モード拡張（自動順番/手動順番 + targetLocation + 全体像パネル）正本**: [KB-297 §生産順序モード拡張](./knowledge-base/KB-297-kiosk-due-management-workflow.md#生産順序モード拡張手動順番自動順番--targetlocation2026-03-19) · [ADR-20260319](./decisions/ADR-20260319-production-schedule-manual-order-target-location.md)。
- **統合ブランチ（生産スケジュールUI統一 + Caddy自前ビルド）正本**: [KB-308](./knowledge-base/frontend.md#kb-308-生産スケジュールuiが古いのに戻った事象ブランチ分岐によるデプロイ内容ずれ) · [KB-307 UI統一](./knowledge-base/frontend.md#kb-307-生産スケジュールui統一登録製番資源cdドロップダウン併設) · [KB-307 Caddy](./knowledge-base/ci-cd.md#kb-307-trivy-image-web-が-usrbincaddy-の-cve-を検出して-ci-が失敗する) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **Caddy自前ビルド移行で Trivy image web の CVE を解消 正本**: [KB-307](./knowledge-base/ci-cd.md#kb-307-trivy-image-web-が-usrbincaddy-の-cve-を検出して-ci-が失敗する)。

### 🆕 最新アップデート（2026-03-18）

- **進捗一覧製番フィルタ 正本**: [KB-306](./knowledge-base/frontend.md#kb-306-キオスク進捗一覧-製番フィルタドロップダウン端末別保存) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **生産スケジュールUI統一（登録製番・資源CDドロップダウン併設）正本**: [KB-307](./knowledge-base/frontend.md#kb-307-生産スケジュールui統一登録製番資源cdドロップダウン併設) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **✅ 生産スケジュール一覧 列幅調整 実装・デプロイ・実機検証完了**: 品番3行上限・製番折り返し・処理列縮小・品名優先配分を採用。`columnWidth.ts` に `priorityGrowKeys`/`shrinkFirstKeys` を追加し、画面幅変化に強い列幅再配分を実装。**デプロイ**: ブランチ `feat/kiosk-table-width-tuning`、Pi5 → raspberrypi4 → raspi4-robodrill01 の順に1台ずつ。**実機検証**: Phase12 全24項目PASS、実機OK。詳細は [deploy-status-recovery.md](./runbooks/deploy-status-recovery.md) の「生産スケジュール一覧 列幅調整」を参照。

### 🆕 最新アップデート（2026-03-17）

- **生産スケジュール 機種名・部品名検索 正本**: [KB-297 §機種名・部品名検索](./knowledge-base/KB-297-kiosk-due-management-workflow.md#生産スケジュール-機種名部品名検索2026-03-17) · [KB-304](./knowledge-base/frontend.md#kb-304-生産スケジュール-機種名部品名検索a条件全角半角正規化ドロップダウン空対策) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **生産スケジュール 製造order番号ポップアップ検索 正本**: [KB-305](./knowledge-base/frontend.md#kb-305-生産スケジュール-製造order番号ポップアップ検索5桁候補部品選択チェック確定) · [deploy-status](./runbooks/deploy-status-recovery.md)。

### 🆕 最新アップデート（2026-03-16）

- **除外資源CD Location整合化（site優先 + shared互換）正本**: [KB-297 §Location整合化](./knowledge-base/KB-297-kiosk-due-management-workflow.md#除外資源cd-location整合化site優先--shared互換2026-03-16-実装) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **切削除外リスト追随修正（policy統一 + resources契約拡張）正本**: [KB-297 §resources拡張](./knowledge-base/KB-297-kiosk-due-management-workflow.md#切削除外リスト追随修正policy統一--resources拡張2026-03-16-実装)。
- **切削除外リスト「一部資源CDしか除外されない」調査・収束計画 正本**: [KB-297 §調査](./knowledge-base/KB-297-kiosk-due-management-workflow.md#切削除外リストで一部資源cdのみ除外される事象2026-03-16-調査) · [production-schedule-kiosk-execplan](./plans/production-schedule-kiosk-execplan.md#切削除外リスト全件除外の収束計画2026-03-16)。
- **Location Scope Phase12（完全体化）正本**: [KB-297 §Phase12](./knowledge-base/KB-297-kiosk-due-management-workflow.md#location-scope-phase12完全体化2026-03-16) · [deploy-status](./runbooks/deploy-status-recovery.md) · [location-scope-naming](./guides/location-scope-naming.md)。
- **Location Scope 安全実装フォローアップ（Phase0-4）正本**: [KB-297 §Phase0-4](./knowledge-base/KB-297-kiosk-due-management-workflow.md#location-scope-安全実装フォローアップphase0-42026-03-15) · [ADR-20260315 Phase4 DB Go-No-Go](./decisions/ADR-20260315-location-scope-phase4-db-go-no-go.md) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **Location Scope Phase10（compat内部限定化）正本**: [KB-297 §Phase10](./knowledge-base/KB-297-kiosk-due-management-workflow.md#location-scope-phase10compat内部限定化2026-03-15) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **Location Scope Phase9（compat呼び出し棚卸し・公開面縮小）正本**: [KB-297 §Phase9](./knowledge-base/KB-297-kiosk-due-management-workflow.md#location-scope-phase9compat呼び出し棚卸し公開面縮小2026-03-15) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **Location Scope Phase8（resolver互換境界の明示化）正本**: [KB-297 §Phase8](./knowledge-base/KB-297-kiosk-due-management-workflow.md#location-scope-phase8resolver互換境界の明示化2026-03-15) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **Location Scope Phase7（production-schedule境界のscope契約整理）正本**: [KB-297 §Phase7](./knowledge-base/KB-297-kiosk-due-management-workflow.md#location-scope-phase7production-schedule境界のscope契約整理2026-03-15) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **Location Scope Phase6（adapter内legacy補助経路廃止）正本**: [KB-297 §Phase6](./knowledge-base/KB-297-kiosk-due-management-workflow.md#location-scope-phase6adapter内legacy補助経路廃止2026-03-15) · [ADR-20260315 Phase3](./decisions/ADR-20260315-location-scope-phase3-flagged-scope-contract.md) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **Location Scope Phase5（due-management内の残存legacy配線整理）正本**: [KB-297 §Phase5](./knowledge-base/KB-297-kiosk-due-management-workflow.md#location-scope-phase5due-management内の残存legacy配線整理2026-03-15) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **Location Scope Phase4（due-management限定: scope契約明示 + legacy依存縮小）正本**: [KB-297 §Phase4](./knowledge-base/KB-297-kiosk-due-management-workflow.md#location-scope-phase4due-management限定-scope契約明示--legacy依存縮小2026-03-15) · [ADR-20260315 Phase3](./decisions/ADR-20260315-location-scope-phase3-flagged-scope-contract.md) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **Location Scope Phase3（scope契約統一 + Flag段階切替）正本**: [KB-297 §Phase3](./knowledge-base/KB-297-kiosk-due-management-workflow.md#location-scope-phase3scope契約統一--flag段階切替2026-03-15) · [ADR-20260315 Phase3](./decisions/ADR-20260315-location-scope-phase3-flagged-scope-contract.md) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **Location Scope Phase2（siteスコープ正規化の段階移行）正本**: [KB-297 §Phase2](./knowledge-base/KB-297-kiosk-due-management-workflow.md#location-scope-phase2siteスコープ正規化の段階移行2026-03-15) · [ADR-20260315 Phase2](./decisions/ADR-20260315-location-scope-phase2-resource-category-site-scope.md) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **Location Scope Phase1 + 進捗一覧復活 正本**: [KB-297 §Phase1](./knowledge-base/KB-297-kiosk-due-management-workflow.md#location-scope-phase1挙動不変の境界導入2026-03-14) · [KB-297 §進捗一覧復活](./knowledge-base/KB-297-kiosk-due-management-workflow.md#進捗一覧復活2026-03-15) · [phase1 audit](./plans/location-scope-phase1-audit.md)。

### 🆕 最新アップデート（2026-03-14）

- **Location Scope Phase1（挙動不変の境界導入）正本**: [KB-297 §Phase1](./knowledge-base/KB-297-kiosk-due-management-workflow.md#location-scope-phase1挙動不変の境界導入2026-03-14) · [phase1 audit](./plans/location-scope-phase1-audit.md) · [ADR-20260314](./decisions/ADR-20260314-location-scope-boundary-phase1.md)。
- **全体ランキング自動調整（安全ガード付き）正本**: [KB-297 §全体ランキング自動調整](./knowledge-base/KB-297-kiosk-due-management-workflow.md#全体ランキング自動調整安全ガード付き2026-03-14) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **納期管理UI Phase3（左ペイン導線再構成）正本**: [KB-297 §Phase3](./knowledge-base/KB-297-kiosk-due-management-workflow.md#納期管理ui-phase3左ペイン導線再構成-入力全体ランキング当日反映2026-03-14) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **納期管理UI 左ペイン3セクション色分け 正本**: [KB-297 §色分け](./knowledge-base/KB-297-kiosk-due-management-workflow.md#納期管理ui-左ペイン3セクション色分け2026-03-14) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **納期管理UI 左ペイン中規模改善（選択/対象化導線の統合）正本**: [KB-297 §選択/対象化導線](./knowledge-base/KB-297-kiosk-due-management-workflow.md#納期管理ui-左ペイン中規模改善選択対象化導線の統合2026-03-14) · [deploy-status](./runbooks/deploy-status-recovery.md)。

### 🆕 最新アップデート（2026-03-13）

- **表面処理別納期ボタン（製番デフォルト + 処理別上書き）正本**: [KB-297 §表面処理別納期ボタン](./knowledge-base/KB-297-kiosk-due-management-workflow.md#表面処理別納期ボタン追加2026-03-13) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **納期管理UI Phase2（開閉アイコン化・デフォルト閉じ・状態記憶・最下段カード削除）正本**: [KB-297 §Phase2](./knowledge-base/KB-297-kiosk-due-management-workflow.md#納期管理ui-phase2開閉アイコン化デフォルト閉じ状態記憶最下段カード削除2026-03-13) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **納期管理UI Phase1（左ペイン開閉式・詳細パネル重複削除）正本**: [KB-297 §Phase1](./knowledge-base/KB-297-kiosk-due-management-workflow.md#納期管理ui-phase1左ペイン開閉式詳細パネル重複削除デプロイ実機検証2026-03-13) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **納期管理キオスク新レイアウト（V2）正本**: [KB-297 §新レイアウトV2](./knowledge-base/KB-297-kiosk-due-management-workflow.md#納期管理新レイアウトv2有効化デプロイ実機検証2026-03-13) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **実績基準時間 location優先 + sharedフォールバック 正本**: [KB-297 §location fallback](./knowledge-base/KB-297-kiosk-due-management-workflow.md#実績基準時間のlocation優先sharedフォールバック導入2026-03-13) · [backfill runbook](./runbooks/actual-hours-canonical-backfill.md#7-shared-global-rank-へのバックフィル)。
- **GroupCDマスタ統合 + 資源CDマッピングCSV一括登録 正本**: [KB-297 §GroupCD/CSV一括登録](./knowledge-base/KB-297-kiosk-due-management-workflow.md#groupcdマスタ統合とcsv一括登録2026-03-07)。
- **P2-5 Boundary Guard 正本**: [phase2 backlog §P2-5](./plans/phase2-safe-refactor-backlog.md#p2-5-完了2026-03-13) · [KB-297 §P2-5](./knowledge-base/KB-297-kiosk-due-management-workflow.md#p2-5-boundary-guard-デプロイ実機検証2026-03-13) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **P2-4 Web Split（ProductionSchedulePage Part 2）正本**: [phase2 backlog](./plans/phase2-safe-refactor-backlog.md) · [KB-297 §P2-4](./knowledge-base/KB-297-kiosk-due-management-workflow.md#p2-4-web-split-part-2mutation副作用分離2026-03-13) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **P2-3 Web Split（ProductionSchedulePage Part 1）正本**: [phase2 backlog §P2-3](./plans/phase2-safe-refactor-backlog.md#p2-3-web-split-productionschedulepage-part-1) · [KB-297 §P2-3](./knowledge-base/KB-297-kiosk-due-management-workflow.md#p2-3-web-split-デプロイ実機検証2026-03-13) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **P2-2 auth Route Thin化 正本**: [phase2 backlog](./plans/phase2-safe-refactor-backlog.md) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **P2-1 imports/schedule Route Thin化 正本**: [phase2 backlog](./plans/phase2-safe-refactor-backlog.md) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **Phase1 DebugSink境界導入 正本**: [phase2 backlog](./plans/phase2-safe-refactor-backlog.md) · [deploy-status](./runbooks/deploy-status-recovery.md)。

### 🆕 最新アップデート（2026-03-11）

- **非破壊段階リファクタ Phase2 バックログ 正本**: [phase2-safe-refactor-backlog](./plans/phase2-safe-refactor-backlog.md)。
- **FSIGENマスタ導入（資源CD→資源名）正本**: [KB-297 §FSIGENマスタ](./knowledge-base/KB-297-kiosk-due-management-workflow.md#fsigenマスタ導入実機検証2026-03-11)。
- **実績工数列の整合化（推定工数列廃止 + 資源CD手動マッピング）正本**: [KB-297 §実績工数列整合化](./knowledge-base/KB-297-kiosk-due-management-workflow.md#実績工数列の整合化-デプロイ実機検証2026-03-11) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **ロケーション間同期共有化（納期・備考・表面処理）正本**: [KB-297 §ロケーション間同期共有化](./knowledge-base/KB-297-kiosk-due-management-workflow.md#ロケーション間同期共有化納期備考表面処理2026-03-11) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **生産日程 `progress_sync` スコープ分離（進捗管理用CSV限定）正本**: [KB-297 §進捗同期スコープ分離](./knowledge-base/KB-297-kiosk-due-management-workflow.md#進捗同期スコープ分離2026-03-11) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **全体順位表示拡張と実績工数列追加 正本**: [KB-297 §全体順位表示拡張と実績工数列追加](./knowledge-base/KB-297-kiosk-due-management-workflow.md#全体順位表示拡張と実績工数列追加デプロイ実機検証2026-03-11) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **全体順位 ソート補正 正本**: [KB-297 §全体順位 ソート補正](./knowledge-base/KB-297-kiosk-due-management-workflow.md#全体順位-ソート補正2026-03-11)。

### 🆕 最新アップデート（2026-03-10）

- **全端末共有優先順位（Mac対象ロケーション指定）正本**: [KB-297 §全端末共有優先順位](./knowledge-base/KB-297-kiosk-due-management-workflow.md#全端末共有優先順位mac対象ロケーション指定デプロイ実機検証2026-03-10) · [Mac対象ロケーション移行](./archive/runbooks/mac-target-location-migration.md) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **生産スケジュール「全体順位」表示運用整合化 正本**: [KB-297 §全体順位 Phase 1](./knowledge-base/KB-297-kiosk-due-management-workflow.md#現場リーダー向け機能説明全体順位-phase-1)。
- **納期管理 B第7段階（実績工数CSV連携 + 全体ランキング連携）正本**: [KB-297 §B第7段階](./knowledge-base/KB-297-kiosk-due-management-workflow.md#b第7段階実績工数csv連携--全体ランキング連携2026-03-10) · [actual-hours backfill](./runbooks/actual-hours-canonical-backfill.md) · [KB-301](./knowledge-base/api.md#kb-301-実績工数csv手動投入で-413-payload-too-large-になる) · [deploy-status](./runbooks/deploy-status-recovery.md)。

### 🆕 最新アップデート（2026-03-09）

- **Pi4デプロイ直列化（KB-300 再発防止）正本**: [KB-300](./knowledge-base/infrastructure/ansible-deployment.md#kb-300-pi4デプロイ時のキオスクフェーズハングserverkiosk-並列実行時) · [deployment](./guides/deployment.md) · [deploy-status recovery](./runbooks/deploy-status-recovery.md#2-失敗後の再実行)。
- **納期管理 B第6段階（行単位全体順位スナップショット）Phase 1 正本**: [KB-297 §B第6段階](./knowledge-base/KB-297-kiosk-due-management-workflow.md#b第6段階行単位全体順位スナップショット導入phase-12026-03-09) · [KB-300](./knowledge-base/infrastructure/ansible-deployment.md#kb-300-pi4デプロイ時のキオスクフェーズハングserverkiosk-並列実行時) · [deployment](./guides/deployment.md) · [deploy-status](./runbooks/deploy-status-recovery.md)。

### 🆕 最新アップデート（2026-03-08）

- **納期遅れ最小化モデル改善（オフライン学習評価 + イベントログ）正本**: [KB-297 §B第5段階](./knowledge-base/KB-297-kiosk-due-management-workflow.md#b第5段階オフライン学習評価--イベントログ2026-03-08) · [ADR-20260308](./decisions/ADR-20260308-due-management-offline-learning-events.md)。
- **納期管理 B第4段階補正 デプロイ・実機検証 正本**: [KB-297 §B第4段階補正](./knowledge-base/KB-297-kiosk-due-management-workflow.md#b第4段階補正デプロイ実機検証2026-03-08)。

### 🆕 最新アップデート（2026-03-07）

- **納期管理 B第4段階補正（納期設定済み限定候補 + 既存rank即時除外）正本**: [KB-297 §B第4段階補正](./knowledge-base/KB-297-kiosk-due-management-workflow.md#b第4段階補正納期設定済み限定候補--即時除外2026-03-07)。
- **納期管理 B第4段階（全体ランキング自動生成・根拠表示）正本**: [KB-297 §B第4段階](./knowledge-base/KB-297-kiosk-due-management-workflow.md#b第4段階全体ランキング自動生成根拠表示2026-03-07)。
- **納期管理 B第3次段（全体ランキング可視化・閲覧専用）正本**: [KB-297 §B第3次段](./knowledge-base/KB-297-kiosk-due-management-workflow.md#b第3次段全体ランキング可視化閲覧専用2026-03-07)。
- **納期管理 B第3段階（全体ランキング・引継ぎ）正本**: [KB-297 §B第3段階](./knowledge-base/KB-297-kiosk-due-management-workflow.md#b第3段階全体ランキング引継ぎ2026-03-07) · [KB-299](./knowledge-base/infrastructure/ansible-deployment.md#kb-299-pi4pi3実機検証時のpi5経由ssh接続) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **納期管理トリアージ B第2最小（今日の計画順）正本**: [KB-297 §B第2最小](./knowledge-base/KB-297-kiosk-due-management-workflow.md#b第2最小今日の計画順2026-03-07) · [操作説明](./knowledge-base/KB-297-kiosk-due-management-workflow.md#b第2最小の操作説明) · [production-schedule-kiosk ExecPlan](./plans/production-schedule-kiosk-execplan.md)。
- **納期管理トリアージ（B第1段階）正本**: [KB-297 §B第1段階](./knowledge-base/KB-297-kiosk-due-management-workflow.md#b第1段階納期管理トリアージ2026-03-07) · [production-schedule-kiosk ExecPlan](./plans/production-schedule-kiosk-execplan.md)。
- **納期管理・生産スケジュール連携拡張 正本**: [KB-297 §追加実装](./knowledge-base/KB-297-kiosk-due-management-workflow.md#追加実装2026-03-07) · [KB-297 §A修正](./knowledge-base/KB-297-kiosk-due-management-workflow.md#a修正画面整合同期遷移認証2026-03-07) · [KB-298](./knowledge-base/ci-cd.md#kb-298-ユニットテストでprismaモデル未モックtypeerror-cannot-read-properties-of-undefined-reading-findmany) · [production-schedule-kiosk ExecPlan](./plans/production-schedule-kiosk-execplan.md) · [deploy-status](./runbooks/deploy-status-recovery.md)。
- **キオスク納期管理（製番納期・部品優先・切削除外設定）正本**: [KB-297](./knowledge-base/KB-297-kiosk-due-management-workflow.md) · [ADR-20260307](./decisions/ADR-20260307-kiosk-due-management-model.md) · [production-schedule-kiosk ExecPlan](./plans/production-schedule-kiosk-execplan.md)。

### 🆕 最新アップデート（2026-03-06）

- **低レイヤー観測強化（SOLID・非破壊）正本**: [ADR-20260306](./decisions/ADR-20260306-lowlevel-observability.md) · [operation-manual §低レイヤー観測](./guides/operation-manual.md#低レイヤー観測pi5カナリア) · [KB-296](./knowledge-base/api.md#kb-296-eventloop-health-評価で起動直後テスト時に-503degraded-になる) · [KB-268](./knowledge-base/frontend.md#kb-268-生産スケジュールキオスク操作で間欠的に数秒待つ継続観察) · [KB-274](./knowledge-base/infrastructure/signage.md#kb-274-signage-render-workerの高メモリ化断続と安定化対応)。

- **登録製番ボタン並び替えUI 正本**: [KB-295](./knowledge-base/frontend.md#kb-295-生産スケジュール登録製番ボタン並び替えui) · [production-schedule-kiosk ExecPlan](./plans/production-schedule-kiosk-execplan.md)。

- **資源CDボタン優先並び 正本**: [KB-294](./knowledge-base/frontend.md#kb-294-生産スケジュール資源cdボタン優先並び) · [production-schedule-kiosk ExecPlan](./plans/production-schedule-kiosk-execplan.md)。

- **RealVNC Pi4/Pi3 接続復旧 正本**: [vnc-tailscale-recovery](./runbooks/vnc-tailscale-recovery.md) · [KB-293](./knowledge-base/infrastructure/security.md#kb-293-pi4pi3のrealvnc接続復旧pi5経由sshトンネル方式)。

- **端末別メンテナンス一括切替（deploy-status v2）正本**: [ADR-20260306](./decisions/ADR-20260306-deploy-status-per-client-maintenance.md) · [deployment](./guides/deployment.md) · [deploy-status recovery](./runbooks/deploy-status-recovery.md)。

- **SPLITレイアウト loans=0 件時の visualization 崩れ修正 正本**: [KB-292](./knowledge-base/infrastructure/signage.md#kb-292-splitレイアウトでloans0件のときにvisualizationがpdfフォールバックへ崩れる)。

### 🆕 最新アップデート（2026-03-05）

- **Pi4電源・連打防止実機検証 正本**: [KB-288](./knowledge-base/KB-288-power-actions-bind-mount-deleted-inode.md) · [kiosk-power-operation-recovery](./runbooks/kiosk-power-operation-recovery.md)。

- **RoboDrill01 NFC恒久対策 正本**: [KB-291](./knowledge-base/infrastructure/KB-291-robodrill01-nfc-scan-not-responding-investigation.md) · [nfc-reader-issues](./troubleshooting/nfc-reader-issues.md)。

- **Dropbox容量不足恒久対策 正本**: [KB-290](./knowledge-base/infrastructure/backup-restore.md#kb-290-dropbox容量不足の恒久対策チャンクアップロード自動削除再試行) · [backup-verification](./archive/guides/backup-verification.md)。

- **同一ターゲット内削除限定（67c4de1）正本**: [backup-verification](./archive/guides/backup-verification.md) · [KB-290](./knowledge-base/infrastructure/backup-restore.md#kb-290-dropbox容量不足の恒久対策チャンクアップロード自動削除再試行)。

### 🆕 最新アップデート（2026-03-02）

- **研削メイン日本語入力スムーズ化 正本**: [KB-287](./knowledge-base/frontend.md#kb-287-キオスク備考欄の日本語入力不具合ibus-ui-ウィンドウ出現で入力不安定) · [KB-investigation](./archive/knowledge-base/KB-investigation-kiosk-schedule-regression-20260301.md)。

- **Pi4 kensakuMain Firefox移行・Super+Shift+P 正本**: [KB-289](./knowledge-base/infrastructure/miscellaneous.md#kb-289-pi4-kensakumain-の-firefox-移行と-supershiftp-キーボードショートカット上辺メニューバー表示) · [kiosk-wifi-panel-shortcut](./runbooks/kiosk-wifi-panel-shortcut.md)。

- **生産スケジュール SHアイテム除外・機種名表示追加 正本**: [KB-285 frontend](./knowledge-base/frontend.md#kb-285-生産スケジュールアイテム一覧からshアイテムも除外し機種名表示にsh追加) · [KB-285 API](./knowledge-base/api.md#kb-285-生産スケジュールhistory-progressエンドポイントのmachinename取得にsh追加) · [production-schedule-kiosk ExecPlan](./plans/production-schedule-kiosk-execplan.md)。

### 🆕 最新アップデート（2026-03-01）

- **KB-288恒久対策・連打防止オーバーレイ強化 正本**: [KB-288](./knowledge-base/KB-288-power-actions-bind-mount-deleted-inode.md) · [kiosk-power-operation-recovery](./runbooks/kiosk-power-operation-recovery.md) · [deployment](./guides/deployment.md)。

- **キオスク備考欄 IME 診断基盤 正本**: [kiosk-ime ExecPlan](./plans/kiosk-ime-remark-field-execplan.md) · [KB-287](./knowledge-base/frontend.md#kb-287-キオスク備考欄の日本語入力不具合ibus-ui-ウィンドウ出現で入力不安定) · [kiosk-ime-diagnosis](./runbooks/kiosk-ime-diagnosis.md)。

- **電源機能SOLIDリファクタ・遅延/連打防止/KB-288復旧 正本**: [power-function ExecPlan](./plans/power-function-solid-refactor-execplan.md) · [KB-285](./knowledge-base/infrastructure/ansible-deployment.md#kb-285-電源操作再起動シャットダウンのボタン押下から発動まで約20秒かかる) · [KB-286](./knowledge-base/frontend.md#kb-286-電源操作の連打防止オーバーレイ実装react-portal-による表示失敗の解決) · [KB-288](./knowledge-base/KB-288-power-actions-bind-mount-deleted-inode.md) · [kiosk-power-operation-recovery](./runbooks/kiosk-power-operation-recovery.md)。

### 🆕 最新アップデート（2026-02-28）

- **生産スケジュール登録製番ボタン3段表示・機種名表示 正本**: [KB-282 frontend](./knowledge-base/frontend.md#kb-282-生産スケジュール登録製番ボタンの3段表示と機種名表示全角半角大文字化) · [KB-282 API](./knowledge-base/api.md#kb-282-生産スケジュールhistory-progressエンドポイントにmachinename追加) · [production-schedule-kiosk ExecPlan](./plans/production-schedule-kiosk-execplan.md)。
- **生産スケジュール検索条件の端末別localStorage保存 正本**: [KB-283](./knowledge-base/frontend.md#kb-283-生産スケジュール検索条件の端末別localstorage保存) · [production-schedule-kiosk ExecPlan](./plans/production-schedule-kiosk-execplan.md)。
- **✅ クライアント端末の場所設定更新・デプロイ完了**: 管理コンソールでraspi4_kensakuMainとraspi3_signageMakoRoomの場所が空欄になっていた問題を解決。**実施内容**: `inventory.yml`の`status_agent_location`を更新（raspi4_kensakuMain: 「第2工場 - kensakuMain」、raspi3_signageMakoRoom: 「第2工場 - signageMakoRoom」）。DBの`ClientDevice`テーブルの`location`を直接更新（`status-agent`はlocationを送信しないため、DB直接更新が必要）。**知見**: `status_agent_location`は`register-clients.sh`で使用されるが、vaultテンプレートのためスキップされる。DBの`location`は`status-agent`のheartbeatでは更新されないため、管理コンソールから直接編集するか、DB直接更新が必要。**デプロイ結果**: Pi5でデプロイ成功（Run ID `20260228-134834-12062`, `state: success`, `exitCode: 0`）。**実機検証結果**: 管理コンソールでraspi4_kensakuMainとraspi3_signageMakoRoomの場所が正しく表示されることを確認。詳細は [EXEC_PLAN.md](../EXEC_PLAN.md) を参照。
- **ロボドリル01 Pi4追加作業 正本**: [KB-280](./knowledge-base/infrastructure/security.md#kb-280-pi4追加時のkiosk-browserservice起動エラーchromium-browserコマンド未検出) · [client-initial-setup](./guides/client-initial-setup.md)。
- **Tailscale経由VNC接続問題 正本**: [KB-277](./knowledge-base/infrastructure/security.md#kb-277-tailscale経由でのvnc接続問題acl設定不足) · [mac-ssh-access](./guides/mac-ssh-access.md) · [port-security-audit](./security/port-security-audit.md)。
- **クライアント端末管理の重複登録是正 正本**: [KB-278](./knowledge-base/infrastructure/security.md#kb-278-クライアント端末管理の重複登録inventory未解決テンプレキー混入) · [client-initial-setup](./guides/client-initial-setup.md)。
- **Trivy minimatch CVE対応 正本**: [KB-279](./knowledge-base/ci-cd.md#kb-279-trivy脆弱性スキャンでminimatchのcve-2026-2790327904が検出される) · [client-initial-setup](./guides/client-initial-setup.md)。
- **Pi4 kiosk-browser Ansible恒久化 正本**: [KB-281](./knowledge-base/infrastructure/security.md#kb-281-pi4-kiosk-browser対策のansible恒久化と実機デプロイ検証到達不可端末の切り分け含む)。

### 🆕 最新アップデート（2026-02-25）

- **signage-render-worker高メモリ化対策 正本**: [KB-274](./knowledge-base/infrastructure/signage.md#kb-274-signage-render-workerの高メモリ化断続と安定化対応)。

- **加工機点検状況サイネージ レイアウト調整 正本**: [KB-275](./knowledge-base/infrastructure/signage.md#kb-275-加工機点検状況サイネージのレイアウト調整)。

- **✅ 計測機器持出状況サイネージコンテンツの実装とCSVイベント連携・デザイン調整・CI成功・デプロイ完了・実機検証完了**: 計測機器の持出状況をサイネージで可視化する機能を実装。「加工担当部署」の従業員ごとに、本日使用中の計測機器数と名称を表示。**実装内容**: `Employee`テーブルに`section`フィールドを追加し、CSVインポートと従業員編集画面に`section`フィールドを統合。データソースを`Loan`テーブルから`MeasuringInstrumentLoanEvent`テーブル（CSV由来イベント）へ修正。名前正規化とアクティブローン判定ロジックを実装（「持ち出し」イベントから「返却」イベントを除外）。**デザイン調整**: カードの縦寸法を1.5倍に変更（128px → 192px）して計測機器名の表示行数を増加、タイトルの「（点検可視化）」を自動削除、KPIの「対象日」ラベルを削除して日付のみ表示、KPIの対象日を左寄せに変更（左端からパディング14px）。**実装ファイル**: `apps/api/prisma/schema.prisma`（`Employee.section`追加）、`apps/api/src/services/visualization/data-sources/measuring-instrument-loan-inspection/measuring-instrument-loan-inspection-data-source.ts`（CSVイベント連携）、`apps/api/src/services/visualization/renderers/measuring-instrument-loan-inspection/measuring-instrument-loan-inspection-renderer.ts`（レンダラー・デザイン調整）、`apps/web/src/pages/admin/CsvImportPage.tsx`（CSVインポート設定）、`apps/web/src/pages/tools/EmployeesPage.tsx`（従業員編集画面）。**CI実行**: GitHub Actions成功（Run ID `22387437619`）。**デプロイ結果**: Pi5でデプロイ成功（Run ID `20260225-173204-3798`）。**実機検証結果**: Sectionに「加工担当部署」を登録後、サイネージに従業員ごとのカードが表示され、CSVで取得した計測機器持出状況のデータと連携し、本日使用中の計測機器数と名称が正しく表示されることを確認。デザイン調整後、カード高さ1.5倍で計測機器名がより多く表示され、タイトルから「（点検可視化）」が削除され、KPIの日付が左寄せで表示されることを確認。詳細は KB-444（本文未記録） / [knowledge-base/infrastructure/signage.md](./knowledge-base/infrastructure/signage.md) / [knowledge-base/index.md](./knowledge-base/index.md) / [EXEC_PLAN.md](../EXEC_PLAN.md) を参照。

### 🆕 最新アップデート（2026-02-24）

- **CSVダッシュボード重複削除共通化・エラーメール廃棄ポリシー 正本**: [KB-273](./knowledge-base/KB-273-csv-dashboard-dedup-and-error-disposition-commonization.md)。

- **✅ Gmail自動運用プロトコル フェーズ2テスト追加・CI成功・Pi5デプロイ・実機検証完了**: フェーズ2のテスト（GmailUnifiedMailboxFetcher、downloadAllBySubjectPatterns）を追加し、CI成功・Pi5限定デプロイ（Run ID `20260224-084216-12664`）・実機検証を実施。デプロイ時は未commit変更でfail-fastしたためstashで退避して実行。実機はAPI疎通・認証・主要API応答を確認。**解決策1〜4の進捗**は [plans/gmail-auto-protocol-progress.md](./plans/gmail-auto-protocol-progress.md) を参照。詳細は [EXEC_PLAN.md](../EXEC_PLAN.md) を参照。

- **Gmail自動運用プロトコル フェーズ1実機検証 正本**: [KB-216](./knowledge-base/api.md#kb-216-gmail-apiレート制限エラー429の対処方法) · [phase1 verification checklist](./guides/gmail-auto-protocol-phase1-verification.md)。

### 🆕 最新アップデート（2026-02-22）

- **Gmail csvDashboards 10分30件運用 正本**: [KB-272](./knowledge-base/api.md#kb-272-gmail-csvdashboards取得を10分30件運用へ最適化) · [csv-import-export](./guides/csv-import-export.md)。

### 🆕 最新アップデート（2026-02-19）

- **生産スケジュールデータ削除ルール 正本**: [KB-271](./knowledge-base/api.md#kb-271-生産スケジュールデータ削除ルール重複loser即時削除1年超過は保存しない) · [csv-import-export](./guides/csv-import-export.md)。

- **生産スケジュールprogress別テーブル化 正本**: [KB-269](./knowledge-base/api.md#kb-269-生産スケジュールprogress別テーブル化csv取り込み時の上書きリスク回避) · [ADR-20260219](./decisions/ADR-20260219-production-schedule-progress-separation.md)。

### 🆕 最新アップデート（2026-02-18）

- **吊具持出画面の吊具情報表示 正本**: [KB-267](./knowledge-base/frontend.md#kb-267-吊具持出画面に吊具情報表示を追加)。

- **NFCストリーム端末分離 正本**: [KB-266](./knowledge-base/infrastructure/security.md#kb-266-nfcストリーム端末分離の実装完了acl維持横漏れ防止) · [tailscale-policy](./security/tailscale-policy.md) · [nfc-reader-issues](./troubleshooting/nfc-reader-issues.md)。

### 🆕 最新アップデート（2026-02-16）

- **CSV自動取得復旧とcron表示UI改善 正本**: [KB-216](./knowledge-base/api.md#kb-216-gmail-apiレート制限エラー429の対処方法) · [KB-111](./knowledge-base/frontend.md#kb-111-csvインポートスケジュールの表示を人間が読みやすい形式に変更) · [csv-import-export](./guides/csv-import-export.md)。

- **Dropbox証明書ピニング再発対応 正本**: [KB-199](./knowledge-base/infrastructure/backup-restore.md#kb-199-dropbox証明書ピニング検証失敗によるバックアップ500エラー)。

### 🆕 最新アップデート（2026-02-14）

- **加工機点検状況サイネージカードレイアウト 正本**: [KB-262](./knowledge-base/api.md#kb-262-加工機点検状況サイネージのカードレイアウト変更と背景色改善) · [KB-263](./knowledge-base/infrastructure/ansible-deployment.md#kb-263-pi5のみデプロイ時にメンテナンスフラグが残存する問題)。

- **✅ HTML↔SVG整合プレビューシステム実装完了・CI成功・デプロイ完了・実機検証開始**: 事前打ち合わせ（HTMLデザイン）と実機表示（SVG→JPEG）の差異要因を解消し、同一MD3トークンからHTML/CSS変数・SVG・SPLITペイン・複合サイネージプレビューを生成するシステムを構築。**実装内容**: MD3トークン→CSS変数アダプタ（`md3-css.ts`）、SVGチップ/バッジプリミティブ（`svg-primitives.ts`）、サイネージSPLITペイン幾何計算の抽出（`signage-layout-math.ts`）、デザインプレビュー生成スクリプト（`design-preview.ts`、`pnpm --filter @raspi-system/api design:preview`で実行）、未点検加工機レンダラーのチッププリミティブ適用（丸角+padding）。**トラブルシューティング**: CI初回実行で`design-preview.ts`がビルド対象に含まれビルドエラーが発生。`tsconfig.build.json`の`exclude`に追加して解決。デプロイ時に環境変数検証で一時的なエラーが発生したが、最終的にはデプロイ成功（KB-261参照）。**CI実行**: GitHub Actions Run ID `22011599165` 成功（全ジョブ成功）。**デプロイ結果**: Pi5でデプロイ成功（runId `20260214-143340-30468`, `ok=108`, `changed=5`, `failed=1`（環境変数検証エラー）だが最終的には成功、コードは正常に反映）。**実機検証結果**: APIヘルスチェック（`status: ok`）、Pi5生成画像とPi3キャッシュ画像のSHA256一致確認、Pi3サービス稼働確認（`signage-lite.service` / `signage-lite-update.timer` ともに `active`）、Pi5画像更新確認（約30秒間隔で更新）。詳細は [design/preview-workflow.md](./design/preview-workflow.md) 、トラブルシューティングは [knowledge-base/infrastructure/ansible-deployment.md#kb-261](./knowledge-base/infrastructure/ansible-deployment.md#kb-261-デプロイ時の環境変数検証エラー一時的な失敗だが最終的には成功) を参照。

- **✅ サイネージ/可視化SVGの共通デザイン仕様（Material Design 3 ダーク）を導入・デプロイ完了・実機検証開始**: 可視化レンダラーとCSVダッシュボードSVGテンプレの色・タイポグラフィ等をトークン化し、ハードコード分散を解消する方針を採用。トークンは `apps/api/src/services/visualization/renderers/_design-system/md3.ts` に集約。**トラブルシューティング**: デプロイ後にJWT秘密鍵が弱い値へフォールバックしてAPIが再起動ループする事象を確認し、Ansible側で`apps/api/.env`と`infrastructure/docker/.env`の両方に強いJWT秘密鍵が維持されるガードを追加して復旧。**CI実行**: GitHub Actions Run ID `22008450345`（JWT秘密鍵永続化ガード）、`22009259380`（ドキュメント更新）成功。**デプロイ結果**: Pi5でデプロイ成功（runId `20260214-105025-14108`, `ok=111`, `changed=4`, `failed=0`）。**実機検証結果**: APIヘルスチェック（`status: ok`）、サイネージ配信（`GET /api/signage/content` → `200`）、Pi3実機（`signage-lite.service` と `signage-lite-update.timer` が稼働、`/run/signage/current.jpg` が更新され続けていることを確認）。意思決定は [decisions/ADR-20260214-signage-design-system-md3.md](./decisions/ADR-20260214-signage-design-system-md3.md) 、移行チェックリストは [plans/signage-md3-design-system-migration.md](./plans/signage-md3-design-system-migration.md) 、JWT秘密鍵の詳細説明と運用上の注意点は [guides/deployment.md](archive/deployments/legacy-operator-guide-through-2026-07.md#本番セキュリティ設定2026-02-13追加) と [knowledge-base/infrastructure/ansible-deployment.md#kb-260](./knowledge-base/infrastructure/ansible-deployment.md#kb-260-デプロイ後にapiが再起動ループするjwt秘密鍵が弱い値で上書きされる) を参照。

### 🆕 最新アップデート（2026-02-13）

- **コード品質改善フェーズ4第五弾 + coverage B対応 正本**: [KB-258](./knowledge-base/api.md#kb-258-コード品質改善フェーズ2ratchet-型安全化lint抑制削減契約型拡張)。

- **加工機点検状況サイネージ点検結果セル背景色 正本**: [KB-256](./knowledge-base/api.md#kb-256-加工機点検状況サイネージの集計一致と2列表示最適化未点検は終端)。

### 🆕 最新アップデート（2026-02-12）

- **コード品質改善フェーズ4第四弾 正本**: [KB-258](./knowledge-base/api.md#kb-258-コード品質改善フェーズ2ratchet-型安全化lint抑制削減契約型拡張)。

- **コード品質改善フェーズ4第三弾 正本**: [KB-258](./knowledge-base/api.md#kb-258-コード品質改善フェーズ2ratchet-型安全化lint抑制削減契約型拡張)。

- **コード品質改善フェーズ4第二弾 正本**: [KB-258](./knowledge-base/api.md#kb-258-コード品質改善フェーズ2ratchet-型安全化lint抑制削減契約型拡張)。

- **コード品質改善フェーズ4第一弾 正本**: [KB-258](./knowledge-base/api.md#kb-258-コード品質改善フェーズ2ratchet-型安全化lint抑制削減契約型拡張)。

- **加工機点検状況サイネージ集計一致・2列表示 正本**: [KB-256](./knowledge-base/api.md#kb-256-加工機点検状況サイネージの集計一致と2列表示最適化未点検は終端)。

### 🆕 最新アップデート（2026-02-11）

- **`/api/kiosk`・`/api/clients` ルート分割 正本**: [KB-255](./knowledge-base/api.md#kb-255-apikiosk-と-apiclients-のルート分割サービス層抽出互換維持での実機検証)。

- **生産スケジュール資源CDボタン遅延・式インデックス 正本**: [KB-248](./knowledge-base/api.md#kb-248-生産スケジュール資源cdボタン表示の遅延問題式インデックス追加による高速化) · [ADR-20260211](./decisions/ADR-20260211-production-schedule-expression-indexes.md)。

### 🆕 最新アップデート（2026-02-10）

- **✅ クライアント端末の表示名編集機能実装・デプロイ完了・実機検証完了**: 管理コンソールでクライアント端末名を編集可能にし、`status-agent`や`heartbeat`による自動上書きを防止する機能を実装。**実装内容**: `ClientDevice.name`を「表示名（手動編集）」として定義し、`POST /api/clients/status`と`POST /api/clients/heartbeat`の`update`処理から`name`更新を除去（`create`時のみ初期値としてhostnameを使用）。`PUT /api/clients/:id`に`name`更新機能を追加（Zodスキーマで100文字以内・空文字列不可・trim処理）。管理画面`ClientsPage.tsx`で名前をインライン編集可能に（`Input`コンポーネント、バリデーション、エラーメッセージ表示）。統合テストで`name`上書きが起きないこと、`PUT`で更新できることを固定。**デプロイ**: Pi5でデプロイ成功（Run ID: 20260210-211119-16770, ok=111, changed=4, failed=0）。**実機検証**: 管理画面で名前フィールドが編集可能であることを確認、名前変更後、他の端末（Pi4/Pi3）でも反映されることを確認、ビデオ通話画面、履歴画面、Slack通知など、すべての機能が正常に動作することを確認。詳細は [knowledge-base/api.md#kb-206](./knowledge-base/api.md#kb-206-クライアント表示名を-status-agent-が上書きする問題) / [investigation/kiosk-client-status-investigation.md](./investigation/kiosk-client-status-investigation.md) / [api/overview.md](./api/overview.md) / [EXEC_PLAN.md](../EXEC_PLAN.md) を参照。

- **✅ 生産スケジュール登録製番削除ボタンの応答性問題とポーリング間隔最適化・デプロイ完了**: 生産スケジュール画面で、登録製番ボタン右上の×削除ボタンの応答性が若干落ちた気がするという報告を受け、調査・修正を実施。**原因**: KB-242で実装した完未完判定機能（`useKioskProductionScheduleHistoryProgress()`）が4秒ごとにポーリングを実行し、最大400行の巨大テーブルを含む`ProductionSchedulePage`が頻繁に再レンダーされていた。React Queryの`refetchInterval`はデータが同じでも`isFetching`が変動し、ページ全体の再レンダーが発生しやすい。**修正内容**: `useKioskProductionScheduleHistoryProgress()`の`refetchInterval`を`4000`→`30000`（30秒）に変更。`useKioskProductionScheduleSearchState()`と`useKioskProductionScheduleSearchHistory()`は4秒のまま維持（端末間同期の速さを維持）。完未完表示の更新間隔は最大30秒の遅延となるが、応答性改善を優先。**デプロイ**: Pi4キオスクにデプロイ成功（Run ID: 20260210-175259-15669, ok=91, changed=9, failed=0）。詳細は [knowledge-base/frontend.md#kb-247](./knowledge-base/frontend.md#kb-247-生産スケジュール登録製番削除ボタンの応答性問題とポーリング間隔最適化) / [EXEC_PLAN.md](../EXEC_PLAN.md) を参照。

- **✅ Gmailゴミ箱自動削除機能（深夜バッチ）実装・CI成功・デプロイ完了**: CSVダッシュボード取り込みで処理済みメールをゴミ箱へ移動した後、自動的に削除する機能を実装。**実装内容**: `GmailApiClient`にラベル管理機能（`findLabelIdByName`、`ensureLabel`）を追加し、`trashMessage`メソッドでゴミ箱移動前に`rps_processed`ラベルを付与。`cleanupProcessedTrash`メソッドでゴミ箱内の処理済みメール（`label:TRASH label:rps_processed older_than:30m`）を検索して完全削除。`GmailTrashCleanupService`と`GmailTrashCleanupScheduler`を新設し、`node-cron`で深夜（デフォルト: 3:00 JST）に1日1回実行。環境変数（`GMAIL_TRASH_CLEANUP_ENABLED`、`GMAIL_TRASH_CLEANUP_CRON`、`GMAIL_TRASH_CLEANUP_LABEL`、`GMAIL_TRASH_CLEANUP_MIN_AGE`）で動作を制御可能。**デプロイ**: Pi5でデプロイ成功（Run ID: 20260210-173239-17094, ok=111, changed=4, failed=0）。詳細は [knowledge-base/api.md#kb-246](./knowledge-base/api.md#kb-246-gmailゴミ箱自動削除機能深夜バッチ) / [guides/gmail-setup-guide.md](./guides/gmail-setup-guide.md#4-ゴミ箱自動削除深夜1回) / [EXEC_PLAN.md](../EXEC_PLAN.md) を参照。

- **WebRTC映像不安定・エラーダイアログ改善 正本**: [KB-243](./knowledge-base/frontend.md#kb-243-webrtcビデオ通話の映像不安定問題とエラーダイアログ改善) · [webrtc-verification](./guides/webrtc-verification.md#9-映像不安定問題の修正とエラーダイアログ改善2026-02-10実装)。

- **✅ Pi4キオスクの備考欄に日本語入力切り替え注釈修正・現在モード表示削除・IBus設定永続化・メンテナンスフラグ自動クリア修正・デプロイ成功・実機検証完了**: Pi4キオスクの備考欄で日本語入力が可能になったが、全画面表示のためシステムレベルのIMEインジケーターが見えない問題を解決。**実装内容**: 切り替え方法の注釈を「Ctrl+Space または Alt+`（半角/全角）」→「全角半角キー」に修正（実機動作に合わせて変更）。現在モード表示（「あ 日本語」「A 英字」）を削除（入力中のみ表示され、確定後は日本語入力モードでも「A 英字」に戻る不正確な動作のため）。IBus設定の永続化も実装（`kiosk/tasks/main.yml`にIBus設定タスクを追加、`engines-order`を`['xkb:jp::jpn', 'mozc-jp']`に設定、`hotkey triggers`を`['<Control>space']`に設定）。Pi4再起動ボタンのエラーハンドリング改善も実施。**メンテナンスフラグ自動クリア修正**: `deploy-staged.yml`の`post_tasks`を修正し、Pi4のみのデプロイ時もメンテナンスフラグが自動的にクリアされるように改善。**デプロイ**: Pi5とPi4でデプロイ成功（Run ID: 20260210-131708-15247）。**実機検証**: 全角半角キーの単独押しで日本語入力モードが切り替わることを確認、注釈文が実機動作と一致することを確認、現在モード表示削除により混乱が解消されたことを確認、IBus設定とメンテナンスフラグ自動クリアを確認。詳細は [knowledge-base/frontend.md#kb-244](./knowledge-base/frontend.md#kb-244-pi4キオスクの備考欄に日本語入力状態インジケーターを追加) / KB-245（本文欠落） を参照。

- **Pi4キオスク日本語入力モード切替・IBus設定改善 正本**: [KB-276](./knowledge-base/frontend.md#kb-276-pi4キオスクの日本語入力モード切替問題とibus設定改善) · [ADR-20260228](./decisions/ADR-20260228-ibus-kiosk-multilayer-suppression.md)。

- **✅ 製造order番号繰り上がりルール実装・デプロイ成功・実機検証完了**: 生産スケジュールCSVダッシュボードで、同一キー（`FSEIBAN + FHINCD + FSIGENCD + FKOJUN`）で`ProductNo`が複数ある場合、数字が大きい方のみを有効とするルールを実装。**実装内容**: `row-resolver`モジュールを新設し、取り込み時（`CsvDashboardIngestor`）と表示時（`/kiosk/production-schedule`、`SeibanProgressService`）の両方で重複除去を適用。SQLフィルタ（`buildMaxProductNoWinnerCondition`）とTypeScript関数（`resolveToMaxProductNoPerLogicalKey`）の両方を提供し、疎結合・再利用可能な設計に。**トラブルシューティング**: テスト失敗（ProductNoの文字列比較→数値比較に修正）、SQL正規表現エラー（`\d`→`[0-9]`に修正）、TypeScriptビルドエラー（型定義の明示追加）を解決。**デプロイ**: Pi5でデプロイ成功（Run ID: 20260210-094542-30489）。**実機検証**: 同一キーで`ProductNo`が複数ある場合、数字が大きい方のみが表示されることを確認、重複除去機能が正常動作。詳細は [knowledge-base/api.md#kb-201](./knowledge-base/api.md#kb-201-生産スケジュールcsvダッシュボードの差分ロジック改善とバリデーション追加) / [guides/csv-import-export.md](./guides/csv-import-export.md) を参照。

- **生産スケジュール登録製番削除ボタン進捗連動UI 正本**: [KB-242 frontend](./knowledge-base/frontend.md#kb-242-生産スケジュール登録製番削除ボタンの進捗連動ui改善) · [KB-242 API](./knowledge-base/api.md#kb-242-history-progressエンドポイント追加と製番進捗集計サービス) · [production-schedule-kiosk ExecPlan](./plans/production-schedule-kiosk-execplan.md)。

### 🆕 最新アップデート（2026-02-09）

- **✅ WebRTCビデオ通話の常時接続と着信自動切り替え機能実装・デプロイ成功・実機検証完了**: Pi4が`/kiosk/*`や`/signage`表示中でもシグナリング接続を維持し、着信時に自動的に`/kiosk/call`へ切り替わる機能を実装。**実装内容**: `WebRTCCallProvider`（React Context）を作成し、`CallAutoSwitchLayout`経由で`/kiosk/*`と`/signage`の全ルートに適用。着信時（`callState === 'incoming'`）に現在のパスを`sessionStorage`に保存し、`/kiosk/call`へ自動遷移。通話終了時（`callState === 'idle' || 'ended'`）に元のパスへ自動復帰。Pi3の通話対象除外機能を実装（`WEBRTC_CALL_EXCLUDE_CLIENT_IDS`環境変数で除外フィルタ適用）。**CI実行**: 全ジョブ（lint-and-test, e2e-smoke, docker-build, e2e-tests）成功。**デプロイ結果**: Pi5とPi4でデプロイ成功（`failed=0`）。**APIレベルでの動作確認**: 発信先一覧APIが正常に動作し、Pi3が除外されることを確認。**実機検証結果**: MacからPi4への通話が正常に動作することを確認（音声・ビデオ双方向通信）、着信時に自動的に`/kiosk/call`へ切り替わることを確認、通話終了後に元の画面へ自動復帰することを確認。詳細は [knowledge-base/frontend.md#kb-241](./knowledge-base/frontend.md#kb-241-webrtcビデオ通話の常時接続と着信自動切り替え機能実装) / [guides/webrtc-verification.md](./guides/webrtc-verification.md) を参照。

### 🆕 最新アップデート（2026-02-08）

- **モーダル共通化・アクセシビリティ標準化・E2E安定化 正本**: [KB-240](./knowledge-base/frontend.md#kb-240-モーダル共通化アクセシビリティ標準化e2eテスト安定化)。

- **キオスクヘッダーUI改善・React Portalモーダル位置修正 正本**: [KB-239](./knowledge-base/frontend.md#kb-239-キオスクヘッダーのデザイン変更とモーダル表示位置問題の解決react-portal導入)。

- **Pi3 signage-lite xsetエラーハンドリング・サービス再起動検証 正本**: [KB-236](./knowledge-base/infrastructure/signage.md#kb-236-pi3-signage-liteserviceのxsetエラーによる起動失敗と再起動ループ) · [KB-234](./knowledge-base/infrastructure/ansible-deployment-performance.md#kb-234-ansibleデプロイが遅い段階展開重複タスク計測欠如の整理と暫定対策)。

### 🆕 最新アップデート（2026-02-07）

- **Pi3 signage-lite xset起動失敗・再起動ループ修正 正本**: [KB-236](./knowledge-base/infrastructure/signage.md#kb-236-pi3-signage-liteserviceのxsetエラーによる起動失敗と再起動ループ)。

- **全並行デプロイ・メンテナンスフラグ早期解除検証 正本**: [KB-234](./knowledge-base/infrastructure/ansible-deployment-performance.md#kb-234-ansibleデプロイが遅い段階展開重複タスク計測欠如の整理と暫定対策)。

- **Trivy cronスキップ・パッケージインストールスキップ最適化 正本**: [KB-234](./knowledge-base/infrastructure/ansible-deployment-performance.md#kb-234-ansibleデプロイが遅い段階展開重複タスク計測欠如の整理と暫定対策)。

- **apt cache最適化（cache_valid_time適用）正本**: [KB-234](./knowledge-base/infrastructure/ansible-deployment-performance.md#kb-234-ansibleデプロイが遅い段階展開重複タスク計測欠如の整理と暫定対策)。

- **Docker build最適化（変更ファイルに基づくbuild判定）正本**: [KB-235](./knowledge-base/infrastructure/ansible-deployment.md#kb-235-docker-build最適化変更ファイルに基づくbuild判定) · [KB-234](./knowledge-base/infrastructure/ansible-deployment-performance.md#kb-234-ansibleデプロイが遅い段階展開重複タスク計測欠如の整理と暫定対策)。

- **Ansibleデプロイ性能調査・段階展開/並行化/重複タスク排除 正本**: [KB-234](./knowledge-base/infrastructure/ansible-deployment-performance.md#kb-234-ansibleデプロイが遅い段階展開重複タスク計測欠如の整理と暫定対策)。

### 🆕 最新アップデート（2026-02-06）

- **サイネージ未完部品表示ロジック改善 正本**: [KB-232](./knowledge-base/infrastructure/signage.md#kb-232-サイネージ未完部品表示ロジック改善表示制御正規化動的レイアウト) · [production-schedule-signage](./guides/production-schedule-signage.md)。

- **Pi5デプロイ sudo パスワード問題 正本**: [KB-233](./knowledge-base/infrastructure/ansible-deployment.md#kb-233-デプロイ時のsudoパスワード問題ansible_connection-localでもmac側から実行される場合) · [deployment guide](./guides/deployment.md)。

- **生産スケジュール登録製番上限8→20・サイネージ高さ最適化 正本**: [KB-231 API](./knowledge-base/api.md#kb-231-生産スケジュール登録製番上限の拡張8件20件とサイネージアイテム高さの最適化) · [KB-231 signage](./knowledge-base/infrastructure/signage.md#kb-231-生産スケジュールサイネージアイテム高さの最適化20件表示対応)。

- **Gmail認証切れSlack通知・実機回復 正本**: [KB-229](./knowledge-base/api.md#kb-229-gmail認証切れ時のslack通知機能追加) · [KB-230](./knowledge-base/api.md#kb-230-gmail認証切れの実機調査と回復) · [Slack guide](./guides/slack-webhook-setup.md#gmail認証切れ通知機能2026-02-06実装)。

### 🆕 最新アップデート（2026-02-03）

- **Fastify v5移行・CIゲート復帰 正本**: [KB-227](./knowledge-base/ci-cd.md#kb-227-pnpm-audit-のhighでciが失敗するfastify脆弱性--fastify-v5移行の影響範囲調査) · [KB-087](./knowledge-base/infrastructure/signage.md#kb-087-pi3-status-agenttimer-再起動時のsudoタイムアウト) · [KB-216](./knowledge-base/infrastructure/ansible-deployment.md#kb-216-pi3デプロイ時のpost_tasksでunreachable1が発生するがサービスは正常動作している)。

### 🆕 最新アップデート（2026-02-02）

- **キオスク入力フィールド保護ルール 正本**: [KB-225 frontend](./knowledge-base/frontend.md#kb-225-キオスク入力フィールド保護ルールの実装と実機検証) · [KB-225 investigation](./knowledge-base/kiosk-input-protection-investigation.md)。

### 🆕 最新アップデート（2026-01-31）

- **Pi4メンテナンス画面・SSH接続失敗・Git権限問題 正本**: [KB-183](./knowledge-base/infrastructure/ansible-deployment.md#kb-183-pi4デプロイ時のキオスクメンテナンス画面表示機能の実装) · [KB-218](./knowledge-base/infrastructure/ansible-deployment.md#kb-218-ssh接続失敗の原因-fail2banによるip-ban存在しないユーザーでの認証試行) · [KB-219](./knowledge-base/infrastructure/ansible-deployment.md#kb-219-pi5のgit権限問題-gitディレクトリがroot所有でデタッチ実行が失敗) · [deployment](./guides/deployment.md) · [mac-ssh-access](./guides/mac-ssh-access.md)。

- **サイネージ可視化ダッシュボード・Docker再ビルド確実化 正本**: [KB-445](./knowledge-base/infrastructure/ansible-deployment.md#kb-445-デプロイプロセスのコード変更検知とdocker再ビルド確実化) · [signage module](./modules/signage/README.md) · [deployment](./guides/deployment.md)。

- **Pi5ストレージメンテナンス追調査 正本**: [KB-130](./knowledge-base/infrastructure/miscellaneous.md#kb-130-pi5のストレージ使用量が異常に高い問題docker-build-cacheとsignage-rendered履歴画像の削除) · [operation manual](./guides/operation-manual.md)。

### 🆕 最新アップデート（2026-01-30）

- **Tailscale主運用・Pi3 post_tasks 一時到達不能 正本**: [ADR-20260130](./decisions/ADR-20260130-tailscale-primary-operations.md) · [KB-216](./knowledge-base/infrastructure/ansible-deployment.md#kb-216-pi3デプロイ時のpost_tasksでunreachable1が発生するがサービスは正常動作している) · [deployment](./guides/deployment.md)。

### 🆕 最新アップデート（2026-01-29）

- **Gmail OAuth 7日制限対応 正本**: [KB-215](./knowledge-base/api.md#kb-215-gmail-oauthリフレッシュトークンの7日間制限問題未検証アプリ) · [gmail setup](./guides/gmail-setup-guide.md)。

- **デプロイ整備・全デバイス検証 正本**: [KB-200](./knowledge-base/infrastructure/ansible-deployment.md#kb-200-デプロイ標準手順のfail-fastチェック追加とデタッチ実行ログ追尾機能) · [deployment](./guides/deployment.md)。

- **キオスク持出タブ 持出中一覧共有 正本**: [KB-211](./knowledge-base/frontend.md#kb-211-キオスク持出タブの持出中アイテムが端末間で共有されない問題) · [tools API](./modules/tools/api.md)。

### 🆕 最新アップデート（2026-01-28）

- **セキュリティ評価実機検証・ルーター露出評価 正本**: [evaluation report](./security/evaluation-report.md) · [production verification guide](./security/evidence/production-verification-guide.md)。

### 🆕 最新アップデート（2026-01-28）

- **生産スケジュール検索登録製番 共有状態回帰修正 正本**: [KB-210](./knowledge-base/api.md#kb-210-生産スケジュール検索登録製番の端末間共有ができなくなっていた問題の修正) · [production schedule plan](./plans/production-schedule-kiosk-execplan.md)。

### 🆕 最新アップデート（2026-01-22）

- **デプロイDB整合性ゲート 正本**: [KB-191](./knowledge-base/infrastructure/ansible-deployment.md#kb-191-デプロイは成功したのにdbが古いテーブル不存在) · [deployment](./guides/deployment.md)。

### 🆕 最新アップデート（2026-01-24）

- **backup.json 旧キー自動削除 正本**: [KB-196](./knowledge-base/infrastructure/backup-restore.md#kb-196-旧キー自動削除機能の実装backupjson保存時の自動クリーンアップ) · [KB-168](./knowledge-base/infrastructure/backup-restore.md#kb-168-旧キーと新構造の衝突問題と解決方法)。

### 🆕 最新アップデート（2026-01-23）

- **スケジュール自動実行バックアップ履歴 正本**: [KB-194](./knowledge-base/infrastructure/backup-restore.md#kb-194-スケジュール自動実行時にバックアップ履歴が記録されない問題) · [backup-and-restore](./guides/backup-and-restore.md)。

- **Dropbox 409 パス不正 正本**: [KB-195](./knowledge-base/infrastructure/backup-restore.md#kb-195-dropbox-409-conflictエラーlabelサニタイズ未実施によるパス不正) · [investigation](./archive/guides/backup-dropbox-status-investigation.md) · [results](./archive/guides/backup-dropbox-status-investigation-results.md)。

- **管理コンソール サイネージプレビュー 正本**: [KB-192](./knowledge-base/frontend.md#kb-192-管理コンソールのサイネージプレビュー機能実装とjwt認証問題) · [modules/signage](./modules/signage/README.md)。

- **CSVインポートスケジュール間隔設定 正本**: [KB-191](./knowledge-base/api.md#kb-191-csvインポートスケジュールの間隔設定機能実装10分ごと等の細かい頻度設定) · [csv-import-export](./guides/csv-import-export.md)。

- **CSVダッシュボード列幅計算改善 正本**: [KB-193](./knowledge-base/infrastructure/signage.md#kb-193-csvダッシュボードの列幅計算改善フォントサイズ反映全行考慮列名考慮) · [modules/signage](./modules/signage/README.md)。

### 🆕 最新アップデート（2026-01-26）

- **生産スケジュール性能・検索改善 正本**: [KB-205 API](./knowledge-base/api.md#kb-205-生産スケジュール画面のパフォーマンス最適化と検索機能改善api側) · [KB-206 frontend](./knowledge-base/frontend.md#kb-206-生産スケジュール画面のパフォーマンス最適化と検索機能改善フロントエンド側) · [csv-import-export](./guides/csv-import-export.md)。

### 🆕 最新アップデート（2026-01-27）

- **生産スケジュールUI検索改善 正本**: [KB-207](./knowledge-base/frontend.md#kb-207-生産スケジュールui改善チェック配色or検索ソフトキーボード) · [csv-import-export](./guides/csv-import-export.md)。

- **生産スケジュール資源CD・加工順序・検索同期 正本**: [KB-208 frontend](./knowledge-base/frontend.md#kb-208-生産スケジュールui改良資源cdフィルタ加工順序割当検索状態同期and検索) · [KB-208 API](./knowledge-base/api.md#kb-208-生産スケジュールapi拡張資源cdフィルタ加工順序割当検索状態同期and検索) · [csv-import-export](./guides/csv-import-export.md)。

- **生産スケジュール行別備考 正本**: [KB-212 frontend](./knowledge-base/frontend.md#kb-212-生産スケジュール行ごとの備考欄追加機能) · [KB-212 API](./knowledge-base/api.md#kb-212-生産スケジュール行ごとの備考欄追加機能) · [csv-import-export](./guides/csv-import-export.md)。

- **CSVインポート実行競合・FSEIBAN検証 正本**: [KB-201](./knowledge-base/api.md#kb-201-生産スケジュールcsvダッシュボードの差分ロジック改善とバリデーション追加) · [KB-204](./knowledge-base/frontend.md#kb-204-csvインポートスケジュール実行ボタンの競合防止と409エラーハンドリング) · [csv-import-export](./guides/csv-import-export.md)。

### 🆕 最新アップデート（2026-01-26）

- **生産スケジュール機能改良 正本**: [KB-201](./knowledge-base/api.md#kb-201-生産スケジュールcsvダッシュボードの差分ロジック改善とバリデーション追加) · [KB-202](./knowledge-base/frontend.md#kb-202-生産スケジュールキオスクページの列名変更とfseiban全文表示) · [KB-203](./knowledge-base/infrastructure/ansible-deployment.md#kb-203-本番環境でのprisma-db-seed失敗と直接sql更新) · [production-schedule plan](./plans/production-schedule-kiosk-execplan.md) · [csv-import-export](./guides/csv-import-export.md)。
- **CSV取り込み統合設定 正本**: [csv-import-export](./guides/csv-import-export.md)。

### 🆕 最新アップデート（2026-01-XX）

- **生産スケジュールキオスク初期実装 正本**: [KB-184](./knowledge-base/frontend.md#kb-184-生産スケジュールキオスクページ実装と完了ボタンのグレーアウトトグル機能) · [KB-185](./knowledge-base/api.md#kb-185-csvダッシュボードのgmailsubjectpattern設定ui改善) · [KB-186](./knowledge-base/api.md#kb-186-csvimportsubjectpatternモデル追加による設計統一マスターデータインポートの件名パターンdb化) · [production-schedule plan](./plans/production-schedule-kiosk-execplan.md) · [csv-import-export](./guides/csv-import-export.md)。

### 🆕 最新アップデート（2026-01-19）

- **Pi4デプロイ時キオスクメンテナンス画面 正本**: [KB-183](./knowledge-base/infrastructure/ansible-deployment.md#kb-183-pi4デプロイ時のキオスクメンテナンス画面表示機能の実装) · [deployment](./guides/deployment.md)。

- **Pi4デプロイ安定化検証 正本**: [KB-182](./knowledge-base/infrastructure/ansible-deployment.md#kb-182-pi4デプロイ検証結果デプロイ安定化機能の動作確認) · [deployment](./guides/deployment.md)。

- **Dropboxピニング・バックアップ対象・UI表示 正本**: KB-179（本文欠落） · KB-180（本文欠落） · KB-181（本文欠落） · [backup-and-restore](./guides/backup-and-restore.md)。

- **セキュリティ評価・ログ秘匿 正本**: [evaluation report](./security/evaluation-report.md) · [log redaction](./security/log-redaction-implementation.md) · [urgent measures](./security/urgent-security-measures.md) · [KB-178](./knowledge-base/infrastructure/security.md#kb-178-ログの機密情報保護実装x-client-keyのredacted置換) · [presentation](./presentations/security-measures-presentation.md)。

### 🆕 最新アップデート（2026-01-18）

- **デプロイ安定化恒久対策 正本**: [KB-176](./knowledge-base/infrastructure/ansible-deployment.md#kb-176-slack通知チャンネル分離のデプロイトラブルシューティング環境変数反映問題)。

- **Slack通知チャンネル分離 正本**: [KB-176](./knowledge-base/infrastructure/ansible-deployment.md#kb-176-slack通知チャンネル分離のデプロイトラブルシューティング環境変数反映問題) · [slack-webhook-setup](./guides/slack-webhook-setup.md) · [deployment](archive/deployments/legacy-operator-guide-through-2026-07.md#slack通知のチャンネル分離2026-01-18実装)。

- **Alerts Platform Phase2 DB中心運用 正本**: [KB-175](./knowledge-base/infrastructure/ansible-deployment.md#kb-175-alerts-platform-phase2完全移行db中心運用の実機検証完了) · [local-alerts](./guides/local-alerts.md) · [alerts-platform-phase2](./plans/alerts-platform-phase2.md)。

- **Alerts Platform Phase2 Dispatcher 正本**: [KB-174](./knowledge-base/infrastructure/ansible-deployment.md#kb-174-alerts-platform-phase2後続実装db版dispatcher--dedupe--retrybackoffの実機検証完了) · [local-alerts](./guides/local-alerts.md) · [alerts-platform-phase2](./plans/alerts-platform-phase2.md)。

- **Alerts Platform Phase2 DB取り込み 正本**: [KB-173](./knowledge-base/infrastructure/ansible-deployment.md#kb-173-alerts-platform-phase2のdb取り込み実装と空ファイル処理の改善) · [local-alerts](./guides/local-alerts.md) · [alerts-platform-phase2](./plans/alerts-platform-phase2.md)。

- **Alerts Dispatcher Phase 1 正本**: [KB-172](./knowledge-base/infrastructure/ansible-deployment.md#kb-172-デプロイ安定化機能の実装プリフライトロックリソースガードリトライタイムアウト) · [local-alerts](./guides/local-alerts.md) · [alerts-platform-phase2](./plans/alerts-platform-phase2.md)。

- **デプロイ安定化機能 正本**: [KB-172](./knowledge-base/infrastructure/ansible-deployment.md#kb-172-デプロイ安定化機能の実装プリフライトロックリソースガードリトライタイムアウト) · [deployment](archive/deployments/legacy-operator-guide-through-2026-07.md#デプロイ安定化機能2026-01-17実装) · [deploy-stability plan](./plans/deploy-stability-execplan.md)。
- **Pi5 Blue/Greenデプロイ Phase 3（明示 opt-in・本番bootstrap待ち）**: [Runbook](./runbooks/deploy-status-recovery.md) · [ExecPlan](./plans/pi5-blue-green-phase3.md)。
- **最小停止デプロイ Milestone 1**: [端末別ローリング更新 ExecPlan](./plans/minimal-downtime-deployment-milestone1.md)。

### 🆕 最新アップデート（2026-01-16）

- **WebRTC通話クライアント識別設定 正本**: [KB-171](./knowledge-base/frontend.md#kb-171-webrtcビデオ通話機能が動作しないkioskcallpageでのclientkeyclientid未設定)。

### 🆕 最新アップデート（2026-01-16）

- **サイネージ端末デバイスタイプ汎用化 正本**: [KB-170](./knowledge-base/infrastructure/signage.md#kb-170-デバイスタイプ汎用化による将来クライアント拡張対応) · [deployment](archive/deployments/legacy-operator-guide-through-2026-07.md#新しいサイネージ端末デバイスタイプの追加手順)。

- **Pi3デプロイ信頼性向上 正本**: [KB-169](./knowledge-base/infrastructure/signage.md#kb-169-pi3デプロイ時のlightdm停止によるメモリ確保と自動再起動) · [deployment](./guides/deployment.md)。

### 🆕 最新アップデート（2025-12-31）

- **CSVインポートUI・単一データタイプ対応 正本**: [API KB-117](./knowledge-base/api.md#kb-117-csvインポートapiの単一データタイプ対応エンドポイント追加) · [frontend KB-117](./knowledge-base/frontend.md#kb-117-csvインポートuiの4フォーム分割実装) · [csv-import-export](./guides/csv-import-export.md)。

- **CSV従業員フォーマット仕様 正本**: [csv-import-export](./guides/csv-import-export.md#従業員csvemployeescsv) · [verification](./guides/verification-checklist.md#6-csvフォーマット仕様実装の検証2025-12-31)。

### 🆕 最新アップデート（2025-12-30）

- **CSVインポート実機検証・スケジュールUI 正本**: [frontend KB-116](./knowledge-base/frontend.md#kb-116-csvインポートスケジュールページのフォーム状態管理改善) · [API KB-116](./knowledge-base/api.md#kb-116-csvインポート手動実行時のリトライスキップ機能) · [csv-import-export](./guides/csv-import-export.md)。

### 🆕 最新アップデート（2026-01-15）

- **backup.json保護・復元手順 正本**: [KB-163](./knowledge-base/infrastructure/backup-restore.md#kb-163-git-cleanによるbackupjson削除問題再発) · [KB-164](./knowledge-base/infrastructure/backup-restore.md#kb-164-git-clean設計の根本的改善gitignoreによる一元管理) · [KB-165](./knowledge-base/infrastructure/backup-restore.md#kb-165-dropboxからのbackupjson復元方法) · [KB-166](./knowledge-base/infrastructure/backup-restore.md#kb-166-gmail-oauth設定の復元方法) · [KB-167](./knowledge-base/infrastructure/backup-restore.md#kb-167-gmail-oauthルートの新構造対応修正) · [KB-168](./knowledge-base/infrastructure/backup-restore.md#kb-168-旧キーと新構造の衝突問題と解決方法)。

### 🆕 最新アップデート（2026-01-14）

- **トークプラザ別拠点構成の廃止 正本**: [KB-159](./knowledge-base/infrastructure/ansible-deployment.md#kb-159-トークプラザ工場へのマルチサイト対応実装inventory分離プレフィックス命名規則) · [KB-160](./knowledge-base/infrastructure/ansible-deployment.md#kb-160-デプロイスクリプトのinventory引数必須化誤デプロイ防止) · [KB-161](./knowledge-base/infrastructure/backup-restore.md#kb-161-dropbox-basepathの分離対応拠点別フォルダ分離) · [KB-162](./knowledge-base/infrastructure/ansible-deployment.md#kb-162-デプロイスクリプトのinventoryplaybookパス相対パス修正pi5上での実行時) · [deployment](./guides/deployment.md)。

### 🆕 最新アップデート（2026-01-09）

- **Mac/Pi3 status-agent復旧 正本**: [KB-157](./knowledge-base/infrastructure/ansible-deployment.md#kb-157-pi3のstatus-agenttimerが無効化されていた問題) · [KB-158](./knowledge-base/infrastructure/miscellaneous.md#kb-158-macのstatus-agent未設定問題とmacos対応) · [status-agent](./guides/status-agent.md)。

- **サイネージ複数スケジュール順番切替 正本**: [KB-156](./knowledge-base/infrastructure/signage.md#kb-156-複数スケジュールの順番切り替え機能実装) · [signage module](./modules/signage/README.md)。

- **Pi3サイネージ画像更新方式 正本**: [KB-152](./knowledge-base/infrastructure/signage.md#kb-152-サイネージページ表示漏れ調査と修正) · [signage-lite](./modules/signage/signage-lite.md)。

- **CSVダッシュボード表示期間フィルタ検証 正本**: [KB-155](./knowledge-base/infrastructure/signage.md#kb-155-csvダッシュボード可視化機能実装完了) · [csv-dashboard-verification](./archive/guides/csv-dashboard-verification.md)。

- **CSVダッシュボードCI修正・デプロイ 正本**: [KB-155](./knowledge-base/infrastructure/signage.md#kb-155-csvダッシュボード可視化機能実装完了) · [csv-dashboard-verification](./archive/guides/csv-dashboard-verification.md)。

- **CSVダッシュボード実機検証・修正 正本**: [KB-155](./knowledge-base/infrastructure/signage.md#kb-155-csvダッシュボード可視化機能実装完了) · [csv-dashboard-verification](./archive/guides/csv-dashboard-verification.md)。

### 🆕 最新アップデート（2026-01-XX）

- **✅ CI YAML責務分離リファクタ完了**: GitHub Actions CIワークフローを品質レビューに適した構成に改善。巨大な`lint-and-test`ジョブを`static-quality`、`api-tests`、`scripts-verification`、`security`に分割し、失敗原因の特定を容易に。PostgreSQLを`services:`化し、ポート衝突と後片付けの問題を解消。共通基盤を整備（`runs-on: ubuntu-24.04`固定、`concurrency`追加、`defaults.run.shell: bash -euo pipefail`設定）。成果物を標準化（Vitest JUnit/JSON/coverage、Trivy SARIF、Playwright reportをartifact化）。`pnpm audit`をnon-blocking化し、失敗してもCIを落とさず結果をログ/レポートとして残す方針に変更。詳細は KB-027（本文欠落） / [guides/ci-troubleshooting.md](./guides/ci-troubleshooting.md) を参照。

### 🆕 最新アップデート（2026-01-08）

- **CSVダッシュボード可視化機能実装 正本**: [KB-155](./knowledge-base/infrastructure/signage.md#kb-155-csvダッシュボード可視化機能実装完了) · [signage module](./modules/signage/README.md)。

- **SPLITモード左右別PDF表示 正本**: [KB-154](./knowledge-base/infrastructure/signage.md#kb-154-splitモードで左右別pdf表示に対応) · [signage module](./modules/signage/README.md)。

- **Pi3デプロイ安定化プレフライト 正本**: [KB-154](./knowledge-base/infrastructure/ansible-deployment.md#kb-154-pi3デプロイ安定化の十分条件実装プレフライトチェック自動化) · [deployment](./guides/deployment.md)。

- **Pi3サイネージ安定化施策 正本**: [KB-153](./knowledge-base/infrastructure/signage.md#kb-153-pi3デプロイ失敗signageロールのテンプレートディレクトリ不足) · [KB-153 ansible](./knowledge-base/infrastructure/ansible-deployment.md#kb-153-pi3デプロイ失敗signageロールのテンプレートディレクトリ不足) · [signage module](./modules/signage/README.md)。

### 🆕 最新アップデート（2026-01-07）

- **backup.json破壊的上書き防止 正本**: [KB-151](./knowledge-base/infrastructure/backup-restore.md#kb-151-backupjsonの破壊的上書きを防ぐセーフガード実装)。

- **サイネージレイアウト実機検証・UI改善 正本**: [KB-150](./knowledge-base/infrastructure/signage.md#kb-150-サイネージレイアウトとコンテンツの疎結合化実装完了) · [verification results](./archive/guides/signage-layout-config-verification-results.md) · [signage module](./modules/signage/README.md)。

### 🆕 最新アップデート（2026-01-06）

- **サイネージレイアウト・コンテンツ疎結合化 正本**: [KB-150](./knowledge-base/infrastructure/signage.md#kb-150-サイネージレイアウトとコンテンツの疎結合化実装完了) · [signage module](./modules/signage/README.md) · [deployment](./guides/deployment.md)。

- **バックアップ履歴ページ用途列 正本**: [KB-149](./knowledge-base/frontend.md#kb-149-バックアップ履歴ページに用途列を追加ui改善)。

- **外部連携運用台帳 正本**: [external-integration-ledger](./guides/external-integration-ledger.md)。

- **バックアップ設定衝突・ドリフト検出 正本**: [KB-148](./knowledge-base/infrastructure/backup-restore.md#kb-148-バックアップ設定の衝突ドリフト検出の自動化p1実装) · [backup API](./api/backup.md)。

- **backup.json provider別名前空間化 正本**: [KB-147](./knowledge-base/infrastructure/backup-restore.md#kb-147-backupjsonのprovider別名前空間化構造的再発防止策) · [backup API](./api/backup.md) · [gmail setup](./guides/gmail-setup-guide.md)。

- **バックアップ手動実行500エラー・client-directory 正本**: [KB-144](./knowledge-base/infrastructure/backup-restore.md#kb-144-バックアップ手動実行時の500エラーclient-directory-kind追加とbackupjson正規化) · [backup API](./api/backup.md)。

- **Dropbox設定恒久対策・backup.json保護 正本**: [KB-143](./knowledge-base/infrastructure/ansible-deployment.md#kb-143-ansibleでenv再生成時にdropbox設定が消失する問題と恒久対策) · [deployment](./guides/deployment.md)。

- **Gmail OAuth / Dropboxバックアップ衝突対策 正本**: [KB-146](./knowledge-base/infrastructure/backup-restore.md#kb-146-gmail-oauthがdropboxトークンを上書きしdropboxバックアップが失敗するトークン分離で恒久対策) · [gmail setup](./guides/gmail-setup-guide.md)。

### 🆕 最新アップデート（2026-01-05）

- **WebRTCビデオ通話 正本**: [webrtc verification](./guides/webrtc-verification.md) · [KB-132](./knowledge-base/api.md#kb-132-webrtcシグナリングルートのダブルプレフィックス問題) · [KB-136](./knowledge-base/frontend.md#kb-136-webrtc-usewebrtcフックのcleanup関数が早期実行される問題) · [KB-141](./knowledge-base/infrastructure/docker-caddy.md#kb-141-caddyがすべてのapi要求にwebsocketアップグレードヘッダーを強制する問題)。

### 🆕 最新アップデート（2026-01-04）

- **WebRTC音声通話実機検証 正本**: [webrtc verification](./guides/webrtc-verification.md)。

- **Pi5ストレージ経時劣化対策 正本**: [KB-130](./knowledge-base/infrastructure/miscellaneous.md#kb-130-pi5のストレージ使用量が異常に高い問題docker-build-cacheとsignage-rendered履歴画像の削除) · [KB-131](./knowledge-base/api.md#kb-131-apiコンテナがslack_kiosk_support_webhook_url環境変数の空文字で再起動ループする問題) · [operation manual](./guides/operation-manual.md)。

- **APIコンテナ再起動ループ修正 正本**: [KB-131](./knowledge-base/api.md#kb-131-apiコンテナがslack_kiosk_support_webhook_url環境変数の空文字で再起動ループする問題)。

- **Pi5 status-agent設定Ansible管理 正本**: [KB-129](./knowledge-base/infrastructure/ansible-deployment.md#kb-129-pi5サーバー側のstatus-agent設定ファイルが古い設定のまま) · [status-agent](./guides/status-agent.md)。

### 🆕 最新アップデート（2026-01-03）

- **Pi3サイネージ正常化 正本**: [KB-127](./knowledge-base/infrastructure/signage.md#kb-127-サイネージuiで自端末の温度表示機能追加とデザイン変更) · [temperature investigation](./investigation/temperature-display-investigation.md)。

- **キオスク・サイネージ自端末温度表示 正本**: [KB-126](./knowledge-base/api.md#kb-126-キオスクuiで自端末の温度表示機能追加) · [KB-127](./knowledge-base/infrastructure/signage.md#kb-127-サイネージuiで自端末の温度表示機能追加とデザイン変更) · [temperature investigation](./investigation/temperature-display-investigation.md)。

- **APIエンドポイントHTTPS化・デプロイ標準手順 正本**: [KB-128](./knowledge-base/infrastructure/ansible-deployment.md#kb-128-apiエンドポイントのhttps化caddy経由) · [deployment](./guides/deployment.md)。

- **キオスクお問い合わせフォーム設計変更 正本**: [API KB-125](./knowledge-base/api.md#kb-125-キオスク専用従業員リスト取得エンドポイント追加) · [frontend KB-125](./knowledge-base/frontend.md#kb-125-キオスクお問い合わせフォームのデザイン変更) · [verification](./guides/verification-checklist.md#69-キオスクサポート機能slack通知)。

- **キオスクSlackサポート機能 正本**: [KB-124](./knowledge-base/api.md#kb-124-キオスクslackサポート機能の実装と実機検証完了) · [verification](./guides/verification-checklist.md#69-キオスクサポート機能slack通知) · [Slack setup](./guides/slack-webhook-setup.md)。

- **Gmail経由CSV取り込み手動実行検証 正本**: [KB-123](./knowledge-base/api.md#kb-123-gmail経由csv取り込み手動実行の実機検証完了) · [verification](./guides/verification-checklist.md#682-gmail経由csv取り込みスケジュール実行の実機検証)。

- **計測機器管理画面 部署表示・編集 正本**: [API KB-121](./knowledge-base/api.md#kb-121-部署一覧取得エンドポイント追加とprisma-where句の重複プロパティエラー修正) · [frontend KB-122](./knowledge-base/frontend.md#kb-122-計測機器管理画面にdepartment表示編集機能を追加) · [verification](./guides/verification-checklist.md#66-管理コンソールui確認)。

### 🆕 最新アップデート（2025-01-XX）

- **吊具CSVインポート検証・レイアウト改善 正本**: [KB-120](./knowledge-base/frontend.md#kb-120-吊具管理画面のレイアウト改善一覧表と編集フォームの重なり解消) · [CSV field verification](./guides/verification-checklist.md#64-吊具csvインポート新フィールド) · [rigging gear verification](./guides/verification-checklist.md#66-管理コンソールui確認)。

- **計測機器UID編集バグ修正 正本**: [API KB-118](./knowledge-base/api.md#kb-118-計測機器uid編集時の複数タグ問題の修正) · [frontend KB-119](./knowledge-base/frontend.md#kb-119-計測機器uid編集時の手動編集フラグ管理) · [verification](./guides/verification-checklist.md#63-計測機器csvインポート新フィールド)。

- **CSVインポート構造改善・計測機器/吊具対応 正本**: [CSV import/export](./guides/csv-import-export.md) · frontend KB-112（本文欠落） · frontend KB-113（本文欠落） · [API KB-114](./knowledge-base/api.md#kb-114-csvインポート構造改善レジストリファクトリパターン) · [API KB-115](./knowledge-base/api.md#kb-115-gmail件名パターンの設定ファイル管理)。

### 🆕 最新アップデート（2025-12-29）

- **CSVインポートスケジュールUI統一・表示改善 正本**: [KB-109](./knowledge-base/frontend.md#kb-109-csvインポートスケジュールページのui統一バックアップペインと同じui) · [KB-111](./knowledge-base/frontend.md#kb-111-csvインポートスケジュールの表示を人間が読みやすい形式に変更) · [KB-110](./knowledge-base/infrastructure/ansible-deployment.md#kb-110-デプロイ時の問題リモートにプッシュしていなかった標準手順を無視していた) · [deployment](./guides/deployment.md)。

- **Gmailデータ取得機能 正本**: [Gmail data acquisition plan](./plans/gmail-data-acquisition-execplan.md) · [gmail setup](./guides/gmail-setup-guide.md) · [KB-108](./knowledge-base/infrastructure/backup-restore.md#kb-108-gmail-oauth認証時のtailscale-dns解決問題とetchosts設定)。

### 🆕 最新アップデート（2025-12-29）

- **バックアップエラーハンドリング改善 正本**: [error handling guide](./archive/guides/backup-error-handling-improvements.md) · [KB-107](./knowledge-base/infrastructure/backup-restore.md#kb-107-dropboxストレージプロバイダーのエラーハンドリング改善)。

- **バックアップスクリプト整合性確認 正本**: [backup script integration](./archive/guides/backup-script-integration-verification.md) · [KB-106](./knowledge-base/infrastructure/backup-restore.md#kb-106-バックアップスクリプトとの整合性確認)。

- **画像バックアップ・items.csv実機検証 正本**: [backup restore verification](./archive/guides/backup-restore-verification-results.md) · [backup target requirements](./requirements/backup-target-management-ui.md)。

### 🆕 最新アップデート（2025-12-19）

- **バックアップロジックアーキテクチャ改善 正本**: [backup target requirements](./requirements/backup-target-management-ui.md#phase-7-バックアップロジックのアーキテクチャ改善--完了) · [backup configuration](./guides/backup-configuration.md)。

- **Ansibleクライアント端末バックアップ 正本**: [backup target requirements](./requirements/backup-target-management-ui.md) · [backup and restore](./guides/backup-and-restore.md) · [backup configuration](./guides/backup-configuration.md) · [KB-102](./knowledge-base/infrastructure/backup-restore.md#kb-102-ansibleによるクライアント端末バックアップ機能実装時のansibleとtailscale連携問題)。

- **画像バックアップリストア処理 正本**: [backup and restore](./guides/backup-and-restore.md) · [backup configuration](./guides/backup-configuration.md) · [backup target requirements](./requirements/backup-target-management-ui.md)。

### 🆕 最新アップデート（2025-12-18）

- **バックアップ対象管理UI 正本**: [backup target requirements](./requirements/backup-target-management-ui.md) · [verification](./archive/guides/backup-target-management-verification.md) · [backup and restore](./guides/backup-and-restore.md) · [backup configuration](./guides/backup-configuration.md)。

- **標準セキュリティチェックリスト監査 正本**: [security checklist audit](./security/standard-security-checklist-audit.md)。

- **ポートセキュリティ強化 正本**: [port security audit](./security/port-security-audit.md) · [verification results](./security/port-security-verification-results.md) · [KB-177](./knowledge-base/infrastructure/security.md#kb-177-ports-unexpected-が15分おきに発生し続けるpi5の不要ポート露出監視ノイズ) · [ports baseline](./archive/knowledge-base/infrastructure/ports-baseline-20260118.md)。

### 🆕 最新アップデート（2025-12-17）

- **UI視認性向上カラーテーマ 正本**: [UI visibility requirements](./requirements/ui-visibility-color-theme.md) · [tools module](./modules/tools/README.md) · [measuring instruments UI](./modules/measuring-instruments/ui.md) · [signage module](./modules/signage/README.md)。

- **Dropbox CSVインポート Phase 3完全検証 正本**: [integration status](./analysis/dropbox-csv-integration-status.md) · [complete verification](./archive/guides/phase3/phase3-complete-verification-summary.md) · [mandatory verification](./archive/guides/phase3/phase3-mandatory-verification-results.md) · [error handling tests](./archive/guides/phase3/phase3-error-handling-test-results.md) · [next tasks](./archive/guides/phase3/phase3-next-tasks.md)。

### 🆕 最新アップデート（2025-12-16）

- **Dropbox CSVインポート Phase 3実装 正本**: [integration status](./analysis/dropbox-csv-integration-status.md) · [CSV import/export](./guides/csv-import-export.md)。

- **Dropbox CSVインポート Phase 1/2補完 正本**: [integration status](./analysis/dropbox-csv-integration-status.md) · [PowerAutomate integration guide](./guides/powerautomate-dropbox-integration.md)。

- **Dropbox CSVインポート Phase 2実機検証 正本**: [integration status](./analysis/dropbox-csv-integration-status.md) · [KB-101](./knowledge-base/infrastructure/ansible-deployment.md#kb-101-pi5へのssh接続不可問題の原因と解決)。

### 🆕 最新アップデート（2025-12-15）

- **Dropbox CSVインポート Phase 2実装 正本**: [integration status](./analysis/dropbox-csv-integration-status.md) · [CSV import history migration](./archive/guides/csv-import-history-migration.md)。

- **Dropbox CSVインポート Phase 1実装 正本**: [integration status](./analysis/dropbox-csv-integration-status.md) · [CI branch protection](./guides/ci-branch-protection.md)。

- **Dropbox OAuth 2.0フロー・自動更新 正本**: [backup modularization plan](./plans/backup-modularization-execplan.md) · [setup guide](./guides/dropbox-oauth-setup-guide.md) · [verification checklist](./archive/guides/dropbox-oauth-verification-checklist.md) · KB-099（本文欠落）。

### 🆕 最新アップデート（2025-12-14）

- **Phase 9/10 セキュリティ強化 正本**: [security hardening plan](./plans/security-hardening-execplan.md) · [phase 9/10 specifications](./security/phase9-10-specifications.md) · [implementation assessment](./security/implementation-assessment.md)。

- **外部インシデント評価と追加対策 正本**: [security implementation assessment](./security/implementation-assessment.md)。

### 🆕 最新アップデート（2025-12-13）

- **サイネージデザイン改善 正本**: [signage module README](./modules/signage/README.md) · [KB-084](./knowledge-base/infrastructure/signage.md#kb-084-サイネージsvgレンダラーでカード内テキストが正しい位置に表示されない)。

- **サイネージPDFアップロード統合 正本**: [signage module README](./modules/signage/README.md)。

### 🆕 最新アップデート（2025-12-12）

- **Ansibleデプロイのブランチ指定 正本**: [deployment guide](./guides/deployment.md)。

- **デプロイメントベストプラクティス 正本**: [deployment guide](./guides/deployment.md)。

- **🆕 network_mode戻り・ローカルIP変動への対策**: git syncで`network_mode`が`local`へ戻る事象（KB-094）を踏まえ、デプロイ前だけでなくヘルスチェック前にも再確認する運用を追加。ローカルIPは毎回`hostname -I`で取得し`group_vars/all.yml`を更新するよう明記。キオスク向けヘルスチェックから`signage-lite`チェックを除外。詳細: [guides/deployment.md](./guides/deployment.md), KB-094 Ansible network_mode（本文欠落）, [infrastructure/ansible/playbooks/health-check.yml](../infrastructure/ansible/playbooks/health-check.yml)

- **✅ 吊具管理モジュール 1stリリース**: Prismaスキーマ/CRUD/API/管理コンソール/キオスクを追加。吊具タグ→従業員タグで持出登録し、成功時は`defaultMode`に従い自動遷移（計測機器と同等UX）。管理コンソールでUID登録・編集・削除（空文字で削除指示）、点検記録の簡易登録、一覧にUID列を追加。UIを横幅拡大・非折返しに調整。詳細は [EXEC_PLAN.md](../EXEC_PLAN.md) を参照。

- **✅ NFC/UIDハンドリングの共通化**: 管理コンソール（計測機器・吊具）でNFCスキャン自動入力を復旧し、UID入力欄を空にして保存するとタグ紐付けを削除する仕様に統一。計測機器タブのスキャン不能/削除不可事象を解消。詳細は [modules/measuring-instruments/ui.md](./modules/measuring-instruments/ui.md) を参照。

- **✅ キオスク→管理コンソール遷移の強制ログイン**: キオスクヘッダーの「管理コンソール」ボタンを`/login?force=1`遷移に変更し、既ログインでも必ず再認証を実施。戻り先は`/admin`を維持。関連: `KioskLayout.tsx` / `LoginPage.tsx`。

### 🆕 最新アップデート（2025-12-11）

- **計測機器NFCタグ登録欄 正本**: [measuring instruments UI](./modules/measuring-instruments/ui.md)。

- **キオスクUI簡素化: 返却タブ削除 正本**: [measuring instruments UI](./modules/measuring-instruments/ui.md)。

- **サイネージ左ペインの計測機器表示 正本**: [signage lite](./modules/signage/signage-lite.md) / [measuring instruments UI](./modules/measuring-instruments/ui.md)。

- **持出一覧キオスクUI改善 正本**: [measuring instruments UI](./modules/measuring-instruments/ui.md) / [KB-314](./knowledge-base/KB-314-kiosk-loan-card-display-labels.md)。
- **持出一覧カード: 返却・取消ボタン下段配置 正本**: [KB-323](./knowledge-base/KB-323-kiosk-return-card-button-layout.md)。

- **計測機器持出エラー処理 正本**: [measuring instruments verification](./archive/guides/measuring-instruments-verification.md#問題9-エラー時に持出登録ボタンが無限ループ動作する) / [measuring instruments UI](./modules/measuring-instruments/ui.md)。

- **NFC/カメラ入力のスコープ分離 正本**: [NFC stream isolation plan](./plans/nfc-stream-isolation-plan.md) / [KB-091](./knowledge-base/frontend.md#kb-091-nfcカメラ入力のスコープ分離-別ページからのイベント横漏れ防止)。

- **計測機器キオスク: ドロップダウン自動送信 正本**: [measuring instruments verification](./archive/guides/measuring-instruments-verification.md#問題8-ドロップダウン選択時に氏名タグ自動送信されない) / [measuring instruments UI](./modules/measuring-instruments/ui.md)。

- **計測機器キオスク: エラーメッセージ/リセット修正 正本**: [measuring instruments verification](./archive/guides/measuring-instruments-verification.md#問題6-エラーメッセージが古いリセットが効かない)。
- **計測機器キオスク実機検証トラブル対応 正本**: [measuring instruments verification](./archive/guides/measuring-instruments-verification.md#問題5-キオスクブラウザ起動が空urlでカメラapiが動かない)。

- **計測機器管理システム Phase 1-3 正本**: [measuring instruments README](./modules/measuring-instruments/README.md) / [requirements](./requirements/measuring-instruments-requirements.md) / [UI](./modules/measuring-instruments/ui.md)。

- **Lint統合 Phase 8 正本**: [lint integration plan](./plans/lint-integration-plan.md) / [lint guide](./guides/lint.md) / [CI troubleshooting](./guides/ci-troubleshooting.md)。

- **デプロイメントモジュール設計 正本**: [deployment modules architecture](./architecture/deployment-modules.md)。
- **サイネージUI最終調整**: 左ペインTOOLSを3列化しサムネイルを最大化。右ペインの更新文言を削除。Pi3で再デプロイ済み（`signage-lite`再起動）。
- **キオスクUI統一**: 返却（持出）一覧を5列＋ボタン縦並びに統一。APIキー初期値を管理コンソールと同一に強制し、設定カードを非表示化。Pi4で再起動済み。
- **Phase 8 継続**: サイネージ／キオスク回帰対応を進行中。詳細は [plans/security-hardening-execplan.md](./plans/security-hardening-execplan.md) と [KB-080〜085](./knowledge-base/infrastructure.md) を参照。
- **Phase 7 セキュリティ検証完了**: IPアドレス切替、Tailscale経路、UFW/HTTPS、fail2ban、暗号化バックアップ復元、ClamAV/Trivy/rkhunterスキャンを一通り手動検証しました。`alerts/alert-20251205-182352.json`（fail2ban）と `alert-20251205-184324.json`（rkhunter）を生成し、監視ルートの動作も確認済み。複数ローカルネットワーク環境（会社/自宅）でのVNC接続設定も対応済み。詳細は [plans/security-hardening-execplan.md](./plans/security-hardening-execplan.md) および [docs/security/requirements.md](./security/requirements.md) を参照してください。ナレッジベース: [KB-078](./knowledge-base/infrastructure/security.md#kb-078-複数ローカルネットワーク環境でのvnc接続設定), [KB-079](./knowledge-base/infrastructure/security.md#kb-079-phase7セキュリティテストの実施結果と検証ポイント)
- **Phase 6 セキュリティ監視・アラート実装完了**: fail2banのBanイベントとマルウェアスキャン結果を自動監視し、管理画面でアラート表示する仕組みを実装しました。`security-monitor.sh`がsystemd timer（15分間隔）で実行され、fail2banログを監視して侵入試行を検知します。ClamAV/Trivy/rkhunterのスキャン結果も自動でアラート化され、感染検知やスキャンエラー時に即座に通知されます。詳細は [plans/security-hardening-execplan.md](./plans/security-hardening-execplan.md) を参照してください。ナレッジベース: [KB-076](./knowledge-base/infrastructure/security.md#kb-076-fail2ban連携のセキュリティ監視タイマー), [KB-077](./knowledge-base/infrastructure/security.md#kb-077-マルウェアスキャン結果の自動アラート化)
- **Ansibleロール化 & 新`deploy.yml`**: `common/server/client/kiosk/signage` ロールを導入し、メインプレイブックを `playbooks/deploy.yml` に刷新しました。既存の `update-clients.yml` は互換ラッパーとして残しつつ、今後は `ansible-playbook infrastructure/ansible/playbooks/deploy.yml` の利用を推奨します。詳細は [plans/ansible-phase9-role-execplan.md](./plans/ansible-phase9-role-execplan.md) を参照してください。

- **Phase 2.4 実機テスト完了**: クライアント状態可視化とデバッグ支援システムの実機テストを完了しました。Raspberry Pi 5上でstatus-agentを設定・実行し、systemd timerで1分ごとに自動実行されることを確認。管理画面で稼働状況カードが正しく表示され、CPU/メモリ/温度などのメトリクスが更新されることを確認。詳細は [plans/production-deployment-phase2-execplan.md](./plans/production-deployment-phase2-execplan.md) を参照してください。
- **システム安定性向上の実装完了**: エラーハンドリングとログ出力の最適化を実装しました。エラーメッセージの詳細化、エラーログの構造化、ログレベルの環境変数制御、Dockerログローテーション設定を完了。詳細は [plans/stability-improvement-plan.md](./plans/stability-improvement-plan.md) を参照してください。ガイドドキュメント: [エラーハンドリングガイド](./guides/error-handling.md), [ログ出力ガイド](./guides/logging.md)
- **サイネージ持出中アイテム表示の改善**: 借用日時を日本標準時（JST）で表示し、12時間超のアイテムを赤色で強調してリストの先頭に配置するように改善しました。アイテムコードのフォントサイズも日時と同じサイズに調整しました。
- **Raspberry Pi 4再起動時のサービス起動ガイド**: [guides/raspberry-pi4-restart-commands.md](./archive/guides/raspberry-pi4-restart-commands.md) を追加。開発中に自動起動を無効化している場合の手動起動手順、Docker Compose推奨方法、Poetry直接起動の問題点と改善案を記載しました。
- **サイネージ自動レンダリングの安定化**: [modules/signage/signage-lite.md](./modules/signage/signage-lite.md) と [guides/signage-test-plan.md](./archive/guides/signage-test-plan.md) に、`SignageRenderScheduler` の自動実行・管理画面からの手動再レンダリング手順・`SIGNAGE_RENDER_DIR` の設定方法を追記しました。
- **PDFスライド & 工具サムネイル改善**: サイネージの分割表示で PDF スライドショーが必ずページ送りされるようになり、工具サムネイルは 4:3 のまま大型表示に統一されました。詳細は [knowledge-base/api.md](./knowledge-base/api.md#kb-051-サイネージのpdfスライドショーが切り替わらない) / [knowledge-base/api.md#kb-052-sharpのcompositeエラーimage-to-composite-must-have-same-dimensions-or-smaller) を参照してください。
- **軽量クライアントTLS/Troubleshooting**: [modules/signage/signage-lite.md](./modules/signage/signage-lite.md) に自己署名証明書環境での `curl -k` 設定や初回キャッシュ待機ロジック、`setup-signage-lite.sh` の改善点を追加しました。
- **CPU/温度モニタリング**: 画像レンダリング時に `/proc/stat` と `/sys/class/thermal` を取得し、サイネージヘッダー右上に `CPU xx% / Temp yy.y°C` を表示するようにしました。
- **PDFトリミング問題の解消**: `fit: 'contain'` + 背景色でレターボックス表示に変更し、PDFの縦横比にかかわらず全体が映るようになりました。詳細は [knowledge-base/api.md#kb-055-サイネージpdfがトリミングされて表示される](./knowledge-base/api.md#kb-055-サイネージpdfがトリミングされて表示される) を参照してください。
- **NFCエージェントキュー処理改善**: 工具スキャンが二重登録される問題を解決。オンライン時にイベントを即座に配信し、配信成功したイベントはキューから即時削除するように変更。詳細は [knowledge-base/infrastructure/hardware-nfc.md#kb-056-工具スキャンが二重登録される問題nfcエージェントのキュー処理改善](./knowledge-base/infrastructure/hardware-nfc.md#kb-056-工具スキャンが二重登録される問題nfcエージェントのキュー処理改善) を参照してください。
- **ナレッジベース更新**: [knowledge-base/index.md](./knowledge-base/index.md) の登録件数が 74件になり、fail2ban連携のセキュリティ監視タイマー（KB-076）とマルウェアスキャン結果の自動アラート化（KB-077）を追加しました。
- **Raspberry Pi status-agent**: クライアント端末が1分毎にメトリクスを送信する `status-agent.py`（systemd timer 同梱）を追加。ガイドは [guides/status-agent.md](./guides/status-agent.md)、ソースは `clients/status-agent/` を参照してください。
- **ローカル環境対応の通知機能**: 管理画面でのアラート表示とファイルベースの通知機能を実装しました。Ansible更新失敗時に自動的にアラートファイルを生成し、管理画面で確認できます。ガイドは [guides/local-alerts.md](./guides/local-alerts.md) を参照してください。
- **Ansible堅牢化・安定化の実装**: `git clean`による設定ファイル削除問題を解決し、システム設定ファイル（polkit設定など）をAnsibleで管理する仕組みを実装しました。バックアップ・ロールバック機能も追加。詳細は [plans/ansible-improvement-plan.md](./plans/ansible-improvement-plan.md) を参照してください。ガイド: [Ansibleで管理すべき設定ファイル一覧](./guides/ansible-managed-files.md)、ナレッジベース: [KB-061](./knowledge-base/infrastructure/ansible-deployment.md#kb-061-ansible実装後の設定ファイル削除問題と堅牢化対策)
- **Ansible設定ファイル管理化の実装**: systemdサービスファイル（kiosk-browser.service、signage-lite.service）とアプリケーション設定ファイル（.env）のAnsible管理化を実装しました。実用段階に到達。詳細は [plans/ansible-improvement-plan.md](./plans/ansible-improvement-plan.md) を参照してください。

### 初めて参加する

| やりたいこと | ドキュメント |
|-------------|-------------|
| プロジェクトの概要を理解したい | [README.md](../README.md) |
| システムアーキテクチャを理解したい | [architecture/overview.md](./architecture/overview.md) |
| 開発環境をセットアップしたい | [guides/development.md](./guides/development.md) |
| **AIアシスタントとして引き継ぐ** | **[guides/ai-handoff.md](./guides/ai-handoff.md)** |

### 開発する

| やりたいこと | ドキュメント |
|-------------|-------------|
| 新機能を追加したい | [guides/development.md](./guides/development.md), [modules/](./modules/) |
| **計測機器管理システムを理解したい** | **[modules/measuring-instruments/README.md](./modules/measuring-instruments/README.md)**, **[requirements/measuring-instruments-requirements.md](./requirements/measuring-instruments-requirements.md)** |
| **Ansibleロールを追加・修正したい** | **[guides/ansible-role-development.md](./guides/ansible-role-development.md)** |
| APIを理解したい | [api/overview.md](./api/overview.md), [api/auth.md](./api/auth.md) |
| **APIキー統一の方針とフィルタリングロジック** | [guides/api-key-policy.md](./guides/api-key-policy.md) |
| モジュール構造を理解したい | [decisions/001-module-structure.md](./decisions/001-module-structure.md) |
| サービス層を理解したい | [decisions/002-service-layer.md](./decisions/002-service-layer.md) |
| CSVインポート・エクスポートを理解したい | [guides/csv-import-export.md](./guides/csv-import-export.md) |
| **Dropbox CSV統合機能の現状を把握したい** | **[analysis/dropbox-csv-integration-status.md](./analysis/dropbox-csv-integration-status.md)** |

### デプロイ・運用する

| やりたいこと | ドキュメント |
|-------------|-------------|
| 本番環境にデプロイしたい | [guides/deployment.md](./guides/deployment.md) |
| **デプロイメントモジュール（原因分析・設計・テスト計画）を確認したい** | **[architecture/deployment-modules.md](./architecture/deployment-modules.md)** |
| 本番環境をセットアップしたい | [guides/production-setup.md](./guides/production-setup.md) |
| バックアップ・リストアしたい | [guides/backup-and-restore.md](./guides/backup-and-restore.md) |
| **バックアップ設定を変更したい** | **[guides/backup-configuration.md](./guides/backup-configuration.md)** |
| **バックアップ対象を管理したい** | **[guides/backup-target-management-verification.md](./archive/guides/backup-target-management-verification.md)** / **[requirements/backup-target-management-ui.md](./requirements/backup-target-management-ui.md)** |
| **バックアップ機能を実機検証したい** | **[guides/backup-target-management-verification.md](./archive/guides/backup-target-management-verification.md)** |
| **外部連携（Dropbox/Gmail/Slack/TypeSafe など）の設定・運用を管理したい** | **[guides/external-integration-ledger.md](./guides/external-integration-ledger.md)** |
| **Dropbox OAuth 2.0を設定したい** | **[guides/dropbox-oauth-setup-guide.md](./guides/dropbox-oauth-setup-guide.md)** |
| **Dropbox OAuth 2.0を実機検証したい** | **[guides/dropbox-oauth-verification-checklist.md](./archive/guides/dropbox-oauth-verification-checklist.md)** |
| **Slack Webhookを設定したい** | **[guides/slack-webhook-setup.md](./guides/slack-webhook-setup.md)** |
| **Gmail連携を設定したい** | **[guides/gmail-setup-guide.md](./guides/gmail-setup-guide.md)** |
| **CI必須化とブランチ保護設定** | **[guides/ci-branch-protection.md](./guides/ci-branch-protection.md)** |
| 監視・アラートを設定したい | [guides/monitoring.md](./guides/monitoring.md) |
| デジタルサイネージ機能をデプロイしたい | [guides/signage-deployment.md](./archive/guides/signage-deployment.md) |
| デジタルサイネージクライアント端末をセットアップしたい | [guides/signage-client-setup.md](./guides/signage-client-setup.md)（Chromiumモード / `setup-signage-lite.sh` 軽量モード） |
| **サイネージレイアウト設定の実機検証を実施したい** | **[guides/signage-layout-config-verification.md](./archive/guides/signage-layout-config-verification.md)** |
| クライアント端末を一括更新したい | [plans/production-deployment-management-plan.md](./plans/production-deployment-management-plan.md#phase-1-一括更新システムssh--ansible--完了2025-12-01) |
| Ansibleの堅牢化・安定化を実施したい | [plans/ansible-improvement-plan.md](./plans/ansible-improvement-plan.md) |
| Ansibleで管理すべき設定ファイルを確認したい | [guides/ansible-managed-files.md](./guides/ansible-managed-files.md) |
| Ansibleエラーハンドリングを確認したい | [guides/ansible-error-handling.md](./guides/ansible-error-handling.md) |
| Ansibleベストプラクティスを確認したい | [guides/ansible-best-practices.md](./guides/ansible-best-practices.md) |
| git cleanの安全な使用方法を確認したい | [guides/git-clean-safety.md](./guides/git-clean-safety.md) |
| migration で消す変更が要る・CI の migration 検査で落ちた | [guides/migration-contract.md](./guides/migration-contract.md) |
| クライアント状態監視のExecPlanを確認したい | [plans/production-deployment-phase2-execplan.md](./plans/production-deployment-phase2-execplan.md) |
| Raspberry Pi クライアントにSSH鍵を配布したい | [guides/ssh-setup.md](./guides/ssh-setup.md) |
| **Raspberry Pi 4 再起動時のサービス起動** | [guides/raspberry-pi4-restart-commands.md](./archive/guides/raspberry-pi4-restart-commands.md) |
| Raspberry Pi status-agentを導入したい | [guides/status-agent.md](./guides/status-agent.md) |
| **クライアント一括更新と監視のクイックスタート** | [guides/quick-start-deployment.md](./guides/quick-start-deployment.md) |
| **ローカル環境対応の通知機能** | [guides/local-alerts.md](./guides/local-alerts.md) |
|| **新規クライアント端末の初期設定** | [guides/client-initial-setup.md](./guides/client-initial-setup.md) |
|| **Zero 2 W 棚番エッジ（Tailscale・status-agent・断片インベントリ）** | [runbooks/zero2w-tanaban-edge-setup.md](./runbooks/zero2w-tanaban-edge-setup.md) |
|| **MacからRaspberry Pi 5へのSSH接続** | [guides/mac-ssh-access.md](./guides/mac-ssh-access.md) |
|| **Ansible SSH接続アーキテクチャの説明** | [guides/ansible-ssh-architecture.md](./guides/ansible-ssh-architecture.md) |
|| **環境構築ガイド（ローカルネットワーク変更時）** | [guides/environment-setup.md](./guides/environment-setup.md) |
|| **システム自動起動の現状と設定** | [guides/auto-startup-status.md](./archive/guides/auto-startup-status.md) |
|| **クライアント端末のstatus-agent設定（実機テスト用）** | [guides/setup-clients-status-agent.md](./archive/guides/setup-clients-status-agent.md) |

### 検証する

| やりたいこと | ドキュメント |
|-------------|-------------|
| 計測機器キオスク実機検証 | [guides/measuring-instruments-verification.md](./archive/guides/measuring-instruments-verification.md) |
| 機能を検証したい | [guides/verification-checklist.md](./guides/verification-checklist.md) |
| **CSVフォーマット仕様実装を検証したい** | **[guides/verification-checklist.md#6-csvフォーマット仕様実装の検証2025-12-31](./guides/verification-checklist.md#6-csvフォーマット仕様実装の検証2025-12-31)** |
| **Gmail自動運用プロトコル フェーズ1の実機検証を実施したい** | **[guides/gmail-auto-protocol-phase1-verification.md](./guides/gmail-auto-protocol-phase1-verification.md)** |
| USBインポートを検証したい | [guides/validation-7-usb-import.md](./guides/validation-7-usb-import.md) |
| デジタルサイネージ機能を検証したい | [guides/signage-test-plan.md](./archive/guides/signage-test-plan.md) |
| **CSVダッシュボード可視化機能を検証したい** | **[guides/csv-dashboard-verification.md](./archive/guides/csv-dashboard-verification.md)** |
| **計測機器持出返却イベント機能を検証したい** | **[guides/measuring-instrument-loan-events-verification.md](./archive/guides/measuring-instrument-loan-events-verification.md)** |
| システム安定性向上機能を検証したい | [guides/stability-improvement-test.md](./archive/guides/stability-improvement-test.md) |
| セキュリティを検証したい | [security/validation-review.md](./security/validation-review.md) |
| **セキュリティ要件を確認したい** | **[security/requirements.md](./security/requirements.md)** |
| **セキュリティ強化の実装計画を確認したい** | **[plans/security-hardening-execplan.md](./plans/security-hardening-execplan.md)** |
| **Phase 9/10 セキュリティ機能の詳細仕様を確認したい** | **[security/phase9-10-specifications.md](./security/phase9-10-specifications.md)** |
| **セキュリティ強化のテスト計画を確認したい** | **[guides/security-test-plan.md](./archive/guides/security-test-plan.md)** |
| **インシデント対応手順を確認したい** | **[security/incident-response.md](./security/incident-response.md)** |
| **外部インシデント評価と追加対策** | **[security/implementation-assessment.md](./security/implementation-assessment.md)** |
| **システム担当者向けセキュリティプレゼン資料** | **[presentations/security-measures-presentation.md](./presentations/security-measures-presentation.md)** |
| **IPアドレス管理の変数化について知りたい** | **[knowledge-base/infrastructure/ansible-deployment.md#kb-069](./knowledge-base/infrastructure/ansible-deployment.md#kb-069-ipアドレス管理の変数化ansible-group_varsallyml)** |
| **運用モード可視化について知りたい** | **[knowledge-base/infrastructure/miscellaneous.md#kb-070](./knowledge-base/infrastructure/miscellaneous.md#kb-070-運用モード可視化ネットワークモード自動検出api)** |
| **Tailscale導入について知りたい** | **[knowledge-base/infrastructure/security.md#kb-071](./knowledge-base/infrastructure/security.md#kb-071-tailscale導入とssh接続設定)** |
| **ファイアウォール/HTTPS強化について知りたい** | **[knowledge-base/infrastructure/security.md#kb-072](./knowledge-base/infrastructure/security.md#kb-072-pi5のufw適用とhttpsリダイレクト強化)** |
| **fail2ban設定について知りたい** | **[knowledge-base/infrastructure/security.md#kb-073](./knowledge-base/infrastructure/security.md#kb-073-caddyアクセスログとfail2bansshhttpの連携)** |
| **Pi5のマルウェア対策を確認したい** | **[knowledge-base/infrastructure/security.md#kb-074](./knowledge-base/infrastructure/security.md#kb-074-pi5のマルウェアスキャン自動化clamavtrivyrkhunter)** |
| **Pi4キオスクの軽量マルウェア対策を確認したい** | **[knowledge-base/infrastructure/security.md#kb-075](./knowledge-base/infrastructure/security.md#kb-075-pi4キオスクの軽量マルウェア対策)** |
| **fail2ban連携のセキュリティ監視を確認したい** | **[knowledge-base/infrastructure/security.md#kb-076-fail2ban連携のセキュリティ監視タイマー](./knowledge-base/infrastructure/security.md#kb-076-fail2ban連携のセキュリティ監視タイマー)** |
| **マルウェア検知アラート化について知りたい** | **[knowledge-base/infrastructure/security.md#kb-077-マルウェアスキャン結果の自動アラート化](./knowledge-base/infrastructure/security.md#kb-077-マルウェアスキャン結果の自動アラート化)** |

### エラーを解決する

| やりたいこと | ドキュメント |
|-------------|-------------|
| セキュリティインシデントに対応したい | [security/incident-response.md](./security/incident-response.md) |
| トラブルシューティングしたい | [knowledge-base/troubleshooting-knowledge.md](./knowledge-base/troubleshooting-knowledge.md) |
| CI/CDの問題を解決したい | [guides/ci-troubleshooting.md](./guides/ci-troubleshooting.md) |
| NFCリーダーの問題を解決したい | [troubleshooting/nfc-reader-issues.md](./troubleshooting/nfc-reader-issues.md) |
| **工具管理システムのデータ整合性を確認したい** | **[modules/tools/operations.md](./modules/tools/operations.md)** |
| **工具管理システムの復旧手順を知りたい** | **[modules/tools/operations.md](./modules/tools/operations.md)** |
| **エラーハンドリングを理解したい** | **[guides/error-handling.md](./guides/error-handling.md)** |
| **ログ出力を理解したい** | **[guides/logging.md](./guides/logging.md)** |
| **Dropbox OAuth設定でエラーが発生した** | **KB-099（本文欠落）** |
| **CIテストが失敗してもマージできてしまう** | **[knowledge-base/infrastructure/ansible-deployment.md#kb-100](./knowledge-base/infrastructure/ansible-deployment.md#kb-100-ciテストが失敗してもマージが進んでしまう問題再発)** / **[.github/BRANCH_PROTECTION_SETUP.md](../.github/BRANCH_PROTECTION_SETUP.md)** |

---

## 👥 対象者別インデックス

### 新規参加者

| ドキュメント | 説明 |
|-------------|------|
| [README.md](../README.md) | プロジェクトの概要 |
| [architecture/overview.md](./architecture/overview.md) | システムアーキテクチャ |
| [guides/development.md](./guides/development.md) | 開発環境セットアップ |
| [requirements/system-requirements.md](./requirements/system-requirements.md) | 要件定義 |

### 開発者

| ドキュメント | 説明 |
|-------------|------|
| [guides/development.md](./guides/development.md) | 開発環境・ワークフロー |
| [api/overview.md](./api/overview.md) | API概要 |
| [api/auth.md](./api/auth.md) | 認証API |
| [modules/tools/README.md](./modules/tools/README.md) | 工具管理モジュール |
| [modules/tools/api.md](./modules/tools/api.md) | 工具管理API |
| [modules/tools/services.md](./modules/tools/services.md) | 工具管理サービス層 |
| [modules/tools/operations.md](./modules/tools/operations.md) | 工具管理運用・保守ガイド |
| [decisions/001-module-structure.md](./decisions/001-module-structure.md) | モジュール構造の設計決定 |
| [decisions/002-service-layer.md](./decisions/002-service-layer.md) | サービス層の設計決定 |
| [guides/error-handling.md](./guides/error-handling.md) | エラーハンドリングガイド |
| [guides/logging.md](./guides/logging.md) | ログ出力ガイド |
| [guides/ansible-managed-files.md](./guides/ansible-managed-files.md) | Ansibleで管理すべき設定ファイル一覧 |
| [guides/ansible-error-handling.md](./guides/ansible-error-handling.md) | Ansibleエラーハンドリングガイド |
| [guides/ansible-best-practices.md](./guides/ansible-best-practices.md) | Ansibleベストプラクティス |

### 運用者

| ドキュメント | 説明 |
|-------------|------|
| [guides/deployment.md](./guides/deployment.md) | デプロイ手順 |
| [guides/production-setup.md](./guides/production-setup.md) | 本番環境セットアップ（HTTPS設定含む） |
| [guides/backup-and-restore.md](./guides/backup-and-restore.md) | バックアップ・リストア |
| [guides/monitoring.md](./guides/monitoring.md) | 監視・アラート |
| [runbooks/expiry-ledger.md](./runbooks/expiry-ledger.md) | 期限台帳と Pi5 の期限・退避容量通知 |
| [runbooks/ports-unexpected-and-port-exposure.md](./runbooks/ports-unexpected-and-port-exposure.md) | **Runbook**: `ports-unexpected` / ポート露出の点検と切り分け |
| [runbooks/kiosk-loan-status-repair.md](./runbooks/kiosk-loan-status-repair.md) | **Runbook**: キオスク貸出の取消混入と資産status修復 |
| [runbooks/kiosk-ime-diagnosis.md](./runbooks/kiosk-ime-diagnosis.md) | **Runbook**: キオスク備考欄 日本語入力不具合の診断 |
| [runbooks/kiosk-power-operation-recovery.md](./runbooks/kiosk-power-operation-recovery.md) | **Runbook**: 電源操作・連打防止オーバーレイ不具合の復旧 |
| [runbooks/vnc-tailscale-recovery.md](./runbooks/vnc-tailscale-recovery.md) | **Runbook**: RealVNC接続不可時の復旧（Tailscale ACL設定） |
| [runbooks/pi3-signage-tailscale-recovery.md](./runbooks/pi3-signage-tailscale-recovery.md) | **Runbook**: Pi3 サイネージ非表示（Tailscale Key expiry・`signage-lite` 復旧） |
| [runbooks/deploy-status-recovery.md](./runbooks/deploy-status-recovery.md) | **Runbook**: メンテナンス画面が戻らない場合の復旧（deploy-status強制解除） |
| [runbooks/actual-hours-canonical-backfill.md](./runbooks/actual-hours-canonical-backfill.md) | **Runbook**: 実績工数 Canonical/Feature バックフィル（Deploy後・既存Raw反映） |
| [guides/operation-manual.md](./guides/operation-manual.md) | **運用マニュアル**（日常運用・トラブル対応・メンテナンス） |
| [modules/tools/operations.md](./modules/tools/operations.md) | **工具管理運用・保守ガイド**（データ整合性、復旧手順、エラーハンドリング） |
| [architecture/infrastructure-base.md](./architecture/infrastructure-base.md) | **インフラ基盤**（コンテナ構成、公開の入口、データの保存、配備、監視、災害復旧） |
| [guides/error-handling.md](./guides/error-handling.md) | エラーハンドリングガイド |
| [guides/logging.md](./guides/logging.md) | ログ出力ガイド |
| [guides/ansible-managed-files.md](./guides/ansible-managed-files.md) | Ansibleで管理すべき設定ファイル一覧 |
| [guides/ansible-error-handling.md](./guides/ansible-error-handling.md) | Ansibleエラーハンドリングガイド |

### システム担当者・経営層

| ドキュメント | 説明 |
|-------------|------|
| [presentations/security-measures-presentation.md](./presentations/security-measures-presentation.md) | **セキュリティ対策プレゼンテーション資料**（アサヒビールのランサムウェア被害を踏まえた対策と評価） |
| [security/requirements.md](./security/requirements.md) | **セキュリティ要件定義**（Tailscale主運用、IPアドレス管理、ランサムウェア対策など） |
| [security/implementation-assessment.md](./security/implementation-assessment.md) | **セキュリティ実装の妥当性評価**（現状の評価と残タスク） |
| [guides/ansible-best-practices.md](./guides/ansible-best-practices.md) | Ansibleベストプラクティス |

### アーキテクト

| ドキュメント | 説明 |
|-------------|------|
| [architecture/overview.md](./architecture/overview.md) | システムアーキテクチャ |
| [architecture/infrastructure-base.md](./architecture/infrastructure-base.md) | インフラ基盤 |
| [decisions/](./decisions/) | アーキテクチャ決定記録（ADR） |
| [requirements/system-requirements.md](./requirements/system-requirements.md) | 要件定義 |

---

## 📁 カテゴリ別インデックス

### アーキテクチャ（architecture/）

システム全体の設計・構造に関するドキュメント。

| ファイル | 説明 |
|---------|------|
| [overview.md](./architecture/overview.md) | システム全体のアーキテクチャ（クライアントデバイス統合含む） |
| [infrastructure-base.md](./architecture/infrastructure-base.md) | **インフラ基盤**（コンテナ構成、公開の入口、データの保存、配備、監視、災害復旧） |
| [signage-module-architecture.md](./architecture/signage-module-architecture.md) | **デジタルサイネージモジュール アーキテクチャ**（表示の種類、描画の仕組み、API、Pi3 端末の動き） |
| [deployment-modules.md](./architecture/deployment-modules.md) | **デプロイメントモジュール**（原因分析・設計・テスト計画統合、疎結合・モジュール化アーキテクチャ） |

### 設計決定（decisions/）

アーキテクチャ決定記録（ADR）。

| ファイル | 説明 |
|---------|------|
| [001-module-structure.md](./decisions/001-module-structure.md) | モジュール構造の設計決定 |
| [002-service-layer.md](./decisions/002-service-layer.md) | サービス層の設計決定 |
| [003-camera-module.md](./decisions/003-camera-module.md) | **カメラ機能のモジュール化**（写真撮影持出機能） |
| [ADR-20260130-tailscale-primary-operations.md](./decisions/ADR-20260130-tailscale-primary-operations.md) | Tailscale主運用への移行決定 |
| [ADR-20260211-production-schedule-expression-indexes.md](./decisions/ADR-20260211-production-schedule-expression-indexes.md) | 生産スケジュールパフォーマンス最適化のための式インデックス追加 |
| [ADR-20260228-ibus-kiosk-multilayer-suppression.md](./decisions/ADR-20260228-ibus-kiosk-multilayer-suppression.md) | IBus UI 再発を防ぐ多層抑止とモジュール分離 |
| [ADR-20260705-dgx-spark-gb10-inference-performance-parameters.md](./decisions/ADR-20260705-dgx-spark-gb10-inference-performance-parameters.md) | DGX Spark GB10 推論性能パラメータ（Marlin/KV f16/chunked prefill無効） |
| [ADR-20260924-ai-agent-rules-context-slimming.md](./decisions/ADR-20260924-ai-agent-rules-context-slimming.md) | AI向け常時ルールの削減と正本一本化 |
| [ADR-20261011-procedure-voice-input.md](./decisions/ADR-20261011-procedure-voice-input.md) | 要領書音声入力: 既定OFFの工場GPU中継、端末内フォールバック、既存LLM書き直し（実機受入未実施） |
| [ADR-20261116-refactoring-target-selection.md](./decisions/ADR-20261116-refactoring-target-selection.md) | リファクタリングは変更の多さと広さで対象を選び、テストで固定してから1 PR 1種類で進める |
| [ADR-20261212-csv-dashboard-row-ownership.md](./decisions/ADR-20261212-csv-dashboard-row-ownership.md) | 生産日程の CSV 行の中身は生産日程が持ち、外の機能は窓口から読む。見出しだけの CSV では既存データを消さない(案) |
| [ADR-20261214-quality-record-retention.md](./decisions/ADR-20261214-quality-record-retention.md) | 品質記録(トルク、自主検査、部品測定、チェックシート)は期限を決めず消さない。親と一緒に消える外部キーは使わない |
| [ADR-20261212-ten-year-architecture-directions.md](./decisions/ADR-20261212-ten-year-architecture-directions.md) | 反映の仕組み・現場の端末側・データの作りを、次に触るときに寄せる方向(10年の保守のレビューから) |

### モジュール仕様（modules/）

機能別のモジュール仕様。

| ファイル | 説明 |
|---------|------|
| [tools/README.md](./modules/tools/README.md) | 工具管理モジュール概要 |
| [tools/operations.md](./modules/tools/operations.md) | 工具管理運用・保守ガイド |
| [tools/api.md](./modules/tools/api.md) | 工具管理API |
| [tools/services.md](./modules/tools/services.md) | 工具管理サービス層 |
| [tools/photo-loan.md](./modules/tools/photo-loan.md) | **写真撮影持出機能**（FR-009） |
| [measuring-instruments/README.md](./modules/measuring-instruments/README.md) | **計測機器管理モジュール概要** |
| [measuring-instruments/api.md](./modules/measuring-instruments/api.md) | **計測機器管理API仕様** |
| [measuring-instruments/ui.md](./modules/measuring-instruments/ui.md) | **計測機器管理UI設計メモ** |
| [signage/README.md](./modules/signage/README.md) | **デジタルサイネージモジュール** |
| [signage/signage-lite.md](./modules/signage/signage-lite.md) | **サイネージ軽量表示**（端末側の仕組みと運用） |
| [documents/README.md](./modules/documents/README.md) | ドキュメントモジュール（将来実装予定） |
| [logistics/README.md](./modules/logistics/README.md) | 物流モジュール（将来実装予定） |

### APIリファレンス（api/）

APIの概要と詳細。

| ファイル | 説明 |
|---------|------|
| [overview.md](./api/overview.md) | API概要 |
| [auth.md](./api/auth.md) | 認証API |

### 要件定義（requirements/）

システム要件と仕様。

| ファイル | 説明 |
|---------|------|
| [system-requirements.md](./requirements/system-requirements.md) | システム要件定義 |
| [measuring-instruments-requirements.md](./requirements/measuring-instruments-requirements.md) | **計測機器管理システム要件定義** |

### 実装計画（plans/）

機能実装の計画と進捗。

| ファイル | 説明 |
|---------|------|
| [assembly-unified-template-editor-execplan.md](./plans/assembly-unified-template-editor-execplan.md) | **組立テンプレート・文書順統合エディター実行計画** |
| [production-deployment-management-plan.md](./plans/production-deployment-management-plan.md) | プロダクション環境デプロイメント・更新・デバッグ管理計画 |
| [production-deployment-phase2-execplan.md](./plans/production-deployment-phase2-execplan.md) | クライアント状態可視化とデバッグ支援システム実行計画 |
| [production-documents-feature-plan.md](./plans/production-documents-feature-plan.md) | **写真付きドキュメント表示機能の実装計画**（設計検討中） |
| [stability-improvement-plan.md](./plans/stability-improvement-plan.md) | システム安定性向上計画 |
| [ansible-improvement-plan.md](./plans/ansible-improvement-plan.md) | **Ansible安定性・堅牢化・柔軟性向上計画** |
| [ansible-phase9-role-execplan.md](./plans/ansible-phase9-role-execplan.md) | **Ansible Phase 9（ロール化）実行計画** |
| [tool-management-debug-execplan.md](./plans/tool-management-debug-execplan.md) | **キオスク工具スキャン重複＆黒画像対策 ExecPlan** |
| [ts100-integration-plan.md](./plans/ts100-integration-plan.md) | **TS100 RFIDリーダー統合計画**（計測機器管理システム用） |
| [dgx-spark-optimization-execplan-202607.md](./plans/dgx-spark-optimization-execplan-202607.md) | **DGX Spark 運用最適化 ExecPlan**（性能・疎結合・モード切替・UI） |

### 実践ガイド（guides/）

開発・デプロイ・運用の手順。

| ファイル | 説明 |
|---------|------|
| [development.md](./guides/development.md) | 開発環境セットアップ |
| [deployment.md](./guides/deployment.md) | デプロイ手順 |
| [production-setup.md](./guides/production-setup.md) | 本番環境セットアップ |
| [backup-and-restore.md](./guides/backup-and-restore.md) | バックアップ・リストア |
| [PostgreSQL 15→18移行Runbook](./runbooks/postgres-15-to-18-upgrade.md) | 移行・比較・切戻し |
| [monitoring.md](./guides/monitoring.md) | 監視・アラート |
| [csv-import-export.md](./guides/csv-import-export.md) | CSVインポート・エクスポート |
| [verification-checklist.md](./guides/verification-checklist.md) | 検証チェックリスト |
| [photo-loan-test-plan.md](./archive/guides/photo-loan-test-plan.md) | **写真撮影持出機能 テスト計画**（FR-009） |
| [validation-7-usb-import.md](./guides/validation-7-usb-import.md) | USBインポート検証 |
| [signage-test-plan.md](./archive/guides/signage-test-plan.md) | **デジタルサイネージ機能 テスト計画** |
| [signage-deployment.md](./archive/guides/signage-deployment.md) | **デジタルサイネージ機能 デプロイメントガイド** |
| [signage-client-setup.md](./guides/signage-client-setup.md) | **デジタルサイネージクライアント端末セットアップガイド** |
| [production-schedule-signage.md](./guides/production-schedule-signage.md) | **生産スケジュール進捗サイネージ可視化ガイド** |
| [ci-troubleshooting.md](./guides/ci-troubleshooting.md) | CI/CDトラブルシューティング |
| [operation-manual.md](./guides/operation-manual.md) | **運用マニュアル**（日常運用・トラブル対応・メンテナンス） |
| [ai-handoff.md](./guides/ai-handoff.md) | **AI引き継ぎガイド**（別AIへの引き継ぎ時） |
| [operator-handbook.md](./guides/operator-handbook.md) | 運用の決まり集（マージ・デプロイ・端末の落とし穴・見張り） |
|| [client-initial-setup.md](./guides/client-initial-setup.md) | **新規クライアント端末の初期設定手順** |
|| [zero2w-tanaban-edge-setup.md](./runbooks/zero2w-tanaban-edge-setup.md) | **Zero 2 W 棚番エッジ（Tailscale・status-agent）** |
|| [mac-ssh-access.md](./guides/mac-ssh-access.md) | **MacからRaspberry Pi 5へのSSH接続ガイド** |
|| [auto-startup-status.md](./archive/guides/auto-startup-status.md) | **システム自動起動の現状と設定手順** |
|| [ai-ssh-access.md](./archive/guides/ai-ssh-access.md) | **AIアシスタントのSSHアクセスについて** |
|| [setup-clients-status-agent.md](./archive/guides/setup-clients-status-agent.md) | **クライアント端末のstatus-agent設定手順（実機テスト用）** |
| [status-agent.md](./guides/status-agent.md) | Raspberry Pi クライアント状態送信エージェント |
| [quick-start-deployment.md](./guides/quick-start-deployment.md) | **クライアント一括更新と監視のクイックスタート** |
| [pc-verification-site.md](./guides/pc-verification-site.md) | **検証場(自宅の Ubuntu PC)の使い方** |
| [operation-sequence-check.md](./guides/operation-sequence-check.md) | **製番ボードの操作の組み合わせ点検(PC が自分で流す)** |
| [feature-check-status.md](./guides/feature-check-status.md) | **全機能の点検状況(自動生成の一覧)** |
| [local-alerts.md](./guides/local-alerts.md) | **ローカル環境対応の通知機能ガイド** |
| [local-alerts-verification.md](./archive/guides/local-alerts-verification.md) | **ローカル環境対応の通知機能 実機検証手順** |
| [ssd-migration.md](./guides/ssd-migration.md) | **SDカードからSSDへの移行手順** |
| [ansible-managed-files.md](./guides/ansible-managed-files.md) | **Ansibleで管理すべき設定ファイル一覧** |
| [ansible-error-handling.md](./guides/ansible-error-handling.md) | **Ansibleエラーハンドリングガイド** |
| [ansible-best-practices.md](./guides/ansible-best-practices.md) | **Ansibleベストプラクティス** |
| [git-clean-safety.md](./guides/git-clean-safety.md) | **git cleanの安全な使用方法** |
| [migration-contract.md](./guides/migration-contract.md) | **migration の決まりと、消す変更の宣言** |
| [mac-storage-migration.md](./guides/mac-storage-migration.md) | **Macストレージ圧迫対策: Docker/Cursorデータの外付けSSD移行とGoogleドライブバックアップ** |

### トラブルシューティング（knowledge-base/, troubleshooting/）

問題解決のナレッジベース。**カテゴリ別に分割されています。**

| ファイル | 説明 |
|---------|------|
| [knowledge-base/index.md](./knowledge-base/index.md) | 📋 **ナレッジベース索引**（全65件の一覧） |
| [knowledge-base/api.md](./knowledge-base/api.md) | API関連（16件） |
| [knowledge-base/database.md](./knowledge-base/database.md) | データベース関連（3件） |
| [knowledge-base/ci-cd.md](./knowledge-base/ci-cd.md) | CI/CD関連（4件） |
| [knowledge-base/frontend.md](./knowledge-base/frontend.md) | フロントエンド関連（15件） |
| [knowledge-base/infrastructure.md](./knowledge-base/infrastructure.md) | インフラ関連（25件） |
| [troubleshooting/nfc-reader-issues.md](./troubleshooting/nfc-reader-issues.md) | NFCリーダー固有の問題 |

### セキュリティ（security/）

セキュリティに関するドキュメント。

| ファイル | 説明 |
|---------|------|
| [requirements.md](./security/requirements.md) | **セキュリティ要件定義**（Tailscale主運用、IPアドレス管理、ランサムウェア対策など） |
| [validation-review.md](./security/validation-review.md) | バリデーションレビュー |
| [pr-review-bots.md](./security/pr-review-bots.md) | **PR 自動レビュー**（CodeRabbit / Cursor Bugbot と CI ゲートの役割分担） |
| [implementation-assessment.md](./security/implementation-assessment.md) | **セキュリティ実装の妥当性評価**（現状の評価と残タスク） |
| [incident-response.md](./security/incident-response.md) | **インシデント対応手順**（侵入・マルウェア検知時の初動・封じ込め・復旧手順） |
| [port-security-audit.md](./security/port-security-audit.md) | **ポートセキュリティ監査レポート**（ポート公開状況の監査と修正内容、2025-12-18） |
| [port-security-verification.md](./security/port-security-verification.md) | **ポートセキュリティ修正後の動作確認手順**（ポートマッピング削除後の動作確認手順、2025-12-18） |
| [port-security-verification-results.md](./security/port-security-verification-results.md) | **ポートセキュリティ修正後の実機検証結果**（実機検証結果と評価、2025-12-18） |
| [standard-security-checklist-audit.md](./security/standard-security-checklist-audit.md) | **標準セキュリティチェックリスト監査レポート**（IPA、OWASP、CISベンチマークに基づく監査結果、2025-12-18） |
| [postgresql-password-policy-implementation.md](./security/postgresql-password-policy-implementation.md) | **PostgreSQLパスワードポリシー強化の実装**（環境変数によるパスワード管理の実装手順、2025-12-18完了） |
| [evaluation-plan.md](./security/evaluation-plan.md) | **セキュリティ評価計画書**（OWASP/IPA/CIS/NIST等の標準指標に基づく評価実施計画、2026-01-18作成） |
| [evaluation-report.md](./security/evaluation-report.md) | **セキュリティ評価報告書**（評価計画書に基づく評価実施結果、2026-01-18作成） |
| [external-intrusion-risk-analysis.md](./security/external-intrusion-risk-analysis.md) | **外部侵入リスク分析レポート**（外部からの不正侵入リスクの詳細分析、2026-01-18作成） |
| [urgent-security-measures.md](./security/urgent-security-measures.md) | **緊急に実装すべき安全対策機能**（USBメモリ運用予定がない前提での緊急実装項目、2026-01-18作成） |
| [log-redaction-implementation.md](./security/log-redaction-implementation.md) | **ログの機密情報保護実装レポート**（x-client-keyのログ出力を[REDACTED]に置換する実装、2026-01-18実装完了） |
| [system-inventory.md](./security/system-inventory.md) | **システム構造台帳**（評価対象/公開面/外部連携/秘密情報の所在、2026-01-28作成） |
| [evidence/production-verification-guide.md](./security/evidence/production-verification-guide.md) | **実機検証実行ガイド**（Pi5本番でのセキュリティ評価実機検証手順、2026-01-28作成） |

### プレゼンテーション（presentations/）

システム担当者・経営層向けのプレゼンテーション資料。

| ファイル | 説明 |
|---------|------|
| [security-measures-presentation.md](./presentations/security-measures-presentation.md) | **セキュリティ対策プレゼンテーション資料**（アサヒビールのランサムウェア被害を踏まえた対策と評価） |

---

## 🔗 コードとの対応関係

### 工具管理モジュール（tools）

| 種別 | 場所 |
|------|------|
| **ドキュメント** | [modules/tools/README.md](./modules/tools/README.md), [modules/tools/operations.md](./modules/tools/operations.md) |
| **APIルート** | `apps/api/src/routes/tools/` |
| **サービス層** | `apps/api/src/services/tools/` |
| **Webページ** | `apps/web/src/pages/tools/` |
| **共通型** | `packages/shared-types/src/` |

### ドキュメントモジュール（documents）- 将来実装予定

| 種別 | 場所 |
|------|------|
| **ドキュメント** | [modules/documents/README.md](./modules/documents/README.md) |
| **APIルート** | `apps/api/src/routes/documents/` |
| **サービス層** | `apps/api/src/services/documents/` |
| **Webページ** | `apps/web/src/pages/documents/` |

### デジタルサイネージモジュール（signage）

| 種別 | 場所 |
|------|------|
| **ドキュメント** | [modules/signage/README.md](./modules/signage/README.md) |
| **アーキテクチャ** | [architecture/signage-module-architecture.md](./architecture/signage-module-architecture.md) |
| **APIルート** | `apps/api/src/routes/signage/` |
| **サービス層** | `apps/api/src/services/signage/` |
| **Webページ** | `apps/web/src/pages/signage/`, `apps/web/src/pages/admin/Signage*.tsx` |

### 物流モジュール（logistics）- 将来実装予定

| 種別 | 場所 |
|------|------|
| **ドキュメント** | [modules/logistics/README.md](./modules/logistics/README.md) |
| **APIルート** | `apps/api/src/routes/logistics/` |
| **サービス層** | `apps/api/src/services/logistics/` |
| **Webページ** | `apps/web/src/pages/logistics/` |

### インフラ設定

| 種別 | 場所 |
|------|------|
| **ドキュメント** | [architecture/infrastructure-base.md](./architecture/infrastructure-base.md) |
| **Docker設定** | `infrastructure/docker/` |
| **デプロイスクリプト** | `scripts/server/deploy.sh` |
| **バックアップスクリプト** | `scripts/server/backup.sh` |
| **リストアスクリプト** | `scripts/server/restore.sh` |
| **監視スクリプト** | `scripts/server/monitor.sh` |

---

## 📊 ドキュメント統計

| カテゴリ | ファイル数 |
|---------|-----------|
| アーキテクチャ | 4 |
| 設計決定 | 3 |
| モジュール仕様 | 6 |
| APIリファレンス | 2 |
| 要件定義 | 1 |
| 実装計画 | 7 |
| 実践ガイド | 31 |
| トラブルシューティング | 6 |
| セキュリティ | 3 |
| プレゼンテーション | 1 |
| **合計** | **56** |

---

## 📝 関連ドキュメント

- [EXEC_PLAN.md](../EXEC_PLAN.md): プロジェクト管理ドキュメント
- [README.md](../README.md): プロジェクト概要、ドキュメント体系の基本思想
- [REFACTORING_PLAN.md](./REFACTORING_PLAN.md): ドキュメントリファクタリング計画

---

## 📅 更新履歴

- 2026-05-11: StackChan private Pi5 系の調査結果を更新。`HTTP 200` なのに `payload length: 0` となる `ChatGPT.cpp` ライフタイム不整合の根因と修正、late 時点の `failed` 発話・到達不能（private Pi5 SSH / bridge / DGX timeout）切り分け、音声系（`MP3:ERROR_BUFLEN 0` / `I2S ... failed`）の継続課題を DGXSparkControlPlane `docs/private-history/knowledge-base/KB-stackchan-community-firmware-supply-chain.md`・DGXSparkControlPlane `docs/private-history/runbooks/stackchan-community-text-only-e2e.md`・DGXSparkControlPlane `docs/private-history/runbooks/private-pi5-stackchan-bridge-deploy.md`・`scripts/private-pi5-stackchan-bridge/README.md`（DGXSparkControlPlane へ移動） に反映。
- 2026-04-18: GitHub Actions CI のジョブ分割・composite action・監査ゲート整理を [KB-353](./knowledge-base/ci-cd.md#kb-353-github-actions-のジョブ分割と-composite-action-による-ci-高速化2026-04-18) / [ci-troubleshooting.md](./guides/ci-troubleshooting.md) に記録。[deployment.md](./guides/deployment.md) 冒頭に **実機ベースライン**（`verify-phase12-real.sh`・デプロイ未実施）を追記。`EXEC_PLAN.md` の Progress / Next Steps を同期。**PR**: [#165](https://github.com/denkoushi/RaspberryPiSystem_002/pull/165)（merge `eba4cb66`）。
- 2025-11-27: 初版作成
- 2025-12-01: ローカルアラートシステム関連ドキュメント追加、ナレッジベースKB-059追加、統計更新
- 2025-12-01: 工具管理システム運用・保守ガイド追加、NFCリーダートラブルシューティング追加、ナレッジベースKB-060追加、統計更新（58件）
- 2025-12-04: 工具スキャン重複対策（KB-067）と黒画像対策（KB-068）を実装完了、ナレッジベース更新（65件）
- 2025-12-01: Ansible堅牢化・安定化計画追加、Ansibleで管理すべき設定ファイル一覧追加、ナレッジベースKB-061追加、統計更新（59件、実装計画セクション追加）
- 2025-12-01: Ansible設定ファイル管理化実装完了（systemdサービス・アプリケーション設定）、ナレッジベースKB-062追加、統計更新（60件、インフラ関連26件、実装計画5件）

- [Hermes Pi5 search / Spark inference trial](plans/hermes-pi5-search-spark-inference.md) — approved device layout, trial entry and deployment limits.

- [Hermes measured Skill improvement](plans/hermes-learning-evaluation.md) — private observations, staged review and comparison.
- [Hermes nightly document questions](plans/hermes-nightly-doc2query.md) — bounded source generation and independent adoption checks.
- [Hermes source-fact adoption](plans/hermes-source-fact-adoption.md)
- Hermes source semantics pilot（文書なし）
- [Hermes reviewed answer reuse](plans/hermes-answer-cache.md) — GPTCache question suggestions and source-checked answer reuse.
- [Hermes question recipes and prefetch](plans/hermes-question-prefetch.md) — isolated speculative answers and validation plan.

- [Hermes spare-capacity preparation](plans/hermes-background-admission.md)

- [Carry cutting pieces into later processes](plans/2026-11-07-later-process-pieces.md) — linked piece structure, independent completion and quantity reconciliation.
- [Hermes background worker implementation](plans/hermes-background-worker.md)
- [Nightly security review runbook](runbooks/nightly-security-review.md) — enable, read private reports, manage known findings, and disable.
- [Nightly security and error review](plans/nightly-security-review-execplan.md) — business LLM reads deployed changes and log digests at night; Claude verifies in the morning.
- [要領書の音声入力の学習計画](plans/procedure-dictation-learning-loop-execplan.md) — 発話・書き直し・保存結果の記録と、次段階の評価。
- [要領書の「読んだ感想」の精度記録](plans/procedure-document-feedback-accuracy-log.md) — 感想の評価の数え方と、指示文を直したときの比べ方と結果。
- [要領書の感想から専門知識を学ぶ計画](plans/procedure-feedback-learning-loop-execplan.md) — 追加案の前後比較と夜間の記録。
- [Hermes knowledge intake and reports](plans/hermes-knowledge.md) — Markdown/Git, photographs, PDFs and remaining integration work.
- [Kiosk inventory daily/setup screens](plans/kiosk-inventory-ux-execplan.md) — NFC-first 在庫操作 with password-free correction and a separate touch setup screen.
- [Kiosk tag desk](plans/kiosk-tag-desk-execplan.md) — キオスク「タグ管理」: NFCタグの紐づけ・切り離しと、従業員・工具・計測機器・吊具のマスター編集を管理コンソールから移設。
- [コード保守性の改善プログラム](plans/code-health-refactor-execplan.md) — ファイル行数の歯止め、重複関数の共通化、Hermes の独立、巨大ファイル分割を段階ごとに進める計画と進捗。
- [コード健全化 第2期](plans/code-health-phase2-execplan.md) — 画面の鍵の集約の続き、ファイル配信のエラー応答の共通化、大きいファイルのテストと分割、ESLint 9 への更新を段階ごとに進める計画と進捗。
- 配膳スマホの日程・製番からの照合: [ExecPlan](./plans/mobile-placement-schedule-execplan.md)
- [Pi4 kiosk screen session account](plans/kiosk-unprivileged-session-execplan.md) — Optional screen account, disabled mechanism delivery, trial, physical verification, and gradual rollout.
- [週次サマリーの PDF を毎週メールで送る](plans/20261201-weekly-summary-pdf-mail.md)
- [製番ボードの全体調査と直し(2026-12)](plans/grinding-planning-board-audit-2026-12/execplan.md) — 不整合・バグ・拡張しやすさ・速度の調査結果と、作業 A〜I の進捗。
