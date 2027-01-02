# 自宅の PC からアプリの PR をマージする道具

設計は [ExecPlan](../plans/mac-less-release-approval-execplan.md) の「マージ」と段階3。アプリの PR のマージと反映は PC の会話が行う(2027-01-02 のユーザーの決定。毎回の承認はない)。

## PC の会話でのマージと反映

直す依頼を受けた会話が、下の順で最後まで受け持つ。依頼が PR までの時と、ユーザーが止めた時は、そこで終わる。1件ずつ行う。

1. レビューが済み、重要な指摘が0件であることを確かめる。
2. `merge_pr.py merge <PR番号>`。断られたら、出た理由を直すか、終わるのを待つ。道具を通さずにマージしない。
3. 反映が要る変更(Pi5 のサーバーか画面が変わる)なら、最新の `origin/main` の checkout で、main の先端の SHA を [反映](./pc-release.md) する。試験・文書・道具だけの PR は反映しない。
4. 反映の前の操作の組み合わせ点検(gate)は、`release.py run` が行う。`release.py` に gate が無い版の間は、[反映の直前の点検](../guides/deployment.md) を先に手で流す。変えた機能ごとに `--area` を付け、機能を決められなければ付けずに全部流す。不合格か流せなかった時は反映しない。
5. 実行番号の成功と健康を確かめ、PR と受付リストに書く。失敗した時は、直しか取り消しの PR を出すか、復旧を Mac に頼む。

Mac に頼むのは、`.github/workflows/` を変える PR、CI の再実行、`release.py` で届かない端末の反映、復旧、実機の操作だけ(連絡箱の `--kind mac`。反映は `--kind deploy`)。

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

## 切り替え(Mac の担当、1回)

この節を足した PR の head を読んで、上から順に行う。途中でできない物があれば、何も変えず(PR もマージせず)、理由を返す。マージと反映は今までどおり Mac のままになる。

1. 連絡箱に反映とマージの依頼が残っておらず、Mac でマージも反映も途中でないことを確かめる。残っていれば先に終える。
2. 上の「Mac 側の設定」を行い、PC の `merge_hold.py show` が「印はない」であることを確かめる。
3. Mac の正本を次のとおり直し、PC の写しをすぐ更新する。
4. この PR を Mac でマージする。
5. PC の `merge_pr.py check` が動くことを確かめ、「切り替えた」と返す。

`~/.claude/CLAUDE.md` の「この機械だけの決まり」の「デプロイと実機(Pi5・Pi4・DGX)への接続はしない。…」の項を、次に置き換える。

> - 直す依頼は、PC でマージと反映まで行う。毎回の承認は取らない(2027-01-02 ユーザーの決定)。手順はリポジトリの `docs/runbooks/pc-merge-gate.md` の「PC の会話でのマージと反映」で、`merge_pr.py` と `release.py run` を通す。実機(Pi5・Pi4・DGX)へ直接はつながない。鍵も置いていない。`.github/workflows/` を変える PR は Mac で作り、CI の再実行もできない。無関係な失敗で流し直しが要るときは、空のコミットを push せず、落ちたテスト名を報告して Mac の親に頼む。

同じ節の連絡箱の項の「Mac に頼むこと(マージと反映、Mac でしかできない作業)」は「Mac に頼むこと(Mac でしかできない作業)」にする。

`~/.claude/CLAUDE.md` の「マージ・反映・会話」の「マージと反映は Mac が1件ずつ。…」の項を、次に置き換える。

> - アプリのマージと反映は、直した PC の会話が1件ずつ行う。反映中はマージしない。Mac でマージか反映をするのは、PC でできない物だけで、その前に PC の `merge_hold.py show --run` が「印はない」であることを確かめる。

`~/.claude/kimari/merge.md` の「## マージと反映(今は Mac)」の節は、担当を上の内容に置き換える(反映中の確かめ方とマージの条件は残し、「移行中」と道具だけの PR の例外の行は消す)。「Mac に残す仕事」の「上の道具だけの PR 以外のマージと反映」は「PC でできないマージと反映、復旧」にする。

## 限界

- 承認待ちの依頼の確かめはまだ無い。段階4で足す。
- Mac で反映を2つ同時に流すと、先に終わった方が印を外す。反映は今までどおり1件ずつ流す。
- GitHub はこの条件を強制しない。道具を通さないマージは技術的にはできる。
