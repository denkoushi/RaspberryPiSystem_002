# KB-463: Pi4 キオスクでモニターの信号が切れたあと画面出力がオフのまま戻らない

- Status: 本番反映済み（2026-12-09、#3449）
- Scope: Raspberry Pi 4 キオスク端末（labwc 0.20 + Xwayland の Chromium）
- Date: 2026-12-09

## Symptoms

2026-12-09 07:31 JST、`raspi4-kensaku-stonebase01` のモニターが真っ暗になった。端末、ブラウザ、Pi5 への状態連絡は動き続け、ブラウザは製番ボードを表示したままだった。

## Investigation

- `/sys/class/drm/card1-HDMI-A-1` は `connected` だが `enabled=disabled`、`dpms=Off`。`wlr-randr` でも `Enabled: no`。
- labwc の記録（`/home/kiosk-display/.xsession-errors`。時刻は labwc 起動からの経過時間）で、07:31:37 に `drmCrtcGetSequence: Invalid argument`、`connector HDMI-A-1: liftoff_output_apply failed: Operation not permitted` のあと、出力が外れていた。同時刻に wayvnc が `Selected output HDMI-A-1 went away` を記録。カーネルにホットプラグの記録はない。
- StoneBase では 12/07〜12/09 の朝（7〜10時）に同じ「went away」が6回あった。StoneBase は帰宅時に人がモニターの電源を切り、出社時に入れている（2026-12-09 に確認）。電源を入れたときにモニターが接続を一度切ってつなぎ直すのが引き金で、端末側にはその直前に何も起きていない。それまでの5回は1〜2秒でつながり直して自動で戻っていた（直後にパネルの nm-applet が出し直されている）。今回だけ、つなぎ直しの書き込みが失敗して出力がオフのまま残った。失敗した理由は特定できていない。
- 12/08 の 09:47 までは HDMI-A-2、12/09 は HDMI-A-1 で、その間にケーブルが本体の別の端子へ挿し替えられている。
- kanshi は空の設定で動いており（`no profile matched`）、外れた出力を戻すものが無かった。
- 手で戻すとき、`wlr-randr --output HDMI-A-1 --on` と `--mode` 指定は `failed to apply configuration` で失敗し、`--on --preferred` で戻った。

## Fix

`kiosk-display-self-heal.timer` が起動2分後から30秒おきに root で確認する。labwc の持ち主とその `wayland-N` ソケットを探し、`wlr-randr --json` で `enabled: false` の出力のうち、DRM の connector が `connected` のものだけに `wlr-randr --output <名前> --on --preferred` を最大3回試す。結果は `logger -t kiosk-display-self-heal` に1行残す。正常時は何もせずログも出さない。出力名、ユーザー、ソケット名は固定しない。

標準デプロイ（`release_kiosk`）と通常の kiosk ロールで配置する。既定は `kiosk_display_self_heal_enabled: true`。端末単位で止めるときは inventory で false にする。

## Validation

- `scripts/ci/tests/test_kiosk_display_self_heal.py`（接続中でオフ→戻す、未接続→触らない、全部オン→触らない、labwc なし、2回失敗後に成功、3回とも失敗）と、関係する Ansible のテスト計455件が合格。
- 反映前に StoneBase で同じスクリプトを1回手で動かし、正常時は何も変えずに終わることを確かめた。
- 本番反映: Pi4 キオスク8台は run `20261209-000118-523465`（StoneBase 以外の7台）と run `20261209-005559-1b2d14`（StoneBase、Result=success）で入った。8台とも `kiosk-display-self-heal.timer` が active、直近の実行が success。
- StoneBase で 10:34:33 JST に `wlr-randr --output HDMI-A-1 --off` で出力を切ったところ、10:35:07 に自動復旧が1回目で戻した（`re-enabled HDMI-A-1 on attempt 1`、切ってから34秒）。
- 1回目の反映で StoneBase だけ失敗したのはこの変更が原因ではない。前日の Wayland 試験で IBus の入力エンジンが `mozc-on` に替えられたまま残り、反映の確認（`mozc-jp` と一致するか）で止まった。`ibus engine mozc-jp` で戻してから再反映した。

## Recovery

その場で戻すときは、端末で次を実行する（ユーザー名とソケット名は端末に合わせる）。

```bash
sudo -u kiosk-display env XDG_RUNTIME_DIR=/run/user/1001 WAYLAND_DISPLAY=wayland-0 wlr-randr --output HDMI-A-1 --on --preferred
```
