# Expiry Ledger（期限台帳）

## Review

- 台帳と通知の持ち主は Claude/Codex。年次点検は毎年12月(2026-12-11 決定)。期限の通知はユーザー本人が受け取り、届け先はキオスクのフローティングチャット(2026-12-11 決定)。
- 年次点検では期限と手順書を確認し、次に見る日を更新する。期限がまだ分からず人が画面で見れば分かる行は、年次点検を待たず近い月を次に見る日にする。
- 「10種類の外」の行は、計画書の優先2aの10種類に無いが期限切れや紛失で止まるもの（2026-12-11 の棚卸しで追加）。「未確認」は参照した記録で確定できない値を示す。Tailscale の次に見る日は、計画書に記録された期限の30日前を初回確認日とした。

## Ledger

| 種類 | 期限の日 | 次に見る日 | 持ち主 | 替え方の手順書 | 出どころ |
| --- | --- | --- | --- | --- | --- |
| ソフトの EOL | Node.js 24 は 2028-04-30。PostgreSQL 18（本番移行時 18.6）は 2030-11-14。Python 3.13 は 2029-10（日は未確認）。Debian 13 は通常保守 2028-08-09、LTS 2030-06-30。Caddy 2.11.4 は未確認。React Router 6 は公式の保守の対象外（`apps/web`、7 への版上げは別計画）。`@types/node` は 20 のまま（`apps/api`、`packages/kiosk-sop-core`。動いているのは Node 24）。ansible-core 2.19 は上流の保守が 2026-11 に終了（CI は PyPI 版で固定、Pi5 は Debian 13 の apt 版なので Debian 13 の保守期間に従う）。寿命を未確認: alpine 3.24、golang、Playwright、TypeScript。 | 2027-12（年次点検） | Claude/Codex | [ソフトウェア保守期限に合わせた更新計画](../plans/software-support-upgrade-execplan.md)、[PostgreSQL 移行](postgres-15-to-18-upgrade.md)。Pi の OS メジャー更新手順は未確認。 | [公式の期限・実測を収録した計画書](../plans/ten-year-prevention-lifecycle-execplan.md)、[Node/Debian の API ベース](../../infrastructure/docker/Dockerfile.api)、[Python のエージェントベース](../../infrastructure/docker/Dockerfile.nfc-agent)、[Caddy のビルド](../../infrastructure/docker/Dockerfile.web) |
| 機械の生産終了 | 生産保証は Pi5 が 2036-01、Pi4 Model B が 2034-01、Pi3 Model A+ が 2030-01 まで。実際の終了日と周辺機器の終了日は未確認。 | 2027-12（年次点検） | ユーザー（購入・現場交換）、Claude/Codex（情報確認） | [Pi4 予備機への差し替え](pi4-spare-swap.md)、[Pi5 復旧](google-drive-disaster-recovery.md)。Pi3・周辺機器の機種置換手順は未確認。 | [公式の生産保証・機種の実測を収録した計画書](../plans/ten-year-prevention-lifecycle-execplan.md)、[機種別の役割](device-model-roles.md) |
| 証明書 | Pi5 の自己署名 HTTPS 証明書は 2035-12-27（2026-11-17 実測）。替えるときは Mac の見張りの固定値 `PI5_WATCHDOG_CERT_SHA256` も同時に替える。 | 2027-12（年次点検）。定期監視は期限の30日前から通知。 | Claude/Codex | [HTTPS 証明書の生成・配置とクライアントの信頼設定](../guides/production-setup.md)、[Mac watchdog の固定値更新](mac-pi5-watchdog.md) | [2026-11-17 の実測](../plans/ten-year-prevention-lifecycle-execplan.md)、[Caddy gateway 設定](../../infrastructure/docker/Caddyfile.gateway.template) |
| Tailscale の鍵の期限の設定 | 実測対象10台すべて期限無効（`raspi4-assembly-01`、`raspi4-kensaku-02`、`raspi4-assembly-02` は 2026-12-11 に無効化し、`tailscale status --json` で `KeyExpiry` が無いことを確認）。 | 2027-12（年次点検）。新しい端末は追加時に無効化を確認する。 | ユーザー（設定操作）、Claude/Codex（確認） | [Tailscale ポリシー](../security/tailscale-policy.md)に沿って管理画面で対象機の Disable key expiry を設定。[期限切れからの復旧例](pi3-signage-tailscale-recovery.md) | [2026-11-17 の `KeyExpiry` 実測](../plans/ten-year-prevention-lifecycle-execplan.md) |
| OAuth の接続 | Gmail・Dropbox の再認可が必要になる日は未確認。 | 2027-12（年次点検） | Claude/Codex（手順・疎通確認）、ユーザー（アカウントで認可） | [外部連携台帳の Dropbox・Gmail 設定手順](../guides/external-integration-ledger.md) | [外部連携台帳のトークン管理](../guides/external-integration-ledger.md) |
| ghcr の資格情報 | 標準リリースの公開 OCI pull はレジストリ認証不要。個別の取得資格情報の有無・期限は未確認。 | 2027-12（年次点検） | Claude/Codex（配備経路の確認）。個別資格情報の持ち主は未確認。 | 個別資格情報の交換手順は未確認。[公開 artifact の取得・検証方式](../decisions/ADR-20260728-attested-arm64-release-artifact-promotion.md) | [リリース配備 ADR](../decisions/ADR-20260728-attested-arm64-release-artifact-promotion.md) |
| Android の署名鍵 | 配膳・閲覧アプリの署名証明書は 2056-10-13 まで（2026-12-11 に APK から `apksigner verify --print-certs-pem` で読んだ。Android Debug の鍵）。期限より、鍵が Mac の `~/.android/debug.keystore` 1つだけで、失うと上書き更新できなくなることが問題。控えの有無は未確認。 | 2027-01（控えの確認）、以後は年次点検 | Claude/Codex（配布手順）、鍵の控えはユーザー。 | [配膳アプリ README の「署名の鍵」](../../apps/android-haizen-shell/README.md)に従い同じ鍵を保管して更新。鍵を替える手順は未確認。 | [配膳アプリの自己更新計画](../plans/android-haizen-shell-self-update-execplan.md) |
| 外部サービス | 業務 LLM・Slack・Google Drive のサービス終了日や契約更新日は未確認。Google Drive の契約名義と現在の空き容量は未確認。 | 2027-12（年次点検）。Google Drive の空き容量は夜間バックアップで確認。 | Claude/Codex（接続・退避の確認）、契約は未決(ユーザー)。 | [業務 LLM 接続](dgx-system-prod-local-llm.md)、[Slack Webhook 再設定](../guides/slack-webhook-setup.md)、[Google Drive 退避先の設定・検証](google-drive-disaster-recovery.md) | [外部連携台帳](../guides/external-integration-ledger.md)、[Google Drive DR Runbook](google-drive-disaster-recovery.md) |
| 契約とドメイン | 対象契約・ドメインと更新日は未確認。 | 2027-12（年次点検） | 未決(ユーザー) | 未確認 | [計画書の観点4](../plans/ten-year-prevention-lifecycle-execplan.md) |
| GitHub の CI 用トークン（10種類の外） | `TORQUE_ADOPTION_TOKEN`（fine-grained。`.github/workflows/torque-adoption.yml`、`kiosk-sop-source-refresh.yml`）の期限は未確認。切れるとトルクの採用 PR と要領書の自動更新が止まる。 | 2027-01（ユーザーが GitHub の Fine-grained tokens 画面で期限を見て記入） | ユーザー（発行・更新）、Claude/Codex（記入） | GitHub で同じ権限のトークンを作り直し、リポジトリの Actions secrets を差し替える。 | ワークフローの secrets 参照 |
| Tailscale の新端末用の鍵（10種類の外） | `vault_tailscale_auth_key`（`infrastructure/ansible/roles/common/tasks/tailscale.yml`）。新しい端末を足すときだけ使う。この種類の鍵は最長90日で、保管中の値が使えるかは未確認。 | 端末を足す前に毎回 | ユーザー（管理画面で発行）、Claude/Codex（vault 更新の手順） | [Tailscale ポリシー](../security/tailscale-policy.md) | Ansible の変数参照 |
| Google Drive 退避先の認可（10種類の外） | rclone の認可（`/etc/raspi-google-drive-dr/`）の失効日は未確認。失効すると夜間バックアップの失敗通知（36時間）で気づく。 | 2027-12（年次点検） | ユーザー（アカウントで認可）、Claude/Codex（疎通確認） | [Google Drive DR Runbook](google-drive-disaster-recovery.md) | 同 Runbook |
| 期限の無い鍵の保管（10種類の外） | 期限は無い。失う・漏れるのが問題。restic のパスワード（紙の控え無し、パスワード管理ソフトのみ）、API のログイン用の鍵（`vault_api_jwt_*`）、Slack の通知先、業務 LLM の鍵。オフラインの控えは30日で知らせる（`scripts/google_drive_dr/offline-dr-copy-check.sh`）。 | 2027-12（年次点検で控えの所在を確認） | ユーザー（控えの保管）、Claude/Codex（差し替え手順） | [KB-416](../knowledge-base/KB-416-outside-intrusion-resilience-2026-10.md)、[Google Drive DR Runbook](google-drive-disaster-recovery.md) | KB-416 の Open Items |
| CI の実行環境 | `ubuntu-latest`、`ubuntu-24.04`、`ubuntu-24.04-arm` の切替・終了日は未確認。 | 2027-12（年次点検） | Claude/Codex | [CI workflow の `runs-on` とセットアップ設定](../../.github/workflows/ci.yml)、[ランナー切替時の対応事例](../plans/software-support-upgrade-execplan.md)。専用の交換手順書は未確認。 | [CI workflow](../../.github/workflows/ci.yml)、[計画書の観点1](../plans/ten-year-prevention-lifecycle-execplan.md) |

## Automated Checks

- Pi5 HTTPS は API の既存通知評価（5分間隔）で、gateway と同じホストディレクトリをマウントした `cert.pem` の終了時刻を読んで確認する。残り30日以下と期限切れを通知し、有効期限が30日を超える証明書を観測すると閉じる。API の標準ローリング更新で反映される。
- Google Drive は既存の夜間バックアップがアップロード前に取得する空き容量を使う。今回必要な容量と既存の予備容量の合計を下回ると通知し、次に必要量以上を観測すると閉じる。容量の取得に失敗したときは最後に判定できた状態を保持する。API の標準ローリング更新に加え、既存の [Google Drive DR 専用 playbook](google-drive-disaster-recovery.md) で runner の反映が必要。
- Pi の時刻ずれは未確認。現行の status-agent は基準時刻に対するずれを報告していない。
