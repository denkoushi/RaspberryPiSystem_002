# 操作の組み合わせ点検(製番ボード・検査図面・自主検査)

PC が自分で、製番ボード・検査図面・自主検査の操作をランダムに組み合わせて流し続け、結果と不具合の台帳を残す仕組み。AI は呼ばない。

## 何を見るか

- 試験は `apps/api/src/routes/kiosk/production-schedule/__tests__/planning-board-operation-sequences.integration.test.ts`。端末の本物の送信待ちと、本物の API・DB を使う。
- 並べ替え・移動・納期順・完了・着・戻す・固定・一括変更(資源CD・日付)・圏外・応答の遅れや失われ方・開き直しを組み合わせ、「操作が消えない」「端末とサーバーが一致する」などの決まりを確かめる。
- 検査図面(「タブレットで図面を保存する」操作)の試験は `apps/api/src/routes/__tests__/inspection-drawing-operation-sequences.integration.test.ts`。新規保存・改版・資源追加・圏外と復帰・応答を失う・開き直し・別の端末の改版・工程の変更・無効化と有効化を組み合わせ、「受け付けた保存は送信済みか要確認か送信待ちで残る」「同じ saveId は版を2つ作らない」「古い版を元にした保存は別の端末の改版を黙って上書きしない」「通信が戻って流し切ると送信待ちが残らない」「1つの系列で有効な版は1つまで」を確かめる。要確認の片付けと、配置の変更を返す保存(placementFeedback)は入れていない。
- 自主検査の試験は `apps/api/src/routes/__tests__/self-inspection-operation-sequences.integration.test.ts`。開始と再開、作業者と検査員の認証(3人)、下書き、確定と訂正、古い版での保存、同じ内容の送り直し、画面の開き直し、検査員の再測定と最終判定、完了、リセット、削除を組み合わせ、「下書きは確定を下書きに戻さない」「古い版の保存は今の値を黙って上書きしない」「完了した検査は入力と値が揃っている」「完了後と削除後は入力が変わらない」「検査員は作業者と別人で、着手後は作業者の値が固定」「1つの検査・1件番号につき1行」「成功の返事をした保存はサーバーに残る」を確かめる。画面の下書きの自動保存(送るきっかけと再試行)は動かさない。端末は1台で、同時に届く要求、指示数2件・全数以外の抜取り方式、計測機器の使用前点検、氏名で選ぶ認証、公差外の従来の承認と記録承認、紙の帳票、指示数の増減、削除の管理パスワードの照合は見ない。
- 道具は `scripts/operation_sequences/`(Python 標準ライブラリだけ)。検査は、いつもの `pnpm` の検査の列で流れる。

## 3つの使い方

1. **長期の総点検**: `run`。timer で繰り返し、`main` を流し続ける。
2. **反映の前の点検**: `python3 -m scripts.operation_sequences.cli check --ref <SHA> --minutes 20`(作りかけのフォルダは `--source <フォルダ>`。未コミットの変更も込み)。台帳の全件を流し直してから、時間いっぱいランダムに流す。終了コードは合格=0、不合格=1、流せなかった=2。台帳に残っている不具合が直っていなければ不合格になる。
3. **指定した機能だけの総点検**: 上のどれにも `--area` を付ける。`planning-board`(製番ボード、省略時)、`inspection-drawing`(検査図面)、`self-inspection`(自主検査)。製番ボード以外の台帳と記録は、状態の置き場の下の `inspection-drawing/`・`self-inspection/` に分かれる。足す時は `cli.py` の `AREAS` に名前・試験・環境変数の接頭辞を足し、同じ形の環境変数と `OPSEQ_RESULT` の行に対応した試験を書く。

`check` は長期の台帳と記録を読むだけで、自分の分は `check/` の中に残す。`run` の回が流れている間は、終わるまで待つ。時間は目安で、1かたまりの準備の分だけ超えることがある。

## 全機能の点検状況

`python3 -m scripts.operation_sequences.cli features` で、機能ごとに「総当たり点検あり」「台本のみ」「点検なし」を出す(`--markdown docs/guides/feature-check-status.md` で [一覧](./feature-check-status.md) を作り直す)。
機能の一覧は `scripts/operation_sequences/features.json`。画面の経路・API の登録関数・e2e・台本を足したら割り当てる。漏れや実在しない物があると終了コード1。

## 動き

- 起動1回につき、`origin/main` を取り直し、次を流して終わる。
  1. その版をまだ確かめていなければ、台帳の全件(解決済みも)の手順を流し直す。
  2. ランダムな組み合わせを1かたまり(8本、1本150秒)。版ごとに4,000通りまで続け、届いた後は1時間に1かたまり。
- `main` に試験がまだ無い間は、`latest.txt` にそう書くだけで終わる。

## 結果の見方

状態の置き場は `~/.local/state/operation-sequences/`。

| ファイル | 中身 |
|---|---|
| `latest.txt` | 今の様子の1行。ふだんはこれだけ読めばよい |
| `issues.json` | 不具合の台帳 |
| `runs.jsonl` | 流した記録(版、種、通り数、保存数、操作ごとの回数、合否、流せなかった理由、秒) |
| `logs/` | 不合格か流せなかった回の出力。新しい200個まで |

`latest.txt` の言葉: 「合格」は今の版で目標まで流れて未解決が無い。「点検中」は目標の途中。「不具合あり」は未解決がある。「流せなかった」は直前の回が結果を出せなかった(合格でも不合格でもない)。「不合格(試験が落ちた)」は今の版で、結果の行に出ない失敗(固定の手順の試験や後始末)があった(`check` も不合格になる)。「決まり以外のエラーあり」は今の版で一度でも出たら後の回が通っても残り、版が進むと消える。詳しくは `logs/`。

## 台帳の読み方

- 1件は `OPS-番号`。`rule` は破れた決まり、`steps` は落ちる最短の手順(操作の種類と数)、`seed` は見つけた時の種。
- 同じ決まりで、使う操作の種類が一方に含まれる物は1件にまとめる(`count` が見つかった回数)。手順は短い方を残す。解決済みの物がまた落ちた時は、新しい手順に替える。
- `state` は `open`(未解決)か `resolved`(別の版で流し直して合格)。また落ちると `open` に戻り、`reopened` が増える。
- `flaky` は、同じ版で流し直すと合格した回数(再現が不安定)。

## 手順を手で流し直す

試験は環境変数 `PLANNING_BOARD_SEQUENCE_SEED`(検査図面は接頭辞が `INSPECTION_DRAWING_SEQUENCE_`、自主検査は `SELF_INSPECTION_SEQUENCE_`)・`RUNS`・`TIME_LIMIT_MS`・`REPLAY` を読む。この PC の検査の列は環境変数を送らないので、道具は未追跡の `zz-opseq-*.integration.test.ts` の中で設定してから試験を読み込み、流した後に消す。

## 動かし方・止め方

- 様子を見る: 道具を置いたフォルダで `python3 -m scripts.operation_sequences.cli status`
- 1回だけ流す: `python3 -m scripts.operation_sequences.cli run`
- 続けて動かす: `scripts/operation_sequences` の写しを `~/tools/operation-sequences/scripts/` に置き、`systemd/` の2つを `~/.config/systemd/user/` へ写して `systemctl --user daemon-reload` と `systemctl --user enable --now operation-sequences.timer`
- 止める: `systemctl --user disable --now operation-sequences.timer`(流している回も止めるなら `systemctl --user stop operation-sequences.service`)

## できないこと

- 画面の見た目、実機、本番のデータ、2台の端末の同時操作は見ない(端末は1台)。
- ランダムなので、合格は不具合が無い証明ではない。
- 不具合は直さない。通知も出さない。
- 流し直しが結果を出せない手順が台帳にあると、その版ではランダムな分へ進まず、毎回流し直しをやり直す。`latest.txt` に「流せなかった」が続く時は `logs/` を見る。
- 試験の操作の名前や数の意味を変えると、台帳の古い手順は別の操作になる。
- 流す専用の clone(`repo/`)は手元の作業フォルダの origin の URL から直接作る(認証は git の credential helper)。手で汚されると、消さずに止まる。以前の方式で作った `repo/` は作り直されないので、1度消す。
