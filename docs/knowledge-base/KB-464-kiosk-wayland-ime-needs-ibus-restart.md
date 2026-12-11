# KB-464: Wayland 方式に切り替えた Pi4 キオスクで、半角/全角キーを押しても日本語にならない

- Status: `resolved`(2026-12-11 に8台とも対処済み)
- Scope: Pi4 キオスク全台(`kiosk_display_backend: wayland`)の日本語入力(IBus + Mozc + `ibus-wayland`)
- Related: [KB-462](./KB-462-kensakumain-4k-60hz-output.md)(Chromium の Wayland 起動)、[Runbook: キオスク備考欄 日本語入力不具合の診断](../runbooks/kiosk-ime-diagnosis.md)

## 症状

2026-12-11、FJV(`raspi4-fjv60-80`)の要領書を作る・直す画面で、半角/全角キーを押しても英字のまま入った。stonebase(`raspi4-kensaku-stonebase01`)では入った。FJV では 12/4 は入っていて、キーボードは変わっていない。

## 原因

12/8〜12/9 に Chromium を Wayland 方式へ切り替えた標準リリースで、`ibus-wayland` が入った。そのとき、すでに動いていた `ibus-daemon` は起動し直されず、`ibus-wayland` より前に起動した `ibus-daemon` がそのまま使われていた。この状態の端末では、半角/全角キーで Mozc のひらがなに切り替わらない。

| 端末 | `ibus-daemon` の起動 | `ibus-wayland` の導入 |
|---|---|---|
| stonebase | 12/8 16:58(別の作業で手で起動し直していた) | 12/8 16:57 |
| FJV、robodrill01、sessaku-01、assembly-01、kensaku-02 | 12/9 夜の再起動時 | 12/9 22:33〜22:34 |
| raspberrypi4(kensakuMain) | 12/8 9:59 | 12/9 0:41 |
| assembly-02 | 12/5 | 12/9 14:16 |

確かめた方法: robodrill01 の Chromium に一時的な入力欄を出し、uinput で半角/全角(KEY_GRAVE)→ `nihongo` → スペースを送った。起動し直す前は `nihongo` のまま、`ibus-daemon` を起動し直した後は `日本語` になった。FJV でも起動し直した後は `日本語` になり、現場の本物のキーボードでも入ることを確かめた。

`ibus-wayland` のパッケージは `/usr/libexec/ibus-wayland` だけを入れる。起動し直すと直る仕組みまでは調べていない。

違いが無かったもの(8台とも同じ): ibus 1.5.32、ibus-mozc、Chromium の `--enable-wayland-ime --wayland-text-input-version=3`、labwc 0.20.2、XKB `jp`、Mozc の設定ファイル、キーボードの種類(SEM・SIGMACHIP とも JIS 配列で、半角/全角は KEY_GRAVE を送る)。

## 対処

kiosk-display のセッションで、元と同じ引数と環境で `ibus-daemon` を起動し直し、Mozc を選び直す。画面とブラウザは閉じない。`ibus-wayland` は `kiosk-launch.sh` のループが3秒以内に起動し直す。

```bash
uid=$(id -u kiosk-display)
E="XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0 DISPLAY=:0 XDG_RUNTIME_DIR=/run/user/$uid DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$uid/bus"
sudo -u kiosk-display env $E LANG=<元の daemon と同じ> GTK_IM_MODULE=ibus XMODIFIERS=@im=ibus QT_IM_MODULE=ibus \
  ibus-daemon -drx --replace --single --panel=disable --config=disable --emoji-extension=disable
sleep 8
sudo -u kiosk-display env $E ibus engine mozc-jp
```

- `WAYLAND_DISPLAY` と `DISPLAY` を付け忘れると、`ibus-wayland` が「Cannot connect to ibus-daemon」で起動を繰り返す。そのうえ古い daemon も残る。付け忘れたときは、付けて起動し直し、残った方の daemon を止める。
- 起動し直した直後は、Mozc が選ばれていない(`No engine is set`)。最後の `ibus engine mozc-jp` を省かない。
- 端末を再起動しても直る。

2026-12-11 15:24〜15:30 に、FJV、robodrill01、raspberrypi4、sessaku-01、assembly-01、assembly-02、kensaku-02 で対処した。

## 再発防止

`ibus-wayland` はもう全台に入っているので、今の端末では再起動しても同じことは起きない。新しい端末を Wayland 方式にするときは、`ibus-wayland` を入れた後に `ibus-daemon` を起動し直すか、端末を再起動する。そのあと半角/全角キーで日本語に切り替わることを確かめる。

## 未確認

起動し直す前の robodrill01 では、Ctrl+Space で日本語に切り替わった。起動し直した後の FJV と robodrill01 では、Ctrl+Space では英字のままだった。半角/全角キーでの使い方には影響しないので、理由は調べていない。
