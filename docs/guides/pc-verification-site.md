# 検証場(自宅の Ubuntu PC)の使い方

本番と同じ Dockerfile から作ったサーバーと画面、本番の写しの DB、端末の役をするブラウザ2台を、自宅の Ubuntu PC で動かす。実機へ入れる前に、製番ボード・自主検査・検査図面の操作、通信断、同時の編集、開きっぱなしを試すために使う。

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
scripts/verification-site/site.sh status             # 動いている版、箱の状態、外へつながらないこと
scripts/verification-site/site.sh run three-screens  # 3機能を開いて保存する
scripts/verification-site/site.sh run offline-recovery
scripts/verification-site/site.sh run two-terminals
scripts/verification-site/site.sh run self-inspection-review      # 自主検査の点検(後ろに S5 S9 のように番号を付けて選べる)
scripts/verification-site/site.sh run inspection-drawing-review   # 検査図面の点検(同じく D1 D4 など)
scripts/verification-site/site.sh run planning-board-review B6 B8s  # 製番ボードの点検(番号を分けて流す。後ろの s は stonebase01 の方式)
scripts/verification-site/site.sh memory             # 開きっぱなしの2台のメモリの記録(5分ごと)
scripts/verification-site/site.sh view               # Mac のブラウザで見る(表示された URL を開く)
scripts/verification-site/site.sh down               # 止める
```

- 検証場は1つだけで、`up` は前の版と入れ替わる。使う前に `status` で、だれの版が動いているかを見る。試しの実行中は `up`、`down` と、ほかの台本が断られる。
- `up` は DB を元の写しから作り直す。試しで変えたデータは残らない。
- 試しの記録(手順ごとの合否と秒、落ちた時点の画面、通信の失敗)は PC の `~/kenshoba/log/run-<台本>-<時刻>/` に残る。

`three-screens`、`offline-recovery`、`two-terminals` は基本の3本で、Pi5 への反映の直前にも、反映の担当が流す([決まり](deployment.md#反映の直前の検証場))。3本を続けて流すと約11分かかる。`two-terminals` は、2台がたまたま5分ごとの読み直しを待つと5分ほど延びる。

## 端末の役

| 端末 | 方式 | 鍵 |
|---|---|---|
| 仙台01(開きっぱなし) | ローカル運用 | `client-key-kenshoba-sendai01` |
| stonebase01(開きっぱなし) | 圏外表示だけ | `client-key-kenshoba-stonebase01` |
| sessaku01、kensakumain | 圏外表示だけ | `client-key-kenshoba-<名前>` |
| aiwa(閲覧タブレット) | どちらも無し | `client-key-kenshoba-aiwa` |

管理画面と納期の管理のパスワードは、PC が作った乱数で、`site.sh view` が表示する。検証場だけの値である。

## 守っていること

- 全部の箱は、外とつながらない1つの囲い(podman の pod、`--network none`)の中にある。メール、Dropbox、DGX、Slack、本番のサーバーへは、設定の誤りがあっても届かない。`up` は、囲いに外への口が無いことを見てからサーバーを始め、口があれば止める。`status` は、外へつながらないことを実際に試す。
- 本番の `.env`、鍵、トークンは写さない。写しの DB にあった端末の鍵とパスワードは、戻した直後に検証用の値へ替える(`scripts/verification-site/sanitize.sql`)。鍵らしい文字が残っている表は空にし、端末と利用者の表に残っていたら写しごと取り消して止まる。空にした表の名前は、戻すときの画面に出る。ほかの表から参照されていて空にできないときも、写しごと取り消して止まる。社員の名前と NFC タグの番号は、自主検査で使うので残る。
- 写しの DB と図面の画像は PC の外へ出さない。画面を撮った画像にも業務のデータが写るので、PR に貼らない。
- 立てたままの箱の上限は、DB 2GB、サーバー 3GB、画面 0.25GB、端末役 2GB。サーバーが使えるメモリの量は本番の Pi5 と同じにしてあり、落ちたら本番と同じく始め直す(回数は `status` に出る)。イメージ作りと試しの実行は、ほかの検査と同じ順番待ちに並ぶ。

## 写しを新しくする

PC に新しい控え(`pg_dump -Fc`)を置き、`site.sh data <PC 上のパス>` を流してから `up` する。控えを本番から取るときは Pi5 に負荷がかかるので、進捗追跡の会話と時間を決める。

## 入っていない物

- 要領書の素材(画像と動画)。自主検査で要領書を開くと、画像は出ない。
- 図面の自動読み取りなど、DGX を使う機能。囲いの外にあるため失敗する。
