# 自宅の PC からアプリの PR をマージする道具

設計は [ExecPlan](../plans/mac-less-release-approval-execplan.md) の「マージ」と段階3。**切り替えの日まで `merge` は使わない。** それまで、アプリの PR のマージは今までどおり Mac が行う。`check` は何も変えないので使ってよい。

## 使い方(PC)

    python3 scripts/release-gate/pc/merge_pr.py check <PR番号>
    python3 scripts/release-gate/pc/merge_pr.py merge <PR番号>

`check` は確かめるだけ。`merge` は全部通ったときだけ、確かめた head を指定して squash でマージする。落ちた条件は1行ずつ出て、非0で終わる。読めない物、分からない物があればマージしない。

## 条件

- PR が open、draft でない、base が `main`、fork でない、`mergeStateStatus` が `CLEAN`。
- `.github/workflows/` を変えていない(名前を変える前の名前も含む)。ファイルの一覧が全部取れる。
- `claude-review` が `success` で、説明が「指摘なし」か「重要な指摘なし」で始まり、「省略」を含まない。
- head の検査が全部 `success` / `skipped` / `neutral`。`ci-required`、`torque-release-required`、`codeql`、`deploy-impact`、`gitleaks` は `success` で存在する。
- [見張り](./pc-pi5-watch.md)の状態ファイルが `ok`、120秒以内、反映中でない、本番の版が分かる。
- 反映の準備中の印が無い。印を外した後は、30秒より後に読んだ状態であること。
- 全ファイルが文書(CI の分類と同じ判定。`docs/` 以下、直下の `.md`、`.github/BRANCH_PROTECTION_SETUP.md`。本番に入る `docs/kiosk-operation-guide` と SOP の見本の html は除く)の PR は `claude-review` が無くてよい(あって `success` でなければ断る)。ただし本番の版から `origin/main` までに文書でない変更が残っていれば断る。

## 反映の準備中の印

    python3 scripts/release-gate/pc/merge_hold.py show    # set / clear も同じ形

[PC からの反映](./pc-release.md) の `release.py run` は別の印(`--run` を付けて操作する)を使い、マージの道具は両方を確かめる。

印はマージの道具を動かす利用者の `~/.local/state/pi5-merge-hold.json`。2時間を超えて残っても自動では外れない。`show` と `merge_pr.py` が「2時間を超えている」と出したら、Mac の反映が終わっていることを確かめてから `clear` する。壊れたファイルは印ありと扱い、`clear` で直る。`merge` は確かめの始めからマージの命令が終わるまで隣の `.lock` を持つので、その間の `set` / `clear` は終わるのを待つ。

## Mac 側の設定

1. PC の `~/repo/RaspberryPiSystem_002` に、この道具が入った版があることを確かめる(Mac はそこの `merge_hold.py` を呼ぶ)。
2. Mac で、上の利用者へ鍵で(パスワードを聞かれずに)つながる ssh の接続名を用意する。
3. Mac の `~/.config/pi5-merge-hold` に、その接続名だけを1行で書く。使える文字は英数字と `. _ @ -`。

以後、Mac の `scripts/update-all-clients.sh` は反映の前に印を付け、終わったら(失敗や中断でも)外す。印を付けている最中の中断では反映を始めない。設定ファイルがある Mac では、起動した bash の PID だけへの kill は反映に届かない(Ctrl+C は届く)。`--print-plan`、`--status`、`--agent-images`、`--help` では何もしない。印を付けられないとき(ssh の失敗、接続名の誤り)は反映せずに `[ERROR]` で終わる。PC に届かないまま反映するときは、PC でマージしていないことを確かめてから設定ファイルを消す。反映を中断した後は、PC で `merge_hold.py show` を流して印が残っていないことを確かめる。`--detach` では、反映を始めた時点で印が外れ、その後は状態ファイルの反映中の表示がマージを止める。

外すには、Mac の `~/.config/pi5-merge-hold` を消す。

切り替えの日は、この Mac 側の設定が済んでいることを前提にする(設定が無い間は印が付かない)。

## 限界

- 承認待ちの依頼の確かめはまだ無い。段階4で足す。
- Mac で反映を2つ同時に流すと、先に終わった方が印を外す。反映は今までどおり1件ずつ流す。
- GitHub はこの条件を強制しない。道具を通さないマージは技術的にはできる。
