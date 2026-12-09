# デザインプレビュー（静的 HTML）

原則として本番アプリに接続していない **モック画面** です。例外として、生成済みキオスク取説は本番Reactルートの決定的キャプチャーを内包します。

| ファイル | 説明 |
|----------|------|
| [signage-admin-unification/Main.html](./signage-admin-unification/Main.html) | **サイネージ管理・データボード統合（実装前・静的）** — 暗色の1画面ハブ（端末・放映中・週間予定・素材）、[ページ撮影追加](./signage-admin-unification/WebCapture.html)、[予定編集](./signage-admin-unification/ScheduleEdit.html)、[緊急表示](./signage-admin-unification/Emergency.html)、データボード（[グラフ](./signage-admin-unification/Boards.html)・[CSV表](./signage-admin-unification/BoardsCsv.html)・[新規](./signage-admin-unification/BoardsNew.html)）。1440×900。[ExecPlan](../plans/signage-admin-unification-execplan.md) |
| [kiosk-manual-name-columns-mock.html](./kiosk-manual-name-columns-mock.html) | **要領書一覧: 名前を列に分けて表示(2026-10-13 採用)** — 見る・作る直す・使うで、つながった名前を 品名 / 品番 / 工程 / 作業 / 補足 の列に置く。画面内も操作可。[Plan](../plans/procedure-manuals-execplan.md) |
| [kiosk-inventory-read-ui-round2-mock.html](./kiosk-inventory-read-ui-round2-mock.html) | **在庫: 読み取り画面・リスト・カード(中)の改良(2026-10-13 採用)** — 写真を画面いっぱいに、右ペイン 480px、候補は入れても残る。リストに型式・メーカーほかの列。カード(中)は同じ高さで情報 2 行。追加: 入れ先はキーボードで直せる入力欄、候補は閉じるまで蓄積、候補は水色・入力欄は灰色。画面内も操作可。[Plan](../plans/kiosk-inventory-ux-execplan.md) |
| [kiosk-inventory-hover-tray-mock.html](./kiosk-inventory-hover-tray-mock.html) | **在庫: ホバーの全情報・1〜20 の数量ボタン・登録待ちの一覧トレイ(2026-10-13 採用)** — 在庫トップはカード(小・中)にマウスを載せると全情報、大きさと表示の切替と「番号で開く」は 1 行目へ。スキャン後は 1〜20 を 1 タップで確定、最近の動きは細い列。在庫の準備は下辺の「登録待ち N」で一覧が上に開く。写真枠だけは実装が正(2 枚を縦に並べ、3 枚目以降は＜＞)。画面内も操作可。[Plan](../plans/kiosk-inventory-ux-execplan.md) |
| [kiosk-inventory-region-ocr-mock.html](./kiosk-inventory-region-ocr-mock.html) | **在庫: 枠で囲んで読む・アイテムカード・エリアの記憶(2026-10-13 採用)** — 拡大表示で文字を枠で囲んで項目へ入れる、写真の中に在庫数・型式・置き場所を載せたカード、エリアの複数選択と記憶。画面内も操作可。[Plan](../plans/kiosk-inventory-ux-execplan.md) |
| [kiosk-work-instruction-editor-uiux-preview.html](./kiosk-work-instruction-editor-uiux-preview.html) | **加工要領書を編集(2026-10-07 採用)** — 写真を見る・注釈を付けるための画面。組立手順書エディタと骨格・配色・記号レール・編集パネルを統一。実寸 1920×1080、13 状態を切替可、画面内も操作可。[Plan](../plans/self-inspection-work-instruction-uiux.md) |
| [kiosk-self-inspection-work-instruction-viewer-preview.html](./kiosk-self-inspection-work-instruction-viewer-preview.html) | **自主検査・作業要領書閲覧** — 60px上辺のFHINCD独立スキャン、タイトルなし撮影対象チップ、1280px 3列／1920px 4列のカード一覧、画像全面表示＋下部memo。**実装前・クリック可** |
| [assembly-torque-wrench-traceability-preview.html](./assembly-torque-wrench-traceability-preview.html) | **組立・トルクレンチ締付トレーサビリティ実装前案** — トルクレンチ管理、テンプレート条件引継ぎ／範囲反映、作業確認／未接続／誤レンチ／校正切れ／管理者例外を切替可能。API・DB・実機には非接続。[ExecPlan](../plans/assembly-torque-wrench-traceability-execplan.md)・[ADR](../decisions/ADR-20260717-assembly-torque-wrench-traceability.md) |
| [manual-order-leader-overview-preview.html](./manual-order-leader-overview-preview.html) | 手動順番プレビュー：上部＝**閲覧（高密度グリッド）**、下部＝**編集モード**（太い行・つかみ・↑↓並べ替えデモ・保存はアラートのみ） |
| [manual-order-peek-accordion-schedule-preview.html](./manual-order-peek-accordion-schedule-preview.html) | **検討用・静的のみ** — 上＝全端末横カード＋鉛筆の**配置イメージ**、下＝生産スケジュール風（中央カードと下を対応させた**見本の1状態**）。クリック・保存・API なし。 |
| [manual-order-edit-focus-gray-preview.html](./manual-order-edit-focus-gray-preview.html) | **検討用・静的のみ** — 編集中に**他カードをグレーアウト**し、背面に**大きな「編集中」＋端末名**を重ねる例。下はスケジュール風＋順位ドロップダウン見本。 |
| [manual-order-schedule-to-overview-flow-preview.html](./manual-order-schedule-to-overview-flow-preview.html) | **全体把握 → 生産スケジュール（一時）→ 反映後の全体把握** の縦フロー（静的モック） |
| [manual-order-overview-pane-row-detail-preview.html](./manual-order-overview-pane-row-detail-preview.html) | **上ペイン（全体把握）カード内の行明細（高密度）** — 製番·品番·工順を1行、機種名·品名を2行目。**項目ラベルなし**。手動vs自動順の差分等は**算出式改善用に保存する想定だがキオスクには出さない**方針を注記。実装ターゲット用静的モック（API は現状資源 CD 集計のみ） |
| [manual-order-device-card-location-machine-preview.html](./manual-order-device-card-location-machine-preview.html) | **上ペイン端末カード** — Location **1行**。行ブロックは **1行目 製番·品番**、**2行目 工順·部品名**（`partName`）、**3行目 機種名**（`machineName`）。**フォントは生産スケジュール一覧（`ProductionScheduleTable` の `text-xs`）と同サイズ**。`ManualOrderDeviceCard` 実装と同趣旨の静的モック |
| [manual-order-band-to-operator-rank-preview.html](./manual-order-band-to-operator-rank-preview.html) | **帯分け → 帯内調整 → 資源CDごとの連番確定 → オペレーター提示** を1画面で表した静的モック。上ペインで編集対象選択、中央で帯編集、右で最終順位の受け渡しイメージを表示 |
| [leader-due-rank-board-preview.html](./leader-due-rank-board-preview.html) | **リーダー順位ボード**（納期ベース・カードグリッド・本番ルート `/kiosk/production-schedule/leader-order-board` の UI 参考） |
| [signage-leader-order-cards-preview.html](./signage-leader-order-cards-preview.html) | **サイネージ FULL: 順位ボード資源CDカード**（`kiosk_leader_order_cards` の見た目改善プレビュー。4列×2段・最大8カード相当・余白詰め） |
| [signage-leader-order-cards-kiosk-aligned-preview.html](./signage-leader-order-cards-kiosk-aligned-preview.html) | **サイネージ FULL: 順位ボード資源CDカード** — **キオスク最新＋コンパクト＋未完のみ**（製番左縁24色・クラスタ行・行下チップ・工順/顧客名なし・機種名10字・完了行非表示）静的モック（レイアウトは **4×2 見本**・本番は **5×2・max10**）。**本番**: コンパクト `20260521-114344-436`・**5×2** `20260521-131417-25249`（Pi5 のみ・[KB-335](../knowledge-base/infrastructure/signage.md#kb-335-キオスク順位ボード資源cdカードkiosk_leader_order_cardsサイネージ-jpeg)） |
| [kiosk-part-measurement-header-strip.html](./kiosk-part-measurement-header-strip.html) | **部品測定・編集画面上部帯**（メタ `<dl>` + 中央寄せ折返しスロット・本番 `KioskPartMeasurementEditTopStrip` のレイアウト参考） |
| [kiosk-assembly-work-session-operator-layout-preview.html](./kiosk-assembly-work-session-operator-layout-preview.html) | **組立作業セッション（オペレータ）** — Before/After。タイトル「組立作業」・1行ヘッダー・テンプレ/Excel 削除・左見出し統合で手順書拡大。[ADR-20260709](../decisions/ADR-20260709-assembly-work-session-operator-layout.md) |
| [kiosk-assembly-home-table-layout-preview.html](./kiosk-assembly-home-table-layout-preview.html) | **組立トップ（/kiosk/assembly）3ペイン** — Before=カード / After=検査図面ライブラリ同系のコンパクト表。登録済みロット・仕掛中・完了を高密度化。右のロット登録は現状維持。**実装反映済（Web）** · HEAD **`a78a36d5`** · Pi5+StoneBase 反映済 · [Plan](../plans/kiosk-assembly-home-table-layout.md) · [ADR Decision 6](../decisions/ADR-20260707-assembly-kiosk-record-approval-and-ui-consistency.md) · [Deployment](../archive/deployments/2026-07.md#kiosk-assembly-home-table-layout-2026-07-09) |
| [kiosk-assembly-home-table-dense-3col-preview.html](./kiosk-assembly-home-table-dense-3col-preview.html) | **組立トップ密度改善案** — 左を**横3列**・行高≈**0.75**（操作は min-h-11）・ロット／仕掛／完了は **▸/▾ 開閉（既定閉じ・案A）**。Before=現行全幅表 / After=クリック可。**実装対象の静的モック** |
| [kiosk-assembly-home-unit-cards-preview.html](./kiosk-assembly-home-unit-cards-preview.html) | **組立トップ（/kiosk/assembly）個体別3ペイン** — 上部KPI、`着手前`/`仕掛中`/`完了・承認` のS/N単位カード。閉じたカードは製番・S/N・進捗+機種名の1.5行、詳細・操作は開いたときだけ。カード内状態ラベルなし。右のロット登録は現状維持。 |
| [kiosk-inspection-drawing-library-retire-and-keypad-preview.html](./kiosk-inspection-drawing-library-retire-and-keypad-preview.html) | **検査図面ライブラリ v2 初期案（旧）** — 上バーの数字テンキーと行操作のBefore/After。現行repo実装は**図面名の全件サーバー数字検索**・40件超過案内・履歴直後の**無効ON/OFF**（無効化済み項目の表示切替、行の無効操作は常時表示）へ更新済み。正確な操作確認は本番共通DEVプレビューを使用。[Plan](../plans/kiosk-inspection-drawing-server-digit-search-retire-mode.md) |
| [kiosk-inspection-drawing-depth-through-mode-preview.html](./kiosk-inspection-drawing-depth-through-mode-preview.html) | **検査図面 右ペイン v2** — 十字キー**1行**・**補足/深さモードタイトル削除**・基準値**ラベル+入力1行（狭幅）**・削除ボタン高さ半分で**一点削除/全削除**・通し切替。Before=スクショ相当。**実装前・クリック可** |
| [kiosk-self-inspection-autosave-callout-preview.html](./kiosk-self-inspection-autosave-callout-preview.html) | **自主検査・検査図面 UI案（概要）** — 氏名NFCゲート＋下書き自動保存/確定、指差し概要、同一キー既存時の新規禁止。**実装前・静的** |
| [kiosk-self-inspection-record-approval-dense-preview.html](./kiosk-self-inspection-record-approval-dense-preview.html) | **検査記録確認・高密度レイアウト案** — 説明文削除、左カードは製番＋半角機種名を主表示、詳細メタを2行化、重複する汎用検査員ボタンを削除、点検2列化・測定値2倍・鮮明な規格外行・横スクロールなし。**実装前・静的** |
| [kiosk-inspection-drawing-callout-pointer-preview.html](./kiosk-inspection-drawing-callout-pointer-preview.html) | **検査図面 指差し記号（実機1280×17rem）** — キャンバス主導＋右ペイン1行。ナッジ半高・名称ラベル+select1行。肥大反例つき。**実装前・静的** |
| [kiosk-inspection-drawing-edit-existing-sop.html](./kiosk-inspection-drawing-edit-existing-sop.html) | **生成済み・直接編集禁止** — 本番Reactルートから固定Playwrightで生成した検査図面取説。10シート・45操作をシート別の実画面状態で生成し、丸数字は対象DOMの右下角へ結び付ける。選択したカードだけを必須は橙実線、任意は控えめなスレート破線で対象へ接続する。`pnpm kiosk-sop:generate` で画像・HTML・manifestを同時更新する。**正本**: [semantic target correction ExecPlan](../plans/kiosk-sop-semantic-target-correction-execplan.md) · [ADR](../decisions/ADR-20260801-kiosk-sop-generated-from-production-ui.md) |
| [kiosk-inspection-drawing-dimension-tolerance-sop-1page.html](./kiosk-inspection-drawing-dimension-tolerance-sop-1page.html) | **検査図面 寸法・公差 SOP（A4横1枚・レイアウト見本）** — 6手順のコアのみ。見た目/step-railの型。現場の既存編集正本ではない。**正本**: [Plan](../plans/kiosk-inspection-drawing-dimension-tolerance-sop-1page.md) · [ADR](../decisions/ADR-20260728-inspection-drawing-sop-step-rail.md) |
| [kiosk-inspection-drawing-mode-row-and-library-copy-preview.html](./kiosk-inspection-drawing-mode-row-and-library-copy-preview.html) | **検査図面 調整案** — モード「丸数字/矢視」を右ペイン1行へ、ライブラリは「編集」＋新規無効のみ（注記削除）。**実装対象の静的モック** |
| [inspection-drawing-tablet-mock.html](./inspection-drawing-tablet-mock.html) | **検査図面テンプレート作成（タブレット 800×1280 / 1280×752）** — 閲覧画面「⋮」→検査図面の一覧と作成画面。上に図面、下に点の設定と専用数字キー。承認済み・クリック可。**正本**: [ExecPlan](../plans/inspection-drawing-tablet-execplan.md) |
| [kiosk-part-measurement-template-picker.html](./kiosk-part-measurement-template-picker.html) | **部品測定・テンプレート選択（提案）**（日程固定コンテキスト・候補一覧・図面アイコン＋ホバープレビュー・新規作成導線） |
| [kiosk-rank-board-card-single-preview.html](./kiosk-rank-board-card-single-preview.html) | **キオスク順位ボード・カード1件**（本番 `LeaderOrderResourceCard` 相当の静的モック。CDN なし） |
| [kiosk-analytics-bi-dashboard-preview.html](./kiosk-analytics-bi-dashboard-preview.html) | **キオスク集計（`/kiosk/rigging-analytics`）BI レイアウト改善案** — KPI 帯・Top N・当日コンパクト／スクロール不要の静的モック |
| [kiosk-analytics-dads-system-refactor-preview.html](./kiosk-analytics-dads-system-refactor-preview.html) | **キオスク集計 — DADS 寄せリファクタ案** — **図表（円・棒）主役**・数値表は従。ラベル **14px 未満なし**・8px スケール・字重 400/700。2×2/当日の静的モック（本番非接続） |
| [kiosk-analytics-action-first-preview.html](./kiosk-analytics-action-first-preview.html) | **キオスク集計 — 未返却を主役にした再設計（2026-10-05 採用）** — 実寸 1920×1080。指標 5 枚（貸出中・期限超過・月の持出/返却・6か月推移）と 4 列（未返却・社員別・資産別・今日）。円グラフは廃止。数値は見本 |
| [loan-report-supply-hero-actions-preview.html](./loan-report-supply-hero-actions-preview.html) | **貸出レポート・過不足ペイン** — 帯＋5緊張度バー＋チップ（**説明文なし**）、文章は**所見のみ**（本番 `loan-report-html-renderer` と同方針） |
| [loan-report-gap-bottleneck-preview.html](./loan-report-gap-bottleneck-preview.html) | **過不足ペイン案** — 余力vs需要圧の二段＋**アイテム単位ボトルネック5件**（同一ペイン・静的モック） |
| [loan-report-group-timeseries-preview.html](./loan-report-group-timeseries-preview.html) | **過不足ペイン内・グループ経時** — A4 1枚想定、本番と同スケールのカード幅に<strong>薄型経時SVG＋ボトルネック2行</strong>を収めたモック |
| [loan-report-item-surplus-preview.html](./loan-report-item-surplus-preview.html) | **貸出レポート・アイテム軸パネル** — 需要バー＋即時在庫ラインに **機械的な短文** を右列に足す案（本番と同面積想定） |
| [mobile-placement-redesign-mock.html](./mobile-placement-redesign-mock.html) | 配膳スマホ 全6画面の見本、2026-10-16 採用 |
| [mobile-placement-shelf-register-layout-preview.html](./mobile-placement-shelf-register-layout-preview.html) | **配膳スマホ・棚番登録** — 現状 vs 改善案（**確定をヘッダー「棚番を登録」**・選択中を右・見出し省略・番号拡大）。**実装は未反映** |
| [mobile-placement-register-section-stack-preview.html](./mobile-placement-register-section-stack-preview.html) | **配膳スマホ・下半（登録済み棚番 + 製造order）** — エリア／列ボタンと製造order行の**重なり問題** vs **縦積み修正案**（`flex-1` 見直しのイメージ） |
| [mobile-placement-verify-collapsible-preview.html](./mobile-placement-verify-collapsible-preview.html) | **配膳スマホ・照合の折りたたみ** — **既定は閉じる**・「展開」で移動票/現品票・閉じるで下半を広く。下半は棚6・QR・＋・製造order・**新規/既存/登録を1行**（登録は既存の右・見出し・ヒント文なし） |
| [mobile-placement-main-page-detail-preview.html](./mobile-placement-main-page-detail-preview.html) | **配膳スマホ・メイン画面** — `MobilePlacementVerifySection`（折りたたみ）＋ `MobilePlacementRegisterSection` の**本番レイアウトに準拠**した静的プレビュー（一例状態）。照合の展開UIは `mobile-placement-verify-collapsible-preview.html`。本番Reactとの差分・許容範囲は [mobile-placement-main-page-preview-parity.md](../plans/mobile-placement-main-page-preview-parity.md) |
| [mobile-placement-placement-board-all-cases-preview.html](./mobile-placement-placement-board-all-cases-preview.html) | **配膳スマホ・棚一覧・俯瞰（全案）** — **案A** 棚俯瞰カード / **案B** 9ゾーン色分けマップ＋ゾーン内棚 / **案C** 棚で見る・部品で探すタブ / **案D** 注意バッジ。**実装前の静的モック** |
| [mobile-placement-part-find-min-steps-preview.html](./mobile-placement-part-find-min-steps-preview.html) | **配膳スマホ・目的部品の棚を最少手数で探す** — 1画面検索 / スキャン主導 / 履歴1タップ / 候補リストタップ / ミニマル1CTA / 手数比較表。**実装前の静的モック** |
| [mobile-placement-part-name-incremental-search-preview.html](./mobile-placement-part-name-incremental-search-preview.html) | **配膳スマホ・部品名の段階的絞り込み（口頭照会）** — 「テ」→「テー」→確定の状態例、**ソースX/Y 混在リスト**、候補過多ガード。**実装前の静的モック** |
| [mobile-placement-gojuon-prune-nav-preview.html](./mobile-placement-gojuon-prune-nav-preview.html) | **配膳スマホ・五十音＋A–Z カーナビ風** — **よく使う語プリセット**／**アルファベットグリッド**（剪定例あり）／プレフィックスで<strong>使えない文字を消す／薄くする</strong>。**実装前の静的モック** |
| [mobile-placement-part-keyword-and-search-preview.html](./mobile-placement-part-keyword-and-search-preview.html) | **配膳スマホ・登録済み部品を探す最終案** — **五十音・ABC・プリセットの文字ボタンを押した瞬間に条件採用**／**空白区切り AND**（API と同じ前提）／**登録済み候補をリアルタイム絞り込み**／**不要ボタンは非表示**。補助候補なしの静的モック |
| [kiosk-shelf-master-edit-dialog-compact-preview.html](./kiosk-shelf-master-edit-dialog-compact-preview.html) | **棚マスタ・区画「編集」Dialog（コンパクト案）** — モーダル上限 920px / 92dvh、map 26rem 正方形・スクロールなし、dock 縦スクロールで棚番パイ・保存まで到達。**本番反映済み**（`fix/kiosk-shelf-master-zone-dialog-compact` · **`2e73aeed`**） |
| [kiosk-shelf-master-9grid-view-edit-popup-preview.html](./kiosk-shelf-master-9grid-view-edit-popup-preview.html) | **棚マスタ — 9マス俯瞰＋編集ポップアップ（B採用・旧案）** — 本番は Dialog + 常時 9 マス俯瞰（[KB-382](../knowledge-base/KB-382-mobile-placement-shelf-layout-master.md)） |
| [kiosk-shelf-master-9grid-edit-popup-ux-preview.html](./kiosk-shelf-master-9grid-edit-popup-ux-preview.html) | **棚マスタ — 9マス編集 Dialog UX 改善案** — 4 列ドック・**確定**（保存統合）・**リセット**・**選択解除**（区画のみ）。**本番反映済み（Web）**: **`ca45c479`**·**Pi5 先行** Detach **`20260524-123432-32158`**·Pi4×4 は未（2026-05-24）·[KB-382 §ドック UX](../knowledge-base/KB-382-mobile-placement-shelf-layout-master.md#layout-editor-dock-confirm-reset-2026-05)·[deployment §ドック](../archive/deployments/2026-05.md#kiosk-shelf-layout-editor-dock-confirm-reset-2026-05-24) |
| [kiosk-shelf-master-9grid-fullscreen-preview.html](./kiosk-shelf-master-9grid-fullscreen-preview.html) | **棚マスタ — 9マス全面（工場全体）** — ミニ 3×3 常時表示の俯瞰 UI 参考 |
| [kiosk-shelf-master-cell-flow-preview.html](./kiosk-shelf-master-cell-flow-preview.html) | **棚マスタ・編集 Dialog（マス中心フロー案）** — 左右並列・タブなし。空マス→部品置き場→Piチップを**同一マス選択でドック入替**。**未採用案の静的モック（クリック可）**（本番は Dialog + 9マス俯瞰・[KB-382](../knowledge-base/KB-382-mobile-placement-shelf-layout-master.md)） |
| [kiosk-shelf-master-zero2w-dialog-preview.html](./kiosk-shelf-master-zero2w-dialog-preview.html) | **Zero2W 担当棚（Dialog 統合前の検討）** — 本番は編集 Dialog 右の棚番パイ（`9a1af348` 以降） |
| [kiosk-shelf-master-zero2w-dialog-a-chips-preview.html](./kiosk-shelf-master-zero2w-dialog-a-chips-preview.html) | Zero2W 割当 UI 案 A（チップ列）·検討用 |
| [kiosk-shelf-master-zero2w-dialog-b-map-preview.html](./kiosk-shelf-master-zero2w-dialog-b-map-preview.html) | Zero2W 割当 UI 案 B（地図主導）·検討用 |
| [purchase-order-lookup-fkobaino-preview.html](./purchase-order-lookup-fkobaino-preview.html) | **購買照会（FKOBAINO）** — **「配膳に戻る」常設**／**スキャンで注文番号を入れて照会**（別途「照会」ボタンなし。入力欄は表示のみ）。**結果: 項目ラベルなし・値のみを縦に（順序は 機種名→製番→品名→品番→個数・本文約2倍）**／配色は配膳メイン（`mpKioskTheme`）に合わせた静的モック |

プレビュー HTML は **外部 CDN やネットワークに依存しません**（macOS のシステムフォントのみ）。`file://` のまま Safari で表示できる想定です。

## Safari で開く（macOS）

1. **Safari を先に起動**する。
2. **Finder** で `manual-order-leader-overview-preview.html` を **Safari のウィンドウにドラッグ＆ドロップ**する。  
   （いちばん確実な方法です。）
3. または Safari メニュー **ファイル → 開く…**（⌘O）で `.html` を選ぶ。

ターミナルから:

```bash
open -a Safari "~/RaspberryPiSystem_002/docs/design-previews/manual-order-leader-overview-preview.html"
open -a Safari "~/RaspberryPiSystem_002/docs/design-previews/manual-order-schedule-to-overview-flow-preview.html"
open -a Safari "~/RaspberryPiSystem_002/docs/design-previews/manual-order-peek-accordion-schedule-preview.html"
open -a Safari "~/RaspberryPiSystem_002/docs/design-previews/manual-order-edit-focus-gray-preview.html"
open -a Safari "~/RaspberryPiSystem_002/docs/design-previews/manual-order-overview-pane-row-detail-preview.html"
open -a Safari "~/RaspberryPiSystem_002/docs/design-previews/manual-order-device-card-location-machine-preview.html"
open -a Safari "~/RaspberryPiSystem_002/docs/design-previews/manual-order-band-to-operator-rank-preview.html"
```

※ **ダブルクリックだけ**だと、既定ブラウザが Chrome 等の場合 Safari で開きません。

## それでも開けない・真っ白な場合

**ローカルサーバ経由**（`http://localhost`）ならブラウザのローカルファイル制限を避けられます。

```bash
cd ~/RaspberryPiSystem_002/docs/design-previews
python3 -m http.server 8765
```

ブラウザで `http://127.0.0.1:8765/manual-order-leader-overview-preview.html` を開く。終了はターミナルで `Ctrl+C`。

（リポジトリが別のパスにある場合は、`cd` をその `docs/design-previews` に合わせてください。）

## Cursor / SSH リモートで編集している場合

HTML は **リモート側のディスク**にあることが多く、そのままでは **手元の Mac の Safari からはパスが通りません**。次のいずれかでください。

- 該当 `.html` を Mac にコピー（ダウンロード）してから上記手順で開く。
- 同じリポジトリを **Mac 上にクローン**して、ローカルパスで開く。

## 索引

- プロジェクト全体のドキュメント入口: [docs/INDEX.md](../INDEX.md)
