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

## Chromium の Wayland 起動

- 4K でのドラッグ中の描画を改善するため、inventory の `raspberrypi4`（kensakuMain）に `kiosk_display_backend: wayland` を設定した。12/09 に現場確認が済んだので、続けて `raspi4-kensaku-stonebase01` にも設定した。stonebase の現場確認も済んだので、labwc が 0.20.2 の `raspi4-assembly-02` にも設定した。残りの robodrill01・fjv60-80・sessaku-01（labwc 0.9.2）と assembly-01・kensaku-02（0.9.7）は、12/09 夜(19:15〜21:5x JST)に [KB-421](./KB-421-kensakumain-video-freeze-os-upgrade.md) と同じ手順で OS 全体を更新して labwc 0.20.2 にしたうえで、まとめて設定した。これで全キオスクが Wayland になる。実機試行では SwapBuffers が約40ms から約4ms になり、ドラッグ中の画面更新が約3割増えた。
- 標準リリースは labwc 0.20 以上を確認し、日本語入力に必要な `ibus-wayland` を導入する。元に戻すときは `kiosk_display_backend: x11` に変更して標準リリースを適用する。導入済みのパッケージは残る。
- 反映後は Chromium の `chrome://version` で `--ozone-platform=wayland` を確認し、`pgrep -u kiosk-display -x ibus-wayland` で入力ブリッジの稼働を確認する。Chromium は本体の `/proc/<pid>/cmdline` を空白区切りの1つの文字列に書き換えるので、NUL 区切りの前提で引数を探さない(12/09 の初回反映はこれで確認に落ち、自動で元に戻った)。製番ボードでタイトルバーが出ないこと、日本語入力とドラッグができることを確かめる。
- ポインタを左上の隅に0.3秒置くと Wi-Fi パネルが開き、製番ボードをクリックすると閉じることを確認する。
- 製番ボードの入力欄で日本語を入力して変換し、変換候補の窓が表示されることを確認する。

## 残り

- 札を離した後の 0.4〜1.3 秒の固まり(保存→ボードの取り直し→描き直し)は出力とは別の問題で、プログラム側で直す。
