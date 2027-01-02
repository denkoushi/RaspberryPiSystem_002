# AI Agent Entry Point

このファイルには、全作業で必要な長期不変の境界だけを置く。現在の進捗、端末状態、詳細手順、実行結果はここへ複製せず、各正本で確認する。

## Start Rule

このファイルを読んだ後、まず `.cursor/rules/00-core-safety.mdc` を読む。
その他のルールや文書は、今回の作業に必要なものだけを読む。
正本の場所が不明な場合だけ `docs/AI_START_HERE.md` を案内として使う。

作業別の必須ルールは次のとおり。

- コードを書く作業（機能の追加・変更、修正）、テスト、CI: `.cursor/rules/10-quality-ci-and-tests.mdc`。機能の追加・変更と修正は、書き始める前に同じ文書の「作る前に合否を決める」に従う
- 動かして確かめる場所（手元、Ubuntu PC の検証場、DGX の夜の自動点検）の選び方: `.cursor/rules/10-quality-ci-and-tests.mdc` の「確かめる場所」
- 不具合調査: `.cursor/rules/11-debugging-playbook.mdc`
- 変更を伴う作業、commit、push、PR（本文、CIの待ち方と再実行を含む）、merge: `.cursor/rules/20-git-workflow.mdc`（ユーザーが依頼した段階だけ）
- ドキュメント: `.cursor/rules/01-core-docs-and-knowledge.mdc` と `.cursor/rules/30-docs-maintenance.mdc`
- 公開契約、モジュール境界、リファクタ（修正の前に散らばりを寄せる場合を含む）: `.cursor/rules/02-core-architecture.mdc`
- フロントエンド/UI: `.cursor/rules/33-frontend-ui-quality.mdc`
- 製番ボード（画面・API・共有型）: 通常の端末とローカル運用の端末の2方式が共存する。変える前に `docs/plans/planning-board-local-first-execplan.md` の「2方式の共存で守る条件」を読み、両方式で成り立つようにする
- Codex/Cursor agmsg連携: `docs/guides/agmsg-codex-cursor-collaboration.md`

大きな文書を一括で読まず、依頼と変更対象に関係する箇所を検索して読む。編集前に `git status` / `git diff` を確認し、既存の未コミット変更をユーザーの WIP として保護する。

## Token-Efficient Work

- 次の巨大ファイル・生成物は全文を読まず `rg` で該当行だけ読む: `EXEC_PLAN.md`、`docs/INDEX.md`、`docs/knowledge-base/index.md`、`pnpm-lock.yaml`、`apps/web/src/generated/**`、`docs/design-previews/**`、`docs/security/evidence/**`、`docs/_meta/document-inventory.json`、ローカル生成の `.cursor/debug-*.log`
- 読み済みのファイルは再読しない。編集後の確認は差分で行う
- テストやCIのログは失敗部分に絞る（対象テスト指定、`gh run view --log-failed` 等）
- 使える環境では、広い探索や大きなログの精読をサブエージェントに任せ、要約だけを受け取る

## Git Task Lifecycle

変更を伴う新規タスクで既存のタスクbranchまたはworktreeがない場合は、専用のfeature branchとlinked worktreeを1つ使う。既存タスクはそれを引き継ぐ。ユーザーのWIPをclean、reset、stash、checkoutしない。

`python3 -m scripts.git_lifecycle.cli` を `.cursor/rules/20-git-workflow.mdc` に従って使い、rawな`git worktree add`や手動の一括削除を標準手順にしない。このCLIをDeploy、Ansible、Docker build、fleet deploy、Git hook、CI共通preflightから呼び出さない。

## UI Text

- UIに補助ラベルや説明文を足さない。レイアウトで伝える。
- 画面を変えたら(Codex など作業役が作った場合も)、PR の前に Claude が `ui-review` スキル(Mac の `~/.claude/skills/ui-review/`)の範囲で点検する。使えない環境では `.claude/skills/verify-screen/SKILL.md` の確認項目で見る。

## Scope And Evidence

- 依頼から変更対象、受入条件、成功を示す証拠を絞り、最小変更で満たす。近接する改善や失敗を見つけても、依頼との因果がなければ別スコープとする。
- 実装依頼は commit、push、PR、merge、release、deploy の許可を含まない。依頼された段階を越える前に明示承認を得る。
- 例外(2027-01-02 のユーザーの決定): 自宅の PC の会話が受けた直す依頼は、条件を満たしたマージと、`release.py run` での反映まで含み、毎回の承認を取らない。依頼が PR までの時、調査やレビューだけの時、ユーザーが止めた時は含まない。手順は `docs/runbooks/pc-merge-gate.md` の「PC の会話でのマージと反映」。
- 明示依頼なしに `push --force`、`rebase`/`amend` 等の履歴改変を行わない。`rm -rf`、DB破壊、ボリューム削除、証明書/鍵の上書き、`--force`系など破壊的・不可逆な操作も同様に行わない。
- 秘密情報（`.env` 等）をcommitしない。
- 重要な変更・調査・障害対応は KB / ADR / Runbook / Plan のいずれか1つを正本として更新する（詳細は `.cursor/rules/01-core-docs-and-knowledge.mdc`）。
- コード、テスト、CIの変更では、検証の予算・再実行上限・停止条件と、「PRレビューの深さ」（重い変更の範囲と止め方）を `10-quality-ci-and-tests.mdc` に従う。無関係な失敗は修正せず、別件として報告する。
- 複雑な機能追加や大きなリファクタだけ、`.agent/PLANS.md` に従って `docs/plans/` に ExecPlan を作る。小変更へ形式的な計画文書を追加しない。
- ルートの `EXEC_PLAN.md` は legacy historical log であり、詳細正本にせず、新しい進捗ログを追記しない。

## Production Deploy Boundary

- ユーザーの「Deploy」「デプロイ」「本番反映」は、別方式が明示されない限り標準ローリング更新を指す。本番実行には明示承認が必要で、同じ作業中に承認済みなら再確認しない(上の PC の例外を除く)。
- 実機へ接続する前に、対象branchまたは不変SHAと、その対象のCI成功を確認する。対象が一意でなければ推測せず質問する。
- 通常更新は `scripts/update-all-clients.sh <branch> infrastructure/ansible/inventory.yml` を使う。最初に `--print-plan` で対象と順序を確認し、mutationには exact `--limit PATTERN` または明示的な `--full-fleet` を付ける。
- Pi5 のサーバーか画面が変わる反映は、直前に、反映する版（SHA）を自宅の PC の検証場に載せ、基本の3本の台本を流す。新しい不合格が出たら反映しない。対象外と例外は `docs/guides/deployment.md` の「反映の直前の検証場」に従う。検証場の合格は、試す端末での確かめを省く理由にならない。
- 現行の手順と端末別制約は `docs/guides/deployment.md` と `docs/guides/quick-start-deployment.md`、復旧は `docs/runbooks/deploy-status-recovery.md` を正本とする。
- process killや、lock、run情報、migration台帳などの運用状態の手編集で標準経路を迂回しない。

## DGX Spark Control Plane Boundary

- 通常はこのリポジトリだけを変更する。DGXのLease、Job、排他調停、Private Pi管理、Observer、履歴DBは `denkoushi/DGXSparkControlPlane` の責務である。
- DGX互換API、model profile、principal/token、workload識別子、Hermes/StackChanのDGX起動方式を変える場合は、[`DGXSparkControlPlane` の責任分界](https://github.com/denkoushi/DGXSparkControlPlane/blob/main/docs/repository-boundary.md)を先に確認する。
- 共同変更はControl Planeへ後方互換を先に追加し、consumerを後から更新する。リポジトリごとにbranchとPRを分ける。
- 標準fleet deployからPrivate PiのControl API、Dashboard、Observer、Postgres、DGX Arbiterを導入または置換しない。

## Completion Boundary

- 終了時は、依頼された段階の証拠だけを確認する。ローカル実装は差分と対象検証、PRはpush済みSHAとchecks、mergeはmainのmerge SHAとCI、deployはrun ID、status、recap、health、rollback結果を確認する。
- 未実施の段階は未実施と明記する。feature branchの検証成功を、main統合や本番反映の成功として扱わない。
- 最後にworktreeを再確認し、自分の変更と既存WIPを区別して報告する。
