# 自宅の PC に検証場を作り、製番ボード・自主検査・検査図面を実機へ入れる前に試す


## Purpose / Big Picture


使う人が一番使う3機能(製番ボード、自主検査、検査図面)の不具合と遅さを、現場の端末へ入れる前に自宅の Ubuntu PC で見つけられるようにする。1つの命令で、指定したコミットのサーバーと画面が PC で立ち上がり、本番の写しのデータと、現場の端末の役をするブラウザがつながる。その上で、操作、通信断、2台同時の編集、長時間の開きっぱなしを試せる。

検証場は手段であり、目的は3機能の欠陥を見つけて直すことである。検証場は動く最小の形で止め、総点検へ進む。

この文書は `.agent/PLANS.md` に従って更新する。


## Progress


- [x] (2026-12-27 13:50Z) PC の空き、既存の写しの DB、検査の順番待ち、本番の構成を調べた。
- [x] (2026-12-27 13:46Z) 検証場専用の DB に、PC にあった本番の写し(日程の最新は 2026-12-24)を戻した。34秒。
- [x] (2026-12-27 16:00Z) 段1: `up` で指定コミットのサーバーと画面が立ち上がり、端末役2台で3機能が開いて保存できる。
- [x] (2026-12-27 16:00Z) 段1: 通信断と復帰、2台同時の編集、長時間のメモリの記録を1つずつ流した証拠を残す。
- [x] (2026-12-27 16:00Z) 段1: 使い方の文書 `docs/guides/pc-verification-site.md` を書く。
- [x] (2026-12-27 16:00Z) 段2: 開発 → PC → 試す端末 → 全端末の順を、既存の開発の決まりへ短く足す。
- [x] (2026-12-28) 段3の一覧を `docs/plans/three-features-review.md` に作り、自主検査と検査図面を一通り点検した。
- [x] (2026-12-28) 本番の版と設定に自動で追いつく `follow` を作り、89秒で立て直ることと、同じ版なら何もしないことを確かめた(ユーザーの決定「3つとも作る」)。本番の新しい写しへ替える `refresh-data` は、まだ1回も流していない。
- [x] (2026-12-28) 端末役の速さを実機に合わせる `--pace` を作った。自宅の stonebase01 で測った4つの画面を開く秒と、6%以内で合った(処理6倍、遅れ200ミリ秒、8 Mbps)。
- [ ] 取り込みを流しながら、開いたままの画面のメモリを比べる。
- [ ] 段3(製番ボードと、残りの直し): 機能の一覧、欠陥の一覧を作り、重い順に再現 → 直す → 前後比べをする。
- [ ] integrationPending。PR、必須 CI、main への取り込み、作業ツリーの整理。


## Surprises & Discoveries


- PC の podman 4.9.3 に入っている buildah 1.33.7 は、`Dockerfile.api` が使う `COPY --exclude` を読めない。CI と同じ BuildKit を箱で動かして作る。
- `scripts/ci/rehearse-release-runtime.sh` が、本番のイメージを隔離して動かす手順(役割の分かれた DB、読み取り専用の箱、保存先)をすでに持っている。検証場はこの形に合わせる。
- 本番の端末の表示方式は2つではなく3つある。ローカル運用(仙台01)、圏外表示だけ(ほかの Pi4)、どちらも無し(閲覧タブレット、Mac)。写しの時点で Pi4 8台はすべて圏外表示が有効だった。

- 画面は `client-key-` で始まる端末キーしか受け付けない。検証用の鍵もこの形にした。
- サーバーの箱の上限を 2GB にすると、Node が使えるメモリが 1120MB に縮み、46分で落ちた。本番の Pi5 は上限なしで 2240MB である(2026-12-28 00:47 JST に確認。使用は 651MB)。検証場を本番と同じ量に直した。


## Decision Log


- 決定: QEMU で CPU をまねるラズパイは使わない。理由: 速さが実機と合わず、速さの合否に使えない。OS の設定や反映の手順を試す必要が出たら別に決める。2026-12-27 ユーザー了承。
- 決定: 全部の箱を、外とつながらない1つの囲い(podman の pod、`--network none`)に入れる。理由: メール、Dropbox、DGX、Slack、本番のサーバーへ、設定の誤りがあっても送れない。設定で1つずつ止める方法は、足りない所があっても気づけない。
- 決定: 本番の `.env` は写さない。JWT などは検証用の値を PC で作る。写しの DB に入っている端末キー、管理者のパスワード、納期のパスワードは、戻した直後に検証用の値へ書き換える。
- 決定: 写しは PC にある 12/25 の控えから始める。理由: 本番の Pi5 へ重い読み取りをかけずに済み、3機能の試しには足りる。新しい写しへの替え方は使い方の文書に書く。
- 決定: 要領書の素材(約1.6GB)は写さない。理由: 3機能の主な操作に要らない。自主検査で要領書の画像を見る所を点検するときに、必要な分だけ足す。
- 決定: 立てたままにする分の上限は、DB 2GB、サーバー 3GB、画面 0.25GB、端末役 2GB、CPU は合わせて4個までとする。試しの実行は PC の順番待ち(Slurm)に並べ、検査を圧迫しない。
- 決定: デプロイの仕組みに、検証場を必ず通す段は足さない。足すときはユーザーに聞く。
  - 2026-12-28 の見直し: ユーザーが「実機反映前に使うルール」にすると決めた。Pi5 のサーバーか画面が変わる反映は、反映の担当が直前に基本の3本を流す。自動で止める仕組みは、今も入れない。決まりは `docs/guides/deployment.md` の「反映の直前の検証場」にある。


## Outcomes & Retrospective


未完了。


## Context and Orientation


PC は自宅の Ubuntu PC(x86_64、podman)。接続先は Mac の `~/.config/verification-site-host` に書く。検査(lint、型、テスト)と製番ボードの測定が同じ PC を使うので、重い仕事は順番待ちに並べる。ほかの作業の DB には触らない。検証場の物はすべて PC の `~/kenshoba` と、名前が `kenshoba` で始まる箱に置く。

本番の Pi5 は、PostgreSQL 18(`pgvector/pgvector:pg18`)、API(`infrastructure/docker/Dockerfile.api`)、画面を配る Caddy(`infrastructure/docker/Dockerfile.web`)を Docker で動かす。検証場は同じ Dockerfile から PC 用(linux/amd64)のイメージを作り、画面の箱は本番の片側と同じ `Caddyfile.slot.template` で動かす。

端末役は、Playwright の Chromium を 1920×1080 で開いたものである。端末の方式は DB の `ClientDevice` の `localOperationEnabled` と `planningBoardOfflineEnabled` で決まり、画面は URL の `clientKey` で端末を見分ける。端末役ごとに小さな中継(TCP の代理)を通すので、1台だけ通信を切ったり、返事を止めたりできる。

- `scripts/verification-site/site.sh`: Mac から呼ぶ入口。
- `scripts/verification-site/remote.sh`: PC の側で箱を作り、動かす。
- `scripts/verification-site/sanitize.sql`: 写しの中の秘密を検証用の値へ替え、仙台01 の役を足す。
- `scripts/verification-site/terminals.mjs`: 端末役と、通信を切る中継。
- `scripts/verification-site/scenarios/`: 試しの台本。
- `docs/guides/pc-verification-site.md`: 使い方。


## Plan of Work


段1では、まず手で1回立ち上げて成り立つことを確かめ、同じ手順を上の台本にする。台本で立ち上げ直し、3機能を両方式で開いて保存し、通信断、同時編集、メモリの3つを流す。

段2では、`.cursor/rules/10-quality-ci-and-tests.mdc` か `docs/guides/development.md` のどちらか1か所へ、3機能を変えたときの順(PC の検証場 → 仙台01 か stonebase01 → 全端末)を短く足す。

段3では、3機能の画面と操作の一覧を作り、間違った動き、遅さ、長く開いたときのメモリ、通信断、同時に触ったときの5つの点で試す。欠陥は一覧にして重い順に直す。製番ボードの直しは、速さとメモリの作業をしている会話と担当を決めてから行う。


## Concrete Steps


作業ツリーの直下で次を流す。

    scripts/verification-site/site.sh up
    scripts/verification-site/site.sh status
    scripts/verification-site/site.sh run three-screens
    scripts/verification-site/site.sh run offline-recovery
    scripts/verification-site/site.sh run two-terminals
    scripts/verification-site/site.sh memory
    scripts/verification-site/site.sh view


## Validation and Acceptance


- `up` の後、`status` がコミット、3つの箱、`/api/system/health` の `ok`、端末役2台を示す。
- `run three-screens` が、ローカル運用と圏外表示の両方の端末役で、製番ボード、自主検査、検査図面を開いて保存し、開き直しても値が残ることを確かめる。
- `run offline-recovery` が、切断中の操作が復帰後に1回だけ届くことを DB で確かめる。
- `run two-terminals` が、2台で同じ物を触ったとき、両方の画面と DB が同じ値へそろうことを確かめる。
- `memory` が、開きっぱなしの端末役の時刻ごとの JavaScript のメモリと部品の数を示す。
- 囲いの中から外の IP アドレスとホスト名へつながらないことを、`status` が毎回試して示す。


## Idempotence and Recovery


`up` は何度流してもよい。DB は毎回、元の写しから作り直す(`--keep-data` で今の DB を残す)。`down` は検証場の箱だけを消し、元の写しとイメージの作り置きは残す。PC の `~/kenshoba` と、名前が `kenshoba` で始まる箱と保存先を消せば、全部元に戻る。


## Artifacts and Notes


段1の通し(2026-12-28 00:48〜00:59 JST、写しから作り直した直後)。記録は PC の `~/kenshoba/log/run-<台本>-20261228-…/`。

    up                 80秒(イメージ 64秒、DB 9秒、起動 5秒)
    three-screens      12/12 合格
    offline-recovery   8/8 合格(接続を断つ、返事を返さない、の両方)
    two-terminals      3/4。落ちた1つは台本の誤りだった(下の「訂正」)
    memory             開いて5分後と10分後で、仙台01 が 39.5 → 40.4MB、stonebase01 が 40.8 → 45.2MB
    status             外への接続は3つとも失敗。サーバーの始め直し 0 回

段3で調べる候補(原因は未確認)。

- 訂正: 「自主検査で2台が同じ測定点へ同時に入れると、断られた側に理由が出ない」は誤り。「他端末で更新されています。再読み込みしてください。」と出ていて、台本が入力件のボタンを押したことで消していた。
- 製番ボード: 通信が戻った後に開き直した仙台01 が、30秒以上「圏外」のままだった。`offline-recovery` で1回だけ起きた(記録 `run-offline-recovery-20261228-003300`)。
- 製番ボード: 一覧の全部を読むのにサーバーで1回 4.5〜5 秒かかる。


## Interfaces and Dependencies


新しい依存は PC の箱 `docker.io/moby/buildkit:v0.27.1` だけで、リポジトリの依存は増やさない。端末役の箱は、Playwright 1.64.1 の公式イメージへ npm の `@playwright/test` を足して検証場専用に作る。
