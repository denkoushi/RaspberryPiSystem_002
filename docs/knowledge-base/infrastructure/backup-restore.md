---
title: トラブルシューティングナレッジベース - バックアップ・リストア関連
tags: [トラブルシューティング, インフラ]
audience: [開発者, 運用者]
last-verified: 2026-04-10
related: [../index.md, ../../guides/deployment.md]
category: knowledge-base
update-frequency: medium
---

# トラブルシューティングナレッジベース - バックアップ・リストア関連

**カテゴリ**: インフラ関連 > バックアップ・リストア関連  
**件数**: 35件
**索引**: [index.md](../index.md)

バックアップとリストア機能に関するトラブルシューティング情報

---

### [KB-020] バックアップ・リストア機能の実装

**CSV復元の事前確認（2026-12-30）**
- 従業員・工具のCSVにデータ行がない場合は、ヘッダーだけの場合も含め、ドライランと復元の両方で拒否する。実復元の履歴は失敗となり、既存データは残る。通常取込は従来どおり0件をスキップする。
- 従業員CSVは表示名に加えて姓・名、課、職位、フリガナを保存する。姓・名のいずれかが未登録または空白だけの行数を作成時の警告と `target.metadata.missingNameCount` に残す。反映前の旧従業員バックアップは姓・名の列がなく復元できない。反映後に元の人事データと照合して姓・名を補い、バックアップを取り直す。表示名からは分割しない。
- 工具CSVは全行をそのまま残し、非定型の管理番号は `target.metadata.invalidItemCodeCount`、工具名の欠落・空白だけの行は `target.metadata.missingItemNameCount` にそれぞれ集計して警告する。自動改番はしない。ドライランでは復元時と同じパーサーで確認する。
- 工具の説明（`description`）と備考（`notes`）は別の列で復元し、空欄はその列の値を消す。説明列がない旧バックアップでは、同じ管理番号の既存説明を全件置換時も保持し、新規工具の説明は空とする。旧バックアップだけから元の説明は復元できない。貸出履歴または配膳履歴がある工具は全件置換時も削除せず、同じ管理番号なら既存IDのまま更新する。
- 工具の全件置換では、CSV内の工具どうしでNFCタグを付け替えたり交換したりできる。CSV外で履歴のために残る工具が同じタグを使っている場合、その工具のタグは外さず、工具の置換全体を取り消す。
- 通常のファイル復元には復元先が必要。同じ通常マスタを複数指定した取込は実行前に停止する。再確認には検証場の `admin-signage-review` の R4、R9 を使う。

**EXEC_PLAN.md参照**: 次のタスク (行118)

**事象**: 
- バックアップ・リストア機能が実装されていない

**要因**: 
- 機能が実装されていない

**有効だった対策**: 
- ✅ **実装完了**（2025-11-25）: バックアップ・リストアスクリプトを実装し、CIテストを追加

**学んだこと**: 
- バックアップ・リストア機能は、定期的に実行する必要がある
- CIテストを追加することで、機能の動作を確認できる

**解決状況**: ✅ **実装完了**（2025-11-25）

**API の安全上の修正（2026-11-08）**:
- local / Dropbox の保存は暗号化必須。鍵がない環境でも API とプロバイダーは起動し、書き込みだけ失敗する。定時実行の通知は既存経路を使う。
- ローカル保存はファイル 0600、作成ディレクトリ 0700。成功履歴には保存前の SHA-256 と `summary.encrypted: true` を記録する。
- 復元は共通の信頼判定を現在の DB に対して完了してから実行する。旧形式の可否は完了したバックアップ履歴で判断し、リクエストの `expectedHash` は使用しない。
- 正本実装: `apps/api/src/services/backup/backup-restore-validation.ts`。Gmail は読み取り専用。DB migration は不要。
- 判定は復元前バックアップより前に行う。暗号化したバックアップが一度でも成功した後は、暗号化されていない旧形式は画面から復元できない(旧ファイルは削除せず残す)。
- この変更より前の定時・手動の DB バックアップは履歴に照合値が無いため、反映直後から画面では復元できない(決定済みの扱い。旧ファイルは残す)。
- `scripts/server/backup.sh` は API 経由で保存できないとき、平文のローカル保存に切り替えず失敗する。
- 手動の DB 復元(`scripts/server/restore.sh`)は、暗号化されたファイルを稼働中の API コンテナ内の `dist/scripts/decrypt-backup.js` で復号してから流す。単体での復号: `scripts/server/run-in-active-api.sh node /app/apps/api/dist/scripts/decrypt-backup.js < 入力 > 出力`。

**関連ファイル**: 
- `scripts/server/backup.sh`
- `scripts/server/restore.sh`
- `scripts/test/backup-restore.test.sh`

---

---

## KB-094: バックアップ履歴のファイル存在状態管理機能

**問題**: バックアップファイルが削除された際、履歴レコードも削除されていたため、過去のバックアップ実行記録を追跡できなかった。

**原因**: 
- バックアップ削除時に履歴レコードも削除していた
- ファイルの存在状態を記録する仕組みがなかった

**解決策**:
- `BackupHistory`テーブルに`fileStatus`列（`EXISTS` / `DELETED`）を追加
- ファイル削除時に履歴を削除せず、`fileStatus`を`DELETED`に更新
- UIに「ファイル」列を追加して存在状態を表示

**実装詳細**:
- Prismaスキーマに`BackupFileStatus` enumを追加
- `BackupHistoryService.markHistoryAsDeletedByPath`メソッドを追加
- `BackupHistoryService.markExcessHistoryAsDeleted`メソッドを追加（最大件数超過時の処理）
- バックアップ削除時に`fileStatus`を`DELETED`に更新する処理を追加
- UIに`getFileStatusColor`と`getFileStatusLabel`関数を追加

**学んだこと**:
- 履歴は削除せずに保持することで、監査やトラブルシューティングに有用
- ファイルの存在状態を明示的に記録することで、UIと実際の状態の整合性を保つ
- 削除済みの履歴は視覚的に区別することで、ユーザーの混乱を防ぐ

**解決状況**: ✅ **解決済み**（2025-12-28）

**関連ファイル**:
- `apps/api/prisma/schema.prisma`（`BackupFileStatus` enum、`BackupHistory.fileStatus`）
- `apps/api/src/services/backup/backup-history.service.ts`（`markHistoryAsDeletedByPath`、`markExcessHistoryAsDeleted`）
- `apps/api/src/routes/backup.ts`（ファイル削除時の`fileStatus`更新）
- `apps/api/src/services/backup/backup-scheduler.ts`（スケジュール実行時の`fileStatus`更新）
- `apps/web/src/pages/admin/BackupHistoryPage.tsx`（「ファイル」列の表示）

**実機検証結果**（2025-12-28）:
- ✅ 履歴ページに「ファイル」列が表示されることを確認
- ✅ バックアップ実行後、削除されたバックアップの履歴で「ファイル」列が「削除済」に更新されることを確認
- ✅ 最大保持数制御が正しく動作し、設定値（`maxBackups: 2`）と実際のファイル数が一致することを確認
- ✅ データベースで`fileStatus: EXISTS`（2件）と`fileStatus: DELETED`（10件）が正しく記録されていることを確認
- ✅ ログで`[BackupRoute] Old backup history marked as DELETED`を確認

---

---

## KB-095: バックアップ履歴のストレージプロバイダー記録の不整合

**問題**: バックアップ履歴に「Dropbox」と表示されているが、実際にはDropboxのトークンが設定されておらず、`local`にフォールバックしていた。履歴と実際の動作が一致していなかった。

**原因**:
- `StorageProviderFactory`が`accessToken`が空の場合に`local`にフォールバックする処理を追加していたが、履歴には元のプロバイダー（`dropbox`）を記録していた
- 実際に使用されたプロバイダーを取得する仕組みがなかった

**解決策**:
- `StorageProviderFactory.createFromConfig`と`createFromTarget`にオーバーロードを追加
- 第4引数に`returnProvider: true`を指定すると、実際に使用されたプロバイダーとストレージプロバイダーのペアを返す
- バックアップ実行時に実際に使用されたプロバイダーを取得し、履歴に記録

**実装詳細**:
- `StorageProviderFactory`にオーバーロードを追加（TypeScriptの関数オーバーロード）
- `backup.ts`と`backup-scheduler.ts`で実際に使用されたプロバイダーを取得
- 履歴作成時に実際に使用されたプロバイダーを記録

**学んだこと**:
- フォールバック処理がある場合、実際に使用された値を記録することが重要
- 履歴と実際の動作が一致することで、ユーザーの混乱を防ぐ
- オーバーロードを使用することで、既存のコードとの互換性を保ちながら新機能を追加可能

**解決状況**: ✅ **解決済み**（2025-12-28）

**関連ファイル**:
- `apps/api/src/services/backup/storage-provider-factory.ts`（オーバーロード追加）
- `apps/api/src/routes/backup.ts`（実際に使用されたプロバイダーの取得と記録）
- `apps/api/src/services/backup/backup-scheduler.ts`（スケジュール実行時のプロバイダー記録）

**実機検証結果**（2025-12-28）:
- ✅ バックアップ実行後、ストレージプロバイダーが`local`表示に切り替わることを確認
- ✅ ログで`[StorageProviderFactory] Dropbox access token is empty, falling back to local storage`を確認
- ✅ データベースで`storageProvider: local`が正しく記録されていることを確認
- ✅ UIで「ファイル」列が表示され、`fileStatus`が正しく表示されることを確認

---

---

## KB-096: Dropboxバックアップ履歴未記録問題（refreshTokenからaccessToken自動取得機能）

**問題**: Dropboxバックアップが実行されても、履歴に`dropbox`として記録されず、`local`にフォールバックされていた。原因は`accessToken`が空で、`refreshToken`から自動取得する機能が実装されていなかったこと。

**原因**:
1. `DROPBOX_REFRESH_TOKEN`環境変数に**アクセストークン**（`sl.u.`で始まる）が誤って設定されていた
2. `StorageProviderFactory`が`accessToken`が空の場合、即座に`local`にフォールバックしていた
3. `refreshToken`から`accessToken`を自動取得する機能が実装されていなかった
4. `createFromConfig`と`createFromTarget`が同期メソッドだったため、`await oauthService.refreshAccessToken()`が使用できなかった

**解決策**:
1. **OAuth認証フローで正しいrefresh tokenを取得**: `/api/backup/oauth/authorize`エンドポイントを使用してDropbox OAuth認証を実行し、正しい`refreshToken`を取得・保存
2. **refreshTokenからaccessTokenを自動取得**: `StorageProviderFactory.createFromConfig`と`createFromTarget`で、`accessToken`が空でも`refreshToken`、`appKey`、`appSecret`が揃っている場合は、`DropboxOAuthService.refreshAccessToken()`を呼び出して新しい`accessToken`を取得
3. **メソッドをasyncに変更**: `createFromConfig`と`createFromTarget`を`async`メソッドに変更し、呼び出し元（`backup.ts`、`backup-scheduler.ts`）に`await`を追加

**実装詳細**:
- `StorageProviderFactory.createFromConfig`と`createFromTarget`を`async`メソッドに変更
- `accessToken`が空の場合、`refreshToken`から`accessToken`を自動取得する処理を追加
- 取得した`accessToken`は`onTokenUpdate`コールバックを通じて設定ファイルに保存
- 呼び出し元（`backup.ts`、`backup-scheduler.ts`）に`await`を追加

**学んだこと**:
- OAuth認証フローで取得したトークンは、`accessToken`と`refreshToken`の両方が必要
- `refreshToken`は`accessToken`とは異なる形式（`sl.u.`で始まらない）
- 非同期処理（`refreshAccessToken`）を使用する場合は、メソッドを`async`に変更する必要がある
- 環境変数に誤った値が設定されている場合、コード側で検証・修正する仕組みがあると良い

**解決状況**: ✅ **解決済み**（2025-12-29）

**関連ファイル**:
- `apps/api/src/services/backup/storage-provider-factory.ts`（async化、refreshTokenからaccessToken自動取得）
- `apps/api/src/routes/backup.ts`（await追加）
- `apps/api/src/services/backup/backup-scheduler.ts`（await追加）
- `apps/api/src/routes/backup.ts`（OAuth認証エンドポイント）

**実機検証結果**（2025-12-29）:
- ✅ OAuth認証フローで正しい`refreshToken`を取得・保存することを確認
- ✅ バックアップ実行後、`refreshToken`から`accessToken`が自動取得されることを確認
- ✅ Dropboxへのアップロードが成功することを確認（ログ: `[DropboxStorageProvider] File uploaded`）
- ✅ データベースで`storageProvider: dropbox`が正しく記録されていることを確認
- ✅ UIで「Dropbox」と表示されることを確認

**コミット**:
- `e468445` - fix: refreshTokenからaccessTokenを自動取得する機能を追加（Dropboxバックアップ履歴未記録問題の修正）
- `e503476` - fix: StorageProviderFactoryメソッドをasyncに変更してaccessToken自動リフレッシュを有効化

---

---

## KB-097: CSVリストア時のtargetSource拡張子削除修正とデータベースバックアップのパス問題

**問題**: Dropbox経由のCSVリストア時に、`targetSource`が`employees.csv`のままになり、CSVバックアップターゲットのバリデーションでエラーが発生していた。また、データベースバックアップのリストア時に409エラーが発生していた。

**原因**:
1. CSVリストア時に`targetSource`がパスの最後の要素（`employees.csv`）から取得されていたが、CSVバックアップターゲットは`employees`または`items`のみを受け付ける
2. データベースバックアップの`summary.path`に拡張子（`.sql.gz`）が含まれていないため、実際のファイル名と一致しない可能性がある

**解決策**:
1. **CSVリストア時の拡張子削除**: `/api/backup/restore/from-dropbox`エンドポイントで、CSVの場合はファイル名から拡張子を削除するロジックを追加
2. **データベースバックアップのパス問題**: バックアップ履歴に完全なファイルパスを記録するか、Dropbox上で実際のファイル名を確認する必要がある（未解決）

**実装詳細**:
- `apps/api/src/routes/backup.ts`の`/backup/restore/from-dropbox`エンドポイントで、CSVの場合はファイル名から拡張子を削除する処理を追加
- `targetKind === 'csv'`かつ`targetSource.endsWith('.csv')`の場合、`.csv`を削除

**学んだこと**:
- パスから`targetSource`を推測する際は、ファイル拡張子を考慮する必要がある
- バックアップ履歴に完全なファイルパスを記録することで、リストア時のパス推測を正確にできる
- データベースバックアップのパス形式が異なる場合、パス推測ロジックを拡張する必要がある

**解決状況**: ✅ **解決済み**（2025-12-29）
- CSVリストア時の拡張子削除: ✅ 解決済み
- データベースバックアップのパス問題: ✅ 解決済み（`.sql.gz`拡張子の付与とフォールバック処理）

**実装詳細**（更新）:
- `apps/api/src/routes/backup.ts`の`/backup/restore/from-dropbox`エンドポイントで、CSVの場合はファイル名から拡張子を削除する処理を追加
- `targetKind === 'csv'`かつ`targetSource.endsWith('.csv')`の場合、`.csv`を削除
- **データベースバックアップのパス問題解決**: `DatabaseBackupTarget`のコンストラクタを修正し、データベース名のみが渡された場合に`DATABASE_URL`環境変数からベースURLを取得して完全な接続文字列を構築するように変更。また、`targetSource`から`.sql.gz`または`.sql`拡張子を削除する処理を追加

**関連ファイル**:
- `apps/api/src/routes/backup.ts`（CSVリストア時の拡張子削除処理、データベースバックアップのパス処理）
- `apps/api/src/services/backup/targets/database-backup.target.ts`（データベース名のみの場合の接続文字列構築）

**実機検証結果**（2025-12-29）:
- ✅ CSVリストア時に`targetSource`が`employees`に正しく変換されることを確認
- ✅ リストア履歴に`storageProvider: dropbox`が正しく記録されることを確認
- ⚠️ CSVデータのバリデーションエラーが発生（データの問題、リストア機能自体は正常動作）
- ✅ データベースバックアップのリストア時にパス問題が解決され、正常に動作することを確認（2025-12-29 02:42:32）

**コミット**:
- `4dc4816` - fix: CSVリストア時にtargetSourceから拡張子を削除
- （データベースバックアップのパス問題解決のコミットハッシュを追加）

**関連ドキュメント**:
- [バックアップリストア機能の実機検証結果](../../archive/guides/backup-restore-verification-results.md)

---

---

## KB-098: CSVリストア時のバリデーションエラー問題

**問題**: Dropbox経由のCSVリストア時に、バリデーションエラーが発生する。2行目の`employeeCode`が数字4桁の形式（`/^\d{4}$/`）に適合していない。

**原因**:
1. バックアップされたCSVデータに、現在のバリデーションルールに適合しないデータが含まれている
2. `employeeCode`は数字4桁（`/^\d{4}$/`）である必要があるが、バックアップファイルには異なる形式のデータが含まれている可能性がある

**調査結果**:
- リストア機能自体は正常動作（Dropboxからファイルをダウンロードできている）
- CSVデータのパース処理も正常動作
- バリデーションエラーはデータの問題であり、リストア機能の問題ではない

**対応**:
1. **バックアップファイルの内容を確認**: Dropbox上で実際のCSVファイルの内容を確認し、問題のあるデータを特定
2. **バリデーションルールの確認**: 現在のバリデーションルール（`/^\d{4}$/`）が適切か確認
3. **データ形式の整合性確認**: バックアップ時のデータ形式とリストア時のバリデーションルールの整合性を確認

**学んだこと**:
- リストア機能は正常動作しているが、データの整合性チェックで失敗する
- バリデーションエラーの詳細なメッセージが表示されるため、問題のあるデータを特定可能
- バックアップ時のデータ形式とリストア時のバリデーションルールの整合性を保つことが重要

**解決状況**: ⚠️ **調査完了、データの問題として記録**（2025-12-29）

**関連ファイル**:
- `apps/api/src/routes/imports.ts`（CSVバリデーションスキーマ）
- `apps/api/src/services/backup/targets/csv-backup.target.ts`（CSVリストア処理）

**実機検証結果**（2025-12-29）:
- ✅ リストア機能は正常動作（Dropboxからファイルをダウンロード成功）
- ⚠️ CSVデータのバリデーションエラーが発生（2行目の`employeeCode`が数字4桁の形式に適合しない）
- ✅ エラーメッセージが詳細に表示される（問題のあるデータを特定可能）

**追加検証結果**（2025-12-29 02:42:32）:
- ✅ 社員コードを4桁の数字形式（`1234`、`5678`）に変更後、バックアップとリストアが正常に動作することを確認
- ✅ バックアップ実行: `2025-12-29T02:42:07.489Z`に実行され、`COMPLETED`状態、Dropboxに保存成功
- ✅ リストア実行: `2025-12-29T02:42:32.390Z`に実行され、`COMPLETED`状態、エラーなし
- ✅ データベースの状態: 社員コード`1234`（佐藤 花子）、`5678`（山田 太郎）が正しく反映されていることを確認

**結論**:
- バリデーションエラーはデータの問題であり、リストア機能自体は正常動作している
- 社員コードを4桁の数字形式に変更することで、バックアップとリストアが正常に動作することを確認

**次のステップ**:
- バックアップファイルの内容を確認して、問題のあるデータを特定（完了：社員コードを4桁形式に変更）
- 必要に応じてバリデーションルールを調整、またはデータ形式を修正（完了：データ形式を修正）

---

---

### [KB-102] Ansibleによるクライアント端末バックアップ機能実装時のAnsibleとTailscale連携問題

**EXEC_PLAN.md参照**: Phase 6: Ansibleによるクライアント端末バックアップ機能（2025-12-19）

**事象**: 
- クライアント端末（Pi4、Pi3など）のファイルをAnsible経由でバックアップする機能を実装中に、Ansible Playbookの実行が失敗する
- エラーメッセージ: `raspberrypi4({{ kiosk_ip }})`として表示され、変数が展開されていない
- SSH接続エラー: `Permission denied (publickey,password)`
- ファイル不存在エラー: `the remote file does not exist, not transferring, ignored`

**要因**: 

1. **Ansible Playbookの`hosts`指定と変数展開の問題**:
   - 初期実装では`hosts: localhost` + `delegate_to: "{{ client_host }}"`パターンを使用していた
   - `hosts: localhost`で実行すると、`group_vars/all.yml`の変数（`kiosk_ip`など）が読み込まれない
   - 結果として、`ansible_host: "{{ kiosk_ip }}"`が展開されず、`{{ kiosk_ip }}`のままになる
   - Ansibleは`raspberrypi4({{ kiosk_ip }})`というホスト名で接続を試み、失敗する

2. **SSH鍵のマウント問題**:
   - Dockerコンテナ内からSSH接続する際に、Pi5のホスト側のSSH鍵（`/home/<Pi5 のユーザー名>/.ssh/id_ed25519`）がマウントされていない
   - `docker-compose.server.yml`にSSH鍵ディレクトリのマウント設定がなかった
   - 結果として、Dockerコンテナ内からPi4へのSSH接続が失敗する

3. **Tailscale経由の接続と変数展開**:
   - システムはTailscale経由で接続されることが多く、`group_vars/all.yml`の`network_mode`が`tailscale`に設定されている
   - `network_mode: "tailscale"`の場合、`kiosk_ip`は`tailscale_network.raspberrypi4_ip`（例: `<raspberrypi4 の Tailscale IP>`）に解決される必要がある
   - `hosts: localhost`では、この変数展開が行われない

4. **エラーハンドリングの不足**:
   - Ansible Playbookのエラーメッセージを解析せず、汎用的な500エラーを返していた
   - ファイルが存在しない場合と、SSH接続エラーの区別ができなかった

**試行した対策**: 

- [試行1] `hosts: localhost` + `ansible_connection: local`を追加 → **部分的に成功**（SSH接続は成功したが、変数展開の問題は解決しない）
- [試行2] SSH鍵をマウント → **成功**（SSH接続エラーは解消）
- [試行3] `hosts: "{{ client_host }}"`に変更 → **成功**（変数展開の問題が解決）

**有効だった対策**: 

1. **Ansible Playbookの`hosts`指定を変更**:
   ```yaml
   # 変更前
   hosts: localhost
   delegate_to: "{{ client_host }}"
   
   # 変更後
   hosts: "{{ client_host }}"
   # delegate_toを削除
   ```
   - `hosts: "{{ client_host }}"`に変更することで、Ansibleは`inventory.yml`から`raspberrypi4`を検索
   - `inventory.yml`の`raspberrypi4`の`ansible_host: "{{ kiosk_ip }}"`が`group_vars/all.yml`の`kiosk_ip`で展開される
   - `network_mode: "tailscale"`の場合、`kiosk_ip`は`tailscale_network.raspberrypi4_ip`に解決される
   - 結果として、Ansibleは正しいTailscale IPでPi4に接続できる

2. **SSH鍵のマウント追加**:
   ```yaml
   # docker-compose.server.yml
   volumes:
     - /home/<Pi5 のユーザー名>/.ssh:/root/.ssh:ro
   ```
   - Pi5のホスト側のSSH鍵（`/home/<Pi5 のユーザー名>/.ssh/id_ed25519`）をDockerコンテナ内の`/root/.ssh/id_ed25519`にマウント
   - 読み取り専用（`:ro`）でマウントし、セキュリティを確保

3. **エラーハンドリングの改善**:
   ```typescript
   // Ansible Playbookのエラーメッセージを解析
   const errorMessage = stderr || stdout || '';
   const isFileNotFound = 
     errorMessage.includes('the remote file does not exist') ||
     errorMessage.includes('not transferring') ||
     errorMessage.includes('does not exist');
   
   if (isFileNotFound) {
     throw new ApiError(404, `バックアップ対象のファイルが見つかりません: ${this.clientHost}:${this.remotePath}`);
   }
   ```
   - Ansible Playbookのエラーメッセージを解析し、「ファイルが存在しない」場合は404エラーを返す
   - `FileBackupTarget`と同様のエラーハンドリングを実装

**学んだこと**: 

1. **Ansible Playbookの`hosts`指定の重要性**:
   - `hosts: localhost`で実行すると、`group_vars/all.yml`の変数が読み込まれない
   - `hosts: "{{ client_host }}"`のように直接ホストを指定すると、inventoryの変数が正しく展開される
   - `delegate_to`を使う場合でも、`hosts`で直接ホストを指定する方が変数展開が確実

2. **Tailscale経由の接続とAnsible**:
   - Tailscale経由の接続でも、Ansibleのinventoryで正しくIPアドレスが解決されれば問題なく動作する
   - `network_mode: "tailscale"`の場合、`group_vars/all.yml`の`kiosk_ip`は`tailscale_network.raspberrypi4_ip`に解決される
   - `hosts: "{{ client_host }}"`で実行すると、この変数展開が正しく行われる

3. **Dockerコンテナ内からのSSH接続**:
   - Dockerコンテナ内からSSH接続する場合は、SSH鍵をマウントする必要がある
   - 読み取り専用（`:ro`）でマウントし、セキュリティを確保する
   - SSH鍵のパーミッション（`~/.ssh`は700、`id_ed25519`は600）も重要

4. **Ansible Playbookのエラーハンドリング**:
   - Ansible Playbookのエラーメッセージを適切に解析することで、より明確なエラーハンドリングが可能
   - 「ファイルが存在しない」場合は404エラー、「SSH接続エラー」の場合は500エラーを返すなど、エラーの種類に応じた適切なHTTPステータスコードを返す

**解決状況**: ✅ **解決済み**（2025-12-19）

**関連ファイル**: 
- `infrastructure/ansible/playbooks/backup-clients.yml`
- `apps/api/src/services/backup/targets/client-file-backup.target.ts`
- `infrastructure/docker/docker-compose.server.yml`
- `infrastructure/ansible/inventory.yml`
- `infrastructure/ansible/group_vars/all.yml`

**関連ドキュメント**:
- [Ansible SSH接続アーキテクチャの説明](../../guides/ansible-ssh-architecture.md)
- [バックアップ設定ガイド](../../guides/backup-configuration.md)
- [バックアップ対象管理UI実装計画](../../requirements/backup-target-management-ui.md)

---

---

### [KB-103] バックアップ対象ごとのストレージプロバイダー指定機能実装（Phase 1-2）

**EXEC_PLAN.md参照**: Phase 8: バックアップ対象ごとのストレージプロバイダー指定機能（2025-12-28）

**背景**: 
- バックアップ対象ごとに異なるストレージプロバイダー（ローカル/Dropbox）を指定したい要望があった
- 重要な設定ファイルはローカルとDropboxの両方にバックアップしたい（多重バックアップ）
- 大きなファイル（写真データなど）はローカルのみにバックアップしたい

**実装内容**:

**Phase 1: 単一プロバイダー指定**:
- ✅ BackupConfigスキーマ: `BackupTarget`に`storage.provider`を追加（オプショナル）
- ✅ StorageProviderFactory: `createFromTarget`メソッドを追加
- ✅ BackupScheduler: 対象ごとのストレージプロバイダーを使用
- ✅ UI: バックアップ先選択欄を追加（ドロップダウン）
- ✅ 後方互換性: `storage`未指定時は全体設定を使用

**Phase 2: 多重バックアップ**:
- ✅ BackupConfigスキーマ: `BackupTarget`に`storage.providers`配列を追加
- ✅ BackupScheduler: 複数のプロバイダーに順次バックアップを実行
- ✅ UI: チェックボックスで複数のプロバイダーを選択可能に
- ✅ エラーハンドリング: 1つのプロバイダーで失敗しても他のプロバイダーへのバックアップは継続

**UI変更**:
- スケジュール入力UIを改善（テキスト入力 → 時刻入力フィールド + 曜日選択ボタン）
- バックアップ先選択をチェックボックス形式に変更（複数選択可能）

**技術的な詳細**:

- **スキーマ構造**:
  ```typescript
  {
    storage?: {
      provider?: 'local' | 'dropbox';  // Phase 1: 単一プロバイダー
      providers?: ('local' | 'dropbox')[];  // Phase 2: 複数プロバイダー
    }
  }
  ```

- **優先順位**:
  1. `storage.providers`が指定されている場合 → 配列を使用（多重バックアップ）
  2. `storage.provider`が指定されている場合 → 単一プロバイダーとして扱う
  3. 未指定の場合 → 全体設定（`config.storage.provider`）を使用

- **多重バックアップの動作**:
  - 各プロバイダーに順次バックアップを実行
  - 1つのプロバイダーで失敗しても、他のプロバイダーへのバックアップは継続
  - すべてのプロバイダーで失敗した場合のみエラーをスロー

**学んだこと**: 
- 後方互換性を保ちながら段階的に機能を拡張できる（Phase 1 → Phase 2）
- UIの改善（スケジュール入力）と機能追加（ストレージプロバイダー指定）を同時に実装できる
- E2EテストはUI変更に合わせて修正が必要（`getByLabel` → `locator`）

**解決状況**: ✅ **解決済み**（2025-12-28）

**関連ファイル**: 
- `apps/api/src/services/backup/backup-config.ts`
- `apps/api/src/services/backup/storage-provider-factory.ts`
- `apps/api/src/services/backup/backup-scheduler.ts`
- `apps/api/src/routes/backup.ts`
- `apps/web/src/components/backup/BackupTargetForm.tsx`
- `apps/web/src/pages/admin/BackupTargetsPage.tsx`
- `e2e/admin.spec.ts`

**関連ドキュメント**: 
- [バックアップ対象管理UI実装計画](../../requirements/backup-target-management-ui.md)
- [バックアップ・リストア手順](../../guides/backup-and-restore.md)

---

---

### [KB-104] バックアップ対象ごとの保持期間設定と自動削除機能実装（Phase 3）

**EXEC_PLAN.md参照**: Phase 9: バックアップ対象ごとの保持期間設定と自動削除機能（2025-12-28）

**背景**: 
- バックアップ対象ごとに異なる保持期間を設定したい要望があった
- データベースは30日、写真データは7日など、対象ごとに最適な保持期間を設定したい
- 手動での削除作業を自動化したい

**実装内容**:

**Phase 3: 対象ごとの保持期間設定**:
- ✅ BackupConfigスキーマ: `BackupTarget`に`retention`フィールドを追加（`days`、`maxBackups`）
- ✅ BackupScheduler: `cleanupOldBackups`メソッドを対象ごとの`retention`設定に対応
- ✅ 対象ごとのバックアップのみをクリーンアップ（`prefix`でフィルタ）
- ✅ UI: 保持期間設定欄を追加（保持日数、最大保持数の入力フィールド）
- ✅ UI: テーブルに保持期間列を追加
- ✅ 後方互換性: `retention`未指定時は全体設定を使用

**技術的な詳細**:

- **スキーマ構造**:
  ```typescript
  {
    retention?: {
      days?: number;  // 保持日数（例: 30日）
      maxBackups?: number;  // 最大保持数（例: 10件）
    }
  }
  ```

- **優先順位**:
  1. 対象ごとの`retention`設定（指定されている場合）
  2. 全体設定（`config.retention`）
  3. 未指定の場合はクリーンアップを実行しない

- **自動削除の動作**:
  - バックアップ実行時に自動的に期限切れバックアップを削除
  - 対象ごとのバックアップのみをクリーンアップ（`prefix`でフィルタ）
  - 保持日数を超えたバックアップを削除
  - 最大保持数を超えた場合は古いものから削除

- **クリーンアップの実装**:
  ```typescript
  // 対象ごとのバックアップのみを取得（prefixが指定されている場合）
  const backups = await backupService.listBackups({ prefix });
  const retentionDate = new Date(now.getTime() - retention.days * 24 * 60 * 60 * 1000);
  // 期限切れバックアップを削除
  ```

**UI変更**:
- 保持期間設定欄を追加（保持日数、最大保持数の入力フィールド）
- テーブルに保持期間列を追加（例: "30日 / 最大10件" または "全体設定: 30日 / 最大10件"）

**学んだこと**: 
- 対象ごとの設定を実装する際は、全体設定との優先順位を明確にする必要がある
- バックアップのクリーンアップは対象ごとに実行するため、`prefix`でフィルタすることが重要
- 後方互換性を保つため、未指定時は全体設定を使用する設計が有効

**解決状況**: ✅ **解決済み**（2025-12-28）

**関連ファイル**: 
- `apps/api/src/services/backup/backup-config.ts`
- `apps/api/src/services/backup/backup-scheduler.ts`
- `apps/api/src/routes/backup.ts`
- `apps/web/src/components/backup/BackupTargetForm.tsx`
- `apps/web/src/pages/admin/BackupTargetsPage.tsx`

**関連ドキュメント**: 
- [バックアップ対象管理UI実装計画](../../requirements/backup-target-management-ui.md)
- [バックアップ・リストア手順](../../guides/backup-and-restore.md)

---

---

## KB-105: DropboxリストアUI改善（バックアップパス手動入力からドロップダウン選択へ）

**問題**: Dropbox経由のリストア時に、バックアップパスを手動で入力する必要があり、ユーザーエラーの原因となっていた。また、エラーメッセージが詳細に表示されず、問題の特定が困難だった。

**原因**:
1. バックアップパスを手動で入力する必要があり、パスの形式が分からない場合にエラーが発生しやすい
2. APIエラーレスポンスの詳細な`message`フィールドがUIに表示されず、汎用的なエラーメッセージのみが表示されていた

**解決策**:
1. **UI改善**: バックアップパス手動入力からドロップダウン選択へ変更
   - バックアップ履歴APIから`operationType: BACKUP`、`status: COMPLETED`、`storageProvider: dropbox`の履歴を取得
   - ドロップダウンでバックアップ履歴を選択可能に
   - `fileStatus`（`EXISTS`、`DELETED`）を表示し、`DELETED`の場合は警告を表示
   - `fileStatus=EXISTS`のみを表示するチェックボックスを追加
2. **エラーメッセージの詳細表示**: APIエラーレスポンスの`message`フィールドを抽出して表示
   - `axios.isAxiosError`を使用してエラーレスポンスを解析
   - `error.response?.data?.message`から詳細なエラーメッセージを取得
   - ユーザーフレンドリーなエラーメッセージを表示

**実装詳細**:
- `apps/web/src/pages/admin/BackupRestorePage.tsx`を修正
  - `useBackupHistory`フックを使用してバックアップ履歴を取得
  - `useMemo`で候補リストをフィルタリング（`operationType: BACKUP`、`status: COMPLETED`、`storageProvider: dropbox`）
  - `Listbox`コンポーネントでバックアップ履歴を選択可能に
  - `fileStatus`を表示し、`DELETED`の場合は警告を表示
  - `formatRestoreError`ヘルパー関数を追加してエラーメッセージを詳細に表示

**学んだこと**:
- 手動入力から選択式UIへの変更により、ユーザーエラーを大幅に削減できる
- APIエラーレスポンスの詳細な`message`フィールドを表示することで、問題の特定が容易になる
- `fileStatus`を表示することで、削除されたバックアップファイルを選択することを防止できる

**解決状況**: ✅ **解決済み**（2025-12-29）

**関連ファイル**:
- `apps/web/src/pages/admin/BackupRestorePage.tsx`（UI改善、エラーメッセージ詳細表示）

**実機検証結果**（2025-12-29）:
- ✅ バックアップ履歴からドロップダウンで選択可能になったことを確認
- ✅ `fileStatus`が正しく表示されることを確認（`EXISTS`、`DELETED`）
- ✅ `DELETED`ファイルを選択した場合に警告が表示されることを確認
- ✅ エラーメッセージが詳細に表示されることを確認（例：「従業員CSVの解析エラー: 従業員CSVの2行目でエラー: 社員コードは数字4桁である必要があります（例: 0001）」）
- ✅ 社員コードを4桁形式に変更後、バックアップとリストアが正常に動作することを確認

**関連ドキュメント**:
- [バックアップリストア機能の実機検証結果](../../archive/guides/backup-restore-verification-results.md)
- [バックアップリストア機能の実機検証実行手順](../../archive/guides/backup-restore-verification-execution.md)

---

## KB-106: バックアップスクリプトとの整合性確認

**問題**: `scripts/server/backup.sh`スクリプトと管理コンソールのバックアップ機能の整合性が不明確だった。

**原因**:
1. バックアップスクリプトは`/api/backup/internal`エンドポイントを使用しているが、通常のAPIエンドポイント（`/api/backup`）との違いが不明確
2. バックアップスクリプトが使用する`kind`と`source`の組み合わせが管理コンソールと一致しているか確認されていなかった

**解決策**:
1. **エンドポイントの確認**: `/api/backup/internal`エンドポイントが存在し、localhostからのアクセスのみ許可されていることを確認
2. **整合性の確認**: バックアップスクリプトが使用する`kind`と`source`の組み合わせが管理コンソールと一致していることを確認
3. **動作の確認**: 両方の方法で同じ設定ファイル（`backup.json`）が使用され、バックアップ履歴が正しく記録されることを確認

**実装詳細**:
- `/api/backup/internal`エンドポイントは`/api/backup`エンドポイントと同じロジックを使用
- localhostからのアクセスのみ許可（`127.0.0.1`、`::1`、`172.*`）
- レート制限は無効化（`config: { rateLimit: false }`）

**バックアップスクリプトの動作**:
- APIが利用可能な場合、API経由でバックアップを実行（設定ファイルのDropbox設定が自動的に使用される）
- APIが利用できない場合、またはAPI経由のバックアップが失敗した場合、ローカルバックアップにフォールバック
- ローカルバックアップは常に実行される（API経由のバックアップが成功しても、フォールバック用に保持）

**対応関係**:
| `backup.sh`の処理 | APIの`kind` | APIの`source` |
|------------------|------------|--------------|
| データベース（`pg_dump`） | `database` | `postgresql://postgres:...@db:5432/borrow_return` |
| 環境変数ファイル（`.env`） | `file` | `/opt/RaspberryPiSystem_002/apps/api/.env` など |
| 写真ディレクトリ（`tar.gz`） | `image` | `photo-storage` |
| CSVデータ（従業員・アイテム） | `csv` | `employees`, `items` |

**学んだこと**:
- バックアップスクリプトと管理コンソールは同じバックアップロジックを使用しているため、整合性が保たれている
- 設定ファイル（`backup.json`）の設定が両方で有効
- Dropbox設定が両方で自動的に使用される
- バックアップ履歴が両方で正しく記録される

**解決状況**: ✅ **解決済み**（2025-12-29）

**関連ファイル**:
- `scripts/server/backup.sh`（バックアップスクリプト）
- `apps/api/src/routes/backup.ts`（`/api/backup/internal`エンドポイント）

**関連ドキュメント**:
- [バックアップスクリプトとの整合性確認結果](../../archive/guides/backup-script-integration-verification.md)
- [バックアップ・リストア手順](../../guides/backup-and-restore.md)

---

## KB-107: Dropboxストレージプロバイダーのエラーハンドリング改善

**問題**: Dropboxストレージプロバイダーの`download`と`delete`メソッドに、レート制限エラー（429）やネットワークエラー時のリトライ機能が実装されていなかった。

**原因**:
1. `upload`メソッドにはレート制限エラー（429）時のリトライ機能が実装されていたが、`download`と`delete`メソッドには実装されていなかった
2. ネットワークエラー（タイムアウト、接続エラーなど）に対するリトライ機能が実装されていなかった

**解決策**:
1. **`download`メソッドの改善**: レート制限エラー（429）とネットワークエラー時に指数バックオフでリトライ
2. **`delete`メソッドの改善**: レート制限エラー（429）とネットワークエラー時に指数バックオフでリトライ
3. **リトライロジックの統一**: `upload`メソッドと同じリトライロジックを使用

**実装詳細**:
- 最大リトライ回数: 5回
- リトライ待機時間: `Retry-After`ヘッダーが指定されている場合はその値、それ以外は指数バックオフ（2^retryCount秒、最大30秒）
- 検出するネットワークエラー: `ETIMEDOUT`、`ECONNRESET`、`ENOTFOUND`、`ECONNREFUSED`、エラーメッセージに`timeout`、`network`、`ECONN`が含まれる場合

**コード変更**:
- `apps/api/src/services/backup/storage/dropbox-storage.provider.ts`
  - `download`メソッド: リトライロジックを追加（約167行変更）
  - `delete`メソッド: リトライロジックを追加

**学んだこと**:
- レート制限エラーへの対応により、Dropbox APIのレート制限に達した場合でも、自動的にリトライすることでバックアップ・リストアが成功する可能性が向上
- ネットワークエラーへの対応により、一時的なネットワークエラーが発生した場合でも、自動的にリトライすることでバックアップ・リストアが成功する可能性が向上
- ログ出力の改善により、リトライ時に詳細なログを出力することで、問題の特定が容易に

**解決状況**: ✅ **解決済み**（2025-12-29）

**関連ファイル**:
- `apps/api/src/services/backup/storage/dropbox-storage.provider.ts`（エラーハンドリング改善）

**関連ドキュメント**:
- [バックアップエラーハンドリング改善](../../archive/guides/backup-error-handling-improvements.md)
- [バックアップ・リストア手順](../../guides/backup-and-restore.md)

---

## KB-290: Dropbox容量不足の恒久対策（チャンクアップロード・自動削除・再試行）

**問題**: Dropboxストレージの容量不足によりバックアップが失敗していた。無料版Dropbox（Basicプラン）は2GB制限があり、大容量のDBダンプや画像バックアップがアップロードできない。

**原因**:
1. **一括アップロード**: 大容量ファイルをメモリに載せて一括送信していたため、メモリ負荷とタイムアウトのリスクが発生
2. **容量不足時の即失敗**: `insufficient_space`エラー時に再試行せず即失敗していた
3. **DBダンプ一時ファイル経路**: 一時ファイルのパスがコンテナ内で不整合を起こす可能性があった

**解決策**（2026-03-05 実装・デプロイ・実機検証完了）:
1. **Upload Session（チャンクアップロード）**: Dropbox APIの`/files/upload_session/start`・`append`・`finish`を使用し、大容量ファイルをチャンク単位で送信

2. **容量不足時の自動救済**: `insufficient_space`検知時に、既存バックアップを**最古順に削除**しながらアップロードを再試行。削除は**同一ターゲット（kind+source）内に限定**し、DB失敗時にCSVが消える等の種類偏りを防ぐ。削除した履歴は`fileStatus=DELETED`へ更新

3. **DatabaseBackupTargetの一時ファイル経路**: DBダンプの一時ファイルを`/tmp`経由で確実に出力し、チャンク読み取りに適した経路に変更

4. **手動・スケジュールの統一**: 手動実行と定期実行の両方で同じ救済ポリシーを適用

**実装詳細**:
- `UploadSource`インターフェースと`LargeFileUploadSource`の導入（疎結合・SOLID準拠）
- `DropboxStorageProvider`にUpload Session・再試行制御を実装
- `DatabaseBackupTarget`に一時ファイルベース出力経路を追加
- `executeBackupAcrossProviders`で`insufficient_space`検知時に`SpaceRecoveryService`を呼び出し

**学んだこと**:
- 無料版Dropbox運用では、容量不足時の自動救済が必須。バックアップ成功率を優先する設計（保持優先の場合は`retention`/スケジュールを保守的に設定）
- 大容量アップロードはUpload Sessionのチャンク送信が安定。`/files/upload`の150MB制限を回避

**解決状況**: ✅ **解決済み**（2026-03-05）

**実機検証結果**（2026-03-05）:
- Pi5デプロイ成功（Run ID: `20260305-085419-3769`, `state: success`, `exitCode: 0`）
- 手動CSVバックアップ（employees）成功、Dropboxアップロード成功（2,996 bytes）
- バックアップ履歴に`storageProvider: dropbox`、`status: COMPLETED`で記録済み
- バックアップスケジューラー26タスク登録・起動確認済み

**関連ファイル**:
- `apps/api/src/services/backup/storage/dropbox-storage.provider.ts`（Upload Session・再試行）
- `apps/api/src/services/backup/backup-space-recovery.service.ts`（容量不足時救済・同一ターゲット内削除）
- `apps/api/src/services/backup/targets/database-backup.target.ts`（一時ファイル経路）

**関連ドキュメント**:
- [バックアップAPI](../../api/backup.md)（容量不足時の自動回復セクション）
- [バックアップ実機検証ガイド](../../archive/guides/backup-verification.md)

**実機検証時のトラブルシューティング**（2026-03-05）:
- **APIヘルスチェック**: Pi5ホストからは`http://localhost:8080`では接続できない。Caddyが443で待ち受けており、`curl -sk https://localhost/api/system/health` を使用する。
- **手動バックアップ（認証不要）**: `POST /api/backup/internal` は localhost または 172.x からのみ許可され認証不要。backup.sh や実機検証で利用可能。例: `curl -sk -X POST https://localhost/api/backup/internal -H 'Content-Type: application/json' -d '{"kind":"csv","source":"employees","metadata":{"label":"manual-verify"}}'`
- **insufficient_space 時の同一ターゲット内削除**: 実際に容量不足を発生させないと動作検証不可。バックアップ実行パス（`recoverAndRetryBackupOnInsufficientSpace` 含む）はデプロイ済みで、通常バックアップは正常動作。

---

### [KB-108] Gmail OAuth認証時のTailscale DNS解決問題と`/etc/hosts`設定

**EXEC_PLAN.md参照**: Gmailデータ取得機能実装（2025-12-29）

**事象**: 
- Gmail OAuth認証時にGoogleからコールバックURI（`https://raspberrypi.tail7312a3.ts.net/api/gmail/oauth/callback`）にリダイレクトされるが、Macのブラウザが`raspberrypi.tail7312a3.ts.net`を解決できない
- Tailscale DNSをONにするとCursorの接続が切れる事象が過去に繰り返し発生したため、オフにしている

**要因**: 
1. **Tailscale DNSがオフ**: Mac側でTailscale DNS（MagicDNS）が無効になっている
2. **DNS解決の失敗**: OAuth認証時のコールバックURI解決にTailscale DNSが必要
3. **Cursor接続の問題**: Tailscale DNSをONにするとCursorの接続が切れる

**試行した対策**: 
- [試行1] Tailscale DNSをONにする → **失敗**（Cursorの接続が切れる）
- [試行2] Google Cloud ConsoleでIPアドレスを直接指定 → **失敗**（Google Cloud Consoleは`https://`のドメイン名を要求）

**有効だった対策**: 
- ✅ **解決済み**（2025-12-29）:
  1. Macの`/etc/hosts`ファイルに固定レコードを追加:
     ```
     <Pi5 の Tailscale IP> raspberrypi.tail7312a3.ts.net
     ```
  2. スクリプト（`scripts/mac/setup-etc-hosts-for-gmail-oauth.sh`）を作成して自動化
  3. OAuth認証は最初の1回だけ実行（refresh tokenを取得するため）
  4. 以後は自動リフレッシュで運用可能（Gmailの場合、`OAuth2Client`が自動的にトークンをリフレッシュ）

**学んだこと**: 
- **Tailscale DNSをオフにしても問題ない**: Pi5側はDNS解決に依存していない（IPアドレスで動作）
- **`/etc/hosts`の設定は一度行えば永続的に有効**: Pi5のTailscale IPが変更されない限り
- **OAuth認証は最初の1回だけ**: refresh tokenを取得するため。以後は自動リフレッシュで運用可能
- **GmailとDropboxのトークンリフレッシュの違い**:
  - **Gmail**: `OAuth2Client`が自動的にトークンをリフレッシュするため、手動リフレッシュは通常不要
  - **Dropbox**: SDKに自動リフレッシュ機能がないため、エラー発生時に手動でリフレッシュが必要

**解決状況**: ✅ **解決済み**（2025-12-29）

**関連ファイル**:
- `scripts/mac/setup-etc-hosts-for-gmail-oauth.sh`（`/etc/hosts`設定スクリプト）
- `docs/guides/gmail-setup-guide.md`（Gmail連携セットアップガイド）

**関連ドキュメント**:
- [Gmail連携セットアップガイド](../../guides/gmail-setup-guide.md)
- [Gmailデータ取得機能実装計画](../../plans/gmail-data-acquisition-execplan.md)

---

## KB-144: バックアップ手動実行時の500エラー（client-directory kind追加とbackup.json正規化）

**問題**: 手動バックアップ実行時に一部の対象で500エラーが発生していた。特に以下の2つの問題があった：
1. Pi5自身のファイルを`client-file`として登録していた（`raspberrypi5:/opt/.../.env`）
2. Pi3/Pi4のディレクトリを`directory`として登録していた（`raspberrypi3:/etc/tailscale`）

**原因**:
1. **Pi5自身のファイルを`client-file`で登録**:
   - `client-file`はAnsible経由で*リモート*クライアント端末のファイルを取得するためのkind
   - Pi5自身をクライアントとして扱うと、Ansibleが自分自身から自分自身へ接続しようとして失敗する
   - エラーメッセージ: `Command failed: ansible-playbook ... Failed to backup client file`

2. **Pi3/Pi4のディレクトリを`directory`で登録**:
   - `directory`はPi5上の*ローカル*ディレクトリを`tar`コマンドでアーカイブするためのkind
   - リモートパス（`raspberrypi3:/etc/tailscale`）を`tar`コマンドに渡すと、存在しないパスとしてエラーになる
   - エラーメッセージ: `tar: raspberrypi3:/etc/tailscale: Cannot open: No such file or directory`

3. **Tailscaleパスの誤り**:
   - `/etc/tailscale`は存在しないパス
   - 正しいパスは`/var/lib/tailscale`（Tailscaleの状態ファイルは`/var/lib/tailscale/tailscaled.state`）

**解決策**:
1. **`client-directory` kindを追加**:
   - クライアント端末のディレクトリをAnsible経由でアーカイブ→取得するための新しいkindを追加
   - `infrastructure/ansible/playbooks/backup-client-directory.yml`を作成
   - `apps/api/src/services/backup/targets/client-directory-backup.target.ts`を実装
   - API/UI/Ansibleに`client-directory`を追加

2. **`backup.json`の正規化**:
   - Pi5自身のファイル: `client-file` → `file`に変更（コンテナ内パスに変換、例: `/app/config/backup.json`）
   - Pi5自身のディレクトリ: `directory`のまま（コンテナ内パスに変換、例: `/app/host/certs`）
   - Pi3/Pi4のディレクトリ: `directory` → `client-directory`に変更（例: `raspberrypi3:/var/lib/tailscale`）

3. **Tailscaleパスの修正**:
   - `/etc/tailscale`（存在しない）→ `/var/lib/tailscale`（実在）に修正

4. **Docker Composeのマウント追加**:
   - Pi5の証明書バックアップ用に`/opt/RaspberryPiSystem_002/certs:/app/host/certs:ro`を追加
   - APIコンテナから証明書ディレクトリにアクセス可能に

**実装詳細**:
- **API変更**:
  - `apps/api/src/routes/backup.ts`: `client-directory`を`kind` enumに追加
  - `apps/api/src/services/backup/backup-types.ts`: `BackupKind`に`client-directory`を追加
  - `apps/api/src/services/backup/backup-config.ts`: Zodスキーマに`client-directory`を追加
  - `apps/api/src/services/backup/backup-target-factory.ts`: `ClientDirectoryBackupTarget`を追加
  - `apps/api/src/services/backup/targets/client-directory-backup.target.ts`: **新規作成**

- **Ansible変更**:
  - `infrastructure/ansible/playbooks/backup-client-directory.yml`: **新規作成**
    - クライアント端末のディレクトリを`tar.gz`でアーカイブ
    - Ansibleの`fetch`モジュールでPi5に取得

- **UI変更**:
  - `apps/web/src/api/backup.ts`: `BackupTarget.kind`と`RunBackupRequest.kind`に`client-directory`を追加
  - `apps/web/src/components/backup/BackupTargetForm.tsx`: `client-directory`をkind選択に追加
  - `apps/web/src/pages/admin/BackupTargetsPage.tsx`: `getKindLabel`に`client-directory`を追加

- **Docker Compose変更**:
  - `infrastructure/docker/docker-compose.server.yml`: APIサービスに`/opt/RaspberryPiSystem_002/certs:/app/host/certs:ro`を追加

**学んだこと**:
- `client-file`と`client-directory`は*リモート*クライアント端末専用。Pi5自身のファイルには使用しない
- `file`と`directory`はPi5上の*ローカル*ファイル/ディレクトリ専用。リモートパスには使用しない
- バックアップ対象のkindとsourceの組み合わせを正しく理解することが重要
- Tailscaleの設定ファイルは`/var/lib/tailscale`に存在する（`/etc/tailscale`ではない）
- Dockerコンテナ内からホストのファイルにアクセスする場合は、適切なマウント設定が必要

**解決状況**: ✅ **解決済み**（2026-01-06）

**関連ファイル**:
- `apps/api/src/services/backup/targets/client-directory-backup.target.ts`（新規作成）
- `infrastructure/ansible/playbooks/backup-client-directory.yml`（新規作成）
- `apps/api/src/routes/backup.ts`（`client-directory`追加）
- `apps/api/src/services/backup/backup-types.ts`（`BackupKind`に`client-directory`追加）
- `apps/api/src/services/backup/backup-config.ts`（Zodスキーマに`client-directory`追加）
- `apps/api/src/services/backup/backup-target-factory.ts`（`ClientDirectoryBackupTarget`追加）
- `apps/web/src/api/backup.ts`（`client-directory`追加）
- `apps/web/src/components/backup/BackupTargetForm.tsx`（`client-directory`追加）
- `apps/web/src/pages/admin/BackupTargetsPage.tsx`（`client-directory`ラベル追加）
- `infrastructure/docker/docker-compose.server.yml`（証明書マウント追加）
- `/opt/RaspberryPiSystem_002/config/backup.json`（正規化）

**実機検証結果**（2026-01-06）:
- ✅ `client-directory raspberrypi3:/var/lib/tailscale` 成功
- ✅ `client-directory raspberrypi4:/var/lib/tailscale` 成功
- ✅ `directory /app/host/certs` 成功
- ✅ `file /app/config/backup.json` 成功
- ✅ その他のバックアップ対象もすべて成功

**コミット**:
- `73853b6` - fix(backup): remove debug instrumentation logs after successful verification

---

## KB-146: Gmail OAuthがDropboxトークンを上書きし、Dropboxバックアップが失敗する（トークン分離で恒久対策）

**EXEC_PLAN.md参照**: Gmail設定復旧＋Dropbox手動バックアップ再失敗の調査（2026-01-06）

**事象**:
- Gmail OAuthを実施/更新した後、**Dropboxへの手動バックアップが大量に失敗**する
- APIログに `refresh token is malformed` / `invalid_grant` 相当のエラーが出る（Dropbox側）

**要因**:
- `backup.json` の `storage.options` が **DropboxとGmailで同じ `accessToken` / `refreshToken` フィールドを共有**しており、
  Gmail OAuthで保存したトークンが **Dropbox用トークンを上書き**していた
- これは **疎結合・モジュール化の方針（provider間で状態を共有しない）に反する設計**で、設定ファイル1つの“便利な共通フィールド”が副作用の温床になった

**有効だった対策**:
- ✅ **解決済み**（2026-01-06）:
  1. **Gmail用トークンを分離**: `storage.options.gmailAccessToken` / `storage.options.gmailRefreshToken` を新設し、Gmailはそちらへ保存する
  2. **Gmail設定の有効判定をstorage.providerから分離**: `GET /api/gmail/config` は `clientId` の存在で「設定済み」を判定（バックアップ先のprovider切替と独立）
  3. **自動処理のトークン更新も分離**: CSVインポート後の自動バックアップ等で、Gmailの場合は `gmailAccessToken` に更新を書き込む
  4. `BackupConfigLoader` で `gmailAccessToken/gmailRefreshToken` の `${ENV}` 参照解決にも対応（将来の運用ドリフトに備える）

**学んだこと**:
- 外部サービス連携（Dropbox/Gmail/Slack等）は「**設定・トークン・状態を別名前空間で管理**」しないと、運用で必ず衝突する
- “共通フィールド”は拡張性を上げるように見えて、実際は**スケール（連携追加）時に事故率を上げる**。最初からprovider別の構造（例: `options.dropbox.*`, `options.gmail.*`）に寄せるのが安全

**解決状況**: ✅ **解決済み**（2026-01-06）

**関連ファイル**:
- `apps/api/src/services/backup/backup-config.ts`（Gmail用トークンの分離）
- `apps/api/src/services/backup/storage-provider-factory.ts`（provider別トークンの参照）
- `apps/api/src/routes/gmail/oauth.ts`（Gmail OAuthトークン保存先）
- `apps/api/src/routes/gmail/config.ts`（Gmail設定の「設定済み」判定）
- `apps/api/src/services/imports/csv-import-scheduler.ts`（自動バックアップ時のトークン更新先）
- `/opt/RaspberryPiSystem_002/config/backup.json`（分離後のキー反映）

---

## KB-147: backup.jsonのprovider別名前空間化（構造的再発防止策）

**EXEC_PLAN.md参照**: P0: Token Config Decouple（2026-01-06）

**事象**:
- KB-146で `gmailAccessToken/gmailRefreshToken` を導入したが、**フラットにキーが増え続ける**と再び衝突・運用ミスが起きやすい
- 将来providerが増えるたびに「分離キー」を追加する運用では、スケーラビリティ・保守性が低下する

**要因**:
- `backup.json` の `storage.options` がフラットな構造で、provider間でキーが衝突しやすい
- 旧構造では `accessToken/refreshToken` がDropbox/Gmailで共有され得て、OAuth更新で他方を上書きする事故が起きた

**有効だった対策**:
- ✅ **解決済み**（2026-01-06）: `backup.json` の `storage.options` を **provider別名前空間**へ移行
  1. **新構造**: `storage.options.dropbox.*` / `storage.options.gmail.*` を追加（推奨）
  2. **後方互換**: 旧キー（`accessToken/refreshToken/appKey/appSecret`、`gmailAccessToken/gmailRefreshToken`）は読み取り可能にし、書き込みは新構造へ寄せる
  3. **自動正規化**: `BackupConfigLoader` でロード時に旧キー → 新構造へ正規化（メモリ上のみ、自動保存はしない）
  4. **ネスト対応の環境変数解決**: `${ENV}` 参照を深いオブジェクト（`options.dropbox.*`, `options.gmail.*`）でも解決可能に
  5. **トークン更新コールバックの統一**: OAuthコールバック/refresh/onTokenUpdate は全てprovider別名前空間へ保存

**新構造の例**:
```json
{
  "storage": {
    "provider": "dropbox",
    "options": {
      "basePath": "/backups",
      "dropbox": {
        "appKey": "${DROPBOX_APP_KEY}",
        "appSecret": "${DROPBOX_APP_SECRET}",
        "accessToken": "${DROPBOX_ACCESS_TOKEN}",
        "refreshToken": "${DROPBOX_REFRESH_TOKEN}"
      },
      "gmail": {
        "clientId": "...",
        "clientSecret": "...",
        "redirectUri": "...",
        "accessToken": "...",
        "refreshToken": "...",
        "subjectPattern": "...",
        "fromEmail": "..."
      }
    }
  }
}
```

**移行方針**:
- **既存運用**: 旧キーは読み取り可能（後方互換）なので、既存の `backup.json` はそのまま動作する
- **新規設定**: OAuthコールバック/refresh/管理コンソールでの保存は新構造（`options.dropbox.*`, `options.gmail.*`）へ自動的に保存される
- **手動移行**: 必要に応じて `backup.json` を手動で新構造へ移行可能（必須ではない）

**学んだこと**:
- **設定スキーマの疎結合化**: provider間で状態を共有しない構造（名前空間分離）により、将来providerが増えても衝突しない
- **段階的移行**: 後方互換を維持しながら新構造へ移行することで、既存運用を壊さずに改善できる
- **自動正規化**: ロード時の正規化により、旧構造でも新構造でも動作する柔軟性を実現

**解決状況**: ✅ **解決済み**（2026-01-06: 実装完了、2026-01-06: 実機検証完了）

**実機検証結果**（2026-01-06）:
- ✅ **旧構造の後方互換性**: 既存の`backup.json`（旧キー: `accessToken`, `gmailAccessToken`など）が正常に読み込まれ、新構造（`options.dropbox.*`, `options.gmail.*`）へ自動正規化されることを確認
- ✅ **新構造への保存**: Gmail OAuth更新（`POST /api/gmail/oauth/refresh`）が`options.gmail.*`に保存され、`[BackupConfigLoader] Config saved`ログが記録されることを確認
- ✅ **Dropboxバックアップ**: 手動バックアップ（`POST /api/backup`）が正常に動作し、Dropboxへのファイルアップロード（`[DropboxStorageProvider] File uploaded`）が成功することを確認
- ✅ **自動正規化の動作**: APIログに`[BackupConfigLoader] Normalized Dropbox config from legacy keys to options.dropbox`と`[BackupConfigLoader] Normalized Gmail config from legacy keys to options.gmail`が記録され、正規化が正常に動作することを確認
- ✅ **backup.jsonの構造**: 実機検証後、`backup.json`に新構造（`options.dropbox.*`に`appKey`, `appSecret`, `accessToken`, `refreshToken`、`options.gmail.*`に`clientId`, `clientSecret`, `redirectUri`, `accessToken`, `refreshToken`など）が正しく保存されていることを確認
- ✅ **Gmail設定API**: `GET /api/gmail/config`が新構造を優先して読み取り、旧構造も後方互換で読み取れることを確認

**関連ファイル**:
- `apps/api/src/services/backup/backup-config.ts`（Zodスキーマ拡張、provider別名前空間追加）
- `apps/api/src/services/backup/backup-config.loader.ts`（ネスト対応の${ENV}解決、旧キー→新構造への正規化、ヘルスチェック機能）
- `apps/api/src/services/backup/storage-provider-factory.ts`（新構造優先、旧キーは後方互換）
- `apps/api/src/routes/backup.ts`（Dropbox OAuthコールバック/refresh、onTokenUpdate、ヘルスチェックエンドポイント）
- `apps/api/src/routes/gmail/oauth.ts`（Gmail OAuthコールバック/refresh）
- `apps/api/src/routes/gmail/config.ts`（Gmail設定API、新構造で読み書き）
- `apps/api/src/services/imports/csv-import-scheduler.ts`（CSVインポート後の自動バックアップ、onTokenUpdate）
- `apps/api/src/routes/imports.ts`（マスターインポート、onTokenUpdate）
- `apps/api/src/services/backup/backup-scheduler.ts`（スケジュールバックアップ、onTokenUpdate）
- `apps/web/src/pages/admin/BackupTargetsPage.tsx`（ヘルスチェック結果のUI表示）
- `apps/web/src/api/backup.ts`（ヘルスチェックAPIクライアント）
- `apps/web/src/api/hooks.ts`（useBackupConfigHealthフック）

---

## KB-148: バックアップ設定の衝突・ドリフト検出の自動化（P1実装）

**EXEC_PLAN.md参照**: P1: 衝突・ドリフト検出の自動化（2026-01-06）

**目的**:
- `backup.json`の新旧構造間の設定値の衝突や、環境変数と設定ファイル間のドリフトを自動検出する
- 管理コンソールUIで視覚的に確認可能にする

**実装内容**:
- ✅ **解決済み**（2026-01-06）: 以下の対策を実装し、設定の整合性を自動的に検証可能にした。
  1. **BackupConfigLoader.checkHealth()メソッド**: 衝突・ドリフト・欠落を検出するメソッドを追加
     - **衝突検出**: 旧キー（`accessToken`など）と新構造（`options.dropbox.accessToken`など）の両方に異なる値が設定されている場合を検出
     - **ドリフト検出**: 環境変数参照（`${VAR}`）と直接値の両方が設定されている場合を検出
     - **欠落チェック**: 必須設定（`appKey`, `appSecret`, `clientId`, `clientSecret`など）が設定されていない場合を検出
  2. **GET /api/backup/config/healthエンドポイント**: 健全性ステータス（`healthy`/`warning`/`error`）と検出された問題の詳細情報を返却
  3. **管理コンソールUI統合**: `BackupTargetsPage`にヘルスチェック結果を表示するUIを追加
     - ステータスに応じた色分け表示（正常: 緑、警告: 黄、エラー: 赤）
     - 検出された問題の詳細情報を表示
     - 1分ごとに自動更新

**検出項目**:
- **衝突検出**: 旧キーと新構造の両方に値がある場合の警告
- **ドリフト検出**: 環境変数と設定ファイルの値の不一致検出
- **欠落チェック**: 必須設定の欠落チェック
- **推奨対象未登録（`coverage_gap`）**: 推奨カタログと `targets` の `kind`+`source` 照合（詳細は [KB-338](#kb-338-backup-recommended-catalog-coverage-gap)）

**学んだこと**:
- **設定の整合性検証**: 自動検出により、設定の不整合を早期に発見できる
- **UI統合**: 管理コンソールに統合することで、運用者が視覚的に確認可能になる
- **自動更新**: React Queryの`refetchInterval`により、定期的に最新の状態を確認できる

**解決状況**: ✅ **解決済み**（2026-01-06: 実装完了、2026-01-06: 実機検証完了）

**実機検証結果**（2026-01-06）:
- ✅ **ヘルスチェックエンドポイント**: `GET /api/backup/config/health`が正常に動作し、衝突検出が成功することを確認
- ✅ **UI表示**: 管理コンソールのバックアップ設定ページにヘルスチェック結果が表示されることを確認
- ✅ **自動更新**: 1分ごとに自動更新されることを確認

**関連ファイル**:
- `apps/api/src/services/backup/backup-config.loader.ts`（checkHealth()メソッド）
- `apps/api/src/routes/backup.ts`（GET /api/backup/config/healthエンドポイント）
- `apps/web/src/pages/admin/BackupTargetsPage.tsx`（ヘルスチェック結果のUI表示）
- `apps/web/src/api/backup.ts`（getBackupConfigHealth APIクライアント）
- `apps/web/src/api/hooks.ts`（useBackupConfigHealthフック）

---

<a id="kb-338-backup-recommended-catalog-coverage-gap"></a>

## KB-338: 推奨バックアップ対象カタログと coverage_gap 健全性警告（2026-04-10）

**Context**: 実機 `backup.json` の対象が増えても、**永続ストレージや新設 Pi4 端末の必須パス**が設定に納まっていないとバックアップ範囲が静かに欠ける。

**方針**:
- **`backup.json` スキーマは変更しない**。健全性とUIのみで「推奨だが未登録」を可視化する。
- **推奨カタログ**は `apps/api/src/services/backup/backup-recommended-targets.catalog.ts` に集約（live 設定との比較・health 組み立ては loader 側で分離）。
- **対象は永続・一次資産のみ**。再生成可能な派生物（`pdf-pages`, `signage-rendered` 等）はカタログに含めない。
- **既存の意図的 disabled**（例: `photo-storage`）は **enabled をカタログで切り替えない**。同一 `kind` + `source` のターゲットがあれば `coverage_gap` にしない。
- **`GET /api/backup/config/health`**: `issues[]` に `type: "coverage_gap"`, `severity: "warning"` を追加。`details.recommendationId` と `details.suggestedTarget` で管理UIから追加可能。

**Symptoms**: 管理コンソールのバックアップ設定で「推奨だが未登録」ブロックや `status: warning` と `coverage_gap` 件が表示される。

**Verification**: API 単体テスト（`backup-recommended-targets.catalog.test.ts`, `backup-config.loader.test.ts` の coverage 系）。実機は `GET /api/backup/config/health` で `coverage_gap` の有無を確認。

**本番デプロイ・実機検証（2026-04-10・Pi5 のみ）**:
- **対象**: **`raspberrypi5` のみ**（API + 管理 Web。Pi4/Pi3 はコード未配布・**Pi3 専用手順は不要**）。
- **手順**: [deployment.md](../../guides/deployment.md) 標準。`export RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>"`・`./scripts/update-all-clients.sh feat/backup-recommended-target-audit infrastructure/ansible/inventory.yml --limit raspberrypi5 --detach --follow`（**1 台のみ**のため順次は 1 回）。
- **Detach Run ID**: `20260410-191940-18752`（**`PLAY RECAP` `failed=0` / `unreachable=0`**・exit **`0`**）。
- **Phase12**: Mac / Tailscale で `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **103s**）。
- **スモーク（本機能）**: Pi5 上で `curl -sk https://localhost/api/backup/config/health/internal` → JSON に **`issues[].type":"coverage_gap"`** と **`details.suggestedTarget`** が含まれる（未登録候補がある限り **`status":"warning"`**。候補を `backup.json` に足すと当該 `kind`+`source` は **`coverage_gap` から消える**）。
- **トラブルシュート**: `coverage_gap` は **障害ではなく警告**（`collision` / `drift` 等と分離して管理 UI 表示）。派生キャッシュはカタログ対象外のため **意図的に警告にならない**。

**References**:
- [api/backup.md](../../api/backup.md#get-apibackupconfighealth)
- `apps/api/src/services/backup/backup-recommended-targets.catalog.ts`
- `apps/api/src/services/backup/backup-target-templates.ts`（テンプレ拡張例: 部品測定図面ディレクトリ）

---

## KB-151: backup.jsonの破壊的上書きを防ぐセーフガード実装

**問題**: `backup.json`がフォールバック設定（デフォルト設定）で上書きされ、Gmail設定や多数のバックアップターゲットが消失する問題が再発した。

**原因**:
1. **フォールバック検知マーカーの消失**: `BackupConfigLoader.load()`がフォールバック設定を返した際に`FALLBACK_MARKER`（Symbol）を付与していたが、APIルートで`{...config}`によるスプレッドクローンを作成すると、Symbolプロパティが失われていた
2. **フォールバック設定の保存**: マーカーが失われた状態で`BackupConfigLoader.save()`を呼び出すと、フォールバック設定が有効な設定として保存され、実際の`backup.json`を上書きしてしまう
3. **破壊的上書きの検知不足**: targets数が急激に減る（例: 17件→4件）場合の検知が不十分だった

**解決策**:
1. **フォールバック検知マーカーの保持**: APIルート（`gmail/oauth.ts`, `gmail/config.ts`, `backup.ts`）で`{...config}`によるスプレッドクローンを廃止し、`BackupConfigLoader.load()`で取得したconfigオブジェクトを直接更新するように変更。これにより`FALLBACK_MARKER`が保持される
2. **フォールバック保存の拒否**: `BackupConfigLoader.save()`で、本番パス（`/app/config/backup.json`）の場合のみ、`FALLBACK_MARKER`が付与されている設定の保存を明示的に拒否
3. **破壊的上書き防止ガード**: `BackupConfigLoader.save()`で、前回読み込んだ設定（`lastLoadedConfig`）と比較し、targets数が50%以上減る保存を拒否する「アンチワイプガード」を追加
4. **詳細ログの追加**: ファイル読み込み時にサイズ・要約情報（targets数、Gmail/Dropbox設定の有無）をログ出力し、保存時の検証結果もログ出力

**実装詳細**:
- **フォールバック検知マーカーの保持**:
  - `apps/api/src/routes/gmail/oauth.ts`: `updatedConfig = {...config}`を廃止し、`config`オブジェクトを直接更新
  - `apps/api/src/routes/gmail/config.ts`: 同様に`config`オブジェクトを直接更新
  - `apps/api/src/routes/backup.ts`: `onTokenUpdate`コールバック内で`{...config}`を廃止し、`BackupConfigLoader.load()`で最新を読み直してから更新
- **フォールバック保存の拒否**:
  - `BackupConfigLoader.save()`で、本番パス（`/app/config/backup.json`）の場合のみ、`FALLBACK_MARKER`が付与されている設定の保存を拒否
  - テスト環境（`/tmp/test-backup.json`など）ではこのチェックをスキップ
- **破壊的上書き防止ガード**:
  - `BackupConfigLoader.save()`で、`lastLoadedConfig`と比較し、`config.targets.length < lastLoadedConfig.targets.length * 0.5`の場合に保存を拒否
  - 本番パスの場合のみ有効（テスト環境ではスキップ）
- **詳細ログの追加**:
  - `BackupConfigLoader.load()`: ファイル読み込み時に`bytes`（ファイルサイズ）と`summary`（targets数、Gmail/Dropbox設定の有無）をログ出力
  - `BackupConfigLoader.save()`: 保存時に`targets`数と検証結果をログ出力

**学んだこと**:
- **Symbolプロパティの保持**: JavaScriptの`{...obj}`によるスプレッドクローンは、Symbolプロパティを失う可能性がある。内部状態を保持する必要がある場合は、元のオブジェクトを直接更新する
- **フォールバック検知の重要性**: フォールバック設定が有効な設定として保存されると、実際の設定が失われる。マーカーによる検知と保存拒否が重要
- **段階的な保護**: 複数の保護レイヤー（フォールバック検知、破壊的上書き防止、詳細ログ）を組み合わせることで、設定消失を防ぐ
- **テスト環境との分離**: 本番環境でのみ保護を有効化し、テスト環境では柔軟に動作するようにする

**解決状況**: ✅ **解決済み**（2026-01-07: 実装完了、2026-01-07: CI通過、2026-01-07: デプロイ完了）

**実機検証結果**（2026-01-07）:
- ✅ **CI通過**: GitHub ActionsのCIが正常に通過し、テスト環境での動作を確認
- ✅ **デプロイ完了**: Pi5にデプロイし、APIコンテナが正常に起動することを確認
- ✅ **ログ出力**: `[BackupConfigLoader] Raw config file read`と`[BackupConfigLoader] Config loaded`が正常に出力され、ファイルサイズ（9358 bytes）と要約情報（targetsLen: 17、Gmail/Dropbox設定の有無）が記録されることを確認
- ✅ **再現手順の実行完了**: Gmail設定のトークン更新とバックアップ実行を実施し、以下の結果を確認
  - **ファイルサイズ**: 9358 bytes（検証前後で変化なし）
  - **ターゲット数**: 17（検証前後で変化なし）
  - **Gmail設定**: 維持されている（`hasAccessToken: true`, `hasRefreshToken: true`）
  - **Dropbox設定**: 維持されている（`hasAccessToken: true`, `hasRefreshToken: true`）
  - **APIログ**: `[BackupConfigLoader] Config saved`が正常に記録され、`incomingSummary`に`targetsLen: 17`が記録されていることを確認（破壊的上書きが発生していない）

**関連ファイル**:
- `apps/api/src/services/backup/backup-config.loader.ts`（`FALLBACK_MARKER`、`save()`の保護ロジック、詳細ログ）
- `apps/api/src/routes/gmail/oauth.ts`（`config`オブジェクトの直接更新）
- `apps/api/src/routes/gmail/config.ts`（`config`オブジェクトの直接更新）
- `apps/api/src/routes/backup.ts`（`onTokenUpdate`コールバック内での`config`オブジェクトの直接更新）
- `apps/api/src/routes/__tests__/imports-schedule.integration.test.ts`（テスト環境での`backup.json`事前作成）

---

### [KB-163] git cleanによるbackup.json削除問題（再発）

**発生日**: 2026-01-15

**事象**: 
- デプロイ後に管理コンソールでGmailのCSV取り込み設定が消えていた
- Dropboxバックアップの実行履歴が毎日記録されていなかった

**根本原因**:
- `infrastructure/ansible/roles/common/tasks/main.yml` の `git clean -fd` コマンドで `config/` ディレクトリが除外リストに含まれていなかった
- デプロイ時に `git clean -fd` が実行され、`config/backup.json` が削除されていた
- `config/` ディレクトリは追跡対象外（untracked）であるため、`git clean` で削除される

**なぜKB-151の対策で防げなかったか**:
- KB-151の対策は「フォールバック設定の保存を拒否する」ことで上書きを防ぐものだった
- しかし、`git clean`によるファイル自体の削除は防げない
- Ansibleの`manage-app-configs.yml`に「backup.jsonが存在しない場合に最小限の設定で作成する」処理があるが、それはGmail設定やDropbox設定を含まない最小限の設定

**修正内容**:
1. `.gitignore`に`config/`を追加（根本的解決策の一部）
2. `infrastructure/ansible/roles/common/tasks/main.yml` の `git clean` 除外リストに `config/` を追加（二重保護）
3. **Ansibleデプロイから`git clean`を削除（根本対策）**

**復旧手順**:
1. Dropboxから`backup.json`を復元（[KB-165](#kb-165-dropboxからのbackupjson復元方法)参照）
2. 管理コンソールでGmail設定を再設定（OAuth認証経由）（[KB-166](#kb-166-gmail-oauth設定の復元方法)参照）
3. Dropbox設定を再設定（OAuth認証経由）
4. CSVインポートスケジュールを再設定

**学んだこと**:
- **ファイル削除とファイル上書きは別の問題**: 上書き防止対策だけでは、ファイル削除を防げない
- **git cleanの除外リストは網羅的に**: 運用で生成される全ての設定ファイル・データディレクトリを除外リストに含める必要がある
- **ログ調査の重要性**: 既存のpinoロガー + docker logs + journalctl で十分な証拠が得られる
- **ドキュメント参照の徹底**: 既存のナレッジベースを参照することで、過去の対策の限界を理解できる

**解決状況**: ✅ **修正完了**（2026-01-15）

**関連ファイル**:
- `infrastructure/ansible/roles/common/tasks/main.yml`（git cleanの除外リスト修正）
- `.gitignore`（`config/`を追加）
- `apps/api/src/services/backup/backup-config.loader.ts`（フォールバック検知ロジック）
- `infrastructure/ansible/playbooks/manage-app-configs.yml`（backup.json作成ロジック）

**関連ナレッジ**:
- KB-151: backup.jsonの破壊的上書きを防ぐセーフガード実装（上書き防止）
- 本KB-163: git cleanによる削除防止（削除防止）
- KB-164: git clean設計の根本的改善（`.gitignore`による一元管理）

**再発防止策**:
- **Ansibleデプロイから`git clean`を削除済み**（運用データ削除の発生源を排除）
- `.gitignore`に`config/`を追加済み（ローカル作業時の保護）
- 今後、新しい運用データディレクトリを追加する際は、必ず`.gitignore`にも追加する

---

### [KB-164] git clean設計の根本的改善（.gitignoreによる一元管理）

**発生日**: 2026-01-15

**事象**: 
KB-163（git cleanによるbackup.json削除問題）の根本原因分析により、設計上の問題を特定

**根本原因**:
1. `.gitignore` に `config/` が漏れていた（単純なミス）
2. `git clean -fd` の除外リストを手動でメンテナンスする設計が脆弱（二重メンテナンスが必要）

**問題のある設計（変更前）**:
```bash
git clean -fd \
  -e storage/ -e 'storage/**' \
  -e certs/ -e 'certs/**' \
  -e alerts/ -e 'alerts/**' \
  -e logs/ -e 'logs/**' \
  -e config/ -e 'config/**'
```
- 新しい運用データディレクトリを追加するたびに、`.gitignore` と除外リストの2箇所を更新する必要がある
- 漏れが発生しやすい

**改善した設計（変更後）**:
- **運用（Ansibleデプロイ）では`git clean`を実行しない**方針に変更
- `git reset --hard`のみで追跡ファイルを収束させ、運用データは保持する
- `.gitignore`はローカル作業時の保護として維持する

**git cleanの動作**:
| ファイルの状態 | `git clean -fd` | `git clean -fdX` |
|----------------|-----------------|------------------|
| 追跡されている | 削除しない | 削除しない |
| .gitignore で無視 | **削除しない** | **削除する** |
| 追跡されていない（.gitignoreに無い） | 削除する | 削除しない |

**修正内容**:
1. `.gitignore` に `config/` を追加（ローカル作業時の保護）
2. **Ansibleデプロイから`git clean`を削除**

**学んだこと**:
- **`.gitignore`による一元管理**: `.gitignore`に追加することで、`git clean -fd`は自動的に保護される
- **二重保護の重要性**: 除外リストも残すことで、`.gitignore`の設定漏れがあっても保護される
- **`git clean -fdX`は誤り**: `-X`オプションは`.gitignore`で無視されているファイルを削除するため、逆効果になる

**解決状況**: ✅ **設計改善完了**（2026-01-15）

**関連ファイル**:
- `.gitignore`（`config/` を追加）
- `infrastructure/ansible/roles/common/tasks/main.yml`（`git clean -fd` の除外リストに `config/` を追加）

**関連ナレッジ**:
- KB-151: backup.jsonの破壊的上書きを防ぐセーフガード実装（上書き防止）
- KB-163: git cleanによる削除防止（削除防止）
- 本KB-164: git clean設計の根本的改善（`.gitignore`による一元管理）

**再発防止策**:
- **Ansibleデプロイから`git clean`を削除済み**
- `.gitignore`に`config/`を追加済み（ローカル作業時の保護）
- 今後、新しい運用データディレクトリを追加する際は、必ず`.gitignore`にも追加する

---

### [KB-161] Dropbox basePathの分離対応（拠点別フォルダ分離）

**実装日**: 2026-01-14

**事象**: 
- 旧別拠点構想でDropboxバックアップの保存先を分離する必要があった（構想の廃止決定は[KB-159](./ansible-deployment.md#kb-159-トークプラザ工場へのマルチサイト対応実装inventory分離プレフィックス命名規則)参照）

**要因**: 
- **basePathの未対応**: `StorageProviderFactory`で`basePath`が`DropboxStorageProvider`に渡されていなかった
- **環境変数の未実装**: Ansibleテンプレートに`DROPBOX_BASE_PATH`が含まれていなかった

**実装内容**:
1. **StorageProviderFactoryの修正**:
   - `createFromConfig`メソッドで`options.basePath`を`DropboxStorageProvider`に渡すように修正
   - 環境変数`DROPBOX_BASE_PATH`を優先的に使用（運用上の上書き手段）

2. **Ansibleテンプレートの更新**:
   - `infrastructure/ansible/templates/docker.env.j2`に`DROPBOX_BASE_PATH`変数を追加

3. **DropboxStorageProviderの対応**:
   - `basePath`が指定されている場合、そのパスを使用
   - 環境変数`DROPBOX_BASE_PATH`が設定されている場合、それを優先

**学んだこと**:
- **拠点別フォルダ分離**: Dropboxの`basePath`を拠点ごとに設定することで、バックアップを分離できる
- **環境変数の優先順位**: 運用上の上書き手段として環境変数を優先することで、柔軟な運用が可能
- **マルチサイト対応**: 外部連携サービス（Dropbox）の設定も拠点ごとに分離する必要がある

**解決状況**: ✅ **実装完了**（2026-01-14）

**関連ファイル**:
- `apps/api/src/services/backup/storage-provider-factory.ts`（`basePath`の渡し方修正）
- `infrastructure/ansible/templates/docker.env.j2`（`DROPBOX_BASE_PATH`変数追加）

**確認コマンド**:
```bash
# 第2工場のDropbox basePath確認（デフォルト）
grep DROPBOX_BASE_PATH /opt/RaspberryPiSystem_002/infrastructure/docker/.env
# → （未設定の場合はデフォルトパスを使用）
```

**再発防止策**:
- **basePathの分離**: 各拠点で`DROPBOX_BASE_PATH`を設定し、バックアップを分離
- **環境変数の優先**: 運用上の上書き手段として環境変数を優先

**注意事項**:
- `DROPBOX_BASE_PATH`が空文字の場合はデフォルトパスにフォールバックするため、設定漏れに注意
- 第1工場への導入時も同様に`DROPBOX_BASE_PATH=/backups/factory1`を設定する

---

### [KB-165] Dropboxからのbackup.json復元方法

**発生日**: 2026-01-15

**事象**: 
- KB-163により`backup.json`が削除され、Gmail設定とDropboxバックアップ対象リストが失われた
- Dropboxには過去のバックアップが保存されていたため、そこから復元する必要があった

**復元手順**（2026-01 当時の記録。現行の手順は [backup-and-restore.md](../../guides/backup-and-restore.md) を参照。管理コンソールのバックアップ画面にファイルのダウンロード機能はなく、取得は Dropbox API または Dropbox Web UI で行う。リポジトリのルートに compose ファイルはないため、下記の `docker compose restart api` はそのままでは動かない。2026-09-30以降、`backup.json` はDropboxに保存されないため、この手順で取り出せるのは2026-09-30より前の世代だけ。現行の世代はGoogle Drive DRで保護される）:
1. **Dropbox APIを使用してバックアップファイルを検索**:
   - 管理コンソールのバックアップタブから、最新の`backup.json`バックアップを特定
   - または、Dropbox APIを使用してバックアップファイルを検索

2. **バックアップファイルをダウンロード**:
   - 管理コンソールのバックアップタブから手動でダウンロード
   - または、Dropbox APIを使用してバックアップファイルをダウンロード

3. **backup.jsonを復元**:
   ```bash
   # Pi5上でbackup.jsonを復元
   ssh <Pi5 のユーザー名>@raspberrypi.local
   sudo nano /opt/RaspberryPiSystem_002/config/backup.json
   # ダウンロードしたバックアップの内容を貼り付け
   ```

4. **APIを再起動**:
   ```bash
   # Dockerコンテナを再起動して設定を読み込み
   cd /opt/RaspberryPiSystem_002
   docker compose restart api
   ```

**学んだこと**:
- **Dropboxバックアップの重要性**: 定期的なバックアップが設定ファイルの復元に不可欠
- **バックアップファイルの命名規則**: タイムスタンプ付きのファイル名で、最新のバックアップを特定しやすい
- **復元の優先順位**: Gmail設定とDropbox設定は手動で再設定が必要な場合がある

**解決状況**: ✅ **復元完了**（2026-01-15）

**関連ファイル**:
- `apps/api/src/services/backup/storage-provider-factory.ts`（Dropbox API呼び出し）
- `/opt/RaspberryPiSystem_002/config/backup.json`（復元対象ファイル）

**関連ナレッジ**:
- KB-163: git cleanによるbackup.json削除問題（再発）
- KB-164: git clean設計の根本的改善（-fd → -fdX）

**再発防止策**:
- KB-164の設計改善により、`git clean`による削除を防止
- 定期的なDropboxバックアップを継続（スケジュール設定済み）

---

### [KB-166] Gmail OAuth設定の復元方法

**発生日**: 2026-01-15

**事象**: 
- KB-163により`backup.json`が削除され、Gmail設定（`clientId`, `clientSecret`, `redirectUri`）が失われた
- Dropboxバックアップから`backup.json`を復元したが、Gmail設定は含まれていなかった

**復元手順**（2026-01 当時の記録。現行の手順は [backup-and-restore.md](../../guides/backup-and-restore.md) を参照。下記の `docker compose restart api` は compose ファイルの指定がなく、そのままでは動かない）:
1. **client_secret.jsonファイルを取得**:
   - Google Cloud ConsoleからGmail APIの認証情報をダウンロード
   - `client_secret.json`ファイルを取得

2. **backup.jsonにGmail設定を追加**:
   ```json
   {
     "storage": {
       "options": {
         "gmail": {
           "clientId": "<CLIENT_ID>.apps.googleusercontent.com",
           "clientSecret": "GOCSPX-xxx",
           "redirectUri": "https://raspberrypi.tail7312a3.ts.net/api/gmail/oauth/callback"
         }
       }
     }
   }
   ```

3. **APIを再起動**:
   ```bash
   docker compose restart api
   ```

4. **OAuth認証を実行**:
   - 管理コンソールの「システム」→「Gmail設定」（`/admin/gmail/config`）
   - 「OAuth認証」ボタンをクリック
   - Googleアカウントでログインして認証を完了
   - 認証後、`accessToken`と`refreshToken`が`backup.json`に自動保存される

**学んだこと**:
- **OAuth認証フローの重要性**: `clientId`と`clientSecret`だけでは不十分で、OAuth認証フローを実行してトークンを取得する必要がある
- **設定の段階的復元**: `backup.json`の復元 → Gmail設定の追加 → OAuth認証の実行という段階的な手順が必要
- **トークンの自動保存**: OAuth認証完了後、APIが自動的に`accessToken`と`refreshToken`を`backup.json`に保存する

**解決状況**: ✅ **復元完了**（2026-01-15）

**関連ファイル**:
- `apps/api/src/routes/gmail/oauth.ts`（OAuth認証フロー）
- `apps/api/src/routes/gmail/config.ts`（Gmail設定管理）
- `/opt/RaspberryPiSystem_002/config/backup.json`（Gmail設定保存先）

**関連ナレッジ**:
- KB-163: git cleanによるbackup.json削除問題（再発）
- KB-165: Dropboxからのbackup.json復元方法

**再発防止策**:
- KB-164の設計改善により、`git clean`による削除を防止
- Gmail設定も`backup.json`に含まれるため、定期的なDropboxバックアップで保護される

---

### [KB-167] Gmail OAuthルートの新構造対応修正

**発生日**: 2026-01-15

**事象**: 
- KB-166でGmail設定を復元し、OAuth認証を実行しようとしたが、`400 Bad Request`エラーが発生
- APIログに「Gmail Client ID and Client Secret are required in config file」というエラーが記録された
- `backup.json`には`clientId`と`clientSecret`が存在していたが、APIが読み取れていなかった

**根本原因**:
- `apps/api/src/routes/gmail/oauth.ts`が旧構造（`config.storage.options.clientId`）を参照していた
- 新構造（`config.storage.options.gmail.clientId`）に対応していなかった

**修正内容**:
`apps/api/src/routes/gmail/oauth.ts`の以下の3つのエンドポイントを修正:

1. **`/gmail/oauth/authorize`**:
   ```typescript
   // 変更前
   const clientId = config.storage.options?.clientId as string | undefined;
   const clientSecret = config.storage.options?.clientSecret as string | undefined;
   const configuredRedirectUri = config.storage.options?.redirectUri as string | undefined;

   // 変更後（新構造を優先、旧構造にフォールバック）
   const clientId = config.storage.options?.gmail?.clientId || config.storage.options?.clientId;
   const clientSecret = config.storage.options?.gmail?.clientSecret || config.storage.options?.clientSecret;
   const configuredRedirectUri = config.storage.options?.gmail?.redirectUri || config.storage.options?.redirectUri;
   ```

2. **`/gmail/oauth/callback`**: 同様の修正を適用

3. **`/gmail/oauth/refresh`**: 同様の修正を適用

**学んだこと**:
- **後方互換性の重要性**: 旧構造へのフォールバックを実装することで、既存の設定でも動作する
- **設定構造の移行**: 新構造への移行は段階的に行い、旧構造との互換性を維持する必要がある
- **エラーメッセージの重要性**: 明確なエラーメッセージにより、問題の原因を特定しやすい

**解決状況**: ✅ **修正完了**（2026-01-15）

**関連ファイル**:
- `apps/api/src/routes/gmail/oauth.ts`（OAuth認証フロー修正）
- `/opt/RaspberryPiSystem_002/config/backup.json`（Gmail設定保存先）

**関連ナレッジ**:
- KB-166: Gmail OAuth設定の復元方法
- KB-148: backup.jsonの衝突・ドリフト検出の自動化（新構造の導入）

**再発防止策**:
- 新構造への移行を完了し、旧構造へのフォールバックを実装済み
- 今後は新構造（`options.gmail.*`）のみを使用する

---

### [KB-168] 旧キーと新構造の衝突問題と解決方法

**発生日**: 2026-01-15

**事象**: 
- Gmail OAuth認証完了後、管理コンソールのバックアップタブで黄色背景の警告が表示された
- 警告内容: 「設定ファイルに旧形式のキーが検出されました。新形式への移行を推奨します」

**根本原因**:
- `backup.json`の`storage.options`直下に旧キー（`accessToken`, `refreshToken`, `appKey`, `appSecret`）が残っていた
- 新構造（`options.dropbox.*`, `options.gmail.*`）と旧構造が混在していた
- KB-148のヘルスチェック機能が旧キーの存在を検出し、警告を表示していた

**解決方法**:
`backup.json`から旧キーを削除し、新構造のみに統一:

```json
{
  "storage": {
    "options": {
      // ❌ 削除: 旧キー（直下に配置）
      // "accessToken": "...",
      // "refreshToken": "...",
      // "appKey": "...",
      // "appSecret": "...",
      
      // ✅ 保持: 新構造（名前空間化）
      "dropbox": {
        "appKey": "...",
        "appSecret": "...",
        "accessToken": "...",
        "refreshToken": "..."
      },
      "gmail": {
        "clientId": "...",
        "clientSecret": "...",
        "redirectUri": "...",
        "accessToken": "...",
        "refreshToken": "..."
      }
    }
  }
}
```

**学んだこと**:
- **設定構造の統一**: 旧構造と新構造の混在は、設定の複雑さと混乱を招く
- **ヘルスチェック機能の重要性**: KB-148のヘルスチェック機能により、設定の問題を早期に検出できる
- **段階的な移行**: 新構造への移行は段階的に行い、旧構造を完全に削除する必要がある

**解決状況**: ✅ **解決完了**（2026-01-15）

**関連ファイル**:
- `/opt/RaspberryPiSystem_002/config/backup.json`（設定ファイル）
- `apps/api/src/routes/backup/config-read.ts`（ヘルスチェックエンドポイント `/backup/config/health`。判定ロジックは `apps/api/src/services/backup/backup-config.loader.ts` の `checkHealth()`）

**関連ナレッジ**:
- KB-148: backup.jsonの衝突・ドリフト検出の自動化（新構造の導入）
- KB-166: Gmail OAuth設定の復元方法
- KB-167: Gmail OAuthルートの新構造対応修正

**再発防止策**:
- 新構造への移行を完了し、旧構造のキーを削除済み
- 今後は新構造（`options.dropbox.*`, `options.gmail.*`）のみを使用する
- ヘルスチェック機能により、設定の問題を早期に検出できる

---

## KB-194: スケジュール自動実行時にバックアップ履歴が記録されない問題

**発生日**: 2026-01-23

**事象**: 
- 管理コンソールのバックアップタブの履歴ボタンから履歴を見ると、スケジュールの数と履歴の数が一致しない
- スケジュールに登録されている25個のターゲットのうち、過去7日間で8個のターゲットのみが実行されている
- 手動実行のバックアップは履歴に記録されるが、スケジュール自動実行のバックアップが履歴に記録されていない

**根本原因**:
- `BackupScheduler.executeBackup`メソッドに履歴作成・更新処理が実装されていなかった
- 手動実行（`/api/backup`エンドポイント）では`BackupHistoryService.createHistory()`、`completeHistory()`、`failHistory()`を呼び出していたが、スケジュール自動実行ではこれらの処理が呼ばれていなかった

**調査過程**:
1. **仮説1**: スケジュール実行が正常に動作していない → REJECTED（バックアップは実行されていた）
2. **仮説2**: 履歴作成処理が条件分岐でスキップされている → REJECTED（コード確認で処理自体が存在しないことを確認）
3. **仮説3**: 履歴作成処理がエラーで失敗している → REJECTED（ログにエラーが記録されていない）
4. **仮説4**: `BackupScheduler.executeBackup`に履歴作成処理がない → CONFIRMED（コード確認で確認）

**解決方法**:
`BackupScheduler.executeBackup`メソッドに履歴作成・更新処理を追加:

```typescript
// 各プロバイダーに順次バックアップを実行（多重バックアップ）
const historyService = new BackupHistoryService();
const results: Array<{ provider: 'local' | 'dropbox'; success: boolean; path?: string; sizeBytes?: number; error?: string }> = [];
for (const requestedProvider of providers) {
  let historyId: string | null = null;
  try {
    // ... ストレージプロバイダーの作成 ...
    
    // バックアップ履歴を作成（実際に使用されたプロバイダーを記録）
    historyId = await historyService.createHistory({
      operationType: BackupOperationType.BACKUP,
      targetKind: target.kind,
      targetSource: target.source,
      storageProvider: safeProvider
    });

    // バックアップを実行
    const result = await backupService.backup(backupTarget, {
      label: target.metadata?.label as string
    });

    if (!result.success) {
      results.push({ provider: safeProvider, success: false, error: result.error });
      // 履歴を失敗として更新
      if (historyId) {
        await historyService.failHistory(historyId, result.error || 'Unknown error');
      }
    } else {
      results.push({ provider: safeProvider, success: true, path: result.path, sizeBytes: result.sizeBytes });
      // 履歴を完了として更新
      if (historyId) {
        await historyService.completeHistory(historyId, {
          targetKind: target.kind,
          targetSource: target.source,
          sizeBytes: result.sizeBytes,
          path: result.path
        });
      }
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    results.push({ provider: requestedProvider, success: false, error: errorMessage });
    // 履歴を失敗として更新
    if (historyId) {
      await historyService.failHistory(historyId, errorMessage);
    }
  }
}
```

**修正内容**:
- `BackupHistoryService`のインスタンスを作成
- 各プロバイダーのバックアップ実行前に`createHistory()`を呼び出し
- 成功時に`completeHistory()`を呼び出し
- 失敗時に`failHistory()`を呼び出し
- 手動実行（`/api/backup`）と同じロジックを適用

**学んだこと**:
- **コードの重複**: 手動実行とスケジュール実行で同じロジックを実装する必要があるが、実装漏れが発生していた
- **テストの重要性**: スケジュール実行のテストが不足していたため、履歴記録の不備に気づけなかった
- **履歴の重要性**: バックアップ履歴は監査証跡として重要であり、すべての実行（手動・自動）を記録する必要がある
- **デバッグログの活用**: ログに「Starting scheduled backup」が記録されていないことから、手動実行である可能性を特定できた

**解決状況**: ✅ **解決完了**（2026-01-23）

**関連ファイル**:
- `apps/api/src/services/backup/backup-scheduler.ts`（`executeBackup`メソッドに履歴作成処理を追加）
- `apps/api/src/routes/backup.ts`（手動実行の履歴作成処理を参考）

**検証結果**:
- ✅ CIテスト成功（lint、ビルド、テストすべて通過）
- ✅ デプロイ完了（Pi5にデプロイ済み）
- ⏳ 次回のスケジュール実行（毎日4時、5時、6時、毎週日曜2時）で履歴が記録されることを確認予定

**関連ナレッジ**:
- KB-095: バックアップ履歴のストレージプロバイダー記録の不整合（実際に使用されたプロバイダーを記録する重要性）
- KB-096: Dropboxバックアップ履歴未記録問題（refreshTokenからaccessToken自動取得機能）

**再発防止策**:
- スケジュール実行のテストを追加して、履歴記録が正しく動作することを確認する
- 手動実行とスケジュール実行で同じロジックを使用することを明示的にドキュメント化する
- デプロイ後の検証チェックリストに「スケジュール実行の履歴記録確認」を追加する

---

## KB-195: Dropbox 409 Conflictエラー（labelサニタイズ未実施によるパス不正）

**発生日**: 2026-01-23

**事象**: 
- 手動バックアップ実行時に、Dropbox APIから`409 Conflict`エラーが発生
- エラーメッセージ: `path_lookup`または`path/conflict`エラー
- 特定のlabel（例: `"manual-test /app/config/host-etc  "`）を使用した場合に発生

**症状**:
- バックアップAPI（`POST /api/backup/internal`）が`500 Internal Server Error`を返す
- Dropbox APIが`409 Conflict`を返す
- ログに`[DropboxStorageProvider] Upload failed: 409 Conflict`が記録される

**根本原因**:
- `BackupService.buildPath()`メソッドで、`options.label`がパスに直接埋め込まれていた
- labelに`/`や`\`などのパス区切り文字が含まれると、Dropboxのパス構造が不正になる
- labelに末尾空白や制御文字が含まれると、パスが不正になる
- Dropbox APIは不正なパス構造を`409 Conflict`として拒否する

**調査過程**:
1. **仮説1**: Dropbox APIの`overwrite`モードが正しく設定されていない → REJECTED（`dropbox-storage.provider.ts`で`mode: { '.tag': 'overwrite' }`が設定されていることを確認）
2. **仮説2**: 既存ファイルとの衝突 → REJECTED（`overwrite`モードが設定されているため、既存ファイルとの衝突は発生しない）
3. **仮説3**: パス構造が不正（labelに`/`が含まれる） → CONFIRMED（`buildPath()`でlabelが直接パスに埋め込まれていることを確認）
4. **仮説4**: labelのサニタイズ処理がない → CONFIRMED（`sanitizePathSegment()`関数が存在しないことを確認）

**解決方法**:
`BackupService`に`sanitizePathSegment()`メソッドを追加し、`buildPath()`でlabelをサニタイズしてから使用:

```typescript
private sanitizePathSegment(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';

  // 制御文字を除去（念のため）
  // eslint-disable-next-line no-control-regex
  let s = trimmed.replace(/[\x00-\x1F\x7F]/g, '');
  // パス区切りは破壊的なので '_' に置換
  s = s.replace(/[/\\]/g, '_');
  // 空白は '_' に寄せる（視認性と安全性のバランス）
  s = s.replace(/\s+/g, '_');
  // '_' の連続は1つに正規化
  s = s.replace(/_+/g, '_');
  // 過度に長いラベルは切り詰め（パス肥大化・UI崩れを防ぐ）
  if (s.length > 64) s = s.slice(0, 64);
  return s;
}

private buildPath(info: BackupTargetInfo, options?: BackupOptions): string {
  const now = new Date().toISOString().replace(/[:.]/g, '-');
  const safeLabel = options?.label ? this.sanitizePathSegment(options.label) : '';
  const label = safeLabel ? `-${safeLabel}` : '';
  // ...
  return `${info.type}/${now}${label}/${info.source}${extension}`;
}
```

**修正内容**:
- `sanitizePathSegment()`メソッドを追加:
  - 制御文字（`\x00-\x1F`, `\x7F`）を除去
  - パス区切り文字（`/`, `\`）を`_`に置換
  - 空白文字を`_`に正規化
  - 連続する`_`を1つに正規化
  - 64文字を超える場合は切り詰め
- `buildPath()`メソッドでlabelをサニタイズしてから使用
- テストケースを追加（`should sanitize label so backup path is safe`）

**学んだこと**:
- **外部APIのパス構造**: Dropbox APIはパス構造の検証を行い、不正なパスを`409 Conflict`として拒否する
- **ユーザー入力のサニタイズ**: パスに埋め込むユーザー入力は必ずサニタイズする必要がある
- **エラーメッセージの解釈**: `409 Conflict`は「既存ファイルとの衝突」だけでなく、「パス構造の不正」も示す可能性がある
- **テストの重要性**: 境界値テスト（特殊文字を含むlabel）を追加することで、この問題を早期に発見できた

**解決状況**: ✅ **解決完了**（2026-01-23）

**関連ファイル**:
- `apps/api/src/services/backup/backup.service.ts`（`sanitizePathSegment()`メソッド追加、`buildPath()`修正）
- `apps/api/src/services/backup/__tests__/backup.service.test.ts`（テストケース追加）

**検証結果**:
- ✅ CIテスト成功（lint、ビルド、テストすべて通過）
- ✅ デプロイ完了（Pi5にデプロイ済み）
- ✅ 手動バックアップ実行で`409 Conflict`エラーが発生しなくなったことを確認

**関連ナレッジ**:
- KB-107: Dropboxストレージプロバイダーのエラーハンドリング改善（レート制限エラー時のリトライ）
- KB-146: Gmail OAuthがDropboxトークンを上書きし、Dropboxバックアップが失敗する（トークン分離で恒久対策）

**関連ドキュメント**:
- [Dropboxバックアップ機能の状況調査レポート](../../archive/guides/backup-dropbox-status-investigation.md)
- [Dropboxバックアップ機能の状況調査結果](../../archive/guides/backup-dropbox-status-investigation-results.md)

**再発防止策**:
- ユーザー入力（label）をパスに埋め込む場合は、必ずサニタイズ処理を実施する
- 境界値テスト（特殊文字を含む入力）を追加して、サニタイズ処理の動作を確認する
- 外部APIのエラーメッセージ（`409 Conflict`）を適切に解釈し、パス構造の不正も考慮する

---

## KB-196: 旧キー自動削除機能の実装（backup.json保存時の自動クリーンアップ）

**発生日**: 2026-01-24

**事象**: 
- 管理コンソールのバックアップタブで「設定の健全性: 警告 (1件の問題を検出)」が表示された
- 警告内容: 「Dropbox accessToken: 旧キーと新構造（options.dropbox.accessToken）の両方に異なる値が設定されています」
- KB-168で手動削除の方法は記録されていたが、保存時に自動的に削除する機能がなかった

**根本原因**:
- `backup.json`の`storage.options`直下に旧キー（`accessToken`, `refreshToken`, `appKey`, `appSecret` for Dropbox; `clientId`, `clientSecret`, `redirectUri`, `subjectPattern`, `fromEmail`, `gmailAccessToken`, `gmailRefreshToken` for Gmail）が残っていた
- 新構造（`options.dropbox.*`, `options.gmail.*`）と旧構造が混在していた
- `BackupConfigLoader.save()`メソッドに旧キーを自動削除する処理が実装されていなかった

**調査過程**:
1. **仮説1**: 手動で削除すれば解決する → CONFIRMED（KB-168で手動削除方法を記録済み）
2. **仮説2**: 保存時に自動削除する機能を追加すべき → CONFIRMED（保存時に自動クリーンアップすることで、再発を防止できる）
3. **仮説3**: 新構造の値が空の場合は旧キーを保持すべき → CONFIRMED（後方互換性のため、新構造の値が存在しない場合は旧キーを保持）

**解決方法**:
`BackupConfigLoader.save()`メソッドに`pruneLegacyKeysOnSave()`静的メソッドを追加し、保存時に旧キーを自動削除:

```typescript
private static pruneLegacyKeysOnSave(validatedConfig: BackupConfig): BackupConfig {
  const opts = validatedConfig.storage.options as NonNullable<BackupConfig['storage']['options']> | undefined;
  if (!opts) return validatedConfig;

  const hasNonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

  // Dropbox: options.dropbox.* が存在し、そのフィールドに値がある場合のみ旧キーを削除
  if (opts.dropbox) {
    const dropbox = opts.dropbox as {
      accessToken?: unknown;
      refreshToken?: unknown;
      appKey?: unknown;
      appSecret?: unknown;
    };

    if (hasNonEmpty(dropbox.accessToken) && hasNonEmpty(opts.accessToken)) {
      delete (opts as Record<string, unknown>).accessToken;
    }
    if (hasNonEmpty(dropbox.refreshToken) && hasNonEmpty(opts.refreshToken)) {
      delete (opts as Record<string, unknown>).refreshToken;
    }
    if (hasNonEmpty(dropbox.appKey) && hasNonEmpty(opts.appKey)) {
      delete (opts as Record<string, unknown>).appKey;
    }
    if (hasNonEmpty(dropbox.appSecret) && hasNonEmpty(opts.appSecret)) {
      delete (opts as Record<string, unknown>).appSecret;
    }
  }

  // Gmail: options.gmail.* が存在し、そのフィールドに値がある場合のみ旧キーを削除
  if (opts.gmail) {
    const gmail = opts.gmail as {
      accessToken?: unknown;
      refreshToken?: unknown;
      clientId?: unknown;
      clientSecret?: unknown;
      redirectUri?: unknown;
      subjectPattern?: unknown;
      fromEmail?: unknown;
    };

    // 旧: clientId/clientSecret/redirectUri/subjectPattern/fromEmail
    if (hasNonEmpty(gmail.clientId) && hasNonEmpty(opts.clientId)) {
      delete (opts as Record<string, unknown>).clientId;
    }
    if (hasNonEmpty(gmail.clientSecret) && hasNonEmpty(opts.clientSecret)) {
      delete (opts as Record<string, unknown>).clientSecret;
    }
    if (hasNonEmpty(gmail.redirectUri) && hasNonEmpty(opts.redirectUri)) {
      delete (opts as Record<string, unknown>).redirectUri;
    }
    if (hasNonEmpty(gmail.subjectPattern) && hasNonEmpty(opts.subjectPattern)) {
      delete (opts as Record<string, unknown>).subjectPattern;
    }
    if (hasNonEmpty(gmail.fromEmail) && hasNonEmpty(opts.fromEmail)) {
      delete (opts as Record<string, unknown>).fromEmail;
    }

    // 旧: gmailAccessToken/gmailRefreshToken（分離キー）
    if (hasNonEmpty(gmail.accessToken) && hasNonEmpty(opts.gmailAccessToken)) {
      delete (opts as Record<string, unknown>).gmailAccessToken;
    }
    if (hasNonEmpty(gmail.refreshToken) && hasNonEmpty(opts.gmailRefreshToken)) {
      delete (opts as Record<string, unknown>).gmailRefreshToken;
    }
  }

  return validatedConfig;
}
```

**修正内容**:
- `BackupConfigLoader.pruneLegacyKeysOnSave()`静的メソッドを追加:
  - Dropbox: `options.dropbox.*`が存在し、値が非空の場合のみ旧キー（`accessToken`, `refreshToken`, `appKey`, `appSecret`）を削除
  - Gmail: `options.gmail.*`が存在し、値が非空の場合のみ旧キー（`clientId`, `clientSecret`, `redirectUri`, `subjectPattern`, `fromEmail`, `gmailAccessToken`, `gmailRefreshToken`）を削除
  - 後方互換性: 新構造の値が空の場合は旧キーを保持（移行中の設定を保護）
- `BackupConfigLoader.save()`メソッドで`pruneLegacyKeysOnSave()`を呼び出し、保存前に旧キーを削除
- ユニットテストを追加:
  - `should prune legacy Dropbox keys when options.dropbox has values (prefer new structure)`: 新構造が存在する場合、旧キーが削除されることを確認
  - `should not prune legacy Dropbox accessToken when options.dropbox.accessToken is missing`: 新構造が存在しない場合、旧キーが保持されることを確認（後方互換性）
  - `should prune legacy Gmail keys when options.gmail has values, without touching dropbox legacy accessToken`: Gmailの旧キーが削除され、Dropboxの旧キーが影響を受けないことを確認

**学んだこと**:
- **自動クリーンアップの重要性**: 手動削除に依存せず、保存時に自動的にクリーンアップすることで、設定の一貫性を保つ
- **後方互換性の維持**: 新構造の値が空の場合は旧キーを保持することで、移行中の設定を保護
- **テストの重要性**: ユニットテストを追加することで、自動削除ロジックの動作を確認し、回帰を防止
- **段階的な移行**: 新構造への移行は段階的に行い、保存時に自動的に旧キーを削除することで、移行を促進

**解決状況**: ✅ **解決完了**（2026-01-24）

**関連ファイル**:
- `apps/api/src/services/backup/backup-config.loader.ts`（`pruneLegacyKeysOnSave()`メソッド追加、`save()`メソッド修正）
- `apps/api/src/services/backup/__tests__/backup-config.loader.test.ts`（ユニットテスト追加）

**検証結果**:
- ✅ ローカルテスト成功（lint、ビルド、テストすべて通過）
- ✅ CI成功（GitHub Actions CIが成功）
- ✅ デプロイ完了（Pi5にデプロイ済み）
- ✅ 実機検証完了:
  - デプロイ前: ヘルスチェックで警告が表示されていた（`"status":"warning","issues":[...]`）
  - デプロイ後: `BackupConfigLoader.load()`と`BackupConfigLoader.save()`を実行
  - 検証: ヘルスチェックで警告が解消された（`"status":"healthy","issues":[]`）
  - 確認: `backup.json`から旧キー（`accessToken`）が削除され、新構造（`options.dropbox.accessToken`）のみが残っていることを確認

**関連ナレッジ**:
- KB-148: backup.jsonの衝突・ドリフト検出の自動化（新構造の導入）
- KB-168: 旧キーと新構造の衝突問題と解決方法（手動削除方法）

**再発防止策**:
- `BackupConfigLoader.save()`で保存時に自動的に旧キーを削除する機能を実装
- ユニットテストを追加して、自動削除ロジックの動作を確認
- 後方互換性を維持し、新構造の値が空の場合は旧キーを保持
- ヘルスチェック機能（KB-148）により、設定の問題を早期に検出できる

---

## KB-197: Dropbox選択削除（purge-selective）がDBバックアップを検出できない（パス正規化の不整合）

**発生日**: 2026-01-24

**事象**:
- `POST /api/backup/dropbox/purge-selective` の `dryRun` 実行で、DBバックアップが存在するはずなのに「No database backups found...」で中断した。

**症状**:
- APIが `400` を返す（安全策により全削除を避けるため中断）

**調査過程**（抜粋）:
1. **仮説1**: DropboxにDBバックアップが無い → REJECTED（履歴やlist結果から存在）
2. **仮説2**: list結果の`path`形式が想定と異なる → CONFIRMED（`/backups/database/...` のような完全パスが返る）
3. **仮説3**: パス正規化が非冪等で `/backups/backups/...` を作る → CONFIRMED（`normalizePath`の扱いが原因）

**根本原因**:
- DBバックアップ判定が `database/` の相対パス前提になっていた一方、Dropboxのlistは `/backups/database/...` のような完全パスを返し得た。
- さらに、Dropbox側のパス正規化が「既に`basePath`を含むパス」入力に対して冪等ではなく、二重に`/backups`を付与し得た。

**解決方法**（最小修正）:
- `DropboxStorageProvider.normalizePath()` を冪等にし、`/backups/...` を再度 `/backups/` 配下に連結しないよう修正。
- 選択削除計画関数 `planDropboxSelectivePurge()` において、DB判定専用の正規化を導入し、`/backups/database/...` と `database/...` の両方をDBバックアップとして判定可能にした。
- ユニットテストで `/backups/database/...` をDBバックアップとして扱えることを追加検証。

**解決状況**: ✅ **解決済み**（2026-01-24）

**関連ファイル**:
- `apps/api/src/services/backup/storage/dropbox-storage.provider.ts`（`normalizePath`の冪等化）
- `apps/api/src/services/backup/dropbox-backup-maintenance.ts`（DB判定用の正規化追加）
- `apps/api/src/services/backup/__tests__/dropbox-backup-maintenance.test.ts`（テスト追加）
- `apps/api/src/routes/backup.ts`（`POST /backup/dropbox/purge-selective`）

**関連ドキュメント**:
- `docs/api/backup.md`（DropboxメンテナンスAPI）
- `docs/guides/backup-configuration.md`（パス形式の注意）

**再発防止策**:
- 外部ストレージの`path`形式（相対/絶対）の混在を前提にし、判定・削除・復元は正規化を境界で統一する
- 破壊的APIは `dryRun` と強い確認テキストを必須にし、DBバックアップが検出できない場合は中断する（安全策）

---

## KB-198: retention.maxBackupsがdays無しだと自動削除が動かない（仕様と実装の差）

**発生日**: 2026-01-24

**事象**:
- `backup.json` の `retention.maxBackups` を設定しても、バックアップ数が増え続ける。

**症状**:
- 期待: `maxBackups` を超えたら古いバックアップが削除される
- 実際: 削除が走らない（ログにも削除が出ない）

**根本原因**:
- クリーンアップ処理の呼び出しが `retention.days` の有無でガードされており、`retention.maxBackups` のみを指定した場合にクリーンアップが実行されなかった。
- さらに手動バックアップ経路（`POST /api/backup/internal`）では、DB/CSVのバックアップパスを拡張子まで含めて一致判定しておらず、対象バックアップの絞り込みが外れて削除されないケースがあった。

**対策**:
- `retention.days` または `retention.maxBackups` のいずれかが設定されていればクリーンアップを実行するよう修正。
- DB/CSVバックアップの一致判定を拡張子（`.sql(.gz)` / `.csv`）まで含めた形に修正。

**解決状況**: ✅ **解決済み**（2026-02-08）

**関連ファイル**:
- `apps/api/src/services/backup/backup-scheduler.ts`（`cleanupOldBackups`）
- `apps/api/src/routes/backup.ts`（手動バックアップ後のクリーンアップ）

**関連ドキュメント**:
- `docs/api/backup.md`（保持期間設定の注意）
- `docs/guides/backup-configuration.md`（保持期間設定の注意）

---

## KB-199: Dropbox証明書ピニング検証失敗によるバックアップ500エラー

**現行の方針（2026-11-09 以降）**

葉証明書の固定を廃止し、Node標準のCA検証（`rejectUnauthorized: true`）と既定のホスト名検証を使用する。`minVersion: 'TLSv1.2'` によりTLS 1.2以上（TLS 1.3を含む）を許可する。
証明書更新のたびにバックアップが停止してきたため、指紋の固定リストによる検証を終了した。2026-11には中間CAが `DigiCert TLS RSA SHA256 2020 CA1` から `DigiCert G5 TLS ECC SHA384 2021 CA1` へ、上位も `DigiCert TLS ECC P384 Root G5`（`DigiCert Global Root G3` による相互署名）へ変わったため、中間CA・ルートの固定でも同様に停止する。バックアップは送信前に暗号化済みである。
信頼するCA一覧はNodeの更新に含まれるため、APIイメージのNodeを古いまま放置しない。

以下は過去の障害と対処の履歴であり、指紋追加の手順は現在使用しない。

**発生日**: 2026-01-28

**事象**:
- 1/28 JSTの自動バックアップが失敗（500エラー）
- 手動バックアップも2回失敗（同じ500エラー）
- エラーメッセージ: `Request failed with status code 500`

**症状**:
- バックアップ実行時に `Certificate pinning failed for content.dropboxapi.com` エラーが発生
- 実際の証明書フィンガープリント: `sha256/32:35:05:53:62:94:68:BE:49:A2:78:0A:A0:B0:C0:B8:D5:E7:47:4B:AC:6C:B4:4D:B1:28:E1:26:1B:F8:A9:91`
- 期待値リストに含まれていないため、証明書ピニング検証が失敗

**調査過程**:
1. **仮説1**: トークンリフレッシュが効いていない → REJECTED（トークンリフレッシュは401エラー時のみ発動、500エラーでは発動しない）
2. **仮説2**: Dropbox API側の500エラー → REJECTED（エラーメッセージから証明書ピニング失敗と判明）
3. **仮説3**: Dropboxが証明書を更新した → CONFIRMED（2026-01-28に証明書が更新され、新しいフィンガープリントが期待値リストに含まれていなかった）

**根本原因**:
- Dropboxが2026-01-28に`content.dropboxapi.com`の証明書を更新した
- 証明書ピニングの期待値リスト（`DROPBOX_CERTIFICATE_FINGERPRINTS`）に新しい証明書フィンガープリントが含まれていなかった
- 証明書ピニング検証が失敗し、TLS接続が拒否された

**解決方法**:
- `apps/api/src/services/backup/storage/dropbox-cert-pinning.ts`の`DROPBOX_CERTIFICATE_FINGERPRINTS`配列に新しい証明書フィンガープリントを追加:
  - `sha256/32350553629468be49a2780aa0b0c0b8d5e7474bac6cb44db128e1261bf8a991`（content.dropboxapi.com、2026-01-28確認）
- Pi5でAPIコンテナを再ビルド・再起動して修正を反映

**解決状況**: ✅ **解決済み・実機検証完了**（2026-01-28）
- 修正後、Pi5でAPIコンテナを再ビルド・再起動
- 手動バックアップを実行し、成功を確認（証明書ピニング検証が正常に通過）

**再発事例（2026-02-16）**:
- **事象**: 2/10以降、Dropboxバックアップが全て失敗（500エラー）
- **症状**: 証明書ピニング検証失敗（KB-199と同様の問題）
- **調査過程**:
  1. **仮説1**: トークンリフレッシュの問題 → REJECTED（トークンリフレッシュはHTTPリクエスト成立後に発動するが、証明書ピニング失敗はTLSハンドシェイク段階で発生するため到達しない）
  2. **仮説2**: Dropbox API側の障害 → REJECTED（エラーメッセージから証明書ピニング失敗と判明）
  3. **仮説3**: Dropboxが証明書を再更新した → CONFIRMED（2026-02-16時点で取得した証明書フィンガープリントが期待値リストに含まれていなかった）
- **根本原因**: Dropboxが2026-02-10前後に`api.dropboxapi.com`、`content.dropboxapi.com`、`notify.dropboxapi.com`の証明書を更新した
- **解決方法**:
  - `apps/api/src/services/backup/storage/dropbox-cert-pinning.ts`の`DROPBOX_CERTIFICATE_FINGERPRINTS`配列に新しい証明書フィンガープリントを追加:
    - `sha256/aa0e37dc4382850e07897e7c63be2dc6622d2fc4e7674d1aa70610448748f40a`（api.dropboxapi.com、2026-02-16確認）
    - `sha256/2b2ffab566b828495e4a0c8cd8f477cc13d308209fd55169f15c933687868dd1`（content.dropboxapi.com、2026-02-16確認）
    - `sha256/118d3ebeae3bf03eed53227bb933efc2fb8857c7e2a679e12ec62c14fe5f874c`（notify.dropboxapi.com、2026-02-16確認）
  - CI成功後、Pi5へデプロイ（`scripts/update-all-clients.sh main infrastructure/ansible/inventory.yml --limit "server"`）
- **解決状況**: ✅ **解決済み・実機検証完了**（2026-02-16）
  - コミット: `87c7303` - `fix(backup): update Dropbox certificate fingerprints for 2026-02-16`
  - CI成功（Run ID: `22046681555`）
  - デプロイ成功（Run ID: `20260216-105415-23252`）
  - 実機検証: 正常動作を確認

**再発事例（2026-11-05）**:
- **事象**: 2026-11-05（UTC）以降、Dropbox へのバックアップ送信がすべて失敗した。最後の成功は 2026-11-04 19:05 UTC。Pi5 内のバックアップは取れていた。
- **症状**: `Upload from file failed` の原因が `Certificate pinning failed for content.dropboxapi.com`。Pi5 の API ログの `actual` 指紋は、手元で取得した新しい証明書と一致した。
- **根本原因**: Dropbox が `api` / `content` の証明書を 2026-11-05 00:00 UTC 発行のものに更新した（`notify` は 2026-10-01 発行）。今回は発行元の中間 CA も `DigiCert G5 TLS ECC SHA384 2021 CA1` に変わったため、中間 CA で固定していても防げなかった。
- **切り分け**: 同時期に進めていた Dropbox アプリの移行とは無関係。失敗は TLS 接続の段階で起き、トークンの更新や認証には届いていない。
- **解決方法**: `DROPBOX_CERTIFICATE_FINGERPRINTS` に 2026-11-09 確認の指紋を3件追加し、`dropbox-cert-pinning.test.ts` で受け入れと拒否を確かめる。
- **見直しの論点**: 葉証明書の固定は、Dropbox の証明書更新（おおむね数か月ごと）のたびに外部バックアップを止める。2025-01・2026-01・2026-02・2026-06・2026-11 と繰り返している。固定のやり方を変えるかは別途判断する。

**関連ファイル**:
- `apps/api/src/services/backup/storage/dropbox-storage.provider.ts`（標準TLS検証とHTTPSエージェント設定）
- `apps/api/src/services/backup/storage/encrypted-storage.provider.ts`（送信前の暗号化）
- `apps/api/src/services/backup/storage/dropbox-cert-pinning.ts` と `__tests__/dropbox-cert-pinning.test.ts`（2026-11-09 に削除）
- `apps/api/scripts/get-dropbox-cert-fingerprint.ts`（2026-11-09 に削除）

**再発防止策**:
- 葉証明書・中間CA・ルートの固定リストを使用せず、標準のCA検証とホスト名検証を維持する
- APIイメージのNodeを更新し、信頼するCA一覧を保守する
- TLSエラー時はNodeの版とCA一覧、端末の時刻ずれを確認する。TLSハンドシェイク段階の失敗ではトークンリフレッシュは発動しない

**関連ナレッジ**:
- KB-020: バックアップ・リストア機能の実装
- KB-094: バックアップ履歴のファイル存在状態管理機能

---

## KB-200: 証明書ディレクトリのバックアップターゲット追加スクリプト作成とDockerコンテナ内実行時の注意点

（現行: 2026-09-30以降、証明書はDropboxのバックアップ対象にしないため、下記のスクリプトとPlaybookは使わない（[バックアップ設定ガイド](../../guides/backup-configuration.md#pi5本番の現在方針2026-09-30)）。本番APIはblue/green構成で`docker-compose.server.yml`の`api`は稼働していないため、稼働中スロットでのコマンド実行は`scripts/server/run-in-active-api.sh <command>`を使う。）

**問題**: 証明書ディレクトリ（`/app/host/certs`）のバックアップターゲットを追加する際、Dockerコンテナ内でスクリプトを実行する必要があるが、ファイルパスの扱いや実行方法に注意が必要だった。

**症状**:
- Pi5上で証明書ディレクトリのバックアップターゲットを追加しようとした
- スクリプトをDockerコンテナ内で実行する必要があるが、ファイルパスの扱いが複雑
- ホスト側の`/tmp`とコンテナ内の`/tmp`は別のボリュームのため、ファイルコピーに工夫が必要

**調査過程**:
1. **仮説1**: スクリプトをホスト側に配置して実行 → REJECTED（`BackupConfigLoader`はコンテナ内のパス（`/app/config/backup.json`）を参照するため、コンテナ内で実行が必要）
2. **仮説2**: スクリプトをコンテナ内に直接コピー → CONFIRMED（`docker compose exec`でコンテナ内にファイルをコピーして実行）

**根本原因**:
- `BackupConfigLoader`は環境変数`BACKUP_CONFIG_PATH`またはデフォルトで`/app/config/backup.json`を参照する
- このパスはDockerコンテナ内のパスであり、ホスト側から直接アクセスできない
- スクリプトは`BackupConfigLoader`を使用するため、コンテナ内で実行する必要がある
- Dockerコンテナのボリュームマウントにより、ホスト側の`/tmp`とコンテナ内の`/tmp`は別物

**解決方法**:
1. **スクリプトファイルの作成**: `scripts/server/add-cert-backup-target.mjs`を作成（ESMモジュールとして`.mjs`拡張子を使用）
2. **ファイルのコピー方法**:
   - ホスト側に`scp`でファイルをコピー: `scp script.mjs user@host:/tmp/script.mjs`
   - コンテナ内にコピー: `docker compose exec -T api sh -c 'cat > /app/scripts/server/script.mjs' < /tmp/script.mjs`
   - または、ホスト側のプロジェクトディレクトリにコピーしてから、コンテナ内のマウントされたパス経由でアクセス
3. **実行方法**:
   ```bash
   docker compose -f infrastructure/docker/docker-compose.server.yml exec -T api node /app/scripts/server/add-cert-backup-target.mjs
   ```

**実装詳細**:
- `scripts/server/add-cert-backup-target.mjs`: 証明書ディレクトリのバックアップターゲットを追加するNode.jsスクリプト
- `infrastructure/ansible/playbooks/add-cert-backup-target.yml`: Ansible Playbook（Macから実行可能）
- スクリプトは既存のターゲットをチェックし、既に存在する場合は追加をスキップ

**学んだこと**:
- Dockerコンテナ内で実行するスクリプトは、コンテナ内のパスを参照する必要がある
- ホスト側とコンテナ内のファイルシステムは分離されているため、ファイルコピー方法に注意が必要
- `docker compose exec`の`-T`オプションで標準入出力を無効化し、パイプ経由でファイルをコピーできる
- ESMモジュールとして実行する場合は`.mjs`拡張子を使用する必要がある

**解決状況**: ✅ **解決済み**（2026-02-08）
- スクリプトを作成し、Pi5上で実行して既存設定を確認
- 既に証明書ディレクトリのバックアップターゲットが存在することを確認（設定は既存のまま維持）

**関連ファイル**:
- `scripts/server/add-cert-backup-target.mjs`（証明書ディレクトリのバックアップターゲット追加スクリプト）
- `infrastructure/ansible/playbooks/add-cert-backup-target.yml`（Ansible Playbook）
- `docs/guides/backup-configuration.md`（バックアップ設定ガイド、追加方法を記載）

**再発防止策**:
- スクリプトの実行方法をドキュメント化（`docs/guides/backup-configuration.md`）
- Ansible Playbookを作成し、Macから実行可能にした
- スクリプトは既存のターゲットをチェックし、重複追加を防止

**関連ナレッジ**:
- KB-144: バックアップ手動実行時の500エラー（client-directory kind追加とbackup.json正規化）
- KB-165: Dropboxからのbackup.json復元方法
- KB-166: Gmail OAuth設定の復元方法

---

## KB-201: 手動backup.shがGmail uploadに落ちる問題とDropbox容量不足の切り分け

**発生日**: 2026-06-26

**事象**:
- Pi5で `./scripts/server/backup.sh` を実行すると、ローカルDB/写真バックアップは作成されたが、API経由バックアップが失敗した。
- エラー: `Backup failed on all providers: local: GmailStorageProvider does not support upload. Gmail is read-only.`
- 定期バックアップ履歴では、Dropbox provider が選ばれているが `Response failed with a 409 code` で失敗していた。

**根本原因**:
1. 実機 `backup.json` は `storage.provider: gmail` だが、backup target 個別には `storage.provider: dropbox` が設定されていた。Gmail はCSV/要領書取り込み用で、backup upload 用 provider ではない。
2. `backup.sh` は Docker Compose から取得した `postgresql://...@db:5432/borrow_return` を `/api/backup/internal` に渡していた。一方、`backup.json` の database target は `postgresql://...@localhost:5432/borrow_return` だったため、完全一致検索に失敗し target 個別の Dropbox 設定に乗れなかった。
3. target が見つからない場合、`resolveBackupProviders()` は `local` にフォールバックしていたが、実体生成では global `storage.provider: gmail` を見て `GmailStorageProvider` を作っていたため、履歴上は `local`、実体は Gmail という不整合が起きた。
4. Dropbox側の 409 は token 失効ではなく容量不足だった。Dropbox API 直接検証で `path/insufficient_space` を確認したが、既存実装は SDK エラーを `Response failed with a 409 code` に丸めていたため、容量不足リカバリが発火していなかった。
5. 2026-06-26時点で `api.dropboxapi.com` と `notify.dropboxapi.com` の証明書 fingerprint も更新されており、証明書 pin の追加が必要だった。
6. API経由のDB backupはファイル名が`.sql.gz`でも実体は未圧縮SQLで、2GB Dropboxのほぼ全容量を1世代で使っていた。
7. `backup.sh` は `backup.json` で `image:photo-storage` が disabled でも写真API backupを明示実行していたため、Dropbox容量保護の設定が効かなかった。

**対策**:
- `backup.sh` は API 実行時、`backup.json` の database target source を優先して送る。
- `backup.sh` は `backup.json` で disabled の写真 target をAPI/Dropboxへ送らず、必要な場合はローカルtarのみ作成する。
- API側の target 解決は、database URL の host が異なってもDB名が同じなら同一 target とみなす。
- backup upload 経路では `resolveBackupProviders()` が返した `local/dropbox` を明示して `StorageProviderFactory.createFromTarget()` を呼び、global `gmail` から Gmail provider を生成しない。
- API経由DB backupは `pg_dump` stdout を `gzip` して `.sql.gz` として保存・アップロードする。
- gzip済みDB backupもrestoreできるよう、DB restore入力でgzipを自動展開する。
- `/api/backup/internal` でもbackup後cleanupを呼び、`backup.sh` 経由でもtarget retentionを適用する。
- Dropbox upload 失敗時は `error_summary` / tag を Error message に含め、`path/insufficient_space` を容量不足リカバリへ渡す。
- 2026-06-26確認分の Dropbox 証明書 fingerprint を追加する。
- 復旧必須の永続・一次ファイル（部品測定図面、計測機器ジャンル画像、パレット加工機イラスト、PDF本体）をDropboxバックアップ対象に追加する。
- バックアップ履歴の`backupPath`に実体パスを保存し、過去履歴も`summary.path`から補正する。

**確認コマンド例（秘密値は出さない）**:
```bash
ssh <Pi5 のユーザー名>@<Pi5 の Tailscale IP> 'jq '\''def redact_source: if type == "string" then sub("://[^/@]*@"; "://***:***@") else . end; {storageProvider:.storage.provider, hasDropbox:(.storage.options.dropbox? != null), hasGmail:(.storage.options.gmail? != null), targets:[.targets[]? | {kind, source:(.source|redact_source), enabled, storageProvider:.storage.provider}]}'\'' /opt/RaspberryPiSystem_002/config/backup.json'
```

**実機検証結果**（2026-06-26）:
- `csv:employees` の内部バックアップで Gmail 誤選択が止まり、Dropbox provider が選ばれること、409 の詳細が `path/insufficient_space` として履歴に記録されることを確認。
- Dropbox APIで古いDBバックアップ2件を削除し、該当履歴を`fileStatus=DELETED`へ更新。
  - `/backups/database/2026-05-25T19-05-00-721Z/borrow_return.sql.gz`
  - `/backups/database/2026-05-28T19-05-00-241Z/borrow_return.sql.gz`
- DB内部バックアップを再実行し、未圧縮状態ではDropbox uploadが成功しても2GBをほぼ使い切ることを確認。
  - `storageProvider=dropbox`
  - `status=COMPLETED`
  - `summaryPath=database/2026-06-26T05-43-16-604Z-codex-db-verify-20260626/borrow_return.sql.gz`
  - `sizeBytes=2080544037`
- DB gzip対応後、`backup.sh` 経由でDropbox uploadが成功することを確認。
  - `summaryPath=database/2026-06-26T06-16-57-694Z-backup-20260626_151657/borrow_return.sql.gz`
  - `sizeBytes=285175935`
  - 未圧縮時の約2.08GBから約285MBへ圧縮された。
- `backup.json` はDB retentionを `maxBackups: 5` に変更し、`image:photo-storage` は disabled を維持。
- 誤って作成された検証用/写真用Dropboxバックアップは削除し、履歴は`fileStatus=DELETED`へ更新。
- 最終Dropbox使用量は `287303454 / 2147483648 bytes`、残りは `1860180194 bytes`。DB gzip 1世代あたり約285MBのため、2GB DropboxでもDB 5世代 + 復旧必須ファイルを保持可能。
- 追加調査で、実装後に増えた永続・一次ファイル群が一部未登録であることを確認し、以下を`directory`ターゲットとして追加。
  - `/app/storage/part-measurement-drawings`（`maxBackups: 4`）
  - `/app/storage/measuring-instrument-genres`（`maxBackups: 4`）
  - `/app/storage/pallet-machine-illustrations`（`maxBackups: 4`）
  - `/app/storage/pdfs`（`maxBackups: 2`）
- 追加4対象の手動Dropboxバックアップを実機確認。
  - `part-measurement-drawings`: `3107983` bytes
  - `measuring-instrument-genres`: `1275911` bytes
  - `pallet-machine-illustrations`: `2717979` bytes
  - `pdfs`: `78949162` bytes
- `GET /api/backup/config/health/internal` は `healthy`、Dropbox使用量は `374630400 / 2147483648 bytes`、残り `1772853248 bytes` を確認。
- `raspi4-sessaku-01` は本番PiからTailscale上で未到達、かつ本番inventory未反映のため、バックアップ対象には未追加。到達可能化とinventory反映後に client-file/client-directory ターゲットを追加する。

**解決状況**: ✅ **解決済み**（2026-06-26）。Gmail upload誤選択、Dropbox 409詳細化、DB gzip化、internal cleanup、写真除外、復旧必須ファイル群のDropbox退避、2GB DropboxでのDB gzip + 必須ファイル保持を実機確認済み。

<a id="backup-restore-20260712"></a>

### 2026-07-12 フォローアップ（2GB再枯渇とキオスク対象の補完）
- `directory` / `file` ターゲットは、保存時には `DirectoryBackupTarget` / `FileBackupTarget` の `info.source`（basename）をファイル名に使う一方、通常クリーンアップは設定の絶対パスで末尾一致していた。このため保持数・保持日数を超えた世代が削除対象にならず、Dropbox使用量が増え続けた。
- 通常クリーンアップのターゲット識別を、バックアップパス生成と同じ `BackupTargetFactory.createFromConfig(...).info.source` に統一した。絶対パスの `directory` / `file` に対する回帰テストを追加した。修正は [PR #990](https://github.com/denkoushi/RaspberryPiSystem_002/pull/990)（`fe15d5f6`）でCI全成功後に本番反映した。
- `/app/storage/pdfs` は中核機能の稼働に必須ではなく、1世代約79MBと容量影響が大きいため、2GB Dropboxの推奨カタログから除外した。本番設定でも `enabled: false` とし、既存PDFバックアップは最新1世代を残して旧7世代（約552.6MB）を削除した。PDFを必要とする場合は再投入、ローカル媒体、または別ストレージで保護する。
- `raspi4-sessaku-01` で不足していた次の4対象を本番設定へ追加した。各対象は日次（`0 2 * * *`）、Dropbox、保持14日・最大4世代である。
  - `client-file`: `raspi4-sessaku-01:/opt/RaspberryPiSystem_002/clients/nfc-agent/.env`
  - `client-directory`: `raspi4-sessaku-01:/home/raspi4-sessaku-01/.ssh`
  - `client-directory`: `raspi4-sessaku-01:/var/lib/tailscale`
  - `client-file`: `raspi4-sessaku-01:/etc/raspi-status-agent.conf`
- 4対象は実機からDropboxへの手動バックアップで `COMPLETED` を確認した（336B、326B、9,676B、1,251B）。`GET /api/backup/config/health/internal` は `healthy`、警告0件となった。
- Dropbox使用量はPDF旧世代削除前の100.85%（2,165,728,376 / 2,147,483,648B）から、検証後75.12%（1,613,095,831 / 2,147,483,648B）へ低下し、約534MBの空きを確保した。
- 標準ローリングデプロイ Run ID `20260712-114859-6ddcc1` はPi5 stable、Pi4全5台・Pi3の全端末成功、メンテナンス解除まで確認した。

**残課題**:
- 手動バックアップ後の保持整理はDropbox全件走査を行うため、既存387ファイルの状態では完了まで約6分以上かかった。転送自体は成功するが、同時刻に対象が集中すると遅延し得るため、一覧APIのページング／一括走査とスケジュール分散を別課題として検討する。

**関連ファイル**:
- `scripts/server/backup.sh`
- `apps/api/src/routes/backup/execution.ts`
- `apps/api/src/services/backup/backup-execution.service.ts`
- `apps/api/src/services/backup/backup-history.service.ts`
- `apps/api/src/services/backup/backup-recommended-targets.catalog.ts`
- `apps/api/src/services/backup/targets/database-backup.target.ts`
- `apps/api/src/services/backup/backup-verifier.ts`
- `apps/api/src/services/backup/storage/dropbox-storage.provider.ts`
- `apps/api/src/services/backup/storage/dropbox-cert-pinning.ts`

**関連ナレッジ**:
- KB-146: Gmail OAuthがDropboxトークンを上書きし、Dropboxバックアップが失敗する
- KB-147: backup.jsonのprovider別名前空間化
- KB-195: Dropbox 409 Conflictエラー
- KB-199: Dropbox証明書ピニング検証失敗によるバックアップ500エラー

---
