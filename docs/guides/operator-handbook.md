---
title: 運用の決まり集(マージ・デプロイ・端末の落とし穴・見張り)
tags: [運用, マージ, デプロイ, 引き継ぎ]
audience: [運用者, 開発者, AI エージェント]
last-verified: 2026-12-11
related: [deployment.md, ci-troubleshooting.md, git-task-lifecycle.md, ai-handoff.md]
category: guides
update-frequency: medium
---

# 運用の決まり集

## この文書の目的

担当者や AI の種類が替わっても運用を続けられるよう、これまで特定の人の手元にしか無かった長く要る決まりを書く。各項目は「決まり」「理由」「詳しい文書」の順。すでにリポジトリに正本がある決まりは、本文を写さずリンクだけにしている。
毎週・毎月・毎年の定期作業の一覧は、10年計画の優先6(`docs/plans/ten-year-prevention-lifecycle-execplan.md`)で、この文書へ足していく。

## マージの決まり

### 全チェックが合格のときだけマージする

- 決まり: チェック一覧の全部が pass か skipping であることを確かめてからマージする。fail か pending が1つでもあれば止める。`gh pr checks --watch` が終わったこと、`mergeStateStatus` が UNSTABLE や MERGEABLE であることは、合格の証拠にならない。
- 決まり: head SHA のチェックの件数と状態を GitHub の API で数える方法も使える。件数が想定(Control Plane は9件)に届き、全部 completed かつ success / skipped / neutral のときだけ進める。ブランチを更新した直後はチェックがまだ登録されておらず、件数が足りないまま「失敗なし」に見えることがある。
- 理由: 失敗したチェックを見落としたまま Control Plane に入れて main を赤くし、DGX のデプロイを止めた例がある。
- 詳しい文書: `claude-review`(自宅の Ubuntu PC の自動レビュー係が付けるチェック)の扱いは `.cursor/rules/20-git-workflow.mdc` の「PRとCI」。必須チェックは [ci-branch-protection.md](./ci-branch-protection.md)。

### squash マージは件名と本文を必ず渡す

- 決まり: `gh pr merge <番号> --squash --subject "<PRの題>" --body "<短い要約>"` と書く。コミットが複数あるブランチでは、渡さないと最初のコミットの文言が main の題になる。
- 理由: main の履歴は人とリリースの道具が読む。履歴の書き換えは禁止なので、`wip` のような題が入ると直せない。

### チェックが1つも付かない PR は、まず競合を疑う

- 決まり: 数分たってもチェックが付かないときは、再 push、閉じて開き直す、PR の作り直しをする前に、`gh pr view <番号> --json mergeable` を見る。`CONFLICTING` なら `origin/main` をブランチに取り込んで push する。それでチェックは自動で始まる。
- 理由: 競合があると GitHub は `pull_request` の workflow を一切動かさない。「CI が起動しない」と探して時間を失いやすい。
- 補足: 実行が始まらないまま queued で止まったチェックは、取り消して流し直してよい。落ちたテストの再実行は別で、`.cursor/rules/10-quality-ci-and-tests.mdc` の上限に従う。
- 詳しい文書: [ci-troubleshooting.md](./ci-troubleshooting.md)。

### PR 本文の「Deploy impact」表で CI が落ちる値

表の検証は `.github/pull_request_template.md` と `scripts/ci/validate_deploy_impact.py` が正本で、事前検証は `.cursor/rules/20-git-workflow.mdc` に書いてある。よく落ちる点だけ、ここに足す。

- 決まり: 表は `<!-- deploy-impact:start -->` と `<!-- deploy-impact:end -->` の間に、9行すべて(最後は `Production verification`)入れる。テンプレートの表をそのままコピーして埋める。
- 決まり: 「選択」「記入」「ここに」「...」「<...>」を含むセルは、書き残しとみなされて落ちる(「選択肢」でも落ちた)。
- 決まり: `Risk` は既知の値だけ。文書だけの PR は `Risk` を `docs`、`Target machines` を `none`、`Changed surfaces` を `docs` とする(`none` は不可)。`Changed surfaces` も既知の値だけで、一覧は `scripts/ci/deploy_impact_contract.py` の `SURFACES`。
- 決まり: `Required files` などで `none` / `no` と書くときは、コロンのあとに理由を書く(例: `none: 文書だけで、配布する成果物はない`)。
- 決まり: 分類器が `unknown` と判定する変更(`.github/workflows/ci.yml`、`scripts/hermes-search/**`、`apps/api/` の追跡ファイル削除、分類表に無いパス)は、申告も `Risk` を `unknown`、`Target machines` を `pi3, pi4, pi5`、`Changed surfaces` に `unknown` を含める形にそろえる。実際の配布対象が違うなら `Required files` に書く。`Target machines` はカンマ区切りで、自由文は入れない。
- 理由: 少なく申告すると「申告不足」で落ち、CI を1周無駄にする。PR を作る前に手元で検証する。

### 反映待ちがあるあいだは、文書だけの PR をマージしない

- 決まり: コードの反映待ちがあるあいだ、文書だけの PR を main に入れない。反映が済んでからマージする。文書だけの PR には `claude-review` が付かないので、他の全チェック合格と `CLEAN` を確かめて手でマージする。
- 理由: 反映は main の先頭を使う。文書だけの先頭にはイメージ(release set)が作られず、反映できなくなる。
- 詳しい文書: [deployment.md](./deployment.md)、[deploy-status-recovery.md](../runbooks/deploy-status-recovery.md)(「docs-only head で release-set がない場合」)。

### 同時に動く作業の間で、マージを重ねない

- 決まり: 複数の会話・担当が並行して作業する。マージの前に、Pi5 で反映が動いていないか、印が付いていないかを確かめる。反映の準備中と反映中は、どの PR も(文書だけでも)マージしない。アプリの PR は、反映を始める会話がまとめて続けてマージし、全部の main CI の合格を待って1回で反映する([PC のマージの手順](../runbooks/pc-merge-gate.md)、2027-01-02 のユーザーの決定)。
- 決まり: 動いている反映の確認は、Pi5 で `systemctl list-units --no-legend --state=activating,running "raspi-standard-release-*"`。反映の終わりは `SubState` が `running` / `start` を離れたことで見る。成功後も `active (exited)` が残るので、`is-active` では判定できない。接続の方法は [mac-ssh-access.md](./mac-ssh-access.md)。
- 決まり: 担当が複数いて調整役(進捗の追跡役)がいるときは、マージと Pi5 への反映は調整役だけが行う(PC の会話では、反映を始める会話が行う)。担当は PR 番号、head SHA、DB を変えるときは移行の注意を渡して待つ。
- 決まり: torque-agent のソース(`Dockerfile.torque-agent` など)を変える PR の直後に、別の PR を続けてマージしない。その main CI が最後まで終わり、別の「採用 PR」が入るまで待つ。
- 決まり: main で動く確認用の workflow は CI、CodeQL、Secret scan、Torque Release Composition の4つ。待つ処理は、この4つに絞って数える(Dependabot の実行が同じコミットに付くと、いつまでも終わらない)。
- 理由: 反映は開始の数秒後に `origin/main` を取り直し、計画した SHA と違えば止まる(KB-409)。
- 補足: CI を手で起動した(`workflow_dispatch`)実行は、反映に使える release set を作らない(Pi4/Pi3 の成果物の公開と release-set は push のときだけ動く)。

### リポジトリの作業フォルダは、メインの checkout から作る

- 決まり: `python3 -m scripts.git_lifecycle.cli start ...` などは `cd ~/RaspberryPiSystem_002 &&` を付けて、メインの checkout の最新コードで動かす。古い作業フォルダから動かさない。作ったあと、worktree のパスが `lifecycle.worktreeRoot` に設定した外付け SSD の下にあるか見て、内蔵にできていたら報告する。
- 決まり: メインの checkout には、未追跡のファイルも置かず、checkout / merge / pull もしない(反映は main の先頭を使うため)。
- 理由: 外付けを使う設定を読む処理は古いコードに無く、容量の少ない内蔵ディスクに作られてしまう。
- 詳しい文書: [git-task-lifecycle.md](./git-task-lifecycle.md)。

## デプロイの前後の決まり

標準手順(`--print-plan` で対象と順序を確かめ、`--limit` か `--full-fleet` を付ける)は [deployment.md](./deployment.md) と [quick-start-deployment.md](./quick-start-deployment.md)、復旧は [deploy-status-recovery.md](../runbooks/deploy-status-recovery.md) が正本。ここにはその周りの決まりだけを書く。

### 反映の直前の確認

- 決まり: 反映の直前に次を確かめる。(1) Pi5 で反映が動いていない。(2) 対象 SHA の main の4つの workflow が全部成功。(3) 作業フォルダが `origin/main` と同じで、未コミットが無い。(4) `--print-plan` の `releaseSha`、`limit`、API と Web の image が対象 SHA と一致し、エラーが無い。(5) Google Drive の DR(夜の 21:30〜21:45 ごろ)が動いていない。1つでも外れたら反映せず止まる。
- 理由: 外れたまま進めると、途中で止まるか、意図しない SHA が入る。
- 補足: 夜の定期の Secret scan が失敗しても、反映を止める理由にはしない。

### 成果物が作られる範囲と、マージの順

- 決まり: 反映は、対象 SHA に必要な成果物がそろっていないと始まらない。main の先頭が API/Web だけの変更なら Pi3 のサイネージ成果物は無く、全台の反映は失敗する(`--print-plan` は通ることがある)。文書・CI・agent だけの先頭には API/Web のイメージが無く、`--print-plan` が「manifest unknown」で失敗する。必要な成果物を作るコミットが先頭になる順にマージする(文書・CI・agent だけの PR を先、API/Web の PR を最後)。API/Web だけの先頭では `--limit raspberrypi5` などに絞る。
- 決まり: Pi4 の起動部品・ブラウザ・status-agent を変える PR(`clients/` や Ansible に触れるもの)は、反映が全台済むまで次をマージしない。Pi5 の反映のあと、続けて Pi4 を `--limit` で反映する。バッチに入れるなら1件ずつにする。
- 理由: Pi4 の部品は先頭 SHA の release set に載ったときだけ配られる。別の PR が先頭に乗ると `pi4ReleaseFiles: skipped` になり、変更は届かない。標準の反映には古い SHA を選ぶ方法が無い。取り逃したら、Pi4 の agent に対応するパスを含む小さな追従 PR を出す。
- 詳しい文書: [deployment.md](./deployment.md)(Pi4 agent の保護と `--allow-agent-skip`)。

### Pi4 の部品は、その部品を使う全台に同じ回で入れる

- 決まり: Pi4 の常駐部品(torque-agent など)の更新は、inventory でその部品が有効な Pi4 を全部数え、同じ反映の `--limit` に入れる。依頼が1台でも、同じ部品を使う残りの台を外さない。許可の確認で止まったら放置せず、残りの台にも入れてよいかをその場で聞く。次のマージは全台が済むまで止める。
- 決まり: 有効な agent が release set に無い Pi4 を選ぶと、反映は本体の前に止まる(`--print-plan` でも非 0 で終わる)。失敗として止め、`--allow-agent-skip` を自動で付けない。人が [deployment.md](./deployment.md) の手順で確認してから付ける。
- 理由: 端末ごとに版が分かれると、あとから入れ直すのに部品を変える PR が要る。

### Hermes の機能フラグは2回に分けて反映する

- 決まり: `HERMES_*` のフラグを新しいリリースと一緒に有効にするときは、Pi5 で2回流す。(1) フラグを付けずに通常の反映をして、有効な API の image が対象 SHA になったことを確かめる。(2) フラグを export して、`--limit raspberrypi5 --hermes-search-trial-maintenance on` を付けて反映する。
- 理由: 通常の反映はフラグを渡さず拒否し、`--hermes-search-trial-maintenance on` は同じリリースが有効なときしか受けない。新しい SHA と同時に指定すると失敗し、自動で戻る。
- 決まり: 本番で機能を有効にする前に、人の許可を取る。

### 専用 playbook(サーバー役・DR)の流し方

- 決まり: 標準の反映は、API の環境ファイルを inventory から作り直さない(`roles/release_pi5/tasks/business-hermes-chat-prepare.yml` で結んだキーだけ)。サーバー役や DR を変える専用 playbook は、Mac のメインの checkout から流す。先に `--check --diff` で変わるタスクの一覧を出し、承認された一覧と一致したときだけ本番に流す。前後で `ufw status verbose` を取って比べる。Pi5 の `/opt` から ansible を流さない。DR の実行時間帯(21:30〜21:45)に反映しない。
- 理由: 一覧が違う変更を黙って流すと、承認していない設定が入る。

### 戻せる下限

- 決まり: 次より前の版へは戻さず、修正を前へ進める。#1790 と #1801。#1679(`8b4b2ab9`)と `1d755105`。#1784(EmbeddingGemma 2)をまとめて取り消さない。写真ファイルの共有(#3168)が Pi5 に入ったあとは、#3167(`cdbb4057b8dd1ea716428bb29400fbffef6e91c3`)より前の API へ戻さない。ネットワーク機器の古い列を消す migration(`20261218200000_network_device_drop_columns`)が Pi5 に入ったあとは、#3833(`f9f0a896`)より前の API へ戻さない。
- 理由: 古い API は、共有されている写真ファイルを消すことがある。#3833 より前の API は、消したネットワーク機器の列を読み書きして、端末の機器報告の保存・ネットワーク機器タブ・週次台帳が失敗する。

## 端末ごとの既知の落とし穴と直し方

### Pi5

- Pi5 の `/opt/RaspberryPiSystem_002` に root 所有のディレクトリが多数ある(約450 パス)。反映が `git fetch` の直後に終了コード 1 で失敗し、`--status` の journal 要約が空のときは、まずここを疑う。git は root 所有のディレクトリに新しいファイルを作れず、そのディレクトリに初めてファイルを足すコミットで `git checkout --detach` が失敗する。直し方: 対象ディレクトリを反映ユーザーに chown して(`sudo` のパスワードは人が入れる)、汚れた checkout を戻し、反映をやり直す。詳しい journal は Pi5 で `journalctl --unit raspi-standard-release-<run>.service`。全体を直す場合は、`logs/` と `.git/` を除く root 所有のディレクトリを `find /opt/RaspberryPiSystem_002 -xdev -type d ! -user <反映ユーザー> -not -path './logs/*' -not -path './.git/*'` で探して chown する。
- 本番 DB への重い読み取りは、手元の ssh を止めても DB 側で動き続ける。重い問い合わせを流したら、最初から `SET statement_timeout='60s';` を付ける。手元で止めたときは、続けて `pg_stat_activity` で探して `pg_cancel_backend(pid)` で止め、残りが 0 本なのを確かめる。大きい表(FKOJUNST など)との相関サブクエリは使わず、`MATERIALIZED` で先に絞ってから JOIN する。理由: 止めずに残った問い合わせが CPU を使い続け、負荷が上がって反映が止まった。関連: [KB-452](../knowledge-base/KB-452-postgres-jit-uninterruptible-sessaku-lane-read.md)、[KB-459](../knowledge-base/KB-459-postgres-memory-settings.md)。

### Pi4(キオスク)

- 一部の Pi4 は言語設定が `ja_JP.EUC-JP`(robodrill01 と kensaku-stonebase01)。日本語のエラーを出す外部コマンド(command / apt / systemd)を Ansible で動かすと「surrogates not allowed」で落ちる。Pi4 向けの新しいタスクには `LC_ALL` と `LANG` に `C.UTF-8` の環境を付ける。Pi5 から手で読むときも、先に `export LC_ALL=C.UTF-8`。詳しい文書: [KB-438](../knowledge-base/KB-438-os-security-weekly-update.md)。
- イメージの取得が `lookup ghcr.io ... server misbehaving` で失敗する。その端末の `/etc/resolv.pre-tailscale-backup.conf` が空(コメントだけ)になっていないかを見る。直し方は、同じ構成の別の端末を参考に `search` と `nameserver` を書き戻し、`systemd-run --on-active=3 systemctl restart tailscaled` で tailscaled を再起動し(Ansible は Tailscale 経由で入るので、直接再起動すると接続が切れる)、`getent hosts ghcr.io` で確かめてやり直す。失敗は切り替えの前なので、キオスクは前の版のまま動いている。詳しい文書: `docs/plans/software-support-upgrade-execplan.md`(「pre-tailscale-backup」で検索)。
- 計画停電の停止タイマーは、前日に人が画面から止めた端末で、復電後に発火して再び止めることがある。Pi4 は時計を持たないので、起動直後は前回停止時の時刻で動き、数分後に時刻が合った瞬間に過ぎた予定が実行される。次の停止タイマーは、実行時に「今が停止予定の時間帯の中か」を確かめて、外れていれば何もしない形にする(例: `ExecCondition` で時刻の範囲を見る)。復電後にタイマーを消す片付けは、起動直後では間に合わないので頼らない。戻らない端末は電源を入れ直す。関連: [kiosk-power-operation-recovery.md](../runbooks/kiosk-power-operation-recovery.md)。

### 開発用の Mac

- `pnpm kiosk-sop:generate`(Docker で `linux/amd64` をエミュレート)は、Mac が忙しいと `page.goto: Timeout 30000ms exceeded` で落ちる。コードの原因ではない。まず重い処理(vitest、build、dev サーバー、他の Docker)を止めて1回やり直す。それでも落ちるときは、イメージを自分でビルドして直接動かす。`docker build --platform linux/amd64 -f infrastructure/docker/Dockerfile.kiosk-sop-generator -t <tag> <worktree>`、次に `docker run --rm --init --ipc=host --network=none --platform linux/amd64 -v <出力先>:/output <tag> node scripts/kiosk-sop/generate.mjs generate --all --output-root /output`。成功したら出力を `apps/web/src/generated/kiosk-sop/` へ `rsync -a --delete` し、2つの `manual.html` を `docs/design-previews/` へ `scripts/kiosk-sop/run-in-docker.sh` と同じようにコピーして、`pnpm kiosk-sop:source-refresh` を実行する。`generate.mjs` を書き換えて動かすと、元の digest が古くなるが、`source-refresh` で画面を変えずに直る。理由: 1回目の Vite の読み込み(約2000のモジュール)が、固定の30秒を超えることがある。

## 見張りと定期の作業

どれもリポジトリの外(担当者の Mac のホーム配下)で動く。スクリプト自体はリポジトリに入れていない。引き継ぐときは、この節の「何をするか」を新しい担当者(または AI)が作り直す。

### マージから反映までの流れのスクリプト(進捗追跡の担当が使う)

- 場所: 進捗追跡の会話の作業フォルダ(`.tracker/` と、会話ごとの一時フォルダ)。会話が替わると消えるので、必要なときに作り直す。
- やること: `PR 番号` と `head の先頭の文字` を受け取り、(1) head が一致、(2) 全チェック合格(`ci-required` が SUCCESS、`mergeStateStatus` が CLEAN)、(3) コードスキャンの未解決が 0、(4) Pi5 で反映が動いていない、を確かめる。すべて満たしたときだけ、`--match-head-commit` と件名・本文を付けて squash マージする。マージ後は main の4つの workflow の成功を待ち、作業フォルダが main と一致して汚れていないことを確かめ、`--print-plan` の内容(`releaseSha`、`limit`、API と Web の image)を照合してから、`--detach --limit raspberrypi5` で反映し、`--status` の runId を見て結果を確かめる。最後に `/`、`/admin`、`/kiosk`、`/api/system/health` の応答コードと、API のエラーログ件数を見る。どの条件も外れたら、何もせず止まって理由を出す。
- 止まったときの見方: 「gate not met」「plan mismatch」「head mismatch」のどれで止まったかを見る。push の直後に失敗が残って見えるのは新しい実行が未登録のことが多いので、少し置いて再実行する。head が変わったら新しい SHA で出し直す。文書だけの PR は `claude-review` が付かないので、`claude-review` の合格を待つ型のスクリプトは止まる(手でマージする)。
- 作り方の注意: 長く待つ処理は裏で動かす。zsh は変数に入れたコマンドを単語に分けないので、ssh は関数にする。`$N:` ではなく `${N}` と書く。

### CI のハング見張り

- 場所: Mac の `~/.claude/hooks/tracker-watch.py`(裏で1本だけ動かす)。以前の `.tracker/ci-watchdog.sh` はこれに置き換わった。
- やること: 5分おきに、止まった引き継ぎ、両リポジトリの PR(不合格、競合、遅れ、全チェック合格のまま約15分)、45分を超えて動いている CI、Pi5 の未解決のシステム通知(30分続いたもの)を見る。新しく手を打つべきことが出たときだけ終了して、会話を起こす。同じ項目は二度知らせない。状態は `~/.claude/tracker-watch/state.json`。
- 止まったときの見方: `state.json` の `checked` が15分より古ければ、見張りが止まっている。裏で動いているプロセスを確かめ、動いていなければ起動し直す(古いものは自動で入れ替わる)。`gh pr checks --watch` だけに頼らない。ハングした実行(45分超え)は取り消して流し直し、マージのスクリプトも起動し直す。
- 3時間おきの会話での見回り: 見張りが動いているか、期限のある待ち(作業フォルダの `.tracker/deadlines.md`)、他の会話の待ち、開いている PR の一覧を見る。変化が無ければ何も書かずに終える。

### 引き渡しの受け箱

- 場所: `~/.claude/merge-queue/`(`inbox/`、`done/`、`out/`、`replies/`、形式は同じ場所の `README.md`)。
- やること: 別の作業ツールが `inbox/<PR>.json` を置くと、見張りが知らせる。受けた側は head・CI・CLEAN を GitHub で確かめて順番待ちに入れ、ファイルを `done/` に移し、結果(受け取り、マージ、反映の run ID と health、人の確認の結果、完了)を `out/<PR>.md` に書く。実機の確認結果は `replies/` に置かれ、`out/<PR>.md` に書き写して `done/` に移す。
- 止まったときの見方: `inbox/` に古いファイルが残っていれば、見張りが止まっているか、受けた会話が止まっている。

### 夜の定期作業

- 夜のコード読み・セキュリティ確認の手順は [nightly-security-review.md](../runbooks/nightly-security-review.md)。Google Drive への DR は夜に動く([google-drive-disaster-recovery.md](../runbooks/google-drive-disaster-recovery.md))ので、その時間帯の反映を避ける。
- Mac の見張りは [mac-pi5-watchdog.md](../runbooks/mac-pi5-watchdog.md)。
