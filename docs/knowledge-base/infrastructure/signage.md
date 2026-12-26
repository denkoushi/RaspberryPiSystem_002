---
title: トラブルシューティングナレッジベース - サイネージ関連
tags: [トラブルシューティング, インフラ]
audience: [開発者, 運用者]
last-verified: 2026-06-09
related: [../index.md, ../../guides/deployment.md]
category: knowledge-base
update-frequency: medium
---

# トラブルシューティングナレッジベース - サイネージ関連

**カテゴリ**: インフラ関連 > サイネージ関連  
**件数**: 39件  
**索引**: [index.md](../index.md)

デジタルサイネージ機能に関するトラブルシューティング情報

> **注記（2026-11）**: 管理UIは `/admin/signage`（サイネージハブ）へ統合済み（旧 `/admin/signage/schedules`・`/admin/signage/preview` は `/admin/signage` へリダイレクト、`/admin/signage-preview` のルートは無い）。日付付き記録にある `RASPI_SERVER_HOST`・`--follow`・「Pi3 サイネージ専用手順」は旧 `update-all-clients.sh` 時代の記述で、現行の標準経路では該当しない。現行手順は [deployment.md](../../guides/deployment.md) を正本とする。

**設計（端末別スケジュール）**: [ADR-20260407](../../decisions/ADR-20260407-signage-target-client-keys.md) — `SignageSchedule.targetClientKeys`（空=全端末）、`GET /api/signage/content` の `x-client-key` / `clientKey`、レンダ JPEG は `apiKey` 毎に `SIGNAGE_RENDER_DIR` 下へ保存。

**本番デプロイ（2026-04-07・ブランチ `feat/signage-target-client-keys`）**: [deployment.md](../../guides/deployment.md) どおり **Pi5 → Pi4×4 → Pi3 単独**・`RASPI_SERVER_HOST`・**`--detach --follow`**・**各 `--limit` は 1 台ずつ**（`update-all-clients.sh` の並列起動禁止）。**Detach Run ID**: `20260407-141922-13387`（`raspberrypi5`）→ `20260407-142729-31574`（`raspberrypi4`）→ `20260407-143132-2359`（`raspi4-robodrill01`）→ `20260407-143438-18999`（`raspi4-fjv60-80`）→ `20260407-144334-4685`（`raspi4-kensaku-stonebase01`）→ `20260407-144650-13245`（`raspberrypi3`）、各 **`PLAY RECAP failed=0`**。**Pi3**: メモリ確保で lightdm 停止→復旧のため、プレフライト直後は **`signage-lite` が一時 `exit-code`** になり得る；playbook 後段で **lightdm 復旧後に active** で完走するのが通常（下記 [KB-321](#kb-321-キオスク進捗一覧スロットkiosk_progress_overviewのサイネージ表示デプロイ実機検証) と同型）。**CI**: ブランチ push の GitHub Actions **success**。**実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**。**知見（開発）**: `SIGNAGE_RENDER_DIR` は実行時解決に寄せないと、開発機が本番固定パスへ `mkdir` しようとして **EACCES** になり得る（ADR・統合テスト修正と同趣旨）。

**管理UI（2026-04-07・ブランチ `feat/signage-target-client-keys-ui`）**: `/admin/signage/schedules` で **`targetMultiClientDevice`** の端末（`apiKey`）をチェックボックス選択し、**空＝全端末**で保存できる。一覧は対象端末の**要約表示**。API 契約は [ADR-20260407](../../decisions/ADR-20260407-signage-target-client-keys.md) のまま。**本番は Pi5 のみ**で可（管理 Web は Pi5 ホスト）。**Detach Run ID**: `20260407-154339-26008`（**`--limit raspberrypi5`**・Pi4/Pi3 は `no hosts matched`・**`failed=0`**）。**Phase12**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**。**知見**: 端末候補は現状 **`apiKey`（小文字化後）に `signage` を含む**慣習で `ClientDevice` を絞り込み（Android 例: `…-android-signage-161`）、既存割当キーは一覧外でもマージ表示（`signageTargetClientDevices.ts`。将来 `deviceRole` が入れば差し替え想定）。型落ち **Android** の表示用 URL は Web の **`/signage-lite`**（セットアップは [signage-client-setup.md](../../guides/signage-client-setup.md#android-signage-lite)）。**代表ファイル**: `apps/web/src/components/signage/SignageTargetClientsField.tsx`、`apps/web/src/lib/signageTargetClientDevices.ts`、`apps/web/src/pages/signage/SignageLiteDisplayPage.tsx`。

**Android 軽量ページ（2026-04-07・ブランチ `feat/android-signage-lite-page`）**: Web の **`/signage-lite`**（`clientKey` クエリ／`localStorage`・`GET /api/signage/current-image` の **`key=`** 整合・未設定時は案内表示）。**本番は Pi5 のみ**で可（`web` バンドル正本）。**デプロイ**: [deployment.md](../../guides/deployment.md)・`RASPI_SERVER_HOST`・**`--limit raspberrypi5`**・**`--detach --follow`**（対象が Pi5 のみのため **1 台・1 回**）。**Detach Run ID**: `20260407-174723-18058`（**`PLAY RECAP failed=0`**・Pi4/Pi3 は `no hosts matched`）。**Phase12**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 53s・Mac / Tailscale）。**TS**: `clientKey` 未設定で **誤デフォルト画像**へ寄せない（`allowDefaultFallback: false`）。Pi3 は本変更の必須デプロイ対象外（専用手順は従来どおり・リソース僅少）。セットアップは [signage-client-setup.md](../../guides/signage-client-setup.md#android-signage-lite)。**実機（2026-04-08）**: 未登録 `apiKey` では `current-image` が **401** → **`heartbeat` 登録後に 200**。`/signage-lite` のみ不調時は **Chrome のサイトデータ／キャッシュ削除**で復旧した例あり → [KB-337](#kb-337-android-signage-lite-401-chrome)。

**Pi3 サイネージ非表示・Tailscale Key expiry（2026-06-03〜04）**: 現場で **デスクトップのみ**・Pi5 から SSH 不可。**管理画面** `raspberrypi-2`（`<raspberrypi3 の Tailscale IP>`・`tag:signage`）が **Expired**。**Pi5 の `current-image` は 200**（サーバ側は正常）。**Extend key** 後も Pi3 側再認証なしでは不通。**オフィス移設後**は tailnet 復旧・`signage-lite` active・**現場戻し後も表示 OK**。**恒久**: 全常時稼働端末で **Disable key expiry**。**Runbook**: [pi3-signage-tailscale-recovery.md](../../runbooks/pi3-signage-tailscale-recovery.md)・**KB**: [KB-386](#kb-386-pi3サイネージ非表示tailscale-key-expiryとネットワーク経路)・**復旧監視**: `scripts/ops/recover-pi3-signage-remote.sh`（Pi5 上）。

**配膳 Android 部品棚 9 枠（2026-04-13・ブランチ `feat/pi3-android-parts-signage`）**: FULL スロット **`mobile_placement_parts_shelf_grid`**（`OrderPlacementBranchState` を 3×3 ゾーンに集約・**SVG→JPEG**・任意 **`maxItemsPerZone`**）。**本番**: API/Web 正本は **Pi5**、表示の `/signage` 用 Web 更新と **`signage-lite-update`** 経路を取り込むなら **Pi3 も順次**（[KB-321](#kb-321-キオスク進捗一覧スロットkiosk_progress_overviewのサイネージ表示デプロイ実機検証) と同型の **Pi3 専用プレフライト**）。**デプロイ**: [deployment.md](../../guides/deployment.md)・`export RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>"`・`./scripts/update-all-clients.sh feat/pi3-android-parts-signage infrastructure/ansible/inventory.yml --limit "raspberrypi5" --detach --follow` の **成功後**に `./scripts/update-all-clients.sh … --limit "raspberrypi3" --detach --follow`（**1 台ずつ・同一ホストへ並列起動しない**）。**Detach Run ID**（ログ接頭辞 `ansible-update-`）: `20260413-190750-1020`（`raspberrypi5`）→ `20260413-192539-10430`（`raspberrypi3`）、各 **`PLAY RECAP failed=0` / `unreachable=0`**。**実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **54s**・Mac / Tailscale）。**ナレッジ**: [KB-341](#kb-341-mobile-placement-parts-shelf-grid-deploy)・[signage-mobile-placement-parts-shelf-grid.md](../../guides/signage-mobile-placement-parts-shelf-grid.md)。

<a id="self-inspection-machine-board"></a>

**自主検査 部品別進捗（2026-06-08・ブランチ `feat/signage-self-inspection-machine-board`）**:
FULL スロット **`self_inspection_machine_board`**。
自主検査の対象部品を加工機別に集約した部品カードを
**flat page list** でローテーション
（`getRotatingSlideIndex` 共有）。旧 summary と detail/ヒートストリップの別ページは生成しない。
設定: `targetMode`（新規管理UIは `kiosk_active_sessions` / `manual_machine_name`、
`auto_from_leaderboard_status` は legacy wire/runtime 互換、未指定は manual）・
`machineName`（manual 必須）・`resourceCds`（legacy auto 必須・順位ボード相当の資源CD）・
`deviceScopeKey`（manual 推奨 / auto 必須・拠点別 policy）・`maxAutoMachines`（auto のみ保存可・任意・既定5・最大20）・
`slideIntervalSeconds`・`partsPerPage`（管理UIの新規保存は既定6・最大6。API wire は既存設定互換のため1〜12を受理）。
`detailTopN` は旧設定を読み込むための legacy 項目で、管理UIには表示せず、新規保存にも書き出さない。
`kiosk_active_sessions` は無効化されていないセッションを最大200件表示する。
未完了を更新日時順に優先し、空き枠に完了から12時間以内の合格を新しい順に追加する。
完了済みの不合格・判定待ちは表示対象外とし、表示対象が200件を超えた場合は続きがあることを注記する。

カードは **不合格 → 検査完了 → 測定完了 → 検査中 → 測定中 → 未測定 → 合格** の順に表示する。
同じ状態では更新の新しい順、合格はカード内の最新合格時刻順。
キオスクでは、FAIL・NG 等の判定があれば不合格、完了済みで表示対象なら合格とする。
未完了では、検査員の測り直し完了または判定待ちが検査完了、測り直しの着手済みが検査中。
それ以外は作業者の確定件数で測定完了（必要件数以上）、測定中（1件以上で必要件数未満）、未測定（0件）を区別する。
複数セッションは不合格を最優先し、すべて合格なら合格、それ以外は合格を除いた最も未進捗の状態にまとめる。
未測定とほかの状態が混在する場合は測定中とする。
手動・自動では、部品の全行で検査員の状態が分かれば7状態で集約し、分からない行があれば従来どおり件数の合算から判定する。
auto は `deviceScopeKey + resourceCds` 母集団を raw page 走査（500件/chunk・最大 2000 行）し、
自主検査 rowDecorations のみ解決して黄（`in_progress`）機種を選定する（full 一覧・顧客名・フッタチップは省略。
走査上限到達は 1 件プローブで後続有無を判定し、続きがある場合のみ warn ログ＋表示注記。
候補同点時の納期は手動 `dueDate` 優先・無ければ `plannedEndDate`（順位ボードと同じ `displayDue`）。
auto ローテーション ViewModel は **60 秒 TTL** で render 跨ぎ再利用（`SELF_INSPECTION_MACHINE_BOARD_AUTO_ROTATION_VM_CACHE_TTL_MS`））。
資源CDは集約用の内部キーとし、画面には資源マスタの日本語名を表示する（未登録は `名称未登録`）。
加工機名の右の **測 n/m** は作業者の確定件数／必要件数、**検 n/m** は検査員の測り直し完了数／対象数。
必要数以上そろったバッジは緑、それ以外は灰。測り直しが不要な加工機は背景のない薄い灰色の **検 −** を表示する。
auto 複数機種は機種ごとの pages を先に連結せず、全機種のカードを混在させた列へ一括でページングする。
カードの高さは資源行数に応じて動的に調整し、1ページは最大6枚（2列×3段）。高さに収まらない資源行は続きカードへ分割する。
`detailTopN` は旧設定を受理するだけの legacy 項目で、現行 VM では使用せず、詳細取得・ヒートストリップ生成も行わない。
**SPLIT 未対応**（pane-resolver は空 loans ペイン）。折れ線グラフは初版未実装。
機種名→FSEIBAN 解決は `machine-name-fseiban-match.service.ts` の短 TTL インデックスキャッシュ
（`PRODUCTION_SCHEDULE_MACHINE_NAME_FSEIBAN_CACHE_TTL_MS` 既定60秒）。
生産日程行は page 単位 chunk 走査
（`scanProductionScheduleRowsForSignageMachineBoard`・pageSize 500・最大 50 ページ）で装飾し
eligible のみ集約、**表示優先度ソート後**に **2000** 件 cap
（`MAX_SELF_INSPECTION_MACHINE_BOARD_SCHEDULE_ROWS`）+ `hasMore` 表示。
同一 `SignageRenderer.renderCurrentContent()` 呼び出し内では ViewModel を端末×設定キーで共有し、
当該 render バッチ内の重複 DB 走査を抑える（render 間の TTL キャッシュはなし）。
**代表**: `apps/api/src/services/part-measurement/self-inspection-machine-board.service.ts` ·
`apps/api/src/services/signage/self-inspection-machine-board/` · 管理 `/admin/signage`（サイネージハブ）。

**本番デプロイ（2026-06-09 · auto 選定拡張 · ブランチ `feat/signage-self-inspection-machine-board-auto-target`）**:

| 項目 | 内容 |
|------|------|
| **代表コミット** | デプロイ時 **`78fc233c`** · **`main` マージ** [PR #421](https://github.com/denkoushi/RaspberryPiSystem_002/pull/421)（squash **`794dd34b`**） |
| **変更範囲** | **API + Web**（`api`/`web` Docker 再ビルド）· Prisma migration **なし** |
| **対象ホスト** | **`raspberrypi5` のみ**（Pi4 キオスク×4 · Pi3 サイネージは **デプロイ不要** — JPEG 正本は Pi5 API） |
| **標準コマンド** | [deployment.md](../../guides/deployment.md) どおり `export RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>"` · `./scripts/update-all-clients.sh feat/signage-self-inspection-machine-board-auto-target infrastructure/ansible/inventory.yml --limit raspberrypi5 --detach --follow` |
| **Detach Run ID** | **`20260609-140312-5526`** · **`PLAY RECAP ok=134 changed=4 failed=0`** · `Git: changed` |
| **CI** | GitHub Actions **`27184336224`** **success**（push 後） |
| **実機（自動）** | `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **33s** · Tailscale） |
| **実機（手動·現場）** | **OK（2026-06-09）** — `/admin/signage/schedules` で **auto モード**設定後、黄機種のローテーション表示を目視確認 |

**実装知見（auto 選定）**:

- `targetMode=auto_from_leaderboard_status` 時は **`deviceScopeKey` 必須**・**`resourceCds` 空は拒否**（Zod + 管理 UI）。
- 黄（`in_progress`）機種は `deviceScopeKey + resourceCds` 母集団を **raw page 走査**（500/chunk・最大 2000 行）し、**rowDecorations のみ**解決して選定（full 一覧・顧客名・フッタチップは省略）。
- 走査上限到達時は **1 件プローブ**で後続有無を判定し、続きがある場合のみ warn ログ＋表示注記。
- 同点ソートの納期は **`displayDue`**（手動 `dueDate` 優先・無ければ `plannedEndDate`）。
- auto ローテーション ViewModel は **60 秒 TTL**（`self-inspection-machine-board-auto-rotation.cache.ts`）。無効化は CSV 取込・納期書込・生産日程 CRUD・自主検査 CRUD 経路（`self-inspection-machine-board-cache-invalidation.ts`）。
- 循環依存回避のため invalidation は中立モジュールへ分離。期限切れ cache entry は参照時に削除。

**運用知見（Local Notes JA）**:

- **可視化目的が拠点全体の自主検査進捗**の場合、auto モードでも **`resourceCds` に運用中の資源CDをすべて列挙**すれば現行仕様内で最も広い母集団になる（順位ボードと同じ CD 一覧を 1 行 1 件でコピー）。
- 現行上限: **`resourceCds` 最大 32 件** · **`maxAutoMachines` 最大 20** · 走査 **2000 行** cap · 表示は **ローテーション**（一覧ダッシュボード型ではない）。
- **資源CD省略＝全資源自動** は未実装。32 超・20 機種超・一覧型全体把握が必要なら **別 targetMode または Plan** が必要。

**未完了・次アクション**:

- [x] 管理 `/admin/signage/schedules` で **auto モード**設定・黄機種ローテーションの **現場目視**（2026-06-09 OK）。
- [x] 初版 `self_inspection_machine_board`（manual 含む）は **Pi5 デプロイ `20260609-140312-5526` で本番反映済み**。
- [ ] **拠点全体・全資源自動**（`resourceCds` 不要化 or 32 超対応）— 要件あり・未 Plan。
- [ ] **折れ線グラフ**・**SPLIT 対応** — 初版未実装（将来 Plan）。

---

<a id="kb-386-pi3サイネージ非表示tailscale-key-expiryとネットワーク経路"></a>

### [KB-386] Pi3 サイネージ非表示（Tailscale Key expiry とネットワーク経路）

**実施日**: 2026-06-03〜2026-06-04（JST・第2工場 signageMakoRoom / オフィス移設検証）

**Context**:

- 端末: inventory **`raspberrypi3`** · Tailscale **`raspberrypi-2`** · **`<raspberrypi3 の Tailscale IP>`** · **`tag:signage`**
- クライアントキー: **Ansible Vault-managed Pi3 signage client key**
- 表示経路: Pi3 の **`signage-lite`**（`feh` 全画面）が Pi5 の **`GET /api/signage/current-image`**（`x-client-key`）から JPEG を取得（[signage-lite.md](../../modules/signage/signage-lite.md)）
- ネットワーク: `group_vars/all.yml` の **`network_mode: tailscale`**。Pi5 は通常 **`<Pi5 の LAN IP>`**（`local_network`）、Pi3 は **`<raspberrypi3 の LAN IP>`**（別サブネット）。**Pi5 → Pi3 の LAN ping/SSH は不通**（tailnet または同一 10.x 上の direct が前提）

**Symptoms**:

1. サイネージモニターに **Raspberry Pi OS デスクトップのみ**（壁紙・パネル）。**全画面 JPEG なし**
2. Pi3 本体は **電源 ON**（ユーザー認識: 「Pi3 は起動している」）
3. Tailscale 管理画面: **`raspberrypi-2` · Expired 23 hours ago**（Key expiry）
4. Pi5 から: `tailscale ping <raspberrypi3 の Tailscale IP>` → **`peer's node key has expired`** または **timeout** · Ansible **`UNREACHABLE`**
5. Pi5 側 API: secure operator environmentで事前設定した `$PI3_SIGNAGE_CLIENT_KEY` を使い `https://127.0.0.1/api/signage/current-image` を確認 → **HTTP 200**（約 190KB JPEG）— **サーバ・スケジュールは正常**

**Investigation**:

| 仮説 | 検証 | 結果 |
|------|------|------|
| Pi5 サイネージレンダラー障害 | Pi5 上 `current-image` | **REJECTED**（200） |
| `signage-lite` / `feh` 停止のみ | リモート未接続のため後追い | **INCONCLUSIVE**（復旧後は active + feh 確認） |
| Pi3 Tailscale 切断 | `tailscale status` · ping · 管理画面 Expired | **CONFIRMED** |
| 工場 LAN 直で Pi5→Pi3 | Pi5 から `<raspberrypi3 の LAN IP>` ping/SSH | **REJECTED**（不通） |
| Extend key のみで復旧 | 管理画面で Extend · Pi3 でコマンド未実行 | **REJECTED**（Pi5 から依然 SSH 不可） |
| ネットワーク変更で復旧 | Pi3 をオフィスへ移設（ユーザー操作） | **CONFIRMED**（tailnet 復旧・表示復帰・Pi3 上コマンド未実行） |

**Root cause**:

1. **Tailscale Key expiry（製品仕様）**: 端末ノード鍵の定期失効により `raspberrypi-2` が tailnet から外れる（[Tailscale Key expiry](https://tailscale.com/docs/features/access-control/key-expiry)）
2. **Pi3 の API 到達は Tailscale 依存**: `signage_server_url` は `https://{{ server_ip }}`（Tailscale IP）のため、失効中は **JPEG 取得不可** → `/run/signage/current.jpg` 空・`feh` 起動失敗またはデスクトップのみ
3. **工場配置では Pi5 と Pi3 が L2 で直結しない**ため、Tailscale 不通時に **LAN 迂回不可**

**Fix（実施済み・2026-06-04）**:

1. 管理画面: **`Temporarily extend key`**（期限切れ端末の 30 分窓）— 単体では不十分
2. **オフィスへ移設**後、Tailscale が **Online** になり、**サイネージ表示復帰**（ユーザー報告: Pi3 でコマンド未実行）
3. Pi5 からの復旧確認（2026-06-04 08:51 JST）: `tailscale ping` **pong**（`active; direct <raspberrypi3 の LAN IP（現場）>`）· `signage-lite.service` **active** · `feh` 実行中 · `current.jpg` **約 185KB**
4. Pi5 上の監視スクリプト **`scripts/ops/recover-pi3-signage-remote.sh`** が疎通復帰を検知し **復旧コマンド完了**（ログ: `~/recover-pi3-signage.log`）
5. **恒久**: Tailscale 管理画面で **`raspberrypi-2` および他全常時稼働端末**に **`Disable key expiry`** を設定（ユーザー実施）

**Fix（手動・現場でコマンドが必要な場合）**:

Runbook [pi3-signage-tailscale-recovery.md](../../runbooks/pi3-signage-tailscale-recovery.md) を参照。要点:

```bash
# Pi3（tag:signage）
sudo tailscale up --advertise-tags=tag:signage --force-reauth
# または Extend key 窓内で
sudo tailscale up --advertise-tags=tag:signage --reset

tailscale ping -c 2 <Pi5 の Tailscale IP>
sudo /usr/local/bin/signage-update.sh
sudo systemctl restart signage-lite.service
```

**Prevention**:

| 対策 | 内容 |
|------|------|
| **Disable key expiry** | `tag:server` / `tag:kiosk` / `tag:signage` の無人端末で推奨（2026-06-04 全端末適用済み・[KB-387](../infrastructure/security.md#kb-387-常時稼働端末の-tailscale-key-expiry-無効化全端末-disable-key-expiry)） |
| デプロイ前 | Pi5 で `tailscale status` · 対象端末が **Online** でない場合はデプロイ後も表示不可になり得る |
| 現場戻し後 | 管理画面 **Online** + モニター **全画面 JPEG** を確認 |
| リモート復旧 | Pi5 で `recover-pi3-signage-remote.sh` を常駐させると SSH 復帰後に `signage-lite` を再起動可能 |

**切り分け早見表**:

| 見え方 | まず確認 |
|--------|----------|
| デスクトップのみ | Pi3: `systemctl is-active signage-lite` · `ls /run/signage/current.jpg` |
| 上記 + Expired | Tailscale 再認証 or Disable key expiry |
| 画像古い | `signage-lite-update.timer` · Pi5 `current-image` |

**関連 KB**: [KB-443](../infrastructure/security.md#kb-443-pi4-キオスク非表示tailscale-再認証後の-netmap-未同期)（Pi4 キオスク・TS 失効同型）· [KB-385](../infrastructure/security.md#kb-385-pi5-tailscale-needslogin-と-node-key-失効)（Pi5 NeedsLogin / node key expired）· [KB-236](#kb-236-pi3-signage-liteserviceのxsetエラーによる起動失敗と再起動ループ)（xset・feh ループ）

**References**: [Runbook: pi3-signage-tailscale-recovery](../../runbooks/pi3-signage-tailscale-recovery.md) · [deployment.md §ラズパイ3](../../archive/deployments/legacy-operator-guide-through-2026-07.md#ラズパイ3サイネージの更新) · [tailscale-policy.md §Key expiry](../../security/tailscale-policy.md#key-expiry-常時稼働端末) · `scripts/ops/recover-pi3-signage-remote.sh`

**解決状況**: ✅ **復旧済み**（2026-06-04・現場設置・Disable key expiry 適用）

---

<a id="kb-341-mobile-placement-parts-shelf-grid-deploy"></a>

### [KB-341] 配膳 Android 部品棚 9 枠（`mobile_placement_parts_shelf_grid`）本番デプロイ・実機検証

**実施日**: 2026-04-13（本番・第2工場・Tailscale）

**概要（仕様）**:
- サイネージ FULL スロット種別 **`mobile_placement_parts_shelf_grid`**。配膳の現在棚（**`OrderPlacementBranchState`**）を **`parseStructuredShelfCode` 相当（`西-北-02` 形式）**で 3×3 に振り分け、**製番（先頭5）・品名・機種表示キー（最大10）**を **SVG→JPEG** で `GET /api/signage/current-image` へ。ゾーンあたり行数は **`maxItemsPerZone`（任意・1〜200・省略時サーバ既定）**で cap、超過はヘッダに **`+N省略`**。
- **契約**: `apps/api/src/services/signage/signage-layout.types.ts`、`apps/api/src/routes/signage/schemas.ts`（**`kind` ごとの `discriminatedUnion`** で空 `{}` が loans に誤マッチしない）。集約・描画: `apps/api/src/services/signage/mobile-placement-parts-shelf/`。
- **Web**: `/admin/signage/schedules` で種別選択・管理；`/signage` の FULL 分岐で **5 秒周期の `current-image` 更新**（`SignageDisplayPage`）。

**デプロイ（本番）**:
- [deployment.md](../../guides/deployment.md) に従い、**`raspberrypi5`（server）成功後**に **`raspberrypi3`（signage）を単独**（Pi3 はメモリ僅少のため **常に単独・順序厳守**）。
- `export RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>"`
- `./scripts/update-all-clients.sh feat/pi3-android-parts-signage infrastructure/ansible/inventory.yml --limit "raspberrypi5" --detach --follow`
- `./scripts/update-all-clients.sh feat/pi3-android-parts-signage infrastructure/ansible/inventory.yml --limit "raspberrypi3" --detach --follow`

**Detach Run ID**（Pi5 ホスト上ログ接頭辞 `ansible-update-`）:
- `20260413-190750-1020`（`raspberrypi5`・**`PLAY RECAP` `failed=0` / `unreachable=0`**・リモート **exit `0`**）
- `20260413-192539-10430`（`raspberrypi3`・同上）

**実機検証（自動）**:
- `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 54s・Mac / Tailscale）。**内訳**: `GET /api/signage/current-image`（Pi3 **`x-client-key`**）ほか既存ゲート。

**知見・トラブルシューティング**:
- **Pi3**: プレフライトで **lightdm / signage を停止**するため、ヘルス収集時点で **`signage-lite` が一時 `activating (auto-restart)` / `exit-code`** になり得る。Playbook 後段の **lightdm 復旧・サービス再開**後に **`signage-lite.service is active`** で完走するのは [KB-321](#kb-321-キオスク進捗一覧スロットkiosk_progress_overviewのサイネージ表示デプロイ実機検証) と同型。post_tasks で **`unreachable=1`** が出る場合の切り分けは [deployment.md](../../guides/deployment.md)・[KB-086](#kb-086-pi3サイネージデプロイ時のsystemdタスクハング問題) 参照。
- **JPEG が更新されない**: 正本は **Pi5 API の `SignageRenderer`**。スケジュール保存のみでは **コンテナ内レンダラ**が古い場合は `POST /api/signage/render` 経路と **`SIGNAGE_RENDER_DIR`** を確認（既存サイネージと同様）。
- **静的プレビュー HTML**（`docs/design-previews/pi3-signage-android-parts-shelf-preview.html`）はレイアウト目安のみで **本番 JPEG と同一ロジックではない**。

**関連ドキュメント**: [signage-mobile-placement-parts-shelf-grid.md](../../guides/signage-mobile-placement-parts-shelf-grid.md)・[INDEX.md](../../INDEX.md)（当該行）

**解決状況**: ✅ **本番デプロイ・Phase12 実機検証（自動）完了**（2026-04-13）

**追記（2026-04-13・第2回ロールアウト・表示・機種名・本番）**:
- **変更**: 3列目の機種名を **`ProductNo`（製造order）ではなく** 生産スケジュールの **MH/SH 行 `FHINMEI` 集約**（`fetchSeibanProgressRows`・[seiban-progress.service.ts](../../../apps/api/src/services/production-schedule/seiban-progress.service.ts) と同系）に変更。アイテム行フォントを約 **2 倍**。JPEG は **全面スレートパネル廃止**・ゾーン色＋ヘッダ帯 `rgba(0,0,0,0.18)`。`/signage` のレターボックスを **`#333333`** に合わせる。
- **ブランチ**: `fix/mobile-placement-parts-shelf-display-and-machine`（コミット **`9e135252`**）。
- **デプロイ**: [deployment.md](../../guides/deployment.md) どおり **`raspberrypi5` 成功後に `raspberrypi3` 単独**・`export RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>"`・`./scripts/update-all-clients.sh fix/mobile-placement-parts-shelf-display-and-machine infrastructure/ansible/inventory.yml --limit "<host>" --detach --follow`。
- **Detach Run ID**: `20260413-203007-401`（Pi5・**`failed=0`**）→ `20260413-204818-30318`（Pi3・**`failed=1`**：`deploy-staged.yml` の **`signage-daily-reboot.timer` 起動**が **ユニット未導入**で失敗。スクリプトは **`Summary success check: true`**・リモート **exit `0`**）。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（Pi3 **`signage-lite`/timer** 含む）。
- **トラブルシューティング（Pi3・上記 failed=1）**: 当該 Pi3 に **`signage-daily-reboot.timer` が未配置**のとき、ステージド playbook の **timer 起動**が失敗し得る。**Phase12 は通過**（`signage-lite` 系は active）。恒久対応は **Ansible で timer ユニットを配布**するか、inventory の **デバイス既定**を確認（別チケット可）。

**追記（2026-04-13・第3回・Ansible 安定化・`main` に反映済み）**:
- **背景**: Pi3 向けデプロイで **preflight（空きメモリ）と resource-guard の閾値のずれ**、**`lightdm` 停止中に `client` が `signage-lite` を再起動して `feh` が `:0` に繋がらない**、**負荷時の `sudo` 昇格待ちで `UNREACHABLE`** などがあった。
- **`main` の変更（PR）**:
  - [PR #131](https://github.com/denkoushi/RaspberryPiSystem_002/pull/131): `resource-guard` が **`memory_required_mb`** を参照（ハードコード 120 と preflight の二重定義を整理）。
  - [PR #132](https://github.com/denkoushi/RaspberryPiSystem_002/pull/132): Pi3 / Pi Zero 2W の **`memory_required_mb` を 100MB**（実機で 105MB 前後になり 110/120 閾値で落ちるのを回避）。
  - [PR #133](https://github.com/denkoushi/RaspberryPiSystem_002/pull/133): **`stop_lightdm` で判定**し、`lightdm` が既に停止していると `changed=false` になりフィルタが効かない問題を回避。**`client` ロールが `lightdm` 停止中に `signage-lite` を再起動しない**。
  - [PR #134](https://github.com/denkoushi/RaspberryPiSystem_002/pull/134): `inventory.yml` の **`raspberrypi3` に `ansible_become_timeout: 120`**（負荷時の `sudo` 昇格待ちで `UNREACHABLE` になるのを緩和）。
- **本番デプロイ（成功）**: [deployment.md](../../guides/deployment.md) どおり **Pi5 → Pi3** を `update-all-clients.sh` **`--detach --follow`** + **`--limit`**。**Detach Run ID**（ログ接頭辞 `ansible-update-`）: `20260413-222626-2374`（`raspberrypi3`・**`PLAY RECAP` `failed=0` / `unreachable=0`**・post_tasks で `signage-lite` / タイマー起動、`signage-lite.service is active`）。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（Pi3 `signage-lite`/timer を含む）。
- **運用**: Pi5 上で **Ansible を二重起動しない**（ロック・ロールバック大量バックアップのループを避ける）。詳細は [deployment.md](../../guides/deployment.md)・[KB-087](#kb-087-pi3-status-agenttimer-再起動時のsudoタイムアウト)。

<a id="kb-337-android-signage-lite-401-chrome"></a>

### [KB-337] Android `/signage-lite` の画像取得失敗（401）とページのみ表示異常（Chrome サイトデータ・キャッシュ）

**実施日**: 2026-04-08（実機・型落ち Android タブレット・LAN 上 Pi5）

**Context**: 軽量 URL は [signage-client-setup.md](../../guides/signage-client-setup.md#android-signage-lite) の **`/signage-lite?clientKey=…`**。代表例の端末キーは **`client-key-factory-android-signage-161`**。

**Symptoms**:

1. ページ上で **画像が取れない**／`GET https://<host>/api/signage/current-image?key=<apiKey>` が **401 Unauthorized**。  
2. ブラウザで **`current-image` 直リンクだけ**は 200 で JPEG が見えるのに、**`/signage-lite` だけ**古いエラー表示のまま・または期待と違う挙動。

**Investigation**:

- `current-image` の **`key=`** / **`x-client-key`** は **登録済み `ClientDevice.apiKey`** と照合され、未登録は 401（実装: `apps/api/src/routes/signage/render.ts`）。  
- **追記（2026-04-21）**: 端末台帳の新規作成は **`POST /api/clients`（管理者）** 等で行う。**未認証の `POST /api/clients/heartbeat` による upsert 登録は廃止**（本番は `feat/security-hardening-review-gates` 反映済み・[deployment.md](../../guides/deployment.md) 補足 2026-04-21）。
- 症状 (2) は **Chrome のキャッシュ／サイトデータ**と SPA・`localStorage`（`kiosk-client-key`）の不整合が疑われる（`direct URL` はキャッシュ経路が異なるため片方だけ成功し得る）。

**Root cause**:

1. **401**: 当該 **`apiKey` が DB に未登録**（管理者登録未実施または別キー）。  
2. **ページのみ異常**: **古いサイトデータ／キャッシュ**。

**Fix**:

1. **`POST /api/clients`**（`apiKey`, `name`, `location`・**管理者 JWT**）で `ClientDevice` を登録し、`current-image?key=…` が **200** になることを確認する。  
2. Chrome で **当該オリジンの閲覧データ削除**（Cookie・サイトデータ・キャッシュ）を行い、**推奨の `?clientKey=…` 付き URL**から開き直す。

**Prevention**:

- 新規 Android 端末は **表示確認前に管理者登録（`POST /api/clients` または `register-clients.sh`）を一度必ず実行**する運用にする。  
- フロント更新後も **キオスク／常駐ブラウザはスタート URL を正とし、不整合時はサイトデータ削除**を Runbook 化する。

**References**: [signage-client-setup.md](../../guides/signage-client-setup.md#android-signage-lite)・`apps/web/src/lib/client-key/`・`SignageLiteDisplayPage.tsx`・[ADR-20260407](../../decisions/ADR-20260407-signage-target-client-keys.md)（`targetClientKeys`）

### [KB-321] キオスク進捗一覧スロット（`kiosk_progress_overview`）のサイネージ表示・デプロイ・実機検証

**実施日**: 2026-03-31〜2026-04-01（**レイアウト刷新**: 2026-03-31 本番反映・`main` マージ）

**概要（仕様）**:
- サイネージでキオスク進捗一覧相当を **FULL ペイン**として表示するスロット種別 **`kiosk_progress_overview`** を追加。
- **`deviceScopeKey` は必須**（キオスク側スコープと整合する装置スコープ）。既定のページ送り間隔例: **30 秒**、1 画面あたり製番件数 **`seibanPerPage` は 1〜8**（Zod・レンダラー・管理画面入力で **上限 8** に統一。サイネージ JPEG は **4 列×2 段**グリッドのため、9 件以上は cap でページ分割）。
- **グリッド幾何**は `kiosk-progress-overview-layout.ts` の **`computeKioskProgressOverviewGridSlots`** に分離（純関数）。`kiosk-progress-overview-svg.ts` はスロット矩形に従いカードを配置し、チップ列は **clipPath**、部品名は **truncate** でカード外にはみ出しを抑止。
- データは API **`getProductionScheduleProgressOverview`** 系から取得し、**scheduled のみ**ページング。描画は **SVG → JPEG**（`SignageRenderer`）。PDF スロットと同様のページ送りロジックは **`signage-slide-rotation.ts`** に集約。
- 契約（共有型・Zod）: `packages/shared-types` の `KioskProgressOverviewSlotConfig`、API `apps/api/src/routes/signage/schemas.ts`。Web: `SignageDisplayPage`（FULL 分岐で `current-image` 全画面）、`SignageSchedulesPage`（スロット種別・`deviceScopeKey` 設定）。

**デプロイ（本番）**:
- [deployment.md](../../guides/deployment.md) に従い **Pi5 → 各 Pi4 → Pi3** を **`--limit` 1 台ずつ**・同一 `RASPI_SERVER_HOST` へ **`update-all-clients.sh` を並列起動しない**。
- **初回スロット導入**（ブランチ `feature/signage-kiosk-progress-overview`）例: `raspberrypi5` → … → `raspberrypi3`。Detach Run ID 例: Pi5 `20260331-202225-13127`、Pi3 `20260331-205239-1804`（各 `failed=0`）。
- **4列×2段レイアウト**（ブランチ `feature/kiosk-progress-overview-two-row-grid`、2026-03-31）: 同順序で順次デプロイ。Detach Run ID 例: Pi5 `20260331-215024-197`、`raspberrypi4` `20260331-215637-15684`、`raspi4-robodrill01` `20260331-220159-3872`、`raspi4-fjv60-80` `20260331-220531-2062`、`raspi4-kensaku-stonebase01` `20260331-220939-29921`、`raspberrypi3` `20260331-221317-30052`（各 `failed=0`）。

**実機検証（自動）**:
- `./scripts/deploy/verify-phase12-real.sh` → **PASS 38 / WARN 0 / FAIL 0**（**2026-03-31** 実測・4列×2段反映直後。**2026-04-01** 初回導入時も同基準）。**`GET /api/signage/current-image` + Pi3 `x-client-key`** を含む。
- 既存チェック: **`/api/signage/content`** の `layoutConfig`、**`/api/kiosk/production-schedule/progress-overview` 200**、Pi3 **`signage-lite.service` / `signage-lite-update.timer` active** ほか。

**知見・トラブルシューティング**:
- **Pi3 デプロイ直後**: プレフライトで lightdm/signage を止めるため、ヘルスログ上 **一時的に `signage-lite` が `activating (auto-restart)` / `exit-code`** になり得る。Playbook 後段の **lightdm 復旧・サービス再開**まで待つと **`signage-lite.service is active`** で完走するのが通常。
- **ローカルで Prisma マイグレーション検証時**: `20260330120000_photo_tool_similarity_gallery_pgvector` 等で **`CREATE EXTENSION vector`** が必要。Docker の **`postgres:16` 単体イメージ**では拡張が入らず **`extension "vector" is not available`** になり得る。CI/本番相当では **`pgvector/pgvector:pg16`** 等のイメージを使う。
- **`seibanPerPage` > 8**: 設定・API・レンダラーで **8 に cap**（ログ警告）。管理画面でも最大 8。
- **2段化の視認性**: カード高が約半分になり文字・部品行が詰まる。運用上問題なら **4K レンダラ解像度**や将来の **列・段の設定化**（別 ADR）を検討。
- **表示が古い**: Pi3 は **`signage-lite-update`** と **`/api/signage/current-image`** の生成経路。サーバは **`SignageRenderer`** 由来の JPEG が正本（React 管理画面のみでは Pi3 に届かない）。

**関連ファイル（代表）**:
- `apps/api/src/services/signage/signage.renderer.ts`
- `apps/api/src/services/signage/kiosk-progress-overview/kiosk-progress-overview-layout.ts`
- `apps/api/src/services/signage/kiosk-progress-overview/kiosk-progress-overview-svg.ts`
- `apps/api/src/services/signage/signage-slide-rotation.ts`
- `apps/api/src/routes/signage/schemas.ts`
- `apps/web/src/pages/signage/SignageDisplayPage.tsx`
- `apps/web/src/pages/admin/SignageSchedulesPage.tsx`

**解決状況**: ✅ **実装・本番デプロイ・実機検証（Phase12）完了**（初回 2026-04-01・4列×2段反映 2026-03-31）

---

### [KB-335] キオスク順位ボード・資源CDカード（`kiosk_leader_order_cards`）サイネージ JPEG

**概要**:
- FULL スロット種別 **`kiosk_leader_order_cards`**。`/admin/signage/schedules` で **`deviceScopeKey`**（キオスクと同じスコープ）と **`resourceCds`**（1〜32件・表示順）を設定。
- データは生産スケジュール一覧 API と同契約の **`listProductionScheduleRows`**（`allowResourceOnly: true`・資源CDフィルタ）から取得。表示対象はキオスク順位ボードの **「未完」フィルタと同義**（`progress === 完了` の行は **非表示**・`filterLeaderBoardRowsIncompleteForSignage`）。行の並び・表示整形はキオスク **`LeaderOrderResourceCard`** / **`LeaderOrderResourceRow`** に寄せた純関数（`leader-board-pure.ts`）。**製番左縁24色ハッシュ**（`leader-order-seiban-accent-palette.ts`）・**クラスタ行（製番·品目·個数）**・**行下資源チップ**（`buildLeaderboardFooterChipsByPartKeyForScheduleRows`・順位ボードと同契約）。**チェック・手動順位・備考アイコンは JPEG には含めない**（閲覧専用）。
- **5列×2段**（最大 **10** 資源カード/ページ・**2026-05-21 以降**。それ以前の実装は 4×2・最大8）。超過分は **`slideIntervalSeconds`**（既定 30s）でページ送り（`signage-slide-rotation.ts`）。グリッドの外周・カード間ギャップは横幅を活かすよう詰めている（`layout-contracts`・`build-leader-order-cards-svg`）。列数増加時は **`computeKioskProgressOverviewGridSlots`** でカード幅が自動的に狭くなる。
- 契約: `apps/api/src/services/signage/signage-layout.types.ts`、`apps/api/src/routes/signage/schemas.ts`。描画: `apps/api/src/services/signage/leader-order-cards/`（`layout-contracts.ts` がグリッド定数の単一情報源）。`cardsPerPage` / Zod は **1〜10**（既定 **10**）、レンダラーは超過時 **warn**。**ヘッダ（2026-05-21 以降）**: 資源CD（mono）+ **加工機名（`resourceJapaneseNames`）を1行・省略なし**（`leader-order-cards-svg-header.ts`・`truncateChars` 不使用・**折り返しなし**）。色は `leader-order-cards-svg-theme.ts` で高コントラスト寄せ。Web `/signage` は **`getSignageCurrentImageUrl` 全画面**（`kiosk_progress_overview` と同型）。Pi3 `/signage-lite` も同一 JPEG 経路。
- **2026-05-21 キオスク整合（`feat/signage-leader-order-kiosk-aligned`）**: 2026-04-08 までの「納期バッジ＋結合 `machinePartLine`」寄りレイアウトから、キオスク **`LeaderOrderResourceCard` / `LeaderOrderResourceRow`** 最新（製番左縁 **24色ハッシュ**・クラスタ行・行下資源チップ・閲覧専用）へ SVG を再構成。**Web キオスクは変更なし**（配色パレットは Pi5 `leader-order-seiban-accent-palette.ts` で Web `seibanAccentPalette` と同型24色を再実装）。
- **2026-05-22 キオスク全件無色（方針 A · [KB-297 §全件無色](../KB-297-kiosk-due-management-workflow.md#leader-order-board-seiban-accent-no-color-all-items-2026-05-22)）**: キオスク Web は **OR フィルタ未選択時に左縁無色**。**サイネージ JPEG** は **フィルタ UI がなく常に未完行集合**のため、**`leader-order-seiban-accent-palette.ts` の 24 色ハッシュを維持** — キオスク全件表示と **左縁の有無が異なるのは仕様**。
- **2026-05-21 納期表示修正（`fix/signage-leader-order-due-date-from-prisma-date`）**: `listProductionScheduleRows` の **`Date` 型** `dueDate` / `plannedEndDate` を **`scheduleDateToIsoDateString`（`YYYY-MM-DD`）** に正規化してから `formatDueDateSignage`。**`String(Date)` によるロケール文字列化**が原因で全行 **`—`** になっていた回帰を修正。
- **2026-05-21 コンパクト＋未完のみ（`feat/signage-leader-order-cards-compact-incomplete`）**: カード内 **工順・顧客名を非表示**、**機種名10文字上限**（`LEADER_ORDER_SIGNAGE_MACHINE_NAME_MAX_CHARS`）、metrics/tokens で **コンパクト化**。**表示行は未完のみ**（`filterLeaderBoardRowsIncompleteForSignage`・完了行は従来の薄表示から **完全非表示**へ）。フッタチップ解決は **全行**入力のまま（表示行のみフィルタ）。
- **2026-05-21 5列×2段・最大/既定10（`feat/signage-leader-order-cards-5x2-grid-10`）**: `layout-contracts.ts` で **5×2・容量10**。Zod・管理 `SignageSchedulesPage` の **max/既定10**。**既存 `cardsPerPage: 8` 保存スケジュールは8枚のまま**（空き2枠）。カード幅は列数に応じて自動縮小（フォント・行内容は不変）。
- **2026-05-21 ヘッダ加工機名・全文1行（`a2f9a2c5`）**: 5×2 本番後の **`…` 省略回帰**を修正。旧 **`computeLeaderOrderHeaderTruncation` + `truncateChars`** を廃止し、**加工機名は全文・1行**（折り返し禁止）。**現場目視 OK**。
- **2026-05-22 手動順位付き行の背景ハイライト（`feat/kiosk-leader-board-manual-order-row-highlight`）**: **`processingOrder != null` かつ未完**の行ブロックのみ **`rgba(71, 85, 105, 0.82)`**（**サイネージ SVG のみ継続**·キオスク Web は [§行内順位ピッカー](../KB-297-kiosk-due-management-workflow.md#leader-order-board-row-order-rank-picker-2026-05-22) へ pivot）。`leader-board-pure.ts` の **`hasManualOrder`** → `leader-order-cards-svg-schedule-row.ts`。

**代表ファイル**:
- `apps/api/src/services/signage/signage.renderer.ts`（分岐 `kiosk_leader_order_cards`）
- `apps/api/src/services/signage/leader-order-cards/build-leader-order-cards-svg.ts` / `leader-order-cards-svg-card.ts` / `leader-order-cards-svg-header.ts` / `leader-order-cards-svg-schedule-row.ts` / `leader-order-cards-svg-footer-chips.ts` / `leader-order-seiban-accent-palette.ts` / `leader-board-pure.ts` / `leader-order-cards-data.service.ts` / `leader-order-cards-svg-layout-tokens.ts`
- `apps/web/src/pages/admin/SignageSchedulesPage.tsx`
- `apps/web/src/pages/signage/SignageDisplayPage.tsx`
- `apps/web/src/features/kiosk/leaderOrderBoard/LeaderOrderResourceCard.tsx`（`variant="signage"` で React 側閲覧専用にも利用可）

**本番デプロイ（2026-04-07・ブランチ `feat/signage-leader-order-resource-cards`）**: [deployment.md](../../guides/deployment.md) どおり **`RASPI_SERVER_HOST`**・**`--limit raspberrypi5`**・**`--detach --follow`**（JPEG / 管理 Web / API の正本は Pi5 のため **1 台のみ**で可。Pi4/Pi3 の PLAY は `no hosts matched`）。**Detach Run ID**: `20260407-213958-2534`。**`PLAY RECAP`**: `raspberrypi5` **`failed=0`**・リモート **`exit=0`**。**Pi3 専用手順**: 本機能の必須デプロイ対象外（リソース僅少・差分が Pi5 に集約）。Pi3 表示は従来どおり **`signage-lite-update`** が Pi5 の **`/api/signage/current-image`** を取得。

**本番デプロイ（2026-04-08・ブランチ `feat/signage-leader-order-4x8-grid-solid`）**: 初回スロット導入後の追補。**仕様**: `cardsPerPage` / 管理 UI / Zod の **`max 8`** 統一、JPEG SVG 生成の **モジュール分割**（挙動は 4 列×2 段・ページ送りのまま）。**手順**: [deployment.md](../../guides/deployment.md) どおり **`RASPI_SERVER_HOST`**・**`--limit raspberrypi5`**・**`--detach --follow`**（対象 **1 台のみ**・Pi4/Pi3 は `no hosts matched`）。**Detach Run ID**: `20260408-073202-31994`。**`PLAY RECAP`**: `raspberrypi5` **`failed=0`**・リモート **`exit=0`**。**トラブル無し**（本記録時点）。

**本番デプロイ（2026-04-08・ブランチ `feat/signage-leader-order-readability-solid`）**: **工場視認性**（タイポ拡大・1行ヘッダ・高コントラスト）と **SOLID 分割**（`header` / `schedule-row` / `layout-tokens`・`leader-order-cards-svg-header.test.ts`）。**手順**: [deployment.md](../../guides/deployment.md) どおり **`RASPI_SERVER_HOST`**・**`--limit raspberrypi5`**・**`--detach --follow`**（**1 台のみ**・Pi4/Pi3 は `no hosts matched`）。**Detach Run ID**: `20260408-083856-28270`。**`PLAY RECAP`**: `raspberrypi5` **`failed=0`**・リモート **`exit=0`**。**トラブル無し**（本記録時点）。**`main` マージ**: [PR #98](https://github.com/denkoushi/RaspberryPiSystem_002/pull/98)。

**本番デプロイ（2026-05-21・`main` `a2f9a2c5`・ヘッダ加工機名全文）**: **API のみ**。**対象**: **`raspberrypi5` のみ**。**手順**: [deployment.md](../../archive/deployments/2026-05.md#signage-leader-order-header-full-machine-name-2026-05-21)。**Detach**: `20260521-134013-4448`（**`failed=0`**）。**Phase12**: **43/0/0**（約 **46s**）。**現場**: 加工機名 **`…` なし・1行全文 OK**。

**本番デプロイ（2026-05-22・ブランチ `feat/kiosk-leader-board-manual-order-row-highlight`）**: **手動順位付き行ハイライト**（Web + API SVG）。**対象**: **`raspberrypi5` のみ**。**手順**: [deployment.md](../../archive/deployments/2026-05.md#kiosk-leaderboard-manual-order-row-highlight-2026-05-22)。**代表**: **`3acf4c5a`**。**CI**: **`26281606000` success**。**Detach**: `20260522-192111-31816`（**`ok=134` `changed=4` `failed=0`**·`--follow` 約 **816s**）。**Phase12**: **43/0/0**（約 **96s**）。**Pi4/Pi3**: `no hosts matched`（正）。

**本番デプロイ（2026-05-21・ブランチ `feat/signage-leader-order-cards-5x2-grid-10`）**: **5列×2段・最大/既定10**（API + 管理 Web）。**対象**: **`raspberrypi5` のみ**。**手順**: [deployment.md](../../archive/deployments/2026-05.md#signage-leader-order-cards-5x2-grid-10-2026-05-21)。**代表**: **`0fa2d065`**。**CI**: **`26204469250` success**。**Detach**: `20260521-131417-25249`（**`ok=134` `changed=4` `failed=0`**）。**Phase12**: **43/0/0**（約 **28s**）。**`main` マージ**: [PR #314](https://github.com/denkoushi/RaspberryPiSystem_002/pull/314)（squash **`3e37248f`**）。

**本番デプロイ（2026-05-21・ブランチ `fix/signage-leader-order-due-date-from-prisma-date`）**: **納期 `Date` 正規化**（API のみ）。**対象**: **`raspberrypi5` のみ**。**手順**: [deployment.md](../../archive/deployments/2026-05.md#signage-leader-order-due-date-prisma-date-2026-05-21)。**代表**: **`83501b27`**。**CI**: **`26203259837` success**。**Detach**: `20260521-123106-4810`（**`ok=134` `changed=4` `failed=0`**）。**Phase12**: **43/0/0**（約 **27s**）。**`main` マージ**: [PR #313](https://github.com/denkoushi/RaspberryPiSystem_002/pull/313)（squash **`2ca80f84`**）。

**本番デプロイ（2026-05-21・ブランチ `feat/signage-leader-order-cards-compact-incomplete`）**: **コンパクト化＋未完行のみ表示**（API のみ）。**対象ホスト**: **`raspberrypi5` のみ**（`--limit raspberrypi5`・1 台）。**Pi4 / Pi3**: **`skipping: no hosts matched`**（**Pi3 専用手順は未実施で正**）。**手順**: [deployment.md](../../archive/deployments/2026-05.md#signage-leader-order-cards-compact-incomplete-2026-05-21) どおり **`RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>"`**・`./scripts/update-all-clients.sh feat/signage-leader-order-cards-compact-incomplete infrastructure/ansible/inventory.yml --limit raspberrypi5 --detach --follow`（**`main` マージ後は第2引数を `main`**）。**代表コミット**: **`bdc25afb`**。**CI**: GitHub Actions **`26201804495` success**。**Detach Run ID**: `20260521-114344-436`。**`PLAY RECAP`**: `raspberrypi5` **`ok=134` `changed=4` `failed=0` / `unreachable=0`**・リモート **`exit=0`**・ローカル **`--follow` 約 560s**。**実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **33s**）。**`main` マージ**: [PR #312](https://github.com/denkoushi/RaspberryPiSystem_002/pull/312)（squash **`2667fc7f`**）。

**本番デプロイ（2026-05-21・ブランチ `feat/signage-leader-order-kiosk-aligned`）**: **キオスク最新レイアウト整合**（API のみ・`leader-order-cards/` 全面更新）。**対象ホスト**: **`raspberrypi5` のみ**（`--limit raspberrypi5`・1 台）。**Pi4 キオスク / Pi3 サイネージ**: Ansible play **`skipping: no hosts matched`**（**Pi3 専用手順は未実施で正**・JPEG は Pi5 から `signage-lite-update` 取得）。**手順**: [deployment.md](../../archive/deployments/2026-05.md#signage-leader-order-kiosk-aligned-2026-05-21) どおり **`RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>"`**・`./scripts/update-all-clients.sh feat/signage-leader-order-kiosk-aligned infrastructure/ansible/inventory.yml --limit raspberrypi5 --detach --follow`（**`main` マージ後は第2引数を `main`**）。**代表コミット**: **`7b54d992`**。**CI（機能先行）**: GitHub Actions **`26199566787` success**。**Detach Run ID**: `20260521-104347-10606`（接頭辞 `ansible-update-`）。**`PLAY RECAP`**: `raspberrypi5` **`ok=134` `changed=4` `failed=0` / `unreachable=0`**・リモート **`exit=0`**・サマリ **`Git: changed`**・ローカル **`--follow` 約 604s（約 10m）**。**実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **27s**・Tailscale・Pi5 API `<Pi5 の Tailscale IP>`）。**`main` マージ**: [PR #311](https://github.com/denkoushi/RaspberryPiSystem_002/pull/311)（squash **`6cb3bb1e`**）。

**実機検証（自動・2026-04-08 readability）**: `./scripts/deploy/verify-phase12-real.sh`（Mac / Tailscale）→ **PASS 43 / WARN 0 / FAIL 0**（約 **29s**）。

**知見・トラブルシューティング**:
- **JPEG 正本は Pi5**: **Pi3 のみ**更新しても見た目が変わらない場合は **Pi5 API 未更新**を疑う（[KB-321](#kb-321-キオスク進捗一覧スロットkiosk_progress_overviewのサイネージ表示デプロイ実機検証) と同型）。
- **管理画面で資源CDを保存したが JPEG が古い**: **`GET /api/signage/content`** でスケジュールの `layoutConfig` に `kiosk_leader_order_cards` と `resourceCds` が載っているか確認。`slideIntervalSeconds` 待ちのあと、Pi5 上の **`SIGNAGE_RENDER_DIR`** と **`signage-lite`** のポーリングを確認。
- **`cardsPerPage` を 10 にしたが警告ログが出る**: 保存済みスケジュールが旧上限のまま、または Pi5 API が未更新の場合、**再保存**または **`layoutConfig.cardsPerPage` を 1〜10 で整合**。[`signage.renderer.ts`](../../../apps/api/src/services/signage/signage.renderer.ts) は契約外値で **warn**（表示は cap 側に寄せる）。
- **4列のまま・管理画面の上限が8**: **`feat/signage-leader-order-cards-5x2-grid-10`**（**`0fa2d065` 以降**）未反映。Pi5 **api+web** ref とブラウザキャッシュを確認。
- **8枚しか出ない（10にしたい）**: スケジュール保存値が **`cardsPerPage: 8`** のまま（後方互換）。管理画面で **10 に再保存**。
- **ヘッダ加工機名が `…` で切れる**: **`a2f9a2c5` 以前**は `computeLeaderOrderHeaderTruncation` が日本語名を cap。**`a2f9a2c5` 以降の Pi5 api** を確認。5×2 直後に報告された現象 — **本 fix で解消**（現場 OK）。
- **ヘッダを折り返したい**: **現仕様は折り返し禁止**（1行全文）。要望があれば別 ADR。
- **見た目の微調整だけしたい**: 文字サイズ・枠線・色は **`leader-order-cards-svg-layout-tokens.ts`** と **`leader-order-cards-svg-theme.ts`** を優先（描画モジュールへの魔法数散在を避ける）。
- **デザインの目安**: 静的プレビュー [signage-leader-order-cards-kiosk-aligned-preview.html](../../design-previews/signage-leader-order-cards-kiosk-aligned-preview.html)（**コンパクト＋未完のみ**・**2026-05-21 本番反映済み**）。旧レイアウトは [signage-leader-order-cards-preview.html](../../design-previews/signage-leader-order-cards-preview.html)。
- **完了行が薄く残る（2026-05-21 キオスク整合直後）**: **`feat/signage-leader-order-cards-compact-incomplete`**（**`bdc25afb` 以降**）で **非表示**に変更。Pi5 未更新なら opacity 0.52 の旧挙動のまま。
- **カード内行が少ない／空カード**: 資源内が **全完了** → 未完フィルタで **行ゼロ**（仕様）。キオスク **完了フィルタ**と比較。
- **機種名が途中で切れる**: **`LEADER_ORDER_SIGNAGE_MACHINE_NAME_MAX_CHARS`（10）** 意図。定数は `leader-order-cards-svg-layout-tokens.ts`。
- **納期がすべて `—`（ダッシュ）**: **コンパクト本番〜`83501b27` 前**は `String(Prisma Date)` で **`formatDueDateSignage` が空**→ **`—`**。**`fix/signage-leader-order-due-date-from-prisma-date`** 以降の Pi5 ref を確認。キオスクに納期があるのにサイネージだけ無い場合は本件を疑う。
- **キオスクと見た目が違う（2026-05-21 以降）**: Pi5 **`api` ref** が **`83501b27` 以降（納期 fix）または `main` HEAD**か確認。**Pi4 デプロイは不要**（API のみ）。Pi3 は **Pi5 未更新**を疑う。**`deviceScopeKey`** はデータスコープのみ。
- **手動順位行の背景がキオスクと揃わない（2026-05-22 以降）**: **意図的分岐** — キオスク **`949eea9c` 以降**は [§行内順位ピッカー](../../knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-row-order-rank-picker-2026-05-22)（**黄色アンカー**·行背景一定）。サイネージは **`3acf4c5a` 以降 api** で **行背景 `rgba(71,85,105,0.82)`**。**順位未設定 / 完了行**は SVG もハイライトしない。
- **左縁色・行下チップが無い**: 旧 JPEG キャッシュまたはスケジュール未再描画 → `slideIntervalSeconds` 待ち・`SIGNAGE_RENDER_DIR`・`GET /api/signage/content` の `layoutConfig.type === 'kiosk_leader_order_cards'` を確認。
- **行が詰まりすぎ／切れる**: 動的行高は `leader-order-cards-svg-schedule-row.ts` と `layout-tokens`。**チップ数**は `buildLeaderboardFooterChipsByPartKeyForScheduleRows`（キオスク順位ボードと同契約）に依存。

**解決状況**: ✅ **実装・本番デプロイ（Pi5 のみ·初回〜4×8〜readability〜キオスク整合〜コンパクト＋未完〜納期 Date 正規化〜5×2・max10〜ヘッダ加工機名全文〜手動順位行ハイライト 2026-05-22）・Phase12 + 現場目視 OK（ヘッダ全文）**

---

### [KB-322] 管理コンソール サイネージスケジュール一覧（無効レコードの再編集・API分離）

**実施日**: 2026-04-01

**概要（仕様・背景）**:
- **課題**: `GET /api/signage/schedules` が **`enabled: true` のみ**を返していたため、管理画面（`/admin/signage/schedules`）も同じ一覧を使う実装だと、**スケジュールを無効にすると一覧から消え、再有効化や設定修正ができない**。
- **方針**: **公開（匿名）** と **管理（認証）** の契約を分離する（ISP）。
  - **`GET /api/signage/schedules`**: 従来どおり **有効スケジュールのみ**（サイネージ補助・外部が期待する契約を維持）。
  - **`GET /api/signage/schedules/management`**: **`ADMIN` / `MANAGER` のみ**。**有効・無効を含む全件**を同一 `select` で返し、運用上の「今週だけオフ・来週またオン」を可能にする。
- **実装**: `SignageService` に `findScheduleSummaries(where)`（private）と `listSchedulesForManagement()` を追加。`getSchedules()` は `{ enabled: true }` のまま。Web は `getSignageSchedulesForManagement` / `useSignageSchedulesForManagement`。変更のmutation成功時は React Query で `queryKey: ['signage-schedules']` プレフィックス無効化（management 含む）。

**デプロイ（本番）**:
- API / 管理 Web を載せる場合は **Pi5** が正本。[deployment.md](../../guides/deployment.md) に従い **`update-all-clients.sh` + `--limit raspberrypi5`** でよい例（Pi4/Pi3 は今回の差分に必須ではない）。**2026-04-01 実績**: `feat/signage-schedules-admin-list` を Pi5 のみデプロイ、Detach Run ID `20260401-134910-13950`・`PLAY RECAP` `raspberrypi5` **`failed=0`**、`exit=0`。

**実機検証（自動）**:
- **`./scripts/deploy/verify-phase12-real.sh`** → **PASS 39 / WARN 0 / FAIL 0**（2026-04-01・Mac / Tailscale・上記 Pi5 反映直後。既存のサイネージ `layoutConfig` / `current-image` スモークを含む）。
- **統合テスト**: `signage.integration.test.ts` に **未認証 management → 401**、**有効+無効の2件作成後、公開一覧に無効 ID が含まれない・management に含まれる** を追加済み。

**知見・トラブルシューティング**:
- **単一エンドポイント + クエリで認証時のみ全件**も考えられるが、URL で用途が分かる **専用パス**のほうが誤公開・レビュー漏れを減らしやすい。
- **公開一覧に無効行を出したくない**運用は変わらない。管理だけ全件を見えるようにした。
- **401 で management が取れない**: 管理画面ログインセッション・`Authorization` ヘッダが axios クライアントに載っているかを先に切り分ける。

**関連ファイル（代表）**:
- `apps/api/src/services/signage/signage.service.ts`
- `apps/api/src/routes/signage/schedules.ts`
- `apps/api/src/routes/__tests__/signage.integration.test.ts`
- `apps/web/src/api/client.ts`
- `apps/web/src/api/hooks.ts`
- `apps/web/src/pages/admin/SignageSchedulesPage.tsx`

**解決状況**: ✅ **実装・本番デプロイ（Pi5 のみ・Detach `20260401-134910-13950`）・Phase12 実機検証（PASS 39/0/0）完了**（2026-04-01）。**`main` 反映**: [PR #70](https://github.com/denkoushi/RaspberryPiSystem_002/pull/70) でマージ済み（`main` 上 GitHub Actions **success**）。

---

<a id="kb-325-split-compact24-loan-cards-pi5-git"></a>

### [KB-325] SPLITレイアウトの貸出カード `splitCompact24`（4×6・仕様・デプロイ・Pi5 Git 権限）

**実施日**: 2026-04-03

**概要（仕様）**:
- **`layoutConfig.layout === 'SPLIT'`** かつペイン **`kind: 'loans'`** のとき、`SignageRenderer` のツール／貸出カードグリッドに **`splitCompact24`** を適用する（旧来の **`contentType: 'SPLIT'`** だけの経路とは別。表示確認は **`GET /api/signage/content`** の `layoutConfig` を正とする）。
- **グリッド**: 最大 **4 列 × 6 行（24 件）**、25 件目以降はオーバーフロー集計。カード高さ（`COMPACT24_CARD_HEIGHT_PX`）は **2026-04-07 以降 164**（Playwright HTML のフッタクリップ対策。経緯・デプロイ実績は [KB-333](../../archive/knowledge-base/KB-333-signage-compact24-footer-kiosk-cancel-readability.md)）。外枠寸法はコード上の `cardHeightPx` に追随。
- **テキスト**: 日付 **`MM/DD・HH:mm`**（1 行）。拠点／主要表示名は **最大 2 行**（はみ出しは省略・API 側の論理分割は `loan-card-text.ts` 等）。敬称は付けない。
- **モジュール**: 契約定数は **`apps/api/src/services/signage/loan-card/loan-card-contracts.ts`**（列・行・カード高・行数上限など）。幾何・テキストは同ディレクトリの純関数＋ `signage.renderer.ts` の `SPLIT_COMPACT24_LOAN_GRID_BASE` で **DRY**。

**ローカルデザイン確認**:
- 静的 HTML: **`apps/api/scripts/html-previews/signage-split-compact24-preview.html`**（例: リポジトリルートで `python3 -m http.server 8765 --directory apps/api/scripts/html-previews` し `http://127.0.0.1:8765/signage-split-compact24-preview.html`）。**ブラウザの折り返しと API の 2 行論理は一致しない**ため、最終確認は API 生成 JPEG またはコンテナ内 `dist` のレンダラ経路で行う。

**デプロイ（本番）**:
- **JPEG を生成する API（Pi5）** が正本。Pi3 サイネージは **`/api/signage/current-image`** の取得・表示のみのため、**本レイアウト変更のデプロイ対象は原則 Pi5**（[deployment.md](../../guides/deployment.md) の `update-all-clients.sh`、**`--limit raspberrypi5`** 等）。Pi3 のみ更新してもレンダラが古い Pi5 のままなら見た目は変わらない。

**実装反映の判定**:
- 「スクリプト完走」のみを成功とみなさない。**Pi5 上で** `git rev-parse HEAD` と **`origin` の対象ブランチ**が一致すること、`docker exec` で API コンテナの `signage.renderer.js` に **`splitCompact24`** が含まれること、をセットで確認する。

**トラブルシューティング（2026-04-03 実績）**:

| 症状 | 原因（特定） | 対処 |
|------|----------------|------|
| `Failed to acquire remote lock on …` | 前回デプロイ中断等で Pi5 上 **`/opt/RaspberryPiSystem_002/logs/.update-all-clients.lock`** が残存 | Pi5 で当該 lock を削除（運用上問題なければ）後、デプロイ再実行 |
| `git reset --hard` で **`unable to create file … 許可がありません`**（`apps/api/.../loan-card/*.ts`） | 当該パスが **`root:root` 所有**のため、デプロイユーザー（例: `<Pi5 のユーザー名>`）がワークツリーを更新できない | `sudo chown -R <Pi5 のユーザー名>:<Pi5 のユーザー名> /opt/RaspberryPiSystem_002/apps/api/src/services/signage/loan-card`（環境に合わせユーザー名を置換）後、再デプロイ |
| Pi3 でレイアウトが変わらない | Pi5 の **API／コンテナが未更新**、またはスケジュールが **`layoutConfig: SPLIT` の loans ペイン**でない | Pi5 を先に更新。`/api/signage/content` で `layoutConfig` とペイン種別を確認 |

**根本原因（ワークツリー `root` 所有・サブセット）**:
- 標準の Ansible **`git checkout` / `git reset`（`become: false` 想定）**や、Dockerfile の **`COPY`**・コンテナ内ビルド、**読み取り専用 bind** だけでは、ホストの該当ソースツリーが **`root` 所有になることは通常ない**。
- 一方で、**手元での `sudo` 付きファイル操作**（例: コンテナからホストへの **`docker cp`**、ホスト上の **`sudo git`** や **`sudo` エディタ**）は **`root` でワークツリーに書き込む**ため、同様の **`git reset` 失敗**を再現する。**いつ誰がどのコマンドか**はホストの shell 履歴・運用ログが無いと断定不能な場合がある（再発時は監査・手順周知で抑止）。

**関連ファイル（代表）**:
- `apps/api/src/services/signage/signage.renderer.ts`
- `apps/api/src/services/signage/loan-card/loan-card-contracts.ts`
- `apps/api/src/services/signage/loan-card/loan-card-layout.ts`
- `apps/api/src/services/signage/loan-card/loan-card-text.ts`
- `apps/api/scripts/html-previews/signage-split-compact24-preview.html`

**解決状況**: ✅ **実装・ナレッジ記録**（2026-04-03）。**`main` 反映**後は [GitHub Actions](https://github.com/denkoushi/RaspberryPiSystem_002/actions) で CI を確認する。

**関連**: HTML/CSS を headless でラスタ化する経路は **`SIGNAGE_LOAN_GRID_ENGINE`** 依存（未設定・欠落時は常に従来 SVG）。切り分けは [KB-327](#kb-327-貸出グリッド-playwright--signage_loan_grid_engine-とデプロイ環境のずれ)。

---

<a id="kb-327-貸出グリッド-playwright--signage_loan_grid_engine-とデプロイ環境のずれ"></a>

### [KB-327] 貸出グリッド Playwright / `SIGNAGE_LOAN_GRID_ENGINE` とデプロイ環境のずれ

**実施日**: 2026-04-03

**概要（仕様）**:
- **`layoutConfig: SPLIT`** × **`kind: 'loans'`** のグリッドは、環境変数 **`SIGNAGE_LOAN_GRID_ENGINE`** で描画エンジンを切り替える。
  - **`svg_legacy`**（既定）: 従来どおり SVG パスでカードグリッドを生成（[KB-325](#kb-325-split-compact24-loan-cards-pi5-git) の幾何・契約と整合）。
  - **`playwright_html`**: 同じ契約（件数・2 行など）で **HTML 文書を生成し Playwright（Chromium）で PNG 化**し、親 SVG の `<image>` として合成する（`PlaywrightLoanGridRasterizer`）。
- **API コンテナ**に値が入っていない、変数名が誤っている、未再作成のまま compose を読んだだけ、などだと **常に既定 `svg_legacy` が選ばれる**。コードとイメージが新しくても **見た目は旧経路のまま**になり得る。
- **設計判断の要約**: [ADR-20260405](../../decisions/ADR-20260405-signage-loan-grid-render-engine.md)。

**恒久配線（本番）**:
- 正本は **`infrastructure/docker/.env`**（Ansible の `docker.env.j2` から生成）。`apps/api/.env` だけでは **compose が読まない**パターンは [KB-318](./ansible-deployment.md#kb-318-pi5-local-llm-via-docker-env) と同型。
- リポジトリ側: `infrastructure/ansible/templates/docker.env.j2` に `SIGNAGE_LOAN_GRID_ENGINE` / `SIGNAGE_PLAYWRIGHT_DEVICE_SCALE_FACTOR` 等、`inventory.yml` の Pi5 例で `api_signage_loan_grid_engine: "playwright_html"`。
- [deployment.md](../../guides/deployment.md) に「コードのみでは不十分・env 必須」の注記あり。

**切り分け手順**:
1. Pi5 上で API コンテナ内: `echo "$SIGNAGE_LOAN_GRID_ENGINE"` または `docker compose ... exec -T api /bin/sh -lc 'echo "$SIGNAGE_LOAN_GRID_ENGINE"'`。期待: 本番で HTML 経路なら **`playwright_html`**。
2. 空・未設定・別名なら、ホストの `infrastructure/docker/.env` と **`docker.env.j2` の展開結果**を確認。応急でホスト `.env` に追記した場合は **`docker compose up -d --force-recreate api`** 等でコンテナに取り込む。
3. ログ（API）で `createLoanGridRasterizer` 付近を確認。**`PlaywrightLoanGridRasterizer`** が選ばれているか（Pi5 に `rg` が無い場合は `grep` / `tail` で代替）。
4. **`GET /api/signage/current-image`** で取得 JPEG が新レイアウトか目視（管理プレビューと Pi3 `current.jpg` は同じ生成経路を正とする）。

**トラブルシューティング表**:

| 症状 | 原因（典型） | 対処 |
|------|----------------|------|
| デプロイ成功表示だが Pi3/プレビューが旧グリッドのまま | API コンテナに **`SIGNAGE_LOAN_GRID_ENGINE=playwright_html` が無い**（未配線・再作成漏れ） | Ansible 恒久化 + Pi5 で `.env` 反映後 **`api` 再作成**。上記切り分けで確認 |
| Playwright 起動失敗・タイムアウト | Chromium/ブラウザパス・メモリ | `Dockerfile.api` の Playwright 依存・`PLAYWRIGHT_BROWSERS_PATH`、API ログ。切り戻しは **`svg_legacy`** |
| 一時的に旧経路へ戻したい | 運用上の切り戻し | `SIGNAGE_LOAN_GRID_ENGINE=svg_legacy` にし `api` 再作成（[KB-325](#kb-325-split-compact24-loan-cards-pi5-git) の SVG レイアウトに戻る） |

**関連ファイル（代表）**:
- `apps/api/src/config/env.ts`（`SIGNAGE_LOAN_GRID_ENGINE` 既定）
- `apps/api/src/services/signage/loan-grid/create-loan-grid-rasterizer.ts`
- `apps/api/src/services/signage/loan-grid/html/loan-grid-document.ts`（HTML 組み立て）
- `apps/api/src/services/signage/loan-grid/html/loan-card-chrome.ts`（枠色・枠線）
- `apps/api/src/services/signage/loan-grid/html/grid-card-html-tokens.ts`（余白・フォント px）
- `infrastructure/ansible/templates/docker.env.j2`
- `infrastructure/ansible/inventory.yml`
- `infrastructure/docker/Dockerfile.api`

**追記（2026-04-03・`main` コミット `11d6f400` 付近）**:
- **仕様**: Playwright/HTML 貸出グリッドについて **`SIGNAGE_LOAN_GRID_ENGINE` や JPEG の外部契約は変更せず**、枠・間隔・フォント計算を **モジュール分割**（上記 `loan-card-chrome` / `grid-card-html-tokens`）。単体テスト `grid-card-html-tokens.test.ts`、手動用プレビュー [`signage-playwright-compact24-live-preview.html`](../../../apps/api/scripts/html-previews/signage-playwright-compact24-live-preview.html)。
- **本番デプロイ**: [deployment.md](../../guides/deployment.md) の `scripts/update-all-clients.sh`。inventory 6 台を **`--limit` 1 台ずつ**・**`--foreground`**（`raspberrypi5` → `raspberrypi4` → `raspi4-robodrill01` → `raspi4-fjv60-80` → `raspi4-kensaku-stonebase01` → `raspberrypi3`）。Pi3 は同ガイドの**サイネージ前提（メモリ確保のプレフライト自動）**に従う。
- **トラブルシュート（Mac 側）**: 作業ディレクトリに **未追跡ファイル**だけがあると `ensure_local_repo_ready_for_deploy` で止まる。必要なら [deployment.md の stash 注記](../../guides/deployment.md) のとおり **`git stash push -u`** で退避してから実行（例: 一時 JPEG）。
- **実機回帰**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 41 / WARN 0 / FAIL 0**（2026-04-03・本番反映直後・Mac / Tailscale・約 **59s**）。

**解決状況**: ✅ **実装・Ansible 恒久化・実機確認・ナレッジ記録**（2026-04-03）。**`main`**: `feat/signage-loan-grid-html` 系マージ後、`update-all-clients.sh --limit raspberrypi5` で `.env` とコンテナの両方に `playwright_html` が維持されることを確認。

---

<a id="kb-330-compact-kiosk-instrument-rigging-deploy"></a>

### [KB-330] キオスク持出一覧の compact 表記（計測・吊具・`compactKioskLines`）と本番順次デプロイ（2026-04-06）

**実施日**: 2026-04-06

**概要（仕様）**:
- **キオスク**の持出一覧で、**工具カードは据え置き**、**計測機器・吊具**のみ **SPLIT 貸出グリッド（`splitCompact24`）に寄せた compact 行**へ揃える（サムネ無し時は左列省略、本文順・吊具 `id` 同行、フッタのコード重複省略など）。
- **サイネージ JPEG** は引き続き **Pi5 API（`SignageRenderer` + 貸出グリッド rasterizer）** が正本。`/signage` **Web プレビュー**は Pi5/Pi4 の **web** 更新が対象。[KB-325](#kb-325-split-compact24-loan-cards-pi5-git)・[KB-327](#kb-327-貸出グリッド-playwright--signage_loan_grid_engine-とデプロイ環境のずれ) の幾何・`SIGNAGE_LOAN_GRID_ENGINE` 契約と整合。

**デプロイ（本番・対象端末のみ・1 台ずつ）**:
- ブランチ **`feat/signage-compact-kiosk-instrument-rigging`**、[deployment.md](../../guides/deployment.md) の **`update-all-clients.sh`**、`export RASPI_SERVER_HOST`（Pi5 ターゲット時・**`--status` でも同様に必須**）。
- **順序**: `raspberrypi5` → `raspberrypi4` → `raspi4-robodrill01` → `raspi4-fjv60-80` → `raspi4-kensaku-stonebase01` → **`raspberrypi3`（常時単独・プレフライトのメモリ確保に従う）**。
- **Detach Run ID（実績・各 `state: success`）**: Pi5 `20260406-113158-19566`、`raspberrypi4` `20260406-114338-17259`、`raspi4-robodrill01` `20260406-114810-18878`、`raspi4-fjv60-80` `20260406-115121-29224`、`raspi4-kensaku-stonebase01` `20260406-115524-3145`、`raspberrypi3` `20260406-115910-3174`。

**実機検証（本番反映直後）**:
- `curl -k https://<Pi5 の Tailscale IP>/api/system/health` → **200**
- `curl -k https://<Pi5 の Tailscale IP>/api/signage/content` → **200**
- Pi3（`<raspberrypi3 のユーザー名>@<raspberrypi3 の Tailscale IP>`）: `systemctl is-active signage-lite.service` → **active**、`ls -lh /run/signage/current.jpg` → **更新時刻確認**
- Pi4 例（`<raspberrypi4 のユーザー名>@<raspberrypi4 の Tailscale IP>`）: `systemctl is-active kiosk-browser.service status-agent.timer` → **active**
- （**自動回帰の完全体**は `./scripts/deploy/verify-phase12-real.sh`。本セッションでは上記スモークを実施。）

**知見・トラブルシューティング**:
- **`RASPI_SERVER_HOST is required`**（旧 `update-all-clients.sh` 時代の事象。現行の standard-ansible-release 経路では該当しない）: デタッチ起動に限らず、**`--status <run_id>`** でも同じ。`export RASPI_SERVER_HOST=<Pi5 の Tailscale IP>` または `<user>@<Pi5 の Tailscale IP>`（[KB-238](./ansible-deployment.md#kb-238-update-all-clientsshでraspberrypi5対象時にraspi_server_host必須チェックを追加)）。
- Pi3 は **単独デプロイ**・完了まで **数分〜十数分**あり得る。`--status` で `success` / `exitCode: 0` を確認してから次へ。

**関連ファイル（代表）**:
- `apps/api/src/services/signage/loan-grid/loan-card-grid.dto.ts`（`compactKioskLines`）
- `apps/api/src/services/signage/loan-grid/html/loan-grid-document.ts`、`html/compact-loan-card-kiosk-html.ts`
- `apps/web/src/pages/signage/SignageDisplayPage.tsx`

**解決状況**: ✅ **本番デプロイ・上記スモーク・ナレッジ記録**（2026-04-06）。**`main` マージ**後は GitHub Actions を確認。

---

<a id="kb-331-signage-loan-grid-html-modern-chrome-stonebase-only"></a>

### [KB-331] 貸出グリッド HTML「モダン外皮」（compact / default・`feat/signage-loan-grid-html-modern-chrome`）と StoneBase01 のみ本番デプロイ（2026-04-06）

**実施日**: 2026-04-06

**概要（仕様）**:
- Playwright/HTML 貸出グリッドの **見た目のみ**（グラデーション・影・オーバーレイ・期限超過のパルス等）。**`SIGNAGE_LOAN_GRID_ENGINE`・JPEG 外部契約・スロット契約は不変**。[KB-327](#kb-327-貸出グリッド-playwright--signage_loan_grid_engine-とデプロイ環境のずれ)・[ADR-20260405](../../decisions/ADR-20260405-signage-loan-grid-render-engine.md) と整合。
- 実装の中心: `apps/api/src/services/signage/loan-grid/html/`（`loan-card-palette.ts`・`loan-grid-document.ts`・`compact-loan-card-html-decor.ts`・`grid-card-html-tokens.ts` 等）。手動プレビュー: [`signage-compact-kiosk-card-gallery.html`](../../../apps/api/scripts/html-previews/signage-compact-kiosk-card-gallery.html)。

**デプロイ（本番・対象 1 台のみ）**:
- 指示どおり **`raspi4-kensaku-stonebase01`（StoneBase01）のみ**。[deployment.md](../../guides/deployment.md) の `update-all-clients.sh`、**`export RASPI_SERVER_HOST`**（`--status` でも必須）、**`--limit raspi4-kensaku-stonebase01`**（複数台時は **1 台ずつ順番**）。**Detach Run ID**: **`20260406-194743-26315`**（`state: success`・`exitCode: 0`）。
- **Pi3 は今回対象外**（別回は [deployment.md](../../guides/deployment.md) の **Pi3 サイネージ専用手順**に従う）（現行: Pi3 も標準経路で更新し、専用手順の節は無い）。

**知見（デプロイ正本の切り分け）**:
- **Pi4 キオスク**更新は、当該端末の **`kiosk-browser` 用 Web バンドル**が主目的。
- **サイネージ JPEG**（`playwright_html` 経路含む）は **Pi5 API コンテナ**が正本。**StoneBase のみ**更新しても、**Pi5 に同ブランチが未反映なら** `GET /api/signage/current-image` の見た目は旧のままになり得る。全工場へ見た目を揃える場合は **Pi5 を含む順次 `--limit`** が必要（[KB-325](#kb-325-split-compact24-loan-cards-pi5-git) と同型の判断）。

**実機検証（反映直後）**:
- Pi5 経由 SSH（[deployment.md](../../guides/deployment.md) の Pi5 hop 例に準拠）: `raspi4-kensaku-stonebase01@<raspi4-kensaku-stonebase01 の Tailscale IP>` に対し `systemctl is-active kiosk-browser.service status-agent.timer` → **`active` / `active`**（2026-04-06 実測）。
- **自動回帰の完全体**: `./scripts/deploy/verify-phase12-real.sh`（本件は StoneBase のみ先行のため未実行。`main` 反映後のフルデプロイ時に合わせて推奨）。

**トラブルシューティング**:
- **`RASPI_SERVER_HOST is required`**（旧 `update-all-clients.sh` 時代の事象。現行の standard-ansible-release 経路では該当しない）: `--status` でも同様（[KB-330](#kb-330-compact-kiosk-instrument-rigging-deploy)・[KB-238](./ansible-deployment.md#kb-238-update-all-clientsshでraspberrypi5対象時にraspi_server_host必須チェックを追加)）。

**解決状況**: ✅ **StoneBase01 のみ本番デプロイ・実機 systemd スモーク・ナレッジ記録**（2026-04-06）。**`main` マージ**後は GitHub Actions を確認。

---

### [KB-292] SPLITレイアウトでloans=0件のときにvisualizationがPDFフォールバックへ崩れる

**発生日時**: 2026-03-06

**事象**:
- 管理コンソールでSPLITレイアウト（左=loans、右=visualization）を設定しているのに、持出0件時に右ペインが「PDF表示」「PDFが設定されていません」などPDF系フォールバックへ崩れる
- Pi3プレビュー・実機・Web `/signage` で一貫して発生

**要因**:
- `SignageRenderer` のSPLIT分岐で `loans.length > 0` 条件があり、0件時に `renderSplitWithPanes` を通らずPDF系フォールバックへ落ちていた
- 右ペインが `visualization` であるにもかかわらず、loans側の条件で分岐が決まっていた

**有効だった対策**:
- ✅ **止血修正**: `loans.length > 0` 条件依存を除去し、0件でも `renderSplitWithPanes` を通す
- ✅ **SignagePaneResolver導入**: SPLIT分岐を `signage-pane-resolver.ts` へ分離し、責務を整理（SRP/OCP/DIP準拠）
- ✅ **Web /signage の visualization 対応**: `GET /api/signage/visualization-image/:id` を追加し、`SignageDisplayPage.tsx` で `slot.kind === 'visualization'` 描画ブロックを追加
- ✅ **回帰テスト追加**: `signage-pane-resolver.test.ts`、`signage.integration.test.ts` に split+visualization+loans=0 ケースを追加

**運用確認手順（実機検証）**:
1. `docs/guides/deployment.md` の標準手順でデプロイ
2. 管理コンソールでSPLIT（左=loans、右=visualization）スケジュールを設定
3. 持出0件の状態で以下を確認:
   - `/api/signage/content` が `layoutConfig` に loans+visualization を返す
   - `/admin/signage-preview`（`/api/signage/current-image`）で右ペインが可視化表示される
   - `/signage` で右ペインの可視化が表示される
   - 左ペインは空表示、右ペインは可視化が維持される

**デプロイ・実機検証結果**（2026-03-06）:
- **デプロイ**: Run ID `20260306-095122-27071`、`state: success`、所要時間約37分
- **対象**: `RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>" ./scripts/update-all-clients.sh main infrastructure/ansible/inventory.yml --detach --follow`
- **実機検証**: APIヘルス（`status: ok`）、`/api/signage/content`（layoutConfig: loans+visualization、tools=0）、`/api/signage/current-image`（JPEG 244KB）、`/api/signage/visualization-image/:id`（200）、Pi3 signage-lite 稼働、`current.jpg` 更新を確認
- **結論**: サイネージ正常表示を確認

**トラブルシューティング（CI/デプロイ）**:
- **getOrCreateTestClientDevice**: `signage.integration.test.ts` で非本番の `test-signage-client-key` を使い、P2002（apiKey 重複）対策として `getOrCreateTestClientDevice` を追加。既存レコードがあれば取得、なければ作成。
- **raspberrypi4 unreachable=1**: デプロイ時に Pi4 がオフラインの場合、`unreachable=1` が発生するが、Pi5/Pi3 は正常デプロイ可能。`tailscale status` で到達不可端末を先に切り分け、`--limit` で到達可能ホストのみデプロイする運用（KB-281 参照）。

**関連ファイル**:
- `apps/api/src/services/signage/signage.renderer.ts`
- `apps/api/src/services/signage/signage-pane-resolver.ts`
- `apps/api/src/routes/signage/visualization-image.ts`
- `apps/web/src/pages/signage/SignageDisplayPage.tsx`
- `apps/api/src/services/signage/__tests__/signage-pane-resolver.test.ts`
- `apps/api/src/routes/__tests__/signage.integration.test.ts`

**解決状況**: ✅ **解決済み**（2026-03-06）

---

### [KB-080] Pi4キオスクがTailscale URL固定でレイアウトが旧状態のままになる

**EXEC_PLAN.md参照**: Phase 8 サイネージ／キオスク回帰対応（2025-12-05）

**事象**:
- Pi4（キオスク端末）の画面が tagモード＋旧レイアウトのまま更新されない
- 管理コンソールのURLや表示スタイルがローカル運用時と一致せず、ユーザーが混乱

**要因**:
- `kiosk-launch.sh` の `--app="https://<Pi5 の Tailscale IP>/kiosk"` がTailscale経路に固定されていた
- `network_mode` を `local` に戻した後も、再デプロイを実施していなかったためURLが上書きされなかった
- Tailscale経路では証明書警告を回避するためのフラグが有効になっており、Chromiumが常にTailscale URLを優先していた

**試行した対策**:
- [x] Pi5経由でPi4へSSHし、`systemctl status kiosk-browser.service` と `cat /usr/local/bin/kiosk-launch.sh` を取得して状況を可視化
- [ ] Ansibleで `network_mode=local` を指定して `deploy.yml` を再実行し、`kiosk_url` 変数からローカルIPを再配布（未実施）
- [ ] `signage/kiosk` ロールに「現在のURLと `current_network` の不一致を検知して警告するタスク」を追加（未実施）

**有効だった対策 / 次のアクション**:
- 調査完了。再デプロイでURLを更新し、`kiosk_launch.sh.j2` に `current_network` の値を埋め込むことで解消予定。

**関連ファイル**:
- `infrastructure/ansible/group_vars/all.yml` (`network_mode`, `server_ip`, `kiosk_full_url`)
- `infrastructure/ansible/templates/kiosk-launch.sh.j2`
- `docs/plans/security-hardening-execplan.md`
- `docs/INDEX.md`（最新アップデート欄）

---

### [KB-127] サイネージUIで自端末の温度表示機能追加とデザイン変更

**EXEC_PLAN.md参照**: 温度表示ロジックの調査と実装（2026-01-03）

**事象**: 
- Pi3のサイネージUIに温度表示がない
- サイネージ左ペインのタイトルが以前のデザインと差異がある（「工具管理データ」→「持出中アイテム」）

**要因**: 
- `signage.renderer.ts`の`getSystemMetricsText()`がPi5の`/sys/class/thermal/thermal_zone0/temp`を読み取っていた
- サイネージレンダラーは`x-client-key`を受け取っていないため、Pi3を特定する方法がなかった
- 左ペインのタイトルが「工具管理データ」に変更されていた

**有効だった対策**: 
- ✅ **解決済み**（2026-01-03）:
  1. `getClientSystemMetricsText()`を実装し、既存の`ClientStatus.clientId: 'raspberrypi3-signage1'`からPi3の状態を取得
  2. `ClientStatus.clientId`に既存のPi3 status-agent client idを指定して、Pi3の温度を取得
  3. `buildSplitScreenSvg`と`buildToolsScreenSvg`に温度表示を追加
  4. フォールバック: 対応する`ClientStatus`が見つからない場合はPi5の温度を表示
  5. 左ペインのタイトルを「工具管理データ」→「持出中アイテム」に変更
  6. Pi3側の処理は一切変更不要（サーバー側のみの変更）

**学んだこと**:
- サイネージ画像はPi5側のサーバーでレンダリングされるため、Pi3へのデプロイは不要
- `ClientStatus.clientId`を使用することで、`x-client-key`なしでもPi3を特定できる
- サーバー側レンダリングの利点: Pi3のリソースを消費せずに機能を追加できる

**解決状況**: ✅ **解決済み**（2026-01-03）

**正常化作業の追記**（2026-01-03）:
- Pi5のTSソース（`apps/api/src/services/signage/signage.renderer.ts`）が旧い実装（「工具管理データ」）のままだった
- 正しい実装（「持出中アイテム」＋`getClientSystemMetricsText()`）をPi5に反映
- APIコンテナを`--no-cache`で再ビルドし、`--force-recreate`で再作成して正常化完了
- Pi3のサイネージ画面で「持出中アイテム」タイトルと温度表示（`CPU xx% Temp yy.y°C`）が正常に表示されることを確認

**学んだこと（追加）**:
- Pi5のリポジトリとコンテナの`dist`が不一致になることがある（TSソースが旧いまま、コンテナは以前のビルドで新実装が含まれていた）
- デプロイ時は必ずTSソースを最新化し、`--no-cache`で再ビルドすることで確実に反映できる
- DEBUG MODEのNDJSONログで、repo/コンテナの不一致を検出できる（`hasTitleString: false`だが`distHasTitle: true`など）

**関連ファイル**:
- `apps/api/src/services/signage/signage.renderer.ts`
- `apps/api/src/lib/prisma.ts`
- `docs/investigation/temperature-display-investigation.md`
- `docs/guides/deployment.md`
- `scripts/debug/signage-normalize-debug.mjs`（DEBUG MODE用の診断スクリプト）

---

---

<a id="kb-236-可視化データソースで再レンダリング失敗が断続発生するdatasource-timeout-5000ms"></a>
### [KB-441] 可視化データソースで再レンダリング失敗が断続発生する（dataSource timeout 5000ms）

**事象**:
- 管理コンソールで可視化ダッシュボードを更新後、`再レンダリング失敗` ダイアログが出る
- APIログに `dataSource timeout (5000ms)` / `Failed to run scheduled signage render` が繰り返し出る

**要因**:
- `uninspected_machines` が `csvDashboardId` の全行を取得し、アプリ側で日付判定していた
- データ量増加時に5秒タイムアウトを超過し、サイネージ全体レンダリングが失敗

**有効だった対策**:
- `MachineService.findDailyInspectionSummaries` で `CsvDashboardRow` 取得時に
  `occurredAt` のJST日次範囲（`gte`/`lt`）をDB側フィルタとして適用
- 期間計算・上限制限・遅延計測を可視化データソース共通ユーティリティへ分離

**運用ルール（再発防止）**:
- 可視化データソースで時系列データを扱う場合、**期間フィルタは必ずDB側で実施**する
- 原則: 「DBで絞る → アプリ側で最終整形」
- 監視時は `Visualization data source is slow` と `dataSource timeout (5000ms)` を優先確認

**関連ファイル**:
- `apps/api/src/services/tools/machine.service.ts`
- `apps/api/src/services/visualization/data-sources/_shared/data-source-utils.ts`
- `apps/api/src/services/visualization/data-sources/uninspected-machines/uninspected-machines-data-source.ts`

---

### [KB-081] Pi3サイネージのPDF/TOOLS画面が新デザインへ更新されない

**EXEC_PLAN.md参照**: Phase 8 サイネージ／キオスク回帰対応（2025-12-05）

**事象**:
- Raspberry Pi 3 のサイネージ画面が、Reactで刷新したモダンUIではなく旧デザインのまま表示される
- PDFスライドショーのページ送りやカードデザインが物理サイネージに反映されず、利用者が変更を確認できない

**要因**:
- 実機が参照しているのは `SignageRenderer`（`apps/api/src/services/signage/signage.renderer.ts`）が生成するJPEGであり、React側のUI更新だけでは反映されない
- Phase 6/7 ではReact UIの改善のみを実施し、サーバー側レンダラーのSVGテンプレートを更新していなかった

**試行した対策**:
- [x] APIコードを確認し、`SignageRenderer` が旧SVGを組み立てていることを確認
- [ ] Pi3から `/var/cache/signage/current.jpg` を取得し、実際に描画されている内容を確認（未実施）
- [x] `SignageRenderer` の `renderTools` / `renderSplit` / `renderPdfImage` をReact版のスタイルに合わせて書き換え（2025-12-05）  
      - グラデーション背景・ガラス調カード・PDF表示のスライド情報表示・CPU/温度メトリクスをSVGで再構築  
      - TOOLS/PDF/SPLITの各モードでサーバーサイド描画結果がReact UIと視覚的に整合するように調整

**有効だった対策 / 次のアクション**:
- 調査段階。Phase 8-2 で新デザインのSVGテンプレートを実装し、`signage-test-plan.md` を更新する。

**関連ファイル**:
- `apps/api/src/services/signage/signage.renderer.ts`
- `apps/web/src/pages/signage/SignageDisplayPage.tsx`
- `docs/plans/security-hardening-execplan.md`
- `docs/archive/guides/signage-test-plan.md`
- `docs/INDEX.md`（最新アップデート欄）

---

---

### [KB-082] 管理コンソールでSPLITを指定してもサイネージAPIが常にTOOLSを返す

**EXEC_PLAN.md参照**: Phase 8 サイネージ／キオスク回帰対応（2025-12-06）

**事象**:
- 管理コンソールで左右2ペイン（SPLIT）を設定しているのに、実機サイネージは単一ペイン（TOOLS）表示のまま
- `/api/signage/content` を確認すると `contentType: "TOOLS"` が返却され、`pdf` 情報も付与されていない

**要因**:
- 営業時間（07:30–21:00）外ではどのスケジュールにも一致せず、デフォルトの TOOLS へフォールバックしていた  
- セキュリティ機能（Tailscale/UFW）ではなく、`SignageService.getContent()` のフォールバック仕様不足が根本原因

**試行した対策**:
- [x] Pi3クライアント側で `SERVER_URL` を Tailscale IP へ一時切替 → サーバーの最新 `current.jpg` とハッシュ一致することを確認（レンダラー改修は反映済み）  
- [x] `prisma.signageSchedule` を直接確認し、営業終了後（21:00以降）はどのスケジュールにも一致せず `TOOLS` にフォールバックしていた事実を把握  
- [x] `SignageService.getContent()` にフォールバック処理を追加し、SPLITスケジュールが存在する場合は優先的に返却するよう改修（2025-12-05）

**有効だった対策 / 残作業**:
- ✅ `/api/signage/content` が営業時間外でも `contentType: "SPLIT"` を返すようになり、Pi3実機も左右ペイン表示へ復帰  
- 🔄 必要に応じてスケジュール（start/end）を見直し、意図的に単一ペインへ切り替えたい時間帯があるかを運用ドキュメントへ追記する

**関連ファイル**:
- `apps/api/src/services/signage/signage.service.ts`
- `apps/api/src/services/signage/signage.renderer.ts`
- `docs/plans/security-hardening-execplan.md`
- `docs/INDEX.md`（最新アップデート欄）

---

---

### [KB-083] サイネージカードレイアウトが崩れる（2カラム固定・サムネ比率）

**EXEC_PLAN.md参照**: Progress (2025-12-06)

**事象**: 
- 工具カードの列幅が不揃いで間延びし、サムネイルの縦横比も崩れて表示が潰れる。ヘッダ文字が大きく表示領域が狭い。

**要因**: 
- サムネイルを`contain`で描画して余白が生じ、列数も可変でグリッドが緩みやすかった。clipがないため角丸内に収まらず、視覚的に崩れていた。

**有効だった対策**: 
- `SignageRenderer`でカード列を2カラムに固定し、gapを20px相当に統一。サムネイルを16:9相当＋`cover`＋`clipPath`で角丸内に収め、タイトル/テキストを縮小。
- Pi5で `docker compose -f infrastructure/docker/docker-compose.server.yml up -d --build api` を実行してデプロイ。Pi3/4への操作は従来通りPi5経由SSHのみで行い、Pi3は`signage-lite`再起動で反映予定。

**学んだこと**: 
- サイネージのカードレイアウトは列数と幅を固定し、サムネイルは`cover`＋`clipPath`で比率と角丸を両立させると崩れを防げる。

**解決状況**: 🔄 進行中（Pi3実機での最終表示確認待ち）

**関連ファイル**: 
- `apps/api/src/services/signage/signage.renderer.ts`
- `infrastructure/docker/docker-compose.server.yml`

---

---

### [KB-084] サイネージSVGレンダラーでカード内テキストが正しい位置に表示されない

**EXEC_PLAN.md参照**: Phase 8 サイネージデザイン調整（2025-12-06）

**事象**:
- サイネージ画面で2列カードレイアウトを実装したが、テキストがサムネイル右側ではなく画面左端に表示される
- 右列のカードにはテキストが一切表示されず、サムネイルのみが描画される

**要因**:
- SVGの `<text>` 要素の `x` 座標に、カード内相対位置（`textAreaX`）をそのまま使用していた
- 正しくは、カードの絶対位置 `x` にカード内相対位置 `textAreaX` を加算した `x + textAreaX` を使用する必要がある

**誤ったコード例**:
```typescript
// ❌ 間違い: textAreaXはカード内の相対位置（例: 120px）
<text x="${textAreaX}" y="${primaryY}">...</text>
```

**正しいコード例**:
```typescript
// ✅ 正解: カードの絶対位置 + カード内相対位置
const textX = x + textAreaX;
<text x="${textX}" y="${primaryY}">...</text>
```

**学んだこと**:
1. **SVGの座標は常に絶対座標**: SVGでは親要素からの相対位置ではなく、ビューポート（画面）からの絶対座標を指定する
2. **カードレイアウトの座標計算**: グリッド内の各カード位置 `(x, y)` を基準に、カード内要素の位置を計算する
   - サムネイル: `x + cardPadding`, `y + cardPadding`
   - テキスト: `x + cardPadding + thumbnailWidth + gap`, `y + textOffset`
3. **2列表示の設定**: `maxColumns: 2`, `maxRows: 3` でグリッドを制御
4. **テキスト縦並び順序**: アイテム名 → 従業員名 → 日付 → 時刻 → 警告（12時間超過時は赤色）
5. **SPLIT右ペインのタイトル/ファイル名/画像の位置決め**:
   - `text`の`y`はベースライン。フォント20pxの場合、下方向に約4pxぶん余白を見込む
   - タイトルとファイル名は基準オフセット（例: titleOffsetY ≈ 22px * scale）で揃える
   - PDF画像開始はタイトル下余白（rightHeaderHeight）を最小化して黒地を最大化（例: rightHeaderHeight ≈ 12px * scale）
   - 外枠余白は0〜2px * scale程度に抑え、上貼り付きだけ防ぐ

**有効だった対策**:
- ✅ すべての `<text>` 要素の `x` 座標を `x + textAreaX` に修正
- ✅ サムネイルの `x`, `y` 座標も同様にカード位置を基準に計算

**関連ファイル**:
- `apps/api/src/services/signage/signage.renderer.ts` (`buildToolCardGrid` メソッド)
- `apps/api/src/services/signage/signage.renderer.ts`（SPLITペインのタイトル/ファイル名/画像オフセット調整）
- `docs/knowledge-base/infrastructure.md`（本エントリ）

---

---

### [KB-085] サイネージTOOLS左ペインを3列化・右ペインの更新文言削除

**EXEC_PLAN.md参照**: Phase 8 サイネージデザイン調整（2025-12-06）

**事象**:
- 左ペイン（TOOLS）が2列のままで表示面積が不足し、サムネイルを大きく表示できない
- 右ペインに「30s更新」表記があり、不要な文言となっている

**要因**:
- `buildToolCardGrid` の `maxColumns` が2に固定されていた
- SPLIT右ペインでスライド間隔を表示していた

**実施した対策**:
- `maxColumns: 3` に変更し、gapを14px相当に微調整してサムネイルを大型化
- SPLIT右ペインの更新間隔表示を削除
- Pi5でAPIビルド → Docker再起動 → Pi3 `signage-lite.service` 再起動

**関連ファイル**:
- `apps/api/src/services/signage/signage.renderer.ts`
- `infrastructure/docker/docker-compose.server.yml`（APIコンテナ）
- `infrastructure/ansible/playbooks/restart-services.yml`（signage-lite再起動）

---

---

### [KB-086] Pi3サイネージデプロイ時のsystemdタスクハング問題

**EXEC_PLAN.md参照**: Phase 8 デプロイモジュール実装・実機検証（2025-12-06）

**事象**:
- Pi3へのAnsibleデプロイ実行時に、`systemd`モジュールのタスクで約44分間ハング
- `update-clients-core.yml`の「Re-enable signage-lite service before restart」タスクで停止
- デプロイプロセスが完了せず、`PLAY RECAP`が出力されない
- 複数のAnsibleプロセスが重複実行され、リソースを消費

**経緯**:
1. **2025-12-06 18:27**: 最初のデプロイ実行（サイネージサービスを停止せずに実行）
   - `ansible-playbook`を実行し、`common`ロールのタスクまで正常に進行
   - `signage`ロールのタスクでサイネージサービスを停止・再起動
   - `update-clients-core.yml`の「Re-enable signage-lite service before restart」タスクでハング
   - 約44分間停止し、デプロイが完了しない

2. **2025-12-06 19:39**: ユーザーから「サイネージを停止してからデプロイする約束を守っていない」と指摘
   - 約束を無視していたことを認識
   - ドキュメントを参照せずに進めていたことを認識

3. **2025-12-06 19:46**: サイネージサービスを停止してから再デプロイを実行
   - `sudo systemctl stop signage-lite.service signage-lite-update.timer`を実行
   - メモリ使用状況を確認（120MB空き）
   - デプロイを再実行

4. **2025-12-06 19:47**: 複数のAnsibleプロセスが重複実行されていることを発見
   - `ps aux | grep ansible`で3つのプロセスを確認
   - 全てのプロセスをkillしてから再実行

5. **2025-12-06 19:59**: サイネージを停止してから実行することで、デプロイが正常に完了
   - `PLAY RECAP`: ok=77, changed=16, failed=0
   - サイネージサービスを再起動し、正常動作を確認

**要因**:
1. **リソース不足**: Pi3のメモリが少ない（1GB、実質416MB）
   - サイネージサービス（`feh`プロセス）が動作していると、メモリ使用量が約295MB
   - デプロイ時の`systemd`モジュール実行時に、メモリ不足でハング
   - `apt`パッケージマネージャーの実行時にもリソースを消費

2. **重複プロセス実行**: 複数のAnsibleプロセスが同時に実行されていた
   - 以前のデプロイプロセスが完全に終了していなかった
   - 新しいデプロイを実行すると、複数のプロセスが競合
   - SSH接続のControlMaster接続が残っていた

3. **標準手順の無視**: ドキュメントに記載されている標準手順を守っていなかった
   - 「サイネージを停止してからデプロイする」という約束を無視
   - ドキュメントを参照せずに進めていた
   - 同じミスを繰り返していた

**有効だった対策**:
- ✅ **サイネージサービスを事前に停止**: デプロイ前に`sudo systemctl stop signage-lite.service signage-lite-update.timer`を実行
- ✅ **メモリ使用状況の確認**: `free -m`でメモリ空き容量を確認（120MB以上確保）
- ✅ **重複プロセスのkill**: デプロイ前に`pkill -9 -f ansible-playbook`で全てのAnsibleプロセスを停止
- ✅ **SSH接続のクリーンアップ**: ControlMaster接続をクリーンアップ
- ✅ **標準手順の遵守**: ドキュメントに記載されている標準手順を必ず守る

**学んだこと**:
1. **リソース制約のある環境でのデプロイ**: Pi3のようなリソースが少ない環境では、デプロイ前に不要なサービスを停止する必要がある
2. **デプロイプロセスの重複実行防止**: デプロイ前に既存のプロセスをkillし、クリーンな状態で実行する
3. **標準手順の重要性**: ドキュメントに記載されている標準手順を必ず守る。無視すると同じミスを繰り返す
4. **メモリ使用状況の監視**: デプロイ前にメモリ使用状況を確認し、十分な空き容量を確保する
5. **ドキュメント参照の徹底**: デプロイ前に必ずドキュメントを参照し、標準手順を確認する

**標準プロセス**（KB-089で更新）:

> **注意（現行手順ではない）**: 以下は2025-12時点の履歴手順。`playbooks/deploy.yml` は削除済みで、Pi3 を個別 SSH・playbook・旧 deploy script・process kill で操作しない。現行は [deployment.md](../../guides/deployment.md) の `update-all-clients.sh` 標準経路に従う。

1. **デプロイ前の準備**:
   ```bash
   # Pi3サイネージサービスを停止・無効化（自動再起動を防止）
   ssh <raspberrypi3 のユーザー名>@<pi3_ip> 'sudo systemctl stop signage-lite.service signage-lite-update.timer'
   ssh <raspberrypi3 のユーザー名>@<pi3_ip> 'sudo systemctl disable signage-lite.service signage-lite-update.timer'
   
   # メモリ使用状況を確認（120MB以上空きがあることを確認）
   ssh <raspberrypi3 のユーザー名>@<pi3_ip> 'free -m'
   
   # 既存のAnsibleプロセスをkill
   ssh <Pi5 のユーザー名>@<pi5_ip> 'pkill -9 -f ansible-playbook; pkill -9 -f AnsiballZ'
   ```

2. **デプロイ実行**:
   ```bash
   # Pi5からPi3へデプロイ
   cd /opt/RaspberryPiSystem_002/infrastructure/ansible
   ANSIBLE_ROLES_PATH=/opt/RaspberryPiSystem_002/infrastructure/ansible/roles \
     ansible-playbook -i inventory.yml playbooks/deploy.yml --limit raspberrypi3
   ```

3. **デプロイ後の確認**:
   ```bash
   # デプロイが正常に完了したことを確認（PLAY RECAPでfailed=0）
   # サイネージサービスを再有効化・再起動
   ssh <raspberrypi3 のユーザー名>@<pi3_ip> 'sudo systemctl enable signage-lite.service signage-lite-update.timer'
   ssh <raspberrypi3 のユーザー名>@<pi3_ip> 'sudo systemctl start signage-lite.service signage-lite-update.timer'
   
   # サービスが正常に動作していることを確認
   ssh <raspberrypi3 のユーザー名>@<pi3_ip> 'systemctl is-active signage-lite.service'
   ```

**解決状況**: ✅ **解決済み**（2025-12-06）

**関連ファイル**:
- `infrastructure/ansible/playbooks/deploy.yml`
- `infrastructure/ansible/tasks/update-clients-core.yml`
- `infrastructure/ansible/roles/signage/tasks/main.yml`
- `docs/guides/deployment.md`（標準プロセスとして追記）
- `docs/guides/ansible-best-practices.md`（ベストプラクティスとして追記）

---

---

### [KB-087] Pi3 status-agent.timer 再起動時のsudoタイムアウト

**EXEC_PLAN.md参照**: Phase 8 デプロイ再実証（2025-12-07）

**事象**:
- Pi3への標準デプロイ実行中、`status-agent.timer` 再起動タスクで `Timeout (12s) waiting for privilege escalation prompt` が発生し `UNREACHABLE`
- `signage-lite.service` や `signage-lite-update.timer` の再起動は成功するが、`status-agent.*` のみ失敗

**要因**:
1. `<raspberrypi3 のユーザー名>` の `sudo -l` を確認したところ、`NOPASSWD` が `signage-lite` 系コマンドのみに限定されていた
2. `status-agent.service` / `status-agent.timer` に対する `systemctl` はパスワードが必要で、Ansibleはbecome passwordを持たないため昇格プロンプト待ちでタイムアウトしていた

**対策**:
- `inventory.yml` にホストごとの `sudo_nopasswd_commands` を定義（Pi3: signage-lite + status-agent、Pi4: kiosk-browser + status-agent）
- `roles/client` に sudoers テンプレート（`/etc/sudoers.d/<user>`）を追加し、上記コマンドに `NOPASSWD` を付与
- `visudo -cf` 検証を組み込み、設定ミスを防止

**結果**:
- 再デプロイ時に `status-agent.timer` もパスワードなしで再起動可能となり、タイムアウトは再現しなくなった
- 既存ノウハウ（サイネージ停止→Ansible→サービス再起動）の中で sudo 権限定の抜け漏れを防止できるようになった

**追加知見（2026-02-03）**:
- `scripts/update-all-clients.sh` の **preflight（`ansible -m ping`）は本来sudo不要**。しかし、環境によっては「becomeが暗黙に有効」だと **sudoプロンプト待ち（12秒）でpreflightが落ちる**ことがある。
  - 対策: **preflightのpingは `ansible_become=false` で強制**し、sudoプロンプト待ちを回避（スクリプト側で固定）。
- `restart-client-service.yml` の **参照系（`systemctl is-enabled/is-active/show`）は root 権限が不要**。ここでbecomeが走ると、同様にsudoプロンプト待ちになり得る。
  - 対策: 参照系チェックは **`become: false` を明示**して堅牢化。
- なお、Pi3で **SSHが `banner exchange timeout`** になる場合（Tailscale pingは通るがSSHだけ不応答）は、Pi3側で `sshd` が応答不能になっている可能性が高く、**再起動で復旧**するケースがある（デプロイを続行する前に接続テストを通す）。

**追加知見（2026-04-13）**:
- `sudo_nopasswd` 整備後も、**負荷時の `sudo` 応答遅延**で Ansible の **`become` が既定 12 秒を超え** `UNREACHABLE` になることがある。`inventory.yml` の **`ansible_become_timeout: 120`**（対象: `raspberrypi3` 等）で緩和した（[PR #134](https://github.com/denkoushi/RaspberryPiSystem_002/pull/134)）。詳細は [KB-341](#kb-341-mobile-placement-parts-shelf-grid-deploy) 第3回追記・[deployment.md](../../guides/deployment.md)。

**関連ファイル**:
- `infrastructure/ansible/inventory.yml`（`sudo_nopasswd_commands`）
- `infrastructure/ansible/roles/client/tasks/main.yml`
- `infrastructure/ansible/roles/client/templates/sudoers-client.j2`
- `docs/guides/deployment.md`（標準プロセスの補足）

---

---

### [KB-088] Prisma P3009 (Signage migrations) 既存型が残存し migrate deploy 失敗

**EXEC_PLAN.md参照**: Phase 8 デプロイ再実証（2025-12-07）

**事象**:
- `pnpm prisma migrate status` が `Following migration have failed: 20251128180000_add_signage_models` を出力
- `pnpm prisma migrate deploy` で `P3018` / `ERROR: type "SignageContentType" already exists`（DBエラー 42710）
- DBには既に`SignageSchedule`/`SignagePdf`/`SignageEmergency`テーブルと `SignageContentType`/`SignageDisplayMode` ENUM が存在していた

**要因**:
- 過去にマイグレーションが途中適用され、DB上では型・テーブルが作成済みだが、Prismaのマイグレーション状態は「failed」のまま残っていた（不整合）

**対策**:
1. **バックアップ取得**: `docker compose exec db pg_dump -U postgres -Fc borrow_return > /var/lib/postgresql/data/backups/borrow_return_pre_20251207.dump`
2. **残存ENUMの確認/削除**: `SELECT typname FROM pg_type ... WHERE typname ILIKE 'signage%';` で存在を確認し、必要に応じて `DROP TYPE IF EXISTS "SignageContentType" CASCADE; DROP TYPE IF EXISTS "SignageDisplayMode" CASCADE;`
3. **マイグレーション状態の調整**: `pnpm prisma migrate resolve --applied 20251128180000_add_signage_models`
4. **整合性確認**: `pnpm prisma migrate deploy` → pendingなしを確認

**結果**:
- `migrate deploy` で pending 0 を確認し、P3009は解消
- Signage関連テーブル/ENUMはDBに存在し、再作成は不要

**関連ファイル/コマンド**:
- `apps/api/prisma/migrations/20251128180000_add_signage_models/migration.sql`
- `/var/lib/postgresql/data/backups/borrow_return_pre_20251207.dump`（DBバックアップ）
- `docker compose -f infrastructure/docker/docker-compose.server.yml exec -T api pnpm prisma migrate status|deploy`

---

---

### [KB-089] Pi3デプロイ時のサイネージサービス自動再起動によるメモリ不足ハング

**EXEC_PLAN.md参照**: Phase 8 デプロイ再実証（2025-12-07）

**事象**:
- `deploy-all.sh`実行中、Pi3へのAnsibleデプロイが12分以上ハング
- Pi3向けAnsibleプロセスが重複起動（親子プロセス）
- ログが`impact-analyzer`で止まり、`deploy-executor`の結果が記録されない
- Pi3のメモリ空きが80-100MB程度で不足（120MB以上必要）

**経緯**:
1. **11:33**: deploy-all.sh実行開始、Pi3サイネージサービスを停止してから実行
2. **11:33-11:45**: Pi3デプロイが進行中、Ansibleプロセスが重複起動
3. **11:45**: Pi4デプロイ開始、Pi3デプロイは継続中
4. **11:48**: Pi3デプロイ完了（756秒）、Pi4デプロイ完了（121秒）、Serverデプロイ完了（45秒）
5. **11:48**: 検証完了、全PASS

**要因**:
1. **サイネージサービスの自動再起動**: `signage-lite-update.timer`が有効なままで、デプロイ中にサイネージサービスが自動再起動し、メモリを消費
2. **メモリ不足**: Pi3のメモリは416MB（実質利用可能120MB程度）。サイネージサービスが起動するとメモリ使用量が約295MBとなり、Ansibleデプロイ時にメモリ不足でハング
3. **標準手順の無視**: KB-086で「サイネージサービスを停止してからデプロイ」と明記されているが、`systemctl disable`で自動再起動を防止する手順が実行されていなかった

**有効だった対策**:
- ✅ **サイネージサービスのdisable**: `sudo systemctl disable signage-lite.service signage-lite-update.timer`で自動再起動を防止
- ✅ **十分な待機時間**: Pi3デプロイに756秒（約12.6分）を要したが、プロセスをkillせずに完了を待った
- ✅ **プロセスの完全停止**: 再実行前に`pkill -9 ansible; pkill -9 -f deploy-all`で全プロセスをkill

**標準プロセス**（KB-086を更新）:

> **注意（現行手順ではない）**: 以下は2025-12時点の履歴手順。`playbooks/deploy.yml` は削除済みで、Pi3 を個別 SSH・playbook・旧 deploy script・process kill で操作しない。現行は [deployment.md](../../guides/deployment.md) の `update-all-clients.sh` 標準経路に従う。

1. **デプロイ前の準備**:
   ```bash
   # Pi3サイネージサービスを停止・無効化（自動再起動を防止）
   ssh <raspberrypi3 のユーザー名>@<pi3_ip> 'sudo systemctl stop signage-lite.service signage-lite-update.timer'
   ssh <raspberrypi3 のユーザー名>@<pi3_ip> 'sudo systemctl disable signage-lite.service signage-lite-update.timer'
   
   # メモリ使用状況を確認（120MB以上空きがあることを確認）
   ssh <raspberrypi3 のユーザー名>@<pi3_ip> 'free -m'
   
   # 既存のAnsibleプロセスをkill
   ssh <Pi5 のユーザー名>@<pi5_ip> 'pkill -9 -f ansible-playbook; pkill -9 -f AnsiballZ'
   ```

2. **デプロイ実行**:
   ```bash
   # Pi5からPi3へデプロイ（deploy-all.sh経由）
   cd /opt/RaspberryPiSystem_002
   NETWORK_MODE=tailscale DEPLOY_EXECUTOR_ENABLE=1 DEPLOY_VERIFIER_ENABLE=1 ROLLBACK_ON_FAIL=1 \
     bash scripts/deploy/deploy-all.sh
   ```

3. **デプロイ後の確認**:
   ```bash
   # デプロイが正常に完了したことを確認（ログでfailed=0）
   # サイネージサービスを再有効化・再起動
   ssh <raspberrypi3 のユーザー名>@<pi3_ip> 'sudo systemctl enable signage-lite.service signage-lite-update.timer'
   ssh <raspberrypi3 のユーザー名>@<pi3_ip> 'sudo systemctl start signage-lite.service signage-lite-update.timer'
   
   # サービスが正常に動作していることを確認
   ssh <raspberrypi3 のユーザー名>@<pi3_ip> 'systemctl is-active signage-lite.service'
   ```

**学んだこと**:
1. **自動再起動の防止**: `systemctl stop`だけでは不十分。`systemctl disable`で自動再起動を防止する必要がある
2. **十分な待機時間**: Pi3デプロイは10-15分かかる可能性がある。プロセスをkillせずに完了を待つ
3. **標準手順の徹底**: KB-086/KB-089の標準手順を必ず実行する。特にPi3デプロイ時は`systemctl disable`を忘れない
4. **注意**: `systemctl disable`だけでは不十分な場合がある。`systemctl mask --runtime`も必要（KB-097 参照。KB-097 の本文は未記録で、番号は backup-restore.md の別件と衝突している。`systemctl mask` の記録は [KB-066](./ansible-deployment.md#kb-066-ラズパイ3でのansibleデプロイ失敗サイネージ稼働中のリソース不足自動再起動401エラー) にある）

**解決状況**: ✅ **解決済み**（2025-12-07）

**関連ファイル**:
- `scripts/deploy/deploy-all.sh`（標準手順参照を追加）
- `docs/guides/deployment.md`（標準プロセスの更新）
- `docs/knowledge-base/infrastructure.md`（KB-086更新、KB-089追加）

**注意**: KB-089の対策（`systemctl disable`）だけでは不十分な場合があります。`systemctl mask --runtime`も必要です（KB-097 参照。KB-097 の本文は未記録で、番号は backup-restore.md の別件と衝突している。`systemctl mask` の記録は [KB-066](./ansible-deployment.md#kb-066-ラズパイ3でのansibleデプロイ失敗サイネージ稼働中のリソース不足自動再起動401エラー) にある）。

---

### [KB-150] サイネージレイアウトとコンテンツの疎結合化実装完了

**EXEC_PLAN.md参照**: サイネージ表示領域の疎結合化（2026-01-06）

**事象**: 
- サイネージのレイアウト（全体/左右）と各エリアのコンテンツ（PDF/持出一覧/将来のCSV可視化）が密結合しており、新しい可視化を追加する際に巨大な`if`分岐の改修が必要だった
- `SPLIT`レイアウトは左=TOOLS / 右=PDF固定で、柔軟なコンテンツ配置ができなかった

**要因**: 
- サーバー側レンダラーが`contentType`に強く依存し、`SPLIT`は左=TOOLS / 右=PDF固定になっていた
- スケジュール返却も`SignageContentType`のif分岐で固定され、新コンテンツ追加のたびに`SignageService`/`SignageRenderer`の両方を改修する必要があった

**実施した対策**: 
- ✅ **データベーススキーマ拡張**: `SignageSchedule`と`SignageEmergency`に`layoutConfig Json?`フィールドを追加
- ✅ **レイアウト設定の型定義**: `SignageLayoutConfig`型を定義し、`layout: FULL | SPLIT`と`slots`配列で柔軟なコンテンツ配置を実現
- ✅ **レガシー形式からの変換**: `convertLegacyToLayoutConfig()`メソッドを実装し、既存の`contentType`/`pdfId`を新形式へ自動変換（後方互換性を維持）
- ✅ **レンダラーの疎結合化**: `renderWithLayoutConfig()`メソッドを実装し、レイアウトごとのキャンバス割当とslotごとのSVG生成を分離
- ✅ **管理コンソールUI拡張**: スケジュール編集画面でレイアウト（全体/左右）と各スロットのコンテンツ種別（PDF/持出一覧）を選択可能に
- ✅ **統合テスト追加**: `layoutConfig`の各組み合わせで`/api/signage/current-image`が正常に動作することを確認

**学んだこと**:
1. **Prisma Client再生成の重要性**: データベースマイグレーション適用後、APIコンテナ内で`pnpm prisma generate`を実行してPrisma Clientを再生成する必要がある。マイグレーションだけでは不十分で、コンテナ再起動も必要
2. **後方互換性の維持**: 既存の`contentType`/`pdfId`形式を新形式へ自動変換することで、既存スケジュールを壊さずに新機能を追加できる
3. **疎結合化の効果**: レイアウトとコンテンツを分離することで、新しいコンテンツ種別（CSV可視化など）を追加する際のコード変更を最小限に抑えられる
4. **デプロイスクリプトの動作**: `scripts/server/deploy.sh`はマイグレーション後にPrisma Clientを再生成するが、コンテナ内のPrisma Clientが古い場合は手動で再生成が必要

**解決状況**: ✅ **解決済み**（2026-01-06）

**実機検証で発見された問題と修正**（2026-01-07）:
1. **SPLITレイアウトで左PDF・右工具管理が機能しない**: `renderWithLayoutConfig()`が左PDF・右工具管理の組み合わせに対応していなかった。`swapSides`パラメータを追加して左右を入れ替えて表示するように修正。
2. **タイトルがハードコードされている**: `buildSplitScreenSvg()`で「持出中アイテム」「PDF表示」が固定されていた。PDF名を動的に表示するように修正。
3. **タイトルとアイテムが被る**: `leftHeaderHeight`を48pxから60pxに増やして、タイトルとカードの間隔を拡大。
4. **PDF表示の重複タイトル**: `fileNameOverlay`がタイトルと重複していた。`fileNameOverlay`を削除し、タイトルのみを表示するように修正。
5. **スケジュールの優先順位ロジック**: マッチしたスケジュールを優先順位順にソートしてから処理するように改善。優先順位が高いスケジュールが優先されることを確認。

**実機検証結果**: ✅ **すべて正常動作**（2026-01-07）
- FULLレイアウト + loansスロット: ✅ 正常
- FULLレイアウト + pdfスロット: ✅ 正常
- SPLITレイアウト + 左loans/右pdf: ✅ 正常
- SPLITレイアウト + 左pdf/右loans: ✅ 正常
- タイトルとアイテムの重なり: ✅ 解消
- PDF表示の重複タイトル: ✅ 解消
- スケジュールの優先順位ロジック: ✅ 正常動作

**関連ファイル**:
- `apps/api/prisma/schema.prisma`（`layoutConfig`フィールド追加）
- `apps/api/prisma/migrations/20260106155657_add_signage_layout_config/migration.sql`
- `apps/api/src/services/signage/signage-layout.types.ts`
- `apps/api/src/services/signage/signage.service.ts`
- `apps/api/src/services/signage/signage.renderer.ts`
- `apps/web/src/pages/admin/SignageSchedulesPage.tsx`
- `docs/archive/guides/signage-layout-config-verification-results.md`
- `apps/api/src/services/signage/signage-layout.types.ts`（型定義）
- `apps/api/src/services/signage/signage.service.ts`（レガシー変換ロジック）
- `apps/api/src/services/signage/signage.renderer.ts`（疎結合化されたレンダラー）
- `apps/web/src/pages/admin/SignageSchedulesPage.tsx`（UI拡張）
- `docs/guides/deployment.md`（Prisma Client再生成の注意事項）
- `.cursor/plans/signage-layout-decoupling.plan.md`（実装計画）

---

## KB-152: サイネージページ表示漏れ調査と修正

**問題**: サイネージのPDFスライドショーで、ページが1ページずつ順番に表示されず、途中のページがスキップされることがある。Pi3のリソース不足の可能性も指摘されていた。

**原因**:
1. **ページ進行ロジックの問題**: `getCurrentPdfPageIndex`関数で、`steps <= 0`の場合（slideInterval未満の経過時間）でも強制的に`steps = 1`としてページを進めていた。これにより、サーバーのレンダリング間隔（20秒）がslideInterval（30秒）より短い場合、30秒経過する前に次のページに進んでしまい、Pi3がページを取得するタイミングとずれてページが飛ばされる問題が発生していた。
2. **Pi3のサービス停止**: `signage-lite.service`が停止・無効化されていたため、サイネージが表示されていなかった。
3. **Pi3の更新タイマーの精度不足（再発要因1）**: `signage-lite-update.timer`は`OnUnitActiveSec=30s`でも、systemd timerのデフォルト`AccuracySec=1min`の影響で実行が「1分単位に丸め/揺れ」ることがある。結果としてPi3の`/api/signage/current-image`取得が30秒おきにならず、サーバー側（30秒ごとにレンダリング/ページ進行）を取りこぼして「1ページずつ見えない（見かけ上ページが飛ぶ）」が発生する。
4. **Pi3の画像更新方式の問題（再発要因2、2026-01-09発見）**: `signage-update.sh`が`mv "${TEMP_IMAGE}" "${CURRENT_IMAGE}"`で画像を置換していたため、**更新のたびに`current.jpg`のinodeが変わる**。`feh --auto-reload`はinotifyでファイル変更を監視するが、inode変更には追従できない場合があり、**画面が更新されない/飛んで見える**ことがある。

**解決策**:
1. **ページ進行ロジックの修正**: `steps <= 0`の場合は、ページを進めずに**同じページを維持**するように変更。`slideInterval`以上経過した場合のみ1ページ進めるように修正。
2. **複数ページ分経過した場合の処理**: 複数ページ分の時間が経過した場合でも、1ページずつ進めるように修正（`steps = 1`に固定）。
3. **Pi3サービスの起動**: `signage-lite.service`を有効化・起動。
4. **Pi3更新タイマーの精度改善（2026-01-09 追記）**: `signage-lite-update.timer`に`AccuracySec=1s`と`RandomizedDelaySec=0`を設定（unit直編集より安全なdrop-in推奨: `/etc/systemd/system/signage-lite-update.timer.d/override.conf`）。これによりPi3の画像取得が30秒前後に安定し、ページ取りこぼしが抑制される。
5. **Pi3画像更新方式の改善（2026-01-09 追記）**: `signage-update.sh`を修正し、既存`current.jpg`がある場合は**上書き更新（inode維持）**に変更（`cat "${TEMP_IMAGE}" > "${CURRENT_IMAGE}"`）。初回のみ`mv`を使用。これにより`feh --auto-reload(inotify)`が確実にファイル変更を検知し、画面更新が安定する。

**修正内容**:
- `apps/api/src/services/signage/signage.renderer.ts`の`getCurrentPdfPageIndex`関数を修正
  - `steps <= 0`の場合: `return state.lastIndex`（同じページを維持）
  - `steps > 0`の場合: `steps = 1`に固定し、1ページずつ進める
- Pi3の`signage-lite.service`を有効化・起動
- Pi3の`signage-lite-update.timer`の精度を改善（`AccuracySec=1s`, `RandomizedDelaySec=0`）
- Pi3の`signage-update.sh`を修正（2026-01-09）
  - 既存`current.jpg`がある場合: `cat "${TEMP_IMAGE}" > "${CURRENT_IMAGE}"`（上書き更新、inode維持）
  - 初回のみ: `mv "${TEMP_IMAGE}" "${CURRENT_IMAGE}"`（inode変更は初回のみ）
- Ansibleテンプレートも同様に修正（`infrastructure/ansible/**/signage-update.sh.j2`）

**実機検証結果**: ✅ **問題解消**（2026-01-08、再発対策完了: 2026-01-09）
- ページが順番に表示される（1→2→3→...）ことを確認
- ページ飛ばしが発生しないことを確認
- 30秒ごとにページが切り替わることを確認
- 画像更新方式の改善により、`feh --auto-reload`が確実にファイル変更を検知することを確認（2026-01-09）

**関連ファイル**:
- `apps/api/src/services/signage/signage.renderer.ts`（`getCurrentPdfPageIndex`関数の修正）
- `/etc/systemd/system/signage-lite-update.timer`（Pi3のタイマー設定）
- `/usr/local/bin/signage-update.sh`（Pi3の画像更新スクリプト、2026-01-09修正）
- `infrastructure/ansible/templates/signage-update.sh.j2`（Ansibleテンプレート、2026-01-09修正）
- `infrastructure/ansible/roles/signage/templates/signage-update.sh.j2`（Ansibleロールテンプレート、2026-01-09修正）

---

### [KB-153] Pi3デプロイ失敗（signageロールのテンプレートディレクトリ不足）

**発生日時**: 2026-01-08

**事象**: 
- Pi3へのAnsibleデプロイが失敗し、ロールバックが実行された
- `signage`ロールのタスクで`signage-lite.tmpfiles.conf.j2`が見つからないエラーが発生
- デプロイ標準手順を遵守していたにもかかわらず、デプロイが失敗した

**要因**: 
- **`signage`ロールに`templates/`ディレクトリが存在しない**: `infrastructure/ansible/roles/signage/`に`templates/`ディレクトリがなく、Ansibleがテンプレートファイルを探せなかった
- **テンプレートファイルの配置場所の不一致**: テンプレートファイルは`infrastructure/ansible/templates/`に存在していたが、Ansibleロールはデフォルトで`roles/<role-name>/templates/`を参照する
- **ロール構造の不整合**: Pi3サイネージ安定化施策で新しいテンプレートファイルを追加した際に、ロール内の`templates/`ディレクトリに配置していなかった

**有効だった対策**: 
- ✅ **解決済み**（2026-01-08）:
  1. **`signage`ロールに`templates/`ディレクトリを作成**: `infrastructure/ansible/roles/signage/templates/`ディレクトリを作成
  2. **テンプレートファイルのコピー**: `infrastructure/ansible/templates/signage-*.j2`を`infrastructure/ansible/roles/signage/templates/`にコピー
  3. **Gitコミット・プッシュ**: 変更をコミットしてリモートリポジトリにプッシュ
  4. **Pi5でリポジトリ更新**: Pi5上で`git pull`を実行してテンプレートファイルを取得
  5. **標準手順でデプロイ**: デプロイ前の準備（サービス停止・無効化・マスク）を実行してからデプロイを再実行

**学んだこと**:
- **Ansibleロールのテンプレート配置**: Ansibleロールはデフォルトで`roles/<role-name>/templates/`を参照するため、ロール専用のテンプレートファイルは必ず`roles/<role-name>/templates/`に配置する必要がある
- **デプロイ標準手順の遵守**: デプロイ前の準備を実行していても、ロール構造の問題でデプロイが失敗する可能性がある
- **エラーログの詳細確認**: デプロイが失敗した場合は、ログの詳細を確認して根本原因を特定する必要がある

**解決状況**: ✅ **解決済み**（2026-01-08: テンプレートディレクトリ作成とファイルコピー完了、デプロイ成功）

**関連ファイル**:
- `infrastructure/ansible/roles/signage/templates/`（新規作成）
- `infrastructure/ansible/templates/signage-*.j2`（コピー元）
- `infrastructure/ansible/roles/signage/tasks/main.yml`（テンプレート参照タスク）
- `docs/knowledge-base/infrastructure/ansible-deployment.md`（KB-153の詳細）

**再発防止策**:
- **新しいロール作成時**: `templates/`ディレクトリを最初から作成する
- **テンプレートファイル追加時**: ロール専用のテンプレートは必ず`roles/<role-name>/templates/`に配置する
- **デプロイ前の確認**: デプロイ前にロール構造を確認し、必要なディレクトリが存在することを確認する

---

### [KB-154] SPLITモードで左右別PDF表示に対応

**実装日時**: 2026-01-08

**事象**: 
- SPLITモードで左右ともPDFを表示したいが、現状は左=工具管理/右=PDFまたは左=PDF/右=工具管理の組み合わせのみ対応
- 左右別PDF表示の場合、左ペインが真っ黒でタイトルが「持出中アイテム」とハードコードされていた

**要因**: 
- `SignageContentResponse`に`pdf`フィールドしかなく、複数PDFを参照できない
- レンダラーが左右ともPDFの場合の処理を実装していなかった
- Web側の`SignageDisplayPage`が`layoutConfig`準拠の2ペインSPLIT描画に対応していなかった

**実施した対策**: 
- ✅ **API拡張**: `SignageContentResponse`に`pdfsById`フィールドを追加し、複数PDFを辞書形式で提供可能に
- ✅ **レンダラー拡張**: `renderSplitWithPanes`メソッドを追加し、左右ともPDFの場合に対応
- ✅ **レンダラー修正**: `renderWithLayoutConfig`で左右ともPDFの場合に`renderSplitWithPanes`を呼び出すように修正
- ✅ **Web側実装**: `SignageDisplayPage`を`layoutConfig`準拠の2ペインSPLIT描画に更新し、左右それぞれのスロットに応じてPDFまたは工具を描画
- ✅ **型定義追加**: `client.ts`に`layoutConfig`と`pdfsById`の型定義を追加
- ✅ **テスト追加**: 左右別pdfIdのテストケースを追加し、`pdfsById`の内容を検証

**学んだこと**:
1. **複数PDF参照の必要性**: SPLITレイアウトで左右別PDFを表示するには、APIレスポンスに複数PDFの情報を含める必要がある
2. **レンダラーの疎結合化**: `renderSplitWithPanes`を追加することで、左右のペインの種類（PDF/工具）に応じて柔軟に描画できる
3. **後方互換性の維持**: `pdf`フィールドは先頭PDFスロット（LEFT）のPDF情報を返すことで、既存コードとの互換性を維持
4. **Web側の動的描画**: `layoutConfig`に基づいて動的にペインを描画することで、柔軟なレイアウトに対応可能

**解決状況**: ✅ **解決済み**（2026-01-08）

**実機検証結果**: ✅ **正常動作**（2026-01-08）
- SPLITレイアウト + 左pdf/右pdf: ✅ 正常
- 左右それぞれのPDFが独立してスライドショー表示されることを確認
- タイトルがPDF名から動的に生成されることを確認

**関連ファイル**:
- `apps/api/src/services/signage/signage.service.ts`（`pdfsById`フィールド追加）
- `apps/api/src/services/signage/signage.renderer.ts`（`renderSplitWithPanes`メソッド追加）
- `apps/web/src/pages/signage/SignageDisplayPage.tsx`（`layoutConfig`準拠の2ペインSPLIT描画）
- `apps/web/src/api/client.ts`（型定義追加）
- `apps/api/src/routes/__tests__/signage.integration.test.ts`（テストケース追加）
- `docs/modules/signage/README.md`（仕様更新）

---

### [KB-155] CSVダッシュボード可視化機能実装完了

**実装日時**: 2026-01-08

**事象**: 
- Gmail経由でPowerAutomateから送信されたCSVファイルをサイネージで可視化表示する機能を実装
- `slot.kind=csv_dashboard`の実装が完了し、FULL/SPLITレイアウトでCSVダッシュボードを表示可能に

**実装内容**: 
- ✅ **データベーススキーマ**: `CsvDashboard`, `CsvDashboardIngestRun`, `CsvDashboardRow`テーブルを追加
- ✅ **CSVダッシュボード管理API**: CRUD操作、CSVアップロード、プレビュー解析エンドポイントを実装
- ✅ **Gmail連携**: 既存の`CsvImportScheduler`を拡張し、CSVダッシュボード用の取り込み処理を追加
- ✅ **データ取り込み**: `CsvDashboardIngestor`でCSV解析、重複除去/追加モード、日付列処理を実装
- ✅ **可視化レンダリング**: `CsvDashboardTemplateRenderer`でテーブル形式・カードグリッド形式のSVG生成を実装
- ✅ **サイネージ統合**: `SignageService`と`SignageRenderer`を拡張し、CSVダッシュボードをサイネージコンテンツとして表示可能に
- ✅ **管理コンソールUI**: `SignageSchedulesPage`にCSVダッシュボード選択UIを追加
- ✅ **データ保持期間管理**: 前年分保持、2年前削除、当年前月削除の自動クリーンアップを実装
- ✅ **ストレージ管理**: CSV原本ファイルの保存と保持期間管理を実装

**学んだこと**:
1. **環境変数の重要性**: `CSV_DASHBOARD_STORAGE_DIR`をデプロイ前に設定しないと、保存先が不明確になる
2. **Ansibleテンプレート管理**: 環境変数は`infrastructure/ansible/templates/docker.env.j2`に追加しないと、Ansible再実行時に消える
3. **DBマイグレーション**: 新テーブル追加のみのマイグレーションは安全だが、デプロイ前のバックアップは必須
4. **疎結合設計**: `layoutConfig`の設計により、新しいコンテンツ種別（CSVダッシュボード）を既存コードへの影響を最小限に追加可能

**解決状況**: ✅ **実装完了・CI修正・デプロイ完了**（2026-01-08: 実装完了、2026-01-09: CI修正・デプロイ完了）

**実機検証で発見された問題と修正**（2026-01-09）:
1. **CSVダッシュボードスロットの`csvDashboardId`が保持されない**: `routes/signage/schemas.ts`の`slotConfigSchema`で`csv_dashboard`用の設定が空オブジェクト（`z.object({})`）になっており、`csvDashboardId`がバリデーションで捨てられていた。専用スキーマを定義し、`csvDashboardId`を必須フィールドとして検証するように修正。すべてのスロット設定スキーマに`.strict()`を追加してキー消失を防止。
2. **手動アップロードでデータが取り込まれない**: `/api/csv-dashboards/:id/upload`エンドポイントがプレビューのみを返しており、実際のデータ取り込みを実行していなかった。`CsvDashboardIngestor.ingestFromGmail`を呼び出すように修正し、CSVファイルを保存してからデータを取り込むように変更。
3. **日付フィルタリングでデータが取得されない**: `getPageData`メソッドの日付計算でJST/UTCの変換が逆になっており、当日のデータが取得できなかった。サーバーがUTC環境で動作することを前提に、JSTの「今日の0:00」と「今日の23:59:59」をUTCに正しく変換するように修正。
4. **`displayPeriodDays`が`null`の場合のデフォルト値**: `buildScheduleResponse`と緊急情報のレスポンス構築で`displayPeriodDays`が`null`の場合のデフォルト値（`1`）が設定されていなかった。`?? 1`を追加してデフォルト値を設定。

**修正内容の詳細**:
- **スキーマ修正**: `apps/api/src/routes/signage/schemas.ts`で`csv_dashboard`用の`slotConfigSchema`を専用化し、`csvDashboardId`を必須フィールドとして定義。すべてのスロット設定スキーマに`.strict()`を追加。
- **手動アップロード修正**: `apps/api/src/routes/csv-dashboards/index.ts`の`/upload`エンドポイントを修正し、`CsvDashboardStorage.saveRawCsv`でCSVファイルを保存してから`CsvDashboardIngestor.ingestFromGmail`でデータを取り込むように変更。
- **日付フィルタリング修正**: `apps/api/src/services/csv-dashboard/csv-dashboard.service.ts`の`getPageData`メソッドを修正し、JSTの「今日の0:00」と「今日の23:59:59」をUTCに正しく変換するように変更。
- **nullチェック追加**: `apps/api/src/services/signage/signage.service.ts`の`buildScheduleResponse`と緊急情報のレスポンス構築で`displayPeriodDays ?? 1`を追加。

**実機検証結果**: ✅ **すべて正常動作**（2026-01-09）
- CSVダッシュボードスロットの`csvDashboardId`が正しく保持されることを確認
- 手動アップロードでデータが取り込まれることを確認（`rowsAdded: 3`）
- サイネージAPIレスポンスで`csvDashboardsById`にデータが含まれることを確認（`rowsCount: 6`）
- 日付フィルタリングが正しく動作し、当日のデータのみが表示されることを確認
- SPLITレイアウトで左にCSVダッシュボード・右にPDFが正常動作することを確認
- SPLITレイアウトで左にPDF・右にCSVダッシュボードが正常動作することを確認（UI修正後）

**実機検証で発見された問題と修正**（2026-01-09追加）:
1. **右スロットのCSVダッシュボード選択UIが未実装**: `SignageSchedulesPage.tsx`の右スロットドロップダウンに`csv_dashboard`オプションがなく、CSVダッシュボード選択UIも実装されていなかった。左スロットと同じ実装を追加して修正。
2. **管理コンソールに「CSVダッシュボード」タブが未実装**: 管理コンソールのナビゲーションメニューに「CSVダッシュボード」タブがなく、CSVダッシュボード管理ページにアクセスできなかった。`CsvDashboardsPage.tsx`を実装し、`App.tsx`にルートを追加、`AdminLayout.tsx`にナビゲーションリンクを追加して修正。

**検証9: 表示期間フィルタの検証結果**（2026-01-09）:
- ✅ **データベースのデータ**: 全10行（当日分8行、前日分2行）
- ✅ **サイネージAPIのレスポンス**: `rows`の長さが8行（当日分のみ）
- ✅ **表示期間フィルタの動作**: 当日分（`2026/1/9`）のみが表示され、前日分（`2026/1/8`）は除外されている
- ✅ **日付計算の正確性**: JSTの「今日の0:00」から「今日の23:59:59」をUTCに正しく変換（UTC `2026-01-08 15:00:00` 〜 `2026-01-09 14:59:59`）
- ✅ **検証方法**: テスト用CSVファイル（当日分2行、前日分2行）をアップロードし、サイネージAPIで当日分のみが返されることを確認

**CI修正とデプロイ完了**（2026-01-09）:
1. **E2Eテストのstrict mode violation修正**: `e2e/admin.spec.ts`で「ダッシュボード」リンクのセレクタが「CSVダッシュボード」リンクと重複マッチしていた問題を修正。`{ name: /ダッシュボード/i }`から`{ name: 'ダッシュボード', exact: true }`に変更して完全一致で検索するように修正。
2. **セキュリティ脆弱性対応**: `@remix-run/router@1.23.1`の脆弱性（XSS via Open Redirects）に対応し、`package.json`の`overrides`で`1.23.2`を強制。`pnpm-lock.yaml`も更新してCIの`pnpm audit --audit-level=high`が通過するように修正。
3. **GitHub Actions CI成功**: すべてのCIテスト（lint、API tests、Web tests、E2E tests）が通過し、CIが成功。
4. **デプロイ完了**: Pi5上で`feature/csv-dashboard-visualization`ブランチを`git pull`し、API/Webコンテナを`--force-recreate --build`で再ビルド・再起動。データベースマイグレーション実行（保留なし）、ヘルスチェック成功（API/Web共に正常動作）を確認。

**デプロイ時の注意事項**:
- **環境変数設定**: `CSV_DASHBOARD_STORAGE_DIR=/app/storage/csv-dashboards`を`infrastructure/docker/.env`に追加（デプロイ前に実施）
- **Ansibleテンプレート更新**: `infrastructure/ansible/templates/docker.env.j2`に`CSV_DASHBOARD_STORAGE_DIR`を追加（Ansible使用時）
- **DBマイグレーション**: マイグレーション`20260108145517_add_csv_dashboard_models`が自動適用される

**関連ファイル**:
- `apps/api/prisma/schema.prisma`（`CsvDashboard`, `CsvDashboardIngestRun`, `CsvDashboardRow`モデル）
- `apps/api/src/services/csv-dashboard/`（サービス層）
- `apps/api/src/routes/csv-dashboards/`（APIルート）
- `apps/api/src/routes/signage/schemas.ts`（スキーマ修正）
- `apps/api/src/services/signage/signage.service.ts`（サイネージサービス拡張、nullチェック追加）
- `apps/api/src/services/signage/signage.renderer.ts`（サイネージレンダラー拡張）
- `apps/web/src/pages/admin/SignageSchedulesPage.tsx`（管理コンソールUI拡張）
- `apps/web/src/pages/admin/CsvDashboardsPage.tsx`（CSVダッシュボード管理ページ）
- `apps/web/src/App.tsx`（ルート追加）
- `apps/web/src/layouts/AdminLayout.tsx`（ナビゲーションリンク追加）
- `e2e/admin.spec.ts`（E2Eテスト修正）
- `package.json`（セキュリティ脆弱性対応）
- `docs/modules/signage/README.md`（仕様更新）

---

## KB-460: サイネージのテレビ入力を HDMI-CEC で自動復帰させる

**実装日**: 2026-12-08

**目的**: Pi3 サイネージ（`raspberrypi3`）の接続先は ASTEX 4K Android TV の HDMI1。リモコンで他の入力に切り替えられても、Pi の入力へ戻す。

**仕組み**: `signage-cec-reclaim.timer` が5分おき（起動3分後から）に `/usr/local/bin/signage-cec-reclaim.sh` を実行し、`cec-ctl`（v4l-utils）で active-source を送る。`cec-ctl` は標準の反映(release_signage)では入れない。raspberrypi3 には 2026-12-08 時点で v4l-utils が入っており、KMS(`vc4-kms-v3d`)で `/dev/cec0` があることを確認済み。端末を作り直すときは v4l-utils を入れる。

**動かさない条件**（いずれも何もせず正常終了）:
- JST 07:30〜09:30 は朝礼で別入力を使うため送らない（`TZ=Asia/Tokyo` で判定）。
- テレビの電源状態が `on` でないとき（スタンバイ・無応答）。電源オフのテレビは起こさない。
- `/dev/cec0` か `cec-ctl` が無いとき。

**確認**: `journalctl -u signage-cec-reclaim.service`（`sent active-source 1.0.0.0` が出れば送信済み）

**停止**: `sudo systemctl disable --now signage-cec-reclaim.timer`

**注意**: テレビ側の HDMI-CEC 設定は有効のままにする。無効だと入力は戻らない。

---

## サイネージ関連の残タスク

### 1. レイアウト設定機能の完成度向上（優先度: 中）

- **緊急表示（SignageEmergency）のlayoutConfig対応**: 管理コンソールUIで緊急表示のレイアウト設定を選択可能にする（`SignageEmergency`モデルに`layoutConfig`フィールドは追加済み）
- **スケジュールの一括編集機能**: 複数のスケジュールを選択して一括で有効/無効化、一括でレイアウト設定を変更
- **スケジュールのコピー機能**: 既存スケジュールをコピーして新規作成（レイアウト設定も含めてコピー）
- **スケジュールのプレビュー機能**: 管理コンソールでレイアウト設定のプレビューを表示（実際の表示イメージを確認可能に）

### [KB-156] 複数スケジュールの順番切り替え機能実装

**実装日時**: 2026-01-09

**事象**: 
- 複数のスケジュールが同時にマッチする場合、優先順位が最も高いスケジュールのみが表示され、他のスケジュールが表示されない
- 優先順位100（分割表示）と優先順位10（全画面表示）が同時にマッチする場合、優先順位100のみが表示され、優先順位10は表示されない

**要因**: 
- `signage.service.ts`の`getContent`メソッドで、マッチしたスケジュールを優先順位順にソートした後、最初の1つだけを返して終了していた
- 順番に切り替えるロジックが実装されていなかった

**実施した対策**: 
- ✅ **環境変数の追加**: `SIGNAGE_SCHEDULE_SWITCH_INTERVAL_SECONDS`を追加（デフォルト: 30秒）
- ✅ **順番切り替えロジックの実装**: 複数のスケジュールがマッチする場合、優先順位順（高い順）にソートし、設定された間隔（デフォルト: 30秒）で順番に切り替えて表示
- ✅ **切り替え間隔の計算**: 現在時刻から切り替え間隔を計算し、どのスケジュールを表示するか決定
- ✅ **ドキュメント更新**: 優先順位の動作説明を更新し、複数スケジュールの順番切り替え機能を明記

**実装内容の詳細**:
- **環境変数**: `apps/api/src/config/env.ts`に`SIGNAGE_SCHEDULE_SWITCH_INTERVAL_SECONDS`を追加（デフォルト: 30秒、範囲: 10-3600秒）
- **切り替えロジック**: `apps/api/src/services/signage/signage.service.ts`の`getContent`メソッドを修正
  - 複数のスケジュールがマッチする場合（`matchedSchedules.length > 1`）、現在時刻から切り替え間隔を計算
  - `currentSecond % (matchedSchedules.length * switchInterval) / switchInterval`でスケジュールインデックスを決定
  - 優先順位順（高い順）にソートされたスケジュール配列から、計算されたインデックスのスケジュールを選択
- **ログ出力**: 切り替えロジック実行時に`Schedule response built (rotating)`ログを出力し、`scheduleIndex`、`totalSchedules`、`switchInterval`を記録

**動作仕様**:
- 優先順位100（分割表示）と優先順位10（全画面表示）が同時にマッチする場合:
  - 0-29秒: 優先順位100（分割表示）
  - 30-59秒: 優先順位10（全画面表示）
  - 60-89秒: 優先順位100（分割表示）
  - 90-119秒: 優先順位10（全画面表示）
  - ...（繰り返し）

**学んだこと**:
1. **優先順位の意味**: 優先順位は「表示優先度（高いものだけ表示）」ではなく、「表示順序（高い順に順番に表示）」として実装する必要がある
2. **時間ベースの切り替え**: 現在時刻から切り替え間隔を計算することで、サーバー側で確実に切り替えを制御できる
3. **環境変数による設定**: 切り替え間隔を環境変数で設定可能にすることで、運用時の調整が容易になる

**解決状況**: ✅ **実装完了・CI成功・デプロイ完了・実機検証完了**（2026-01-09）

**実機検証結果**: ✅ **正常動作**（2026-01-09）
- 優先順位100と優先順位10のスケジュールが同時にマッチする時間帯で、30秒ごとに交互に表示されることを確認
- ログに`Schedule response built (rotating)`が出力され、`scheduleIndex`が切り替わることを確認
- 優先順位100のスケジュールが正常に動作することを確認

**関連ファイル**:
- `apps/api/src/config/env.ts`（環境変数追加）
- `apps/api/src/services/signage/signage.service.ts`（順番切り替えロジック実装）
- `docs/modules/signage/README.md`（仕様更新）

---

### [KB-169] Pi3デプロイ時のlightdm停止によるメモリ確保と自動再起動

**実装日時**: 2026-01-16

**事象**: 
- Pi3デプロイがメモリ不足で完了しない、または極端に遅い
- aptパッケージインストールやAnsibleタスクでswapが発生し、デプロイが数十分かかる
- デプロイ完了後に`signage-lite.service`が起動できない（lightdmが停止されているため）

**要因**: 
- Pi3はメモリが非常に限られている（総メモリ416MB、利用可能120MB程度）
- `lightdm`（GUIディスプレイマネージャー）が約100MBのメモリを消費
- `signage-lite.service`は`After=graphical.target`と`DISPLAY=:0`を必要とし、lightdmが停止していると起動できない
- clientロールの`services_to_restart`に`signage-lite.service`が含まれており、デプロイ中にサービス再起動を試みて失敗

**実施した対策**: 
- ✅ **preflight: lightdm停止**: `infrastructure/ansible/tasks/preflight-pi3-signage.yml`にlightdm停止タスクを追加。約100MBのメモリを確保（利用可能メモリ120MB→220MB）
- ✅ **signageロール: サービス起動スキップ**: lightdm停止時は`signage-lite.service`と関連タイマーの起動をスキップ（`when: lightdm_stopped is not defined or lightdm_stopped is not changed`）
- ✅ **clientロール: signage関連サービス除外**: lightdm停止時は`services_to_restart`からsignage関連サービスをフィルタリング（`services_to_restart_filtered`）
- ✅ **post_tasks: Pi3再起動**: デプロイ完了後にPi3を再起動（`ansible.builtin.reboot`）し、lightdmとsignage-lite.serviceを自動復活
- ✅ **再起動後の確認**: Pi3再起動後に`signage-lite.service`がactiveになることを確認するタスクを追加

**実装の詳細**:
1. **preflight**: `systemctl stop lightdm`でGUIを停止し、約100MBのメモリを確保
2. **signageロール**: `lightdm_stopped.changed`が`true`の場合、サービス起動タスクをスキップ
3. **clientロール**: `services_to_restart`から`signage-lite.*`にマッチするサービスを除外した`services_to_restart_filtered`を使用
4. **post_tasks**: `ansible.builtin.reboot`でPi3を再起動（タイムアウト120秒）
5. **確認タスク**: 30回のループで`systemctl is-active signage-lite.service`を確認（合計60秒待機）

**学んだこと**:
1. **lightdm停止の効果**: lightdm停止で約100MBのメモリを確保でき、デプロイが安定して完了する
2. **再起動による復活**: デプロイ後の再起動でlightdmとsignage-liteが正しい順序で自動起動する
3. **サービス依存関係**: `signage-lite.service`はlightdm（graphical.target）に依存しており、GUI環境なしでは起動できない
4. **Ansibleの変数スコープ**: preflightで設定した`lightdm_stopped`変数は後続のロールでも参照可能

**解決状況**: ✅ **解決済み**（2026-01-16）

**実機検証結果**: ✅ **デプロイ成功**（2026-01-16）
- `PLAY RECAP`: ok=101, changed=22, failed=0
- `signage-lite.service`: active
- 所要時間: 約10分

**関連ファイル**:
- `infrastructure/ansible/tasks/preflight-pi3-signage.yml`（lightdm停止タスク追加）
- `infrastructure/ansible/playbooks/deploy.yml`（post_tasksにPi3再起動タスク追加）
- `infrastructure/ansible/roles/signage/tasks/main.yml`（lightdm停止時のサービス起動スキップ）
- `infrastructure/ansible/roles/client/tasks/main.yml`（signage関連サービスのフィルタリング）
- `docs/guides/deployment.md`（Pi3デプロイ手順の自動化を反映）

---

### [KB-170] デバイスタイプ汎用化による将来クライアント拡張対応

**実装日時**: 2026-01-16

**事象**: 
- `preflight-pi3-signage.yml`がPi3専用でハードコードされており、Pi Zero 2Wなど新しいデバイスタイプに対応できない
- 新しいデバイスタイプを追加する際、preflightタスクファイルを複製・修正する必要があり、保守性が低い

**要因**: 
- preflightタスクがPi3専用の設定（メモリ要件120MB、lightdm停止、サービス停止リスト）でハードコードされていた
- デバイスタイプごとの設定を管理する仕組みがなかった

**実施した対策**: 
- ✅ **デバイスタイプ設定の追加**: `group_vars/all.yml`に`device_type_defaults`を追加し、デバイスタイプごとの設定（メモリ要件、lightdm停止要否、サービス停止リスト）を定義
- ✅ **preflightタスクの汎用化**: `preflight-pi3-signage.yml`を`preflight-signage.yml`に汎用化し、`device_type`変数から設定を読み込むように変更
- ✅ **inventoryへのdevice_type追加**: `inventory.yml`に`device_type`変数を追加（Pi3: `pi3`, Pi Zero 2W: `pi_zero_2w`）
- ✅ **後方互換性の維持**: `device_type`未指定時は`default`設定を使用し、既存のPi3デプロイに影響を与えない

**実装の詳細**:
1. **device_type_defaults**: `group_vars/all.yml`にデバイスタイプごとの設定を定義
   - `pi3`: メモリ120MB、lightdm停止あり
   - `pi_zero_2w`: メモリ120MB、lightdm停止あり
   - `default`: メモリ120MB、lightdm停止なし（後方互換性）
2. **preflight-signage.yml**: デバイスタイプ非依存のpreflightタスク
   - `device_type`変数から設定を読み込み
   - `device_type_defaults[device_type]`から設定を取得（未指定時は`default`）
   - サービス停止リストを動的に生成
   - lightdm停止を条件分岐化
   - メモリ要件を変数化
3. **inventory更新**: 既存ホストに`device_type`を追加
   - `raspberrypi3`: `device_type: "pi3"`

**学んだこと**:
1. **設定の一元管理**: デバイスタイプごとの設定を`device_type_defaults`で一元管理することで、新しいデバイスタイプの追加が容易になる
2. **後方互換性**: `device_type`未指定時のフォールバック（`default`）により、既存の運用に影響を与えない
3. **疎結合**: preflightタスクをデバイスタイプ非依存にすることで、ロール間の依存関係を最小化

**解決状況**: ✅ **解決済み**（2026-01-16）

**関連ファイル**:
- `infrastructure/ansible/group_vars/all.yml`（device_type_defaults追加）
- `infrastructure/ansible/tasks/preflight-signage.yml`（新規作成、汎用化）
- `infrastructure/ansible/tasks/preflight-pi3-signage.yml`（削除）
- `infrastructure/ansible/playbooks/deploy.yml`（preflight呼び出し更新）
- `infrastructure/ansible/inventory.yml`（device_type追加）
- `docs/guides/deployment.md`（デバイスタイプ追加手順を追加）

---

### [KB-193] CSVダッシュボードの列幅計算改善（フォントサイズ反映・全行考慮・列名考慮）

**実装日時**: 2026-01-23

**事象**: 
- Pi3で表示中のサイネージのCSVダッシュボードで、フォントサイズ変更が反映されない
- 列幅が適切に追随せず、長い文字列が切れる、または過剰な余白が発生する
- 列名（ヘッダー）が長い場合、列幅が不足して切れる

**要因**: 
1. **フォントサイズ未反映**: `computeColumnWidths`メソッドで`scale`と`fontSizePx`が列幅計算に正しく反映されていなかった
2. **最初のページのみ考慮**: 列幅計算が`rowsPerPage`（最初のページの行数）のみを考慮し、後続ページの長い文字列を考慮していなかった
3. **フォーマット済み値未使用**: 日付列など、フォーマット後の値が実際の表示幅と異なる場合に、生の値で幅を計算していた
4. **列名未考慮**: 列名（ヘッダー）は`fontSize+4px`で太字表示されるが、列幅計算に含まれていなかった

**実施した対策**: 
- ✅ **フォントサイズ反映**: `computeColumnWidths`メソッドのシグネチャに`scale`と`fontSizePx`を追加し、列幅計算に反映
- ✅ **全行の最大文字列を考慮**: `sampleRows`（最初のページ）だけでなく、`rows`配列全体を走査して最大文字列を取得
- ✅ **フォーマット済み値を使用**: `formatCellValueForSignage`を使用して、日付列などフォーマット後の値で幅を計算
- ✅ **列名も列幅計算に含める**: 列名のフォントサイズ（`fontSize+4px`）と太字係数（1.06）を考慮し、列名とデータ値の最大幅の大きい方を採用
- ✅ **テスト追加**: 列幅計算の動作を検証するユニットテストを追加（5件すべてパス）

**実装の詳細**:
1. **列幅計算の改善**:
   ```typescript
   // 列名の幅計算
   const headerFontSizePx = Math.round(config.fontSize + 4);
   const headerBoldFactor = 1.06; // 太字ぶんをざっくり係数で見積もる
   const headerEm = this.approxTextEm(col.name);
   const headerWidth = headerEm * Math.max(1, headerFontSizePx) * headerBoldFactor;
   
   // データ値の幅計算（全行を走査）
   let dataMaxEm = 0;
   for (const row of rows) {
     const formatted = this.formatCellValueForSignage(col, row[col.key]);
     const em = this.approxTextEm(formatted);
     dataMaxEm = Math.max(dataMaxEm, em);
   }
   const dataWidth = dataMaxEm * Math.max(1, fontSizePx);
   
   // 列名とデータ値の最大幅の大きい方を採用
   const textWidth = Math.max(headerWidth, dataWidth);
   ```

2. **shrinkToFitヘルパー**: 列幅の合計が`canvasWidth`を超える場合、比例的に縮小（`minWidth`を尊重）

3. **デバッグ手法**: 
   - `fetch`ベースのログ出力（NDJSON形式）でランタイムデータを収集
   - 仮説駆動デバッグ（Hypothesis D: 全行考慮の不足を確認）

**学んだこと**:
1. **全行走査の重要性**: 最初のページだけでなく、全データを走査することで、後続ページの長い文字列も適切に表示できる
2. **フォーマット済み値の使用**: 日付列など、表示時にフォーマットされる値は、フォーマット後の値で幅を計算する必要がある
3. **列名の考慮**: 列名は通常、データ値より大きなフォントサイズで太字表示されるため、列幅計算に含める必要がある
4. **仮説駆動デバッグ**: 複数の仮説を立て、ログで証拠を収集することで、根本原因を効率的に特定できる

**解決状況**: ✅ **解決済み**（2026-01-23）

**実機検証結果**: ✅ **正常動作**（2026-01-23）
- フォントサイズ変更が列幅に反映されることを確認
- 長い文字列が後続ページにある場合でも、列幅が適切に計算されることを確認
- 長い列名が切れないように列幅が確保されることを確認
- 全画面表示（FULL）と分割表示（SPLIT）の両方で正常動作を確認

**関連ファイル**:
- `apps/api/src/services/csv-dashboard/csv-dashboard-template-renderer.ts`（列幅計算改善）
- `apps/api/src/services/csv-dashboard/__tests__/csv-dashboard-template-renderer.test.ts`（テスト追加）
- `docs/modules/signage/README.md`（CSVダッシュボード仕様更新）

---

### [KB-228] 生産スケジュールサイネージデザイン修正（タイトル・KPI配置・パディング統一）

**実装日時**: 2026-02-03

**事象**:
- 生産スケジュールサイネージのタイトル「生産スケジュール進捗状況」が長すぎる
- KPIチップがタイトルと重なって表示される（「捗」の文字がKPIチップに隠れる）
- サブタイトル「検索登録製番の進捗可視化」が不要
- カードの右パディングがゼロで、左パディングと不統一

**要因**:
- タイトルテキストが長く、KPIチップの開始位置計算が不正確だった
- `estimateTextWidth`関数が日本語文字の幅を正確に見積もれていなかった
- カード内の要素（進捗バー、テキスト）のパディング計算で右側が考慮されていなかった

**有効だった対策**:
- ✅ **タイトルを「生産進捗」に変更**: より簡潔で視認性向上
- ✅ **KPIチップを右端に配置**: `xStart: width - padding - Math.round(400 * scale)`で右端から400px以内に配置し、タイトルとの重なりを防止
- ✅ **サブタイトルを削除**: ヘッダー高さを100px→80pxに調整
- ✅ **カードの左右パディングを統一**: `cardPaddingX = Math.round(16 * scale)`を導入し、すべての要素（進捗バー、テキスト）で左右16pxに統一

**実装の詳細**:
- **タイトル変更** (`apps/api/src/services/visualization/renderers/progress-list/progress-list-renderer.ts`):
  ```typescript
  const title = config.title ?? '生産進捗';
  ```
- **KPIチップの右端配置**:
  ```typescript
  const kpiInlineSvg = buildKpiInlineSvg({
    xStart: width - padding - Math.round(400 * scale), // 右端から400px以内
    xEnd: width - padding,
    yBaseline: titleY,
    scale,
    stats,
  });
  ```
- **サブタイトル削除**: SVGからサブタイトルの`<text>`要素を削除
- **パディング統一**:
  ```typescript
  const cardPaddingX = Math.round(16 * scale);
  const barWidth = Math.floor(cardWidth - cardPaddingX * 2);
  const barX = x + cardPaddingX;
  const partsX = x + cardPaddingX;
  ```

**実機検証結果（2026-02-03）**:
- ✅ **タイトル表示**: 「生産進捗」が正しく表示される
- ✅ **KPIチップ配置**: 右端に配置され、タイトルとの重なりがない
- ✅ **サブタイトル削除**: サブタイトルが表示されない
- ✅ **カードパディング**: 左右16pxで統一され、視認性が向上

**解決状況**: ✅ **解決済み**（2026-02-03）

**関連ファイル**:
- `apps/api/src/services/visualization/renderers/progress-list/progress-list-renderer.ts`: SVGレンダラーの修正
- `docs/archive/root-legacy/production-schedule-progress-preview.html`: HTMLプレビューファイルの更新

**関連KB**:
- [KB-193](./signage.md#kb-193-csvダッシュボードの列幅計算改善フォントサイズ反映全行考慮列名考慮): CSVダッシュボードの列幅計算改善

**再発防止**:
- サイネージデザイン変更時は、HTMLプレビューファイルとSVGレンダラーの両方を更新する
- タイトルとKPIチップの配置は、実際の文字幅を考慮して安全マージンを設ける
- カード内の要素のパディングは統一変数（`cardPaddingX`）を使用して一貫性を保つ

---

### [KB-231] 生産スケジュールサイネージアイテム高さの最適化（20件表示対応）

**実装日時**: 2026-02-06

**Context**:
- 生産スケジュールの登録製番上限を8件から20件に拡張する際、サイネージに20件を表示する必要があった
- 現在のカード高さ（`minCardHeight = 210 * scale`）では20件が画面に収まらない

**Symptoms**:
- サイネージに20件を表示する場合、カードが大きすぎて画面に収まらない
- カードの最小高さが210pxに設定されており、20件表示には適していない

**Root cause**:
- カード高さが8件表示を前提に設計されており、20件表示には大きすぎた

**Fix**:
- ✅ **カード高さを半分に**: `minCardHeight`を`105 * scale`（210の半分）に変更
- ✅ **カードスケール基準値も半分に**: カードスケールの基準値を`130 * scale`（260の半分）に変更
- ✅ **20件表示のテスト追加**: `progress-list-renderer.test.ts`に20件表示のテストケースを追加

**実装の詳細**:
- **カード高さの変更** (`apps/api/src/services/visualization/renderers/progress-list/progress-list-renderer.ts`):
  ```typescript
  const minCardHeight = Math.round(105 * scale); // 20件表示対応のため高さを半分に
  ```
- **カードスケール基準値の変更**:
  ```typescript
  const cardScale = Math.min(1, cardWidth / Math.round(540 * scale), cardHeight / Math.round(130 * scale)); // カード高さを半分にしたので基準値も半分に
  ```

**実機検証結果（2026-02-06）**:
- ✅ **20件表示**: サイネージに20件が正常に表示される
- ✅ **カード高さ**: カード高さが半分になり、画面に収まる
- ✅ **可読性**: カード高さを半分にしても、文字サイズの下限（`minPrimaryFont = 18`, `minPartsFont = 14`）を守り、可読性を維持

**関連KB**:
- [KB-231](../api.md#kb-231-生産スケジュール登録製番上限の拡張8件20件とサイネージアイテム高さの最適化): 生産スケジュール登録製番上限の拡張（API側・フロントエンド側の変更を含む）
- [KB-228](./signage.md#kb-228-生産スケジュールサイネージデザイン修正タイトルkpi配置パディング統一): 生産スケジュールサイネージデザイン修正

**解決状況**: ✅ **実装完了・CI成功・デプロイ完了・動作確認完了**（2026-02-06）

**追記（2026-03-31）**: キオスク共有の登録製番リスト最大件数は **50** に拡張（`@raspi-system/shared-types` の定数。詳細は [KB-231](../api.md#kb-231-生産スケジュール登録製番上限の拡張8件20件とサイネージアイテム高さの最適化) 追記節）。`production-schedule-data-source` の正規化も同上限に追従。**レンダラーの `minCardHeight` は本変更では触っていない**（50 件で描画テスト OK。現場で視認性が不足する場合は別途 KB-231 と同系の高さ調整を検討）。

---

### [KB-232] サイネージ未完部品表示ロジック改善（表示制御・正規化・動的レイアウト）

**実装日時**: 2026-02-06

**Context**:
- サイネージの生産スケジュール進捗表示で、未完部品名の表示が制御されておらず、右端で切れたり、10件以上あるのに3つしか表示されなかったり、表示順序が一貫していなかった
- データソース側とレンダラー側の責務が混在しており、表示ロジックが散在していた

**Symptoms**:
- 未完部品名が右端で切れる（テキストオーバーフロー）
- 10件以上あるのに3つしか表示されない（表示件数制限が不適切）
- 表示順序が一貫していない（ソートされていない）
- レイアウトが動的でなく、固定行数で表示される

**Root cause**:
- データソース側で未完部品名をカンマ区切り文字列として結合しており、レンダラー側で表示制御が困難だった
- レンダラー側で`maxLinesParts`が固定値（0-3行）で、動的な行数計算ができていなかった
- 未完部品名の正規化（trim、重複除去、ソート）が行われていなかった
- テキストフィッティングロジックがレンダラー内に散在していた

**Investigation**:
- **CONFIRMED**: データソース側で未完部品名を構造化データとして提供することで、レンダラー側の表示制御が容易になる
- **CONFIRMED**: 未完部品名を部品名昇順でソートすることで、表示順序が一貫する
- **CONFIRMED**: レンダラー側で利用可能な高さに基づいて動的に行数を計算することで、表示件数を最適化できる
- **CONFIRMED**: テキストフィッティングロジックを共通ユーティリティに分離することで、再利用性が向上する

**Fix**:
- ✅ **データソース側の改善** (`apps/api/src/services/visualization/data-sources/production-schedule/production-schedule-data-source.ts`):
  - `normalizeParts`関数を追加: trim、重複除去、部品名昇順ソート（日本語ロケール）
  - `MAX_INCOMPLETE_PARTS_STORED = 50`定数を追加（保存上限）
  - `metadata`に`incompletePartsBySeiban`（上位N件、ソート済み）と`incompletePartsTotalBySeiban`（総件数）を追加
  - `rows`の`incompleteParts`は後方互換性のため保持（スライス版）
- ✅ **レンダラー側の改善** (`apps/api/src/services/visualization/renderers/progress-list/progress-list-renderer.ts`):
  - `ProgressListMetadata`型を追加して`metadata`を適切に読み取る
  - `parsePartsFromText`関数を追加（後方互換性のため）
  - 設定パラメータ追加: `maxIncompletePartsPerCard`（デフォルト: 6）、`showIncompleteParts`（デフォルト: true）、`incompleteLineStyle`（`bullets` | `comma`、デフォルト: `bullets`）
  - 動的行数計算: 利用可能な高さに基づいて`maxItemLines`を計算
  - 表示ロジック改善: 「未完部品: なし」/「未完部品: +残りM件」/「未完部品: 部品名リスト +残りM件」の3パターンに対応
  - `insetRect`を使用して部品表示領域を定義
  - `truncateToFit`で全テキスト行のオーバーフローを防止
- ✅ **共通ユーティリティの追加**:
  - `apps/api/src/services/visualization/renderers/_layout/rect.ts`: `Rect`型と`insetRect`関数
  - `apps/api/src/services/visualization/renderers/_text/text-fit.ts`: `estimateMaxCharsPerLine`と`truncateToFit`関数

**実装の詳細**:
- **データソース側の正規化**:
  ```typescript
  function normalizeParts(parts: string[]): string[] {
    return [...new Set(parts.map(p => p.trim()).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, 'ja'));
  }
  ```
- **レンダラー側の動的行数計算**:
  ```typescript
  const availableHeight = partsRect.height - titleHeight - remainingHeight;
  const maxItemLines = Math.max(0, Math.floor(availableHeight / lineHeight));
  ```
- **表示ロジック**:
  - 完了または未完部品なし: 「未完部品: なし」
  - `maxItemLines === 0`かつ未完部品あり: 「未完部品: +残りM件」
  - それ以外: 「未完部品:」+ 部品名リスト（`maxIncompletePartsPerCard`または`itemLineLimit`まで）+ 残り件数（`remainingCount > 0`の場合）

**実機検証結果（2026-02-06）**:
- ✅ **表示制御**: 未完部品名が適切に表示され、右端で切れない
- ✅ **表示件数**: `maxIncompletePartsPerCard`設定に従って表示件数が制御される
- ✅ **表示順序**: 部品名が昇順でソートされて表示される
- ✅ **動的レイアウト**: 利用可能な高さに基づいて行数が動的に計算される
- ✅ **後方互換性**: 既存の`INCOMPLETE_PARTS`文字列も`parsePartsFromText`で解析可能

**学んだこと**:
- データソース側とレンダラー側の責務を分離することで、表示ロジックの柔軟性が向上する
- 構造化データ（配列）を提供することで、レンダラー側の表示制御が容易になる
- 共通ユーティリティ（`_layout/rect.ts`, `_text/text-fit.ts`）を分離することで、再利用性が向上する
- 後方互換性を維持しながら、新しい機能を追加できる（`metadata`と`rows.incompleteParts`の併用）

**関連KB**:
- [KB-231](./signage.md#kb-231-生産スケジュールサイネージアイテム高さの最適化20件表示対応): 生産スケジュールサイネージアイテム高さの最適化
- [KB-228](./signage.md#kb-228-生産スケジュールサイネージデザイン修正タイトルkpi配置パディング統一): 生産スケジュールサイネージデザイン修正

**関連ファイル**:
- `apps/api/src/services/visualization/data-sources/production-schedule/production-schedule-data-source.ts`
- `apps/api/src/services/visualization/renderers/progress-list/progress-list-renderer.ts`
- `apps/api/src/services/visualization/renderers/_layout/rect.ts`
- `apps/api/src/services/visualization/renderers/_text/text-fit.ts`
- `docs/guides/production-schedule-signage.md`

**解決状況**: ✅ **実装完了・CI成功・デプロイ完了・実機検証完了**（2026-02-06）

---

### [KB-236] Pi3 signage-lite.serviceのxsetエラーによる起動失敗と再起動ループ

**発生日**: 2026-02-07

**Context**:
- Pi3の`signage-lite.service`が起動時に`xset: unable to open display ":0"`エラーで失敗し、自動再起動を繰り返す問題が発生
- 最終的には正常起動するが、起動時に10-30秒の遅延が発生
- デプロイ時にサービス再起動が失敗し、rollbackが実行された

**Symptoms**:
- `journalctl -u signage-lite.service`で`xset: unable to open display ":0"`エラーが確認される
- サービスが`FAILED`状態になり、`RestartSec=10`により10秒後に自動再起動
- デプロイ時のログで`systemctl show signage-lite.service --property=Result --value`が`exit-code`を返す
- デプロイは失敗（`failed=1`）となり、rollbackが実行される

**Investigation**:
- **H1: `xset`コマンドが失敗している**
  - 検証: `signage-display.sh`の18-20行目で`xset s off`, `xset -dpms`, `xset s noblank`を実行
  - 結果: **CONFIRMED** - `set -euo pipefail`により、`xset`が失敗するとスクリプト全体が即座に終了
- **H2: `ExecStartPre`でXサーバーの準備を待機しているが、タイミングによっては`xset`が失敗する**
  - 検証: `signage-lite.service`の`ExecStartPre`で30秒間Xサーバーの準備を待機
  - 結果: **CONFIRMED** - タイミングによっては`xset`が失敗することがある
- **H3: デプロイ時のサービス再起動失敗は一時的なもの**
  - 検証: デプロイ後、サービスが正常に起動していることを確認（`active (running)`, `Result=success`）
  - 結果: **CONFIRMED** - デプロイ時の再起動失敗は一時的なもので、修正後のスクリプトはデプロイ済み

**Root cause**:
- `signage-display.sh`の`xset`コマンドが`set -euo pipefail`により失敗時にスクリプト全体が即座に終了
- `ExecStartPre`でXサーバーの準備を待機しているが、タイミングによっては`xset`が失敗することがある
- デプロイ時のサービス再起動は、修正前のスクリプトが実行された可能性がある

**Fix**:
- `infrastructure/ansible/roles/signage/templates/signage-display.sh.j2`の18-20行目の`xset`コマンドに`|| true`を追加してエラーで終了しないように修正
- `infrastructure/ansible/templates/signage-display.sh.j2`も同様に修正（重複ファイルの可能性）
- エラーが発生した場合は警告ログを出力するが、処理は続行するように変更

**修正前**:
```bash
# 画面の自動オフを無効化
xset s off
xset -dpms
xset s noblank
```

**修正後**:
```bash
# 画面の自動オフを無効化（エラーが発生しても処理を続行）
xset s off || echo "$(date): WARNING: xset s off failed, continuing..."
xset -dpms || echo "$(date): WARNING: xset -dpms failed (DPMS extension may not be available), continuing..."
xset s noblank || echo "$(date): WARNING: xset s noblank failed, continuing..."
```

**Validation**:
- ✅ CI成功（Run ID: `21780516145`, 12分0秒）
- ✅ 修正後のスクリプトがデプロイ済み（Pi3上で確認）
- ✅ サービスは現在正常動作中（`active (running)`, `Result=success`）
- ✅ **デプロイ時のサービス再起動成功を確認**（2026-02-08, runId: `20260208-082138-11782`）
  - Pi3標準手順（preflightチェック）に従ってデプロイを実行
  - preflightチェックが正しく実行された（サービス停止、lightdm停止、メモリチェック）
  - サービス再起動が正常に完了（`Result=success`, `ActiveState=active`, `SubState=running`）
  - xsetエラーが発生しても警告ログが出力され、サービスが継続（`WARNING: xset s off failed, continuing...`等）
  - `feh`プロセスが正常に実行中

**Prevention**:
- `xset`コマンドは必須ではないため、エラーで終了しないようにする（`|| true`）
- `ExecStartPre`でのXサーバー待機処理は維持（タイミング問題の緩和）
- 既存の`pkill`コマンド（8-9行目）も同様に`|| true`でエラーハンドリングされているため、一貫性がある

**学んだこと**:
- `set -euo pipefail`を使用する場合、必須でないコマンドには`|| true`を追加してエラーで終了しないようにする
- デプロイ時のサービス再起動失敗は、修正前のスクリプトが実行された可能性があるため、次回の再起動時に修正の効果を確認する必要がある
- Pi3デプロイ時は`--limit "server:signage"`を使用する必要がある（Pi5とPi3の両方をデプロイ）

**関連ファイル**:
- `infrastructure/ansible/roles/signage/templates/signage-display.sh.j2`
- `infrastructure/ansible/templates/signage-display.sh.j2`
- `infrastructure/ansible/templates/signage-lite.service.j2`
- `docs/guides/deployment.md`

**解決状況**: ✅ **実装完了・CI成功・デプロイ完了・実機検証完了**（2026-02-08）

**実機検証結果（2026-02-08）**:
- **デプロイ実行**: `--limit "server:signage"`でPi3デプロイを実行（runId: `20260208-082138-11782`）
- **preflightチェック**: 標準手順に従って実行された
  - サービス停止・無効化: ✅ 実行済み（signage-lite.service, signage-lite-update.timer等）
  - サービスmask: ✅ 実行済み（自動再起動防止）
  - lightdm停止: ✅ 実行済み（メモリ確保）
  - メモリチェック: ✅ 実行済み（120MB以上）
- **デプロイ結果**: `ok=111 changed=22 unreachable=0 failed=0`（成功）
- **サービス再起動**: ✅ 正常に完了
  - `Result=success` - サービスが正常に起動
  - `ActiveState=active`, `SubState=running` - サービスが実行中
  - `feh`プロセスが実行中（PID: 14441）
- **xsetエラーハンドリング**: ✅ 機能確認
  - xsetエラーが発生しても警告ログが出力され、サービスが継続
  - ログ例: `WARNING: xset s off failed, continuing...`
  - 修正が適用済み（`|| echo`によるエラーハンドリング）

---

### [KB-269] サイネージ自動レンダリングをworker化してAPIイベントループ詰まりを隔離

**日付**: 2026-02-18

**事象**:
- キオスク（生産スケジュール）操作で、間欠的に数秒待たされる事象が報告された
- APIハンドラ内の処理時間は短いケースがあり、**イベントループ詰まり等でリクエストがハンドラに入る前に待つ**可能性が高かった

**要因（推定）**:
- サーバー側のサイネージ定期レンダリングは重い処理になりやすく、同一プロセスで動作しているとAPIのイベントループを塞ぎ得る

**有効だった対策**:
- ✅ **サイネージレンダリングを別プロセスへ分離（worker化）**:
  - 環境変数 `SIGNAGE_RENDER_RUNNER` を追加（`in_process` | `worker`）
  - 本番デフォルトは `worker` とし(2026-12-25 に `on_demand` へ変更。KB-274 の「変わったときだけ描く」)、`child_process.fork()` で `signage-render-worker` を起動してレンダリングを隔離
  - worker起動に失敗した場合は `in_process` にフォールバック（表示/運用の継続を優先）

**運用上の注意**:
- workerは意図的に自動再起動しない（異常時は運用判断で再起動/デプロイ）
- 起動ログに runner/interval/pid が出るため、稼働形態の確認はログで行う

**トラブルシューティング（重要）**:
- **症状**: `/api/signage/current-image` が古い画像のまま更新されない（`current.jpg` のmtimeが動かない）
- **確認**:
  - `docker logs` で `Failed to run scheduled signage render` が連続していないか
  - エラーが `Data source not found: production_schedule` の場合、workerプロセス側で可視化モジュール初期化が行われていない可能性が高い
- **根本原因（CONFIRMED, 2026-02-19）**:
  - `signage-render-worker` は `buildServer()` を通らないため、可視化のレジストリ（dataSource/renderer）が未初期化のまま起動し得る
  - その結果、サイネージ内の可視化レンダリングで `Data source not found: production_schedule` が発生し、レンダリングが失敗し続ける
- **対策（最小修正）**:
  - `apps/api/src/services/signage/signage-render-worker.ts` で `initializeVisualizationModules()` を明示的に呼び、worker側でもレジストリを初期化する

**関連ファイル**:
- `apps/api/src/services/signage/signage-render-scheduler.ts`（runner判定、fork、フォールバック）
- `apps/api/src/services/signage/signage-render-worker.ts`（workerプロセスエントリ）
- `apps/api/src/config/env.ts`（`SIGNAGE_RENDER_RUNNER` 定義、本番デフォルト）
- `apps/api/src/main.ts`（起動ログ）

**解決状況**: 🔄 **継続観察**
- キオスク側の間欠的待ち事象に対して、重い定期処理の影響を隔離する対策を適用

---

### [KB-274] signage-render-workerの高メモリ化（断続）と安定化対応

**実装日時**: 2026-02-25

**Context**:
- Raspberry Pi 5 で `signage-render-worker` のメモリ使用率が断続的に上昇し、ホスト全体メモリが70%超で張り付きやすい状況が観測された
- 高負荷時に `dataSource timeout (5000ms)` が発生し、サイネージ再レンダリング失敗ログが断続していた

**Symptoms**:
- `signage-render-worker.js` の RSS が数GBまで増加するケースがある
- `dataSource timeout (5000ms)` が出た直後に `Failed to run scheduled signage render` が記録される
- 失敗時も次周期が到来し、重い処理が重なる懸念があった

**Investigation**:
- **H1: scheduler が重複実行を許し、処理が重なる**
  - 検証: `signage-render-scheduler.ts` の cron 実装を確認
  - 結果: **CONFIRMED** - 実行中ガードがなく、設計上は重複開始しうる
- **H2: timeout が実処理を中断できず、裏処理が残留する**
  - 検証: `visualization.service.ts` の `withTimeout()` 実装を確認
  - 結果: **CONFIRMED** - `Promise.race` による呼び出し側の失敗化のみで、下流処理のキャンセルは行っていない
- **H3: 状態Mapの無限増殖が主因**
  - 検証: `pdfSlideState` / `csvDashboardPageState` の更新箇所を追跡
  - 結果: **REJECTED** - `pdfId` 単位で更新/削除され、無限増殖主因とは言い難い

**Root cause**:
1. **再入制御不足**: schedulerが前回処理の完了前でも次周期を開始できる構造
2. **timeout非キャンセル**: timeout後も下流の重い処理が残り得るため、負荷時にメモリ圧迫が継続しやすい

**Fix**:
- ✅ **scheduler再入防止を追加（最小変更）**:
  - `apps/api/src/services/signage/signage-render-scheduler.ts`
  - `isRendering` ガードを追加し、実行中は次周期を `skip`
  - `skipCount` / `durationMs` / `trigger` をログ出力
- ✅ **timeout時の構造化ログを追加**:
  - `apps/api/src/services/visualization/visualization.service.ts`
  - `stage(dataSource|renderer)` / `timeoutMs` / `durationMs` / `dataSourceType|rendererType` を出力
  - 「timeoutは呼び出し側失敗化のみで下流処理継続し得る」旨を `note` として明示

**実装の詳細**:
- 既存API契約・DBスキーマ・ルート構成は非変更（後方互換維持）
- 変更点は scheduler / visualization ログの2点に限定し、コンフリクト面積を最小化

**学んだこと**:
1. timeoutは「中断」ではなく「呼び出し側の打ち切り」のみになる実装がある
2. 周期ジョブは高負荷時の再入防止を先に入れると安定化しやすい
3. まず最小修正で運用観測点を増やし、その後に中規模分離へ段階移行するのが安全

**解決状況**: ✅ **実装完了・CI成功・デプロイ完了・実機検証完了**（2026-02-25）

**検証結果（ローカル）**:
- ✅ lint通過（`apps/api`）
- ✅ テスト通過（`apps/api`、100 passed, 2 skipped）
- ✅ ビルド成功（`apps/api`）

**CI実行結果**:
- ✅ GitHub Actions成功（Run ID `22393111065`）
  - `lint-and-test`: 成功
  - `e2e-smoke`: 成功
  - `e2e-tests`: 成功
  - `docker-build`: 成功

**デプロイ結果**:
- ✅ Pi5でデプロイ成功（Run ID `20260225-200127-25899`）
  - ブランチ: `fix/signage-worker-memory-guard`
  - 状態: `success`、`exitCode: 0`
  - 実行時間: 約16分37秒
  - 全ホスト成功（raspberrypi5: ok=120, raspberrypi4: ok=91, raspberrypi3: ok=111）

**実機検証結果**:
- ✅ API正常稼働（Status: ok, Uptime: 約40分）
- ✅ signage-render-worker実行中（PID: 90293, RSS: 1017.7MB）
- ✅ スケジューラ正常動作（30秒周期でレンダリング実行）
- ✅ メモリ使用量の改善確認:
  - signage-render-worker RSS: 1017.7MB（以前: 約4.3GB → 約76%削減）
  - システム全体利用可能: 約4.9GB / 8GB
- ✅ リエントランシーガード動作確認:
  - ログに`skipCount:0`が記録（重複実行なし）
  - `trigger: "scheduled"`と`durationMs: 2500-2600ms`が正常に記録
- ✅ 構造化ログ確認:
  - `trigger`, `durationMs`, `skipCount`が正常に記録
  - タイムアウトログに`stage`, `timeoutMs`, `dataSourceType`/`rendererType`が記録

**再発防止（運用）**:
- schedulerログで `Skipped signage render to avoid overlapping execution` を監視
- timeoutログ（`Visualization stage timed out`）の `stage` と `type` を優先確認
- 再発時は次フェーズで `Runner` 分離（実行キュー化）を検討

**Follow-up（観測契約追加, 2026-03-06）**:
- ✅ **CONFIRMED**: `signage-render-scheduler` の状態を metrics へ公開（`worker_pid` / `skip_total` / `last_duration` / `running`）
- ✅ **CONFIRMED**: 自動再起動ロジックは未導入のまま維持し、運用判断のための観測のみ追加（非破壊方針）
- ✅ **CONFIRMED**: Pi5 1台カナリアデプロイ完了（`--limit server`）。`getTelemetrySnapshot()` 経由で metrics に `signage_render_*` を出力。運用手順は [operation-manual.md](../../guides/operation-manual.md#低レイヤー観測pi5カナリア) の「低レイヤー観測（Pi5カナリア）」を参照
- 🔄 **LIKELY**: worker 側高負荷の早期検知は `skip_total` と eventLoop 指標の併読で改善する見込み
- ⚪ **INCONCLUSIVE**: 長時間連続稼働（24h超）でのメモリ上振れ再発率は追加観測が必要

**Follow-up（使い終わったメモリを返させる, 2026-12-24）**:
- Pi5 の実測(12/24 15:59 JST、smaps): 子プロセスは実メモリ 約870MB + swap 約43MB。うち約590MB は画像処理が使う C 側(glibc)の置き場で、JS は約170MB。使い終わったメモリが OS に返らずにたまっていた。
- 対策1: 子プロセスの起動時だけ `MALLOC_MMAP_THRESHOLD_` と `MALLOC_TRIM_THRESHOLD_` を 131072 に固定する。API 本体には効かせない。`MALLOC_ARENA_MAX` は差が誤差内だったので入れない。
- 対策2: 1回の更新の間、同じ中身の持出一覧の絵を使い回す(12/24 は19台中17台が同じ絵だった)。
- Mac のコンテナでの比較(本番の arm64 イメージ、本番の写しの DB、30秒間隔、4周、各1回。描いた直後 / 最大 / 1周の CPU): 前 832MB / 1006MB / 3.9秒、対策1だけ 466MB / 776MB / 5.3秒、対策1と2 366MB / 654MB / 3.0秒。
- Pi5 の反映後の実測(12/24 18:06〜18:08 JST): 描いていない間 約420MB、測った中の最大 445MB、swap 0、起動からの最大 約653MB。1回の更新は 約3〜9秒(前は約9〜12秒)、CPU は1コアの約13%(前は約27%)。残りの約420MB の大半は、API のモジュール一式を子プロセスにも読み込んでいる分。

**Follow-up（変わったときだけ描く, 2026-12-24）**:
- 目標: 常駐の子プロセスを無くし、絵にする処理だけを使い切りの小さなプロセスで行う。中身作り(DB の読み取りと SVG / HTML の文字列)を API 本体に戻すので、KB-269 の「操作が数秒待たされる」を再発させないことを先に確かめる。
- 1本目(#3982): sharp と持出一覧の Chromium の実行を `signage/raster/` に集めた。定期の更新では、入力が前回と同じ絵を描き直さない。SVG の中の ID は、同じ中身なら同じになるようにした。保存は今までどおり毎回行う。
- 'Scheduled signage render completed' のログに、`threadCpuMs`(主スレッドの CPU)、`eventLoopDelayMaxMs`(最大の詰まり)、`rasterCount` / `rasterReuseCount`、`rasterDurationMs`、`rasterKeptBytes`(次の更新まで持つ絵の合計)、`rasterIncompleteCount`(写真が欠けたかもしれない絵の数)を足した。中身作りを API 本体に戻してよいかは、Pi5 のこの値で決める。
- 持出一覧の写真: 撮る前に、埋め込んだ写真が全部読めるまで最長3秒待つ。壊れた写真や間に合わない写真があっても今までどおり撮って出すが、その絵は次の更新に持ち越さず描き直す。間に合わない写真がある間は、違う持出一覧1つにつき更新が最長3秒延びる。`rasterIncompleteCount` が0より大きいまま続くときは、持出一覧の使い回しが効いていない。
- 1本目の限界: 使い回すのは直前の更新の絵だけなので、ページ送りのある画面は毎回描く。持出一覧と旧形式の2分割は、外枠に CPU と温度の表示が入るため、その値が変わるたびに外枠を描き直す。A2UI とページ撮影の Chromium、切り替え画面のサムネイルは対象外で、2本目で扱いを決める。
- 持つ絵の量の目安(Mac、本番の写しの DB): 全種類の完成した絵15枚で合計約2.4MB。途中の絵を含めた量は、反映後に `rasterKeptBytes` で見る。
- 反映前の Pi5 の実測(12/24 18:36 JST、95秒、更新3回分): 子プロセスの主スレッドの CPU は1回の更新あたり約0.43秒(1コアの約1.4%)、1秒の間に使ったのは最大 180ms。子プロセス全体の CPU の約9割は描く側だった。1回の詰まりの最大は、上のログで確かめる。
- 小さなプロセスで描いたときの最大メモリ(Mac のコンテナ、1枚ごとに新しいプロセス、各1回): 自主検査進捗 101MB、kiosk進捗一覧 148MB、持出一覧 107〜111MB(Chromium は別)、今の2分割 94MB、PDF 全面 266MB、案内画面 299MB、旧形式の2分割 306MB。後の3つが大きいのは、縮小の指定が無く幅約6000で書き出すため。
- 画像の比較(Mac のコンテナ、本番の写しの DB、15種類 × 描き方2通り): 変更の前後で28件がバイト一致。違った2件は Chromium で描く絵。持出一覧30件は変更前のコードだけでも同じ入力で絵が変わり(差は最大で255段階中21)、Chromium の揺れと確かめた。旧形式の2分割の違いは1回だけで、その後は変更前後とも24回続けて一致し、再現しなかった。
- 写真ありの画像の比較(試験用の写真30枚、持出一覧 8・24・30件と2分割、3回ずつ): 2分割は全部、持出一覧も2回目以降は全部、変更前とバイト一致。持出一覧の1回目だけは、変更前のコードどうしでも差が出る(最大で255段階中29、変更後との差は最大36。カードのグラデーションの濃淡で、写真と文字は同じ)。壊れた写真、途中で切れた写真、通信を止められた写真は、どれも約0.2秒で「欠けた絵」と判定した。
- 1本目の反映後の Pi5(12/25 01:44〜01:51 JST、更新16回): 中身作りの CPU は1回 0.15〜0.40秒、詰まりは最大 80ms(切り替え直後の1回だけ 1.18秒と 274ms)。使い回しが効いて、1回の更新は 3.1〜6.6秒から、落ち着いた後で 0.6〜4.0秒になった。この値で、中身作りを API 本体に戻してよいと判断した。夜中の値なので、昼間の値は2本目のマージ前に確かめる。
- 2本目(2026-12-25): `SIGNAGE_RENDER_RUNNER` に `on_demand` を足し、本番の既定にした。
  - sharp は、描く絵がある更新の間だけ子プロセスで動かし、更新の終わりに終わらせる。API 本体では描き直さない(落ちた、または60秒を超えた仕事は、その端末だけ前の画像のままになり、次の更新で描く)。DB の接続先や秘密の値は子プロセスに渡さない。
  - サイネージの Chromium(持出一覧とページ撮影)を PDF 用と分け、使う人がいなくなったら閉じる。`in_process` と `worker` でも更新のたびに閉じる。
  - ログに `sharpProcessStarts`(起こした回数)と `sharpMaxRssKiB`(最大メモリ)を足した。Linux の `resourceUsage().maxRSS` は起動元の大きさを引き継ぎ、API 本体の約1.7GB が出てしまうため、`/proc/self/status` の `VmHWM` を読む。
  - 戻し方: `config/env/signage.ts` の既定を `worker` に戻す。
  - 確かめ(本番の arm64 イメージ、本番の写しの DB): 13種類の画面を API 本体で直接描いた絵と、子プロセスで描いた絵は、全部バイト一致。1枚ごとに起動した時間の増えは最大 0.5秒、子プロセスの最大メモリは 102〜317MB。本物の定期更新を3回流し、描いた後も、描くものが無いときも、残るプロセスは0本。
  - 変えていない所: A2UI の Chromium(1枚ごとに起動して閉じる)、切り替え画面のサムネイル、管理画面のプレビュー(どちらも API 本体で描く)。
  - 反映前の昼間の Pi5(12/25 10:46〜11:06 JST、更新40回、API の起動から約48分後): 中身作りの CPU は1回 0.12〜0.34秒、詰まりは最大 29ms。API 本体は 1,745MB で詰まりの p99 は 60ms、子プロセスは 348MB。
  - 反映後の Pi5(12/25 12:02〜12:44 JST、更新84回、API の起動から約48分後): 描いていない間は子プロセスも Chromium も0本。API 本体は 1,693MB + swap 79MB で、反映前より合わせて約320MB少ない。詰まりの p99 は 40ms(昼休みでキオスクの操作は少ない)。子プロセスは最大 131MB(起動直後の1回目だけ 319MB)。描くものが無い更新は無く、毎回1本起きる。ログの `threadCpuMs` と `eventLoopDelayMaxMs` は、API のほかの仕事を含む値になった。
  - 起動直後の1回目は、最初の1枚まで14秒、全体で38秒かかり、その間の API 本体の詰まりは最大 1.4秒だった(起動時のほかの仕事を含む)。
- 更新の回の抜け(2026-12-25 に直した): 2本目の反映の直後、12:00:30 と 12:01:00 JST の更新が動かなかった。node-cron 3.0.3 は約1秒おきに時刻を見て、API 本体が忙しくてその1秒の確認に遅れると回を捨てる。前は別プロセスで動いていたので起きなかった。時計に合わせた1本のタイマーに替え、遅れても1回だけ動かし、過ぎた回はためない。node-cron の `recoverMissedExecutions` は、同じ回を1秒後にもう一度動かすことがあるので使わない。

**関連ファイル**:
- `apps/api/src/services/signage/signage-render-scheduler.ts`
- `apps/api/src/services/signage/raster/`
- `apps/api/src/services/visualization/visualization.service.ts`

**関連KB**:
- [KB-441](./signage.md#kb-441-可視化データソースで再レンダリング失敗が断続発生するdatasource-timeout-5000ms): 可視化データソースの性能最適化

---

### [KB-275] 加工機点検状況サイネージのレイアウト調整

**実装日時**: 2026-02-25

**Context**:
- 加工機点検状況サイネージのレイアウトを改善する必要があった
- タイトルに「（日時集約）」が含まれており、これを削除する必要があった
- 加工機名称が長い場合に「異常」表示と被ってしまう問題があった
- KPIパネルのタイトルフォントサイズが大きすぎる問題があった

**Symptoms**:
- タイトルに「（日時集約）」が表示される（削除されない）
- 加工機名称が長い場合に「異常」表示と被ってしまう
- KPIパネルのタイトルフォントサイズが大きすぎて見づらい

**Investigation**:
- **H1: タイトル削除処理が不十分**
  - 検証: `config.title`から「（日時集約）」を削除する処理を確認
  - 結果: **CONFIRMED** - 正規表現が不十分で、全角・半角・スペースのバリエーションに対応できていなかった
- **H2: 加工機名称の表示幅が狭すぎる**
  - 検証: カードレイアウトの左側幅と右側の「異常」表示位置を確認
  - 結果: **CONFIRMED** - 左側が60%で狭く、パディングも8pxと大きかった
- **H3: KPIパネルのタイトルフォントサイズが大きすぎる**
  - 検証: KPIパネルのタイトルフォントサイズを確認
  - 結果: **CONFIRMED** - 日付以外のパネルタイトルが32pxで大きすぎた

**Root cause**:
1. **タイトル削除処理の不備**: 正規表現が不十分で、全角・半角括弧、前後のスペースのバリエーションに対応できていなかった
2. **表示幅の不足**: 左側の幅が60%で狭く、パディングも8pxと大きかったため、加工機名称が十分に表示できなかった
3. **フォントサイズの不統一**: KPIパネルのタイトルフォントサイズが統一されておらず、日付以外のパネルが大きすぎた

**Fix**:
- ✅ **タイトル削除処理の強化**:
  - `apps/api/src/services/visualization/renderers/uninspected-machines/uninspected-machines-renderer.ts`を修正
  - 正規表現を改善: `[（(]\s*日時集約\s*[）)]`で全角・半角括弧と前後のスペースに対応
  - さらに`日時集約`という文字列自体も削除（括弧なしでも）
  - 連続スペースを1つに統一
- ✅ **加工機名称の表示幅拡大**:
  - 左側の幅を60%から70%に拡大（右側は自動的に30%に縮小）
  - パディングを8pxから4pxに削減して、より多くの文字を表示可能に
- ✅ **KPIパネルのタイトルフォントサイズ縮小**:
  - 日付以外のパネルタイトルフォントサイズを30%縮小（32px → 22.4px、最小値20px）
- ✅ **デザインプレビュー用タイトルの修正**:
  - `apps/api/scripts/design-preview.ts`のプレビュー用タイトルから「(pane)」を削除（混乱防止）

**実装の詳細**:
- **タイトル削除**: 正規表現`[（(]\s*日時集約\s*[）)]`で全角・半角括弧と前後のスペースに対応し、さらに`日時集約`という文字列自体も削除
- **表示幅拡大**: `leftContentWidth = Math.floor(cardWidth * 0.7)`で左側を70%に拡大
- **フォントサイズ縮小**: `kpiLabelFontSize = Math.max(20, Math.round(32 * scale * 0.7))`で30%縮小

**学んだこと**:
1. **正規表現の重要性**: タイトル削除処理では、全角・半角・スペースのバリエーションに対応する正規表現が必要
2. **レイアウト調整のバランス**: 左側の幅を拡大する際は、右側の表示とのバランスを考慮する必要がある
3. **フォントサイズの統一**: KPIパネルのタイトルフォントサイズは統一し、視認性を保ちながら適切なサイズに調整する必要がある

**解決状況**: ✅ **実装完了・CI成功・デプロイ完了・実機検証完了**（2026-02-25）

**実機検証結果**:
- ✅ **タイトル表示**: 「（日時集約）」が削除され、「加工機点検状況」のみが表示されることを確認
- ✅ **加工機名称表示**: 左側70%に拡大され、より多くの文字が表示され、「異常」表示と被らないことを確認
- ✅ **KPIパネル表示**: 日付以外のパネルタイトルフォントサイズが30%縮小され、見やすくなったことを確認

**関連ファイル**:
- `apps/api/src/services/visualization/renderers/uninspected-machines/uninspected-machines-renderer.ts`（レンダラー・レイアウト調整）
- `apps/api/scripts/design-preview.ts`（デザインプレビュー用タイトル修正）

**関連KB**:
- KB-444（計測機器持出状況サイネージコンテンツの実装）: 本文は未記録

---

### 2. サイネージのパフォーマンス最適化（優先度: 低）

- **画像キャッシュの改善**: レンダリング済み画像のキャッシュ戦略、キャッシュの無効化タイミング
- **レンダリング時間の最適化**: SVG生成の最適化、JPEG変換の最適化
- **エラーハンドリングの改善**: エラー時のフォールバック表示、エラーログの詳細化

---

---
