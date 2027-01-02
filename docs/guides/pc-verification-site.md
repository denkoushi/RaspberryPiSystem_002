# 検証場(自宅の Ubuntu PC)の使い方

本番と同じ Dockerfile から作ったサーバーと画面、本番の写しの DB、端末の役をするブラウザ2台を、自宅の Ubuntu PC で動かす。

どの変更で使うか、使わないかは[確かめる場所の決まり](../../.cursor/rules/10-quality-ci-and-tests.mdc#確かめる場所)で決める。この文書は使い方だけを書く。

作った経緯と判断は [計画書](../plans/pc-verification-site-execplan.md) にある。

## 何を確かめられて、何は実機で見るか

- 検証場で見る: 画面が開くか、操作と保存、通信が切れて戻ったとき、2台で同じ物を触ったとき、長く開いたときにメモリが増え続けないか。
- 実機で見る: 速さとメモリの最終の合否、NFC とバーコードの読み取り機、現場の Wi-Fi、キオスクの窓の動き。PC はラズパイよりずっと速いので、検証場で速いことは、実機で速いことの証拠にならない。

## 使い方

最初の1回だけ、Mac の `~/.config/verification-site-host` に PC の接続先(`利用者@住所`)を1行で書く。住所はリポジトリに書かない。

作業フォルダ(worktree)の直下で流す。未コミットの変更もそのまま入る。

```bash
scripts/verification-site/site.sh up                 # 今の作業フォルダの中身で立ち上げる(約1分半)
scripts/verification-site/site.sh up <コミット>       # 決まったコミットで立ち上げる
scripts/verification-site/site.sh up --keep-data     # 前に試した DB を残して入れ替える
scripts/verification-site/site.sh status             # 動いている版、本番と同じか、写しのデータの日付、箱の状態、外へつながらないこと
scripts/verification-site/site.sh release            # 手で載せた版の使い終わり(次の follow がすぐ本番に追いつく)
scripts/verification-site/site.sh follow             # 本番の版・設定に追いつく(普段は自動で流れる)
scripts/verification-site/site.sh refresh-data       # 本番の新しい写しへ替える(毎晩 21:30 JST。手で流すときも同じ制限)
scripts/verification-site/site.sh run three-screens  # 3機能を開いて保存する
scripts/verification-site/site.sh run offline-recovery
scripts/verification-site/site.sh run two-terminals
scripts/verification-site/site.sh run self-inspection-review      # 自主検査の点検(後ろに S5 S9 のように番号を付けて選べる)
scripts/verification-site/site.sh run inspection-drawing-review   # 検査図面の点検(同じく D1 D4 など)
scripts/verification-site/site.sh run planning-board-review B6 B8s  # 製番ボードの点検(番号を分けて流す。後ろの s は stonebase01 の方式)
scripts/verification-site/site.sh run assembly-editor-review E1 E3   # 要領書の編集の点検(写真2回置き・感想・台紙の縦横・下書き・工程バッジ)
scripts/verification-site/site.sh run admin-review A1 A4          # 管理画面の点検(夜の取り込み・件名・端末の型番・週次サマリーの PDF)
scripts/verification-site/site.sh run viewer-tablet-review V1 V4    # 閲覧タブレットの自主検査・検査図面の点検(V11 は PW=<操作時パスワード> も付ける)
scripts/verification-site/site.sh run all-screens-review          # 全画面を開くだけの点検。エラー表示・通信の失敗・白い画面・画面の足し忘れ(行き先は all-screens.mjs)が1つでもあれば不合格。秒と通信の回数は screens.json。DGX・カメラ・切ってある機能を使う画面は、確かめられない画面として名前を出して合否に数えない
scripts/verification-site/site.sh run all-screens-click-capture --max-screens 3 --max-clicks 5  # 3段目の下ごしらえ(AI なし・トークン消費 0)。各画面のボタン等を1回ずつ押し、押すたびに画面を開き直して PNG と記録(click-capture/manifest.json。秘密値・個人名は伏字)を OUT_DIR(既定 /out)へ保存する。道の絞り込み(--only や位置引数)と上限・分割(--start-screen / --max-screens / --max-clicks)で試し実行(1分以内)や20分上限内の分割収集ができる。安全ガードにより検証場(127.0.0.1)またはローカル開発環境(--base-url で localhost / 127.0.0.1 / ::1)以外では起動時に拒否して止める
scripts/verification-site/site.sh run --pace=home pace   # 速さを実機に合わせた設定で、4つの画面を開く秒を測る(次の節)
scripts/verification-site/site.sh --site 2 run import-overlap  # 取り込みの最中に製番ボードの操作を重ね、DB の鍵の数を見張る(下の節)
scripts/verification-site/site.sh memory             # 開きっぱなしの2台のメモリの記録(5分ごと)
scripts/verification-site/site.sh memory-compare <始まり1> <終わり1> <始まり2> <終わり2>   # 2つの時間帯のメモリを端末ごとに並べる(次の節)
scripts/verification-site/site.sh import once        # 本番と同じ取り込みを1回流す(次の節)
scripts/verification-site/site.sh import start --every 10   # 10分おきに流し続ける。止めるのは import stop
scripts/verification-site/site.sh coverage           # 台本が開いた画面と、まだ開いていない画面を出す(下の節)
scripts/verification-site/site.sh view               # Mac のブラウザで見る(表示された URL を開く)
scripts/verification-site/site.sh view aiwa          # 閲覧タブレットの大きさと指の操作で開く(横向きは --yoko)
scripts/verification-site/site.sh down               # 止める
```

- 同じ検証場を最大20組並べられる。命令の前に `--site N`(1〜20。無ければ 1)を付ける(例: `site.sh --site 3 up <コミット>`、`site.sh --site 3 run <台本>`)。`site.sh sites` で、立っている番号・版・始めた時刻・流している台本を1行ずつ見る。2 以上は pod・箱・volume が `kenshobaN` で始まり、状態と記録は PC の `~/kenshoba/sites/N/` に置く。`view`・`follow`・`refresh-data`・`import` は 1 番だけ。イメージ・写し・図面の画像は共有で、イメージ作りは番号が違っても同時に1つだけ。2 以上の最初の `up` は、写し(`latest.dump`)から DB を作る。
- 1 番では、`up` は前の版と入れ替わる。使う前に `status` で、だれの版が動いているかを見る。手で `up` した版は、`up` か最後の `run` から2時間は本番への追いつきが待つ。使い終わったら `release` を流す。試しの実行中は `up`、`down` と、ほかの台本が断られる。
- `up` は DB を元の写しから作り直す。試しで変えたデータは残らない。2〜20番も、前に立てたときより新しい写しが届いていれば、それに入れ替えてから立てる(`--keep-data` のときと、`data` で写しを選んだ番号は入れ替えない)。同じデータで前後を比べるときは、間に写しの取り直し(毎晩 21:30 JST)を挟まない。
- PC の空きを守るため、置いておく量に上限がある。イメージ作りの作業データは、組み立てのたびに 20GB まで減らす。止めてある番号(2〜20)の DB は、`down` のときに最後に使った3つだけ残す。消えた番号でも `up` はそのまま使え、写しから作り直す分だけ長くかかる。`down` の後に `up --keep-data` で続きを試すときは、間に2〜20番のほかの番号を3つ以上 `down` すると DB が消えるので、`down` せずに置く(消えていたら `up` がそう表示して、写しから作り直す)。値は `remote.sh` の `KEEP_CACHE_MB` と `KEEP_DOWN_DBS`。
- `up` は、製番ボードの変更の記録(`ProductionSchedulePlanningSourceChange` と `ProductionSchedulePlanningSourceCleanup`)を毎回空にする。写しに残る本番の取引番号は写しの DB の番号より大きく、残すと API が控えを使わず毎回全部読み直すため。2026-12-29 より前に測った製番ボードの秒は、この状態の値なので使わない。
- 試しの記録(手順ごとの合否と秒、落ちた時点の画面、通信の失敗、流していた間のサーバーの記録 `api.log.gz`)は PC の `~/kenshoba/log/run-<台本>-<時刻>/` に残る。どの版で試したかは、同じ所の `site.json`(流し始めた時点の `state.json` の写し。`sha` が版)で分かる。`up` が途中で落ちて、動いている版と違うときは残さない。
- 台本の間にサーバー・画面・DB の箱が始め直した、メモリの上限で落とされた、止まったまま、台本の箱が残った、数を読めない、のどれかがあれば、台本が合格でも不合格にし、数を `health.json` に残す。
- 画面から作れない物(メールで届く写真、メールに付く PDF など)が要る台本は、同じ名前の `<台本>.api.mjs` を隣に置く。先に API の箱の中で流れ、`/tmp/prepare/` に書いた物が台本から `/out/prepare/` に見える。準備が落ちたら台本は流れず、理由は記録の `prepare.log` に残る。
- 管理画面へ入る台本は、環境変数 `ADMIN_PASSWORD`(検証場だけの値)を使う。画面や記録に出さない。
- 台本を足したら、期待と違う値で落ちることを1回は見る。`assembly-editor-review`、`admin-review`、検査図面の D12・D13、製番ボードの B13 は、番号の後ろに `EXPECT_FAIL=<番号>` を付けると期待値を1つ変えて流れる。
- 1本の台本は20分で打ち切る。長い台本は番号を分けて流す。使い方は各台本の先頭に書いてある。

`three-screens`、`offline-recovery`、`two-terminals` は基本の3本で、Pi5 への反映の直前にも、反映の担当が流す([決まり](deployment.md#反映の直前の検証場))。3本を続けて流すと約11分かかる。`two-terminals` は、2台がたまたま5分ごとの読み直しを待つと5分ほど延びる。

## どの画面に台本が届いているかを見る

`site.sh coverage` は、`App.tsx` の画面の一覧と、台本が流れる間に開いた画面の記録を突き合わせ、開いていない画面、開いた画面（台本の名前と最後の日）、画面から送って成功した保存などの API を出す。画面が増えれば、自動で「開いていない」に出る。機械で読むときは `--json` を付ける。

- **「開いた」は、台本がその画面を出しただけ。** 操作や保存まで確かめたという意味ではない。落ちた台本が開いた画面も入る。
- 記録は `run` のたびに、台本の記録のフォルダの `screens.jsonl` に残る（`terminals.mjs` の `openTerminal` が書く）。台本の側で書く物は無い。道だけを残し、ID は形で見分けて `:id` に替え（英小文字の単語だけの値は見分けられない）、`clientKey` などの値は残さない。この記録が入る前に流した台本は数えない。
- 集めるのは PC の全番号の記録と、Mac に写った DGX の記録。DGX の分は14日で消えるので、それより前の回は数から落ちる。ほかの場所の記録は、フォルダを引数に足す。
- 転送だけの道、移った先の案内だけの道、開発用の道、同じ画面への別の道は、画面の数に入れず別に並べる。
- API の一覧に入らない物: 台本が作った偽の返事、台本から直接送った物、準備（`.api.mjs`）、取り込み（`importer.mjs`）。API の全体の数は出ないので、抜けの一覧には使えない。
- `App.tsx` に読めない書き方が増えると、数を出さずにエラーで止まる。直す所は `scripts/verification-site/coverage.mjs`。

## PC が混んでいるときは DGX へ自動で回す

2〜20番の検証場は、いつもの `site.sh --site N up`・`run`・`down` のままで、PC が混んでいれば自動で DGX に立つ。PC の順番待ち（Slurm）と DGX の空きを見て決めるのは、Mac の道具 `~/tools/verification-site/auto/kenshoba-auto`（リポジトリの外にある。無い Mac では、いつも PC で流れる）。立ち上げから片付けまでを1回で済ませるときは、この道具を直接呼ぶ。

```bash
scripts/verification-site/site.sh --site 12 up --here      # 混んでいれば DGX に立つ。続く run・status・down も同じ所へ行く
KENSHOBA_ROUTE=pc scripts/verification-site/site.sh --site 12 up --here   # PC に固定する
~/tools/verification-site/auto/kenshoba-auto --site 12 --here -- three-screens.mjs -- planning-board-review.mjs B8 B6
~/tools/verification-site/auto/kenshoba-auto status   # DGX の回が開いているか、使っている枠の数
~/tools/verification-site/auto/kenshoba-auto release  # DGX を今返す
```

- DGX に立てた番号は、最後に使ってから45分で古くなり、だれも使わなければ DGX ごと返る。そのあとの `run` は、PC に同じ番号を立て直してから流す（`--here` なら、その時点の作業フォルダの中身になる）。PC でその番号をほかの会話が使っていれば、触らずに断るので、別の番号で `up` からやり直す。
- すでに PC に立っている番号は、混んでいても PC のまま使う。
- `--site` は PC で流すときの番号（2〜20）。DGX の番号は自動で決まる。版は `--here` かコミット。台本は `--` で区切って続けて書ける。
- ふだんは PC で流れる。PC で3分以上待っている仕事が3件以上あるか、PC を丸ごと使う測定があるときだけ、DGX を借りる。DGX で流せなかったときは、自動で PC で最初から流す。最後の1行に、どちらで流したかと理由が出る。
- DGX を借りるのは、ポータルが「先着順」で、貸出も待ちも無く、業務の AI が60分以上使われていない、08:00〜20:30 JST の間だけ。借りている間は業務の AI が止まり、返してから戻るまで約3分半かかる。45分使われないか（Mac の `~/tools/verification-site/auto/settings.json` の `idle_minutes` で5〜60分に変えられる）、ほかの人が並ぶか、21:15 になると、流れている台本が終わりしだい返す（待つのは25分まで）。業務の利用が来たら、流している途中でも返して、台本は PC で流し直す。
- 作業がひと段落したら、待たずに `kenshoba-auto release` で返す。流れている台本があれば、終わってから返る。すぐ返すなら `kenshoba-auto release --now`（流れていた台本は PC で流し直しになる）。ほかの会話も同じ DGX を使っていることがあるので、`status` で見てから使う。
- 新しい版は DGX で組み立てる。組み立ては 2026-12-30 の実測3回で5〜17分（部品が無い初回が17分）。部品の取り寄せに失敗して PC へ移ることもある。
- PC の検証場と同じなのは、立ち上げと台本の道具、サーバーの作り、外とつながらない囲い。違うのは、CPU の種類（arm64）と速さ、写しのデータの時点（夜の点検が取り寄せた物を使う。PC の写しより古いことがある）。
- 秒数とメモリを比べる確かめ、反映の直前の3本、1番の検証場は、機械が違うので DGX へ回さない。1番は回らない。2番以降で秒数やメモリを比べるときは、先に `export KENSHOBA_ROUTE=pc` をして、`up`・`run`・`status`・`memory`・`down` の全部を PC に固定する（`up` だけに付けても、前に DGX へ回した記録は消え、続く命令は PC へ行く）。
- DGX で流した記録のうち、手順ごとの合否と通信の記録（`.json` と `.jsonl`）だけを Mac の `~/tools/verification-site/auto/dgx-log/` に写し、14日で消す。サーバーの記録と画面の写しは業務の中身を含むので写さない。要るときは PC で流し直す。

## 取り込みを流してメモリを比べる

開きっぱなしの製番ボードのメモリが、取り込みの後に増えるかを調べるための道具である。`import` は、写しの今の行から本番と同じ本数・行数の CSV を作り、管理画面の手動の取り込み口(`POST /api/csv-dashboards/:id/upload`、取り込みの後の処理も同じ)へ順に送る。外へは何も送らない。結果は PC の `~/kenshoba/log/import.jsonl` に、ファイルごとの行数・足された行・秒として残る。

- 2番以降の検証場でメモリを比べるときは、先に `export KENSHOBA_ROUTE=pc` をして PC に固定する（DGX とは機械が違い、比べられない）。
- 種類: `--kinds schedule,status,supplement,purchase`(生産日程、工程の進み、補助、購買。既定は先頭の3つ)。
- 間隔(`--every` 分): 既定は本番の中央値の 1 日 1 回(1440)。メモリを調べるときは `--every 10` から `--every 20` を付ける。
- 変える行数(`--changed`): 既定は種類ごとの本番の値(`importer.mjs` の先頭に数え方がある)。付けると全部の種類にその数を使う。
- 行の数が増え続けないように、変えた行は次の回で元に戻り、足した行は3つの枠を順に使う。何時間流しても CSV の行数はほぼ同じで、DB は足した行の分(最大で1種類あたり変える数の3回分)だけ増える。
- `import` が動いているあいだ(箱 `kenshoba-importer` があるあいだ)は、`follow` が待ち、`up` は理由を出して断る。立て直す前に `import stop` を流す。
- 写しが古いと、最初の1回は、書き直す時期を過ぎた行が一度に書き直されて足された行が多くなる。2回目から本番の割合になる。

メモリの比べ方(流れの全体は約4時間半):

1. `site.sh up` で立て直す。
2. 取り込みなしで2時間置く。`site.sh memory` で5分ごとの記録が出ていることを見る。
3. `site.sh up` で立て直す。メモリの記録は消えず、立て直しの印が入る。
4. `site.sh import start --every 10` を流し、2時間置く。終わったら `site.sh import stop`。
5. `site.sh memory-compare <2の始め> <2の終わり> <4の始め> <4の終わり>` を流す。時刻は PC の時刻(JST)で `2026-12-28T10:30` の形。立て直しをまたいで全部の記録を読む(`memory` だけは最後の立て直しからを見せる)。端末ごとに、始めと終わりのメモリ、増えた量、1時間あたりの増え方、DOM の数が2つの時間帯で並ぶ。始まりから10分以内の値は、開いた直後なので使わない。`site.sh memory` の右端の2列は、その5分に取り込みがあったか、足された行がいくつだったか。

## 取り込みの最中に操作を重ねる

`import-overlap` は、件数や同時の操作が増えたときに、DB の鍵の表があふれる失敗([KB-458](../knowledge-base/KB-458-planning-board-test-bar-lock-table-exhausted.md))が戻っていないかを見る台本である。取り込み、鍵の取り方、製番ボードの保存、分割の数を増やす変更のときに流す。

- X1: 写しに保存済みの納期エクセル2種類の中身を、部品完成日を一部ずらして反映する。エクセルのファイルの読み取りは通らない。
- M1: 取り込み(`importer.mjs`)を1回流す間に、通常の端末とローカル運用の端末の両方の送り方で、研削の機械の移動・並べ替え・完了と取り消しを API から繰り返す。画面は開かない。
- 不合格: 5xx、409 以外で断られた、デッドロックが増えた、取り込みが失敗した、取り込みの間に1回も通らない操作がある。
- 鍵の数の山が上限の目安(`max_locks_per_transaction` × `max_connections`)の半分を超えたら、「注意」と出す(不合格にはしない)。0.25 秒ごとに数えるので、それより短い山は見逃す。
- DB の中身が変わるので 2 番以降で流し、終わったら `up` で戻す。機械は `LANES=587,584`、取り込みの種類は `KINDS=status` のように替えられる。

## 速さを実機に合わせる

検証場は実機(ラズパイ4)よりずっと速いので、端末役のブラウザを絞って実機に近づける。設定は `scripts/verification-site/pace.json` にある。

- `profiles`: `home`(自宅の実機。CPU 6 倍遅く、通信の遅れ 200 ミリ秒、8 Mbps)と `factory`(工場の中。CPU 6 倍、遅れ 6 ミリ秒)。それぞれに根拠を `basis` に書いてある。`real` は実機で測った秒。
- 使い方: `site.sh run --pace=home <台本>` のように付けると、その台本が開く全部の端末役(開き直しや新しい窓も)に掛かる。付けなければ今までと同じ。知らない名前は断られる。掛ける所は `terminals.mjs` の `openTerminal` の1か所だけで、台本の中では絞らない。
- `site.sh run --pace=home pace` は、4つの画面を開く秒を3回測り、中央の値を `real` と並べて出す(操作、実機の秒、検証場の秒、比)。比(検証場 ÷ 実機)が 0.8〜1.25 から外れた行には「ずれ」と付く。使った名前が `real.profile` と違うときは、比べずに秒だけを出す。合否は測れたかだけで、ずれでは落ちない。秒は `pace-result.json` に `pace.json` の形で残る。
- ずれの直し方: 画面を開く秒だけがずれるなら通信の遅れ(`latencyMs`)を、操作の秒もずれるなら `cpu` を変える。変えたら `pace` を流し直す。
- 実機で測り直す(`real` を更新する)とき: 先に担当者へ連絡する。実機のブラウザのデバッグ口につなぎ、`CDP=http://127.0.0.1:9222 node pace.mjs` を流す。読むだけで、別の窓を開いて閉じるので、本番の画面は動かさない。書き込みの要求は止める。終わりに出る1行の JSON を `real` に貼る(`DEVICE_NAME`、`PROFILE`、`VERSION` を付けると、その値が入る)。
- 限界: 倍率は1つなので、操作ごとに最大4割ほどずれる。描画だけの重さ、メモリ、熱は合わせていない。サーバーの速さも合わせておらず、CPU の数だけが本番と同じ。

## 端末の役

| 端末 | 方式 | 鍵 |
|---|---|---|
| 仙台01(開きっぱなし) | ローカル運用 | `client-key-kenshoba-sendai01` |
| stonebase01(開きっぱなし) | 圏外表示だけ | `client-key-kenshoba-stonebase01` |
| sessaku01、kensakumain | 圏外表示だけ | `client-key-kenshoba-<名前>` |
| aiwa(閲覧タブレット) | どちらも無し | `client-key-kenshoba-aiwa` |
| mac(Mac のブラウザ。製番ボードを通常の方式で試すとき) | どちらも無し | `client-key-kenshoba-mac` |

端末の大きさと指の有無は `scripts/verification-site/devices.json` に1か所で持つ(書いていない名前は 1920x1080 のマウス)。台本からは `openDevice('aiwa')` で開ける。足すときは、ここに1行と、`scenarios/lib.mjs` の `PORTS` に口を1つ足す。

`site.sh view aiwa` は、Mac の Chrome を別の設定(一時フォルダ)で開き、幅 800 高さ 1280(`--yoko` は 1280x800)、マウスが指として働く形で `/kiosk/viewer` を出す。Mac の画面に収まるように縮めて表示する。窓を閉じるか Ctrl-C で、窓と ssh の口と一時フォルダが片付く。写しの aiwa に拠点が無いときは、`sanitize.sql` が stonebase01 の拠点を入れる。

試せないこと(アプリの中だけの物): 撮影と文字の読み取り、アプリの先読みと写真の同期、夜と土日の黒い画面、画面の固定、アプリの自動更新。指の押しやすさ・速さ・現場の Wi-Fi は実機で見る。

管理画面と納期の管理のパスワードは、PC が作った乱数で、`site.sh view` が表示する。検証場だけの値である。

## 守っていること

- 全部の箱は、外とつながらない1つの囲い(podman の pod、`--network none`)の中にある。メール、Dropbox、DGX、Slack、本番のサーバーへは、設定の誤りがあっても届かない。`up` は、囲いに外への口が無いことを見てからサーバーを始め、口があれば止める。`status` は、外へつながらないことを実際に試す。
- 本番の `.env`、鍵、トークンは写さない。写しの DB にあった端末の鍵とパスワードは、戻した直後に検証用の値へ替える(`scripts/verification-site/sanitize.sql`)。鍵らしい文字が残っている表は空にし、端末と利用者の表に残っていたら写しごと取り消して止まる。空にした表の名前は、戻すときの画面に出る。ほかの表から参照されていて空にできないときも、写しごと取り消して止まる。社員の名前と NFC タグの番号は、自主検査で使うので残る。
- 写しの DB と図面の画像は PC の外へ出さない。画面を撮った画像にも業務のデータが写るので、PR に貼らない。
- 立てたままの箱の上限は、DB 4GB、サーバー 3GB、画面 0.25GB、端末役 2GB、取り込み役 1GB。サーバーが使えるメモリの量は本番の Pi5 と同じにしてあり、落ちたら本番と同じく始め直す(回数は `status` に出る)。イメージ作りと試しの実行は、ほかの検査と同じ順番待ちに並ぶ。

## 本番に追いつく仕組み

検証場は、本番の Pi5 に自動で追いつく。本番へは何も書かない。反映の手順とは別に動くので、検証場が止まっていても反映は止まらない。

- 版(`site.sh follow`): 本番で動いているサーバーの版を読み、違えば同じ版で立て直す。反映の途中(サーバーが2つ見える、メンテナンス中、起動から10分たっていない)は何もしない。
- 設定: 3機能に関わる名前(`KIOSK_` `GRINDING_` `LEADERBOARD_` `SESSAKU_` `ACTUAL_HOURS_` `PART_MEASUREMENT_` `INSPECTION_DRAWING_` `WEBRTC_` で始まる物)を本番の版のコードから拾い、値が `true`・`false`・数の物だけを読んで合わせる。秘密らしい名前は読まない。
- データ(`site.sh refresh-data`): 毎晩 21:30 JST に、本番の DB の写しを PC へ直接流す。Mac と Pi5 にはファイルを置かない。22:40 JST より後には始めず、40分で打ち切る。最後まで読めない写しと、主な表の行が前の7割より少ない写しは使わず、前の写しで動き続ける。続けて、検査図面の画像を増えた分だけ送る。
- 写しの状態: PC の `~/kenshoba/dump/refresh-status.json` に残る。DGX の検証場が、写しを同期してよいか(`status` が `ok`)と古さ(`dumpCommittedAt`)を見る。`status` は今ある写しの状態(`ok` = 番号 1 に入った、`pending` = まだ入れていない、`rejected` = 断った、`none` = 写しが無い)、`lastAttempt` は最後の取り直しの結果。取り直しに失敗しても、前の写しの `status` は変わらない。
- 待つとき: 台本を流している間と、手で `up` した版を使っている間(最後に使ってから2時間)は、必ず待つ。使い終わったら `site.sh release` を流すと、次の回で追いつく。PC で秒数を比べる測定が動いているときは、3時間まで待つ。
- 立て直しの始まりと終わりの時刻は、PC の `~/kenshoba/log/tatenaoshi.log` に残る。
- 今どうなっているかは `site.sh status` で見る(本番の版、同じかどうか、写しの日付)。
- 本番の接続名は、環境変数 `VERIFICATION_PROD_HOST` か、Mac の `~/.config/verification-site-prod-host` に書く。リポジトリには書かない。

追いつかない物: 端末の OS、ブラウザの版、処理の速さ、要領書の素材、外とつながる機能の設定。

## 写しを新しくする

通常は `refresh-data` が毎晩 21:30 JST に行う。手で入れるときは、PC に控え(`pg_dump -Fc`)を置き、`site.sh data <PC 上のパス>` を流してから `up` する(`data` は行の数の比べをしない)。控えを本番から取るときは Pi5 に負荷がかかるので、進捗追跡の会話と時間を決める。`~/kenshoba/dump/latest.dump` があれば、`data` の既定の控えはそれになる。

## 入っていない物

- 要領書の素材(画像と動画)。自主検査で要領書を開くと、画像は出ない。検査図面の画像は `refresh-data` が入れる。
- 図面の自動読み取りなど、DGX を使う機能。囲いの外にあるため失敗する。
