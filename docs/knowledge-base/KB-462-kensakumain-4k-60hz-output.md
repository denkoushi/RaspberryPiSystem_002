# KB-462: kensakuMain の 4K モニタが 30Hz で出ていて、製番ボードの操作が重く感じた

- Status: `active`
- Scope: Pi4 キオスク `raspberrypi4`(kensakuMain、50インチ 4K モニタ JAPANNEXT JN-V50U-M)の画面出力。

## Context

2026-12-08。製番ボードのガントの操作が「遅い体感」と言われた。止まっている時でも画面の書き換えが毎秒31回で、出力が 3840x2160 30Hz だった。ケーブルは Pi4 の HDMI1 端子、config.txt に `hdmi_enable_4kp60` なし。

## 60Hz にした手順

1. Pi4 側のケーブルを HDMI0 端子(電源側)へ挿し替える。Pi4 で 4K60 が出るのは HDMI0 だけ。
2. `/boot/firmware/config.txt` の `[all]` に `hdmi_enable_4kp60=1` を足して再起動する。
3. モニタのメニュー「各種設定 → HDMI 4K」を「エンハンスメント」にする。既定のままだと、モニタが 4K は 30Hz までしか申告しない(`wlr-randr` で 60Hz は 1920x1080 以下だけ)。

結果: `wlr-randr` で 3840x2160 60Hz(current)、ページの requestAnimationFrame は毎秒61回。取り消しドラッグの遅れは p50 59〜66ms / p90 118〜119ms、コマは p50 17ms(30Hz のときは 33ms)。利用者の体感はマウスカーソルの動きが軽くなった。

## 反映の仕組み

- 2 は `infrastructure/ansible/roles/release_kiosk/tasks/host-hdmi-4kp60.yml` が通常のデプロイの後処理で保つ。inventory で `kiosk_hdmi_enable_4kp60: true` の端末(今は raspberrypi4 だけ)に、行が無ければ `[all]` の末尾に1行だけ足す(控えは `/var/backups/config.txt.<時刻>`)。再起動はしないので、次の起動から効く。末尾の節が `[all]` でないときや別の値が入っているときは触らずに報告だけする。
- 1 と 3 は人の作業。端末やモニタを替えたら、この2つも合わせて確かめる。

## 残り

- 札を離した後の 0.4〜1.3 秒の固まり(保存→ボードの取り直し→描き直し)は出力とは別の問題で、プログラム側で直す。
