# KB-464: Wayland 方式に切り替えた Pi4 キオスクで、半角/全角キーを押しても日本語にならない

- Status: `resolved`(2026-12-11 に8台とも対処済み)
- Scope: Pi4 キオスク全台(`kiosk_display_backend: wayland`)の日本語入力(IBus + Mozc + `ibus-wayland`)
- Related: [KB-462](./KB-462-kensakumain-4k-60hz-output.md)(Chromium の Wayland 起動)、[Runbook: キオスク備考欄 日本語入力不具合の診断](../runbooks/kiosk-ime-diagnosis.md)

## 症状

2026-12-11、FJV(`raspi4-fjv60-80`)の要領書を作る・直す画面で、半角/全角キーを押しても英字のまま入った。stonebase(`raspi4-kensaku-stonebase01`)では入った。FJV では 12/4 は入っていて、キーボードは変わっていない。

## 原因(2026-12-11 夕方に見直し。確定していない)

最初は「`ibus-wayland` より前に起動した `ibus-daemon` では、半角/全角キーで Mozc のひらがなに切り替わらない」と考えた。下の robodrill01 の試験がその根拠だったが、同じ日の再試験で、その試験結果は別の理由でも説明できると分かった(「切り替えキーの効き方」)。

確かめられたのは次の2つだけ。

- FJV では、14:45 に `ibus-daemon` を起動し直した直後は Mozc が選ばれておらず(`No engine is set`)、英字しか入らなかった。15:08 に `ibus engine mozc-jp` で選び直した後は入った。
- 起動し直した後の端末では、半角/全角キーで日本語入力のオンとオフが切り替わる。

起動し直す前の FJV で英字のままだった理由は分かっていない。日本語入力がすでにオンの所で半角/全角を押すとオフになるので、それで英字になった可能性もある。オンかオフかを示す表示は、キオスクには出ていない(`--panel=disable`、`org.freedesktop.ibus.panel show 0`)。

以下の表は、最初に原因と考えたときの記録として残す。

| 端末 | `ibus-daemon` の起動 | `ibus-wayland` の導入 |
|---|---|---|
| stonebase | 12/8 16:58(別の作業で手で起動し直していた) | 12/8 16:57 |
| FJV、robodrill01、sessaku-01、assembly-01、kensaku-02 | 12/9 夜の再起動時 | 12/9 22:33〜22:34 |
| raspberrypi4(kensakuMain) | 12/8 9:59 | 12/9 0:41 |
| assembly-02 | 12/5 | 12/9 14:16 |

最初の試験: robodrill01 の Chromium に一時的な入力欄を出し、uinput で半角/全角(KEY_GRAVE)→ `nihongo` → スペースを送った。起動し直す前は `nihongo` のまま、`ibus-daemon` を起動し直した後は `日本語` になった。ただし、この試験は試験の前の状態(オンかオフか)を見ていない。FJV でも起動し直した後は `日本語` になり、現場の本物のキーボードでも入ることを確かめた。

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

原因が確定していないので、確かな再発防止は無い。新しい端末を Wayland 方式にするときは、`ibus-wayland` を入れた後に `ibus-daemon` を起動し直すか、端末を再起動する。そのあと半角/全角キーで日本語に切り替わることを確かめる。

## 切り替えキーの効き方(2026-12-11 夕方に robodrill01 で確かめた)

同じ入力欄で、キーを押す前の状態も見ながら試した。各行は、欄を空にしてから(キーを押し)`nihongo` → スペース → Enter を送った結果。

| 押したキー | 結果 |
|---|---|
| なし | `nihongo`(オフ) |
| 半角/全角 | `日本語`(オンになった) |
| なし | `日本語`(オンのまま) |
| Ctrl+Space | `日本語`(変わらない) |
| なし | `日本語` |
| Ctrl+Space | `日本語`(変わらない) |
| 半角/全角 | `nihongo`(オフになった) |
| なし | `nihongo` |

- 半角/全角はオンとオフを切り替える。入力欄を移ってもオンかオフかは残る。
- Ctrl+Space は何もしない。端末の設定 `org.freedesktop.ibus.general.hotkey triggers` には `<Control>space` と `Zenkaku_Hankaku` が入っているが、この設定を読んで切り替えるのは ibus のパネル(`/usr/libexec/ibus-ui-gtk3`)だけで、キオスクではパネルを止めて起動している(`--panel=disable`)。Mozc の既定のキー割り当てにも Ctrl+Space は無い。半角/全角が効くのは、Mozc 自身の割り当て(`DirectInput Hankaku/Zenkaku IMEOn`)による。
- 最初の試験は「半角/全角 → 入力 → 半角/全角 → Ctrl+Space → 入力」の順だった。試験の前からオンだったとすると、起動し直す前の「半角/全角では `nihongo`、Ctrl+Space では `日本語`」は、上の表と同じ動きで説明できる。起動し直すと Mozc はオフから始まるので、起動し直した後の結果とも合う。

## 半角/全角を「日本語にする」専用にした(2026-12-12 反映)

半角/全角を押すたびにオンとオフが入れ替わると、押した回数しだいで英字になる。そこで、Mozc のキー割り当てを変えて、半角/全角はいつ押しても日本語(ひらがな)にし、英字に戻すキーを無変換にした(#3548、届け直しは #3573)。

- 配列: Mozc 2.29.5160.102 の MS-IME 配列から4行だけ変えた全体の表(`infrastructure/ansible/roles/kiosk/files/mozc-kiosk-keymap.tsv`)。入力前・入力中・変換中の Hankaku/Zenkaku を IMEOff から InputModeHiragana に、入力前の Muhenkan を IMEOff に変えた。独自の配列は既定の配列に重ねるのではなく置き換えるので、表は全体を持つ。
- 配り方: 表を `config1.db`(Mozc の設定。session_keymap=CUSTOM と custom_keymap_table の2項目だけ)にし(`scripts/deploy/build_mozc_config.py`)、標準反映の健康確認の後に各キオスクの `~/.config/mozc/config1.db` へ置く(`roles/kiosk/tasks/mozc-keymap.yml`)。ファイルが変わったときだけ mozc_server を止める。ibus-mozc が次のキー入力で立ち上げ直し、新しい設定を読む。
- 確かめたこと: robodrill01 で実際のキー入力を送って試した。半角/全角を1回・2回・入力の途中・英数モードから押しても `日本語` になり、無変換で `nihongo`(英字)になり、入力欄を移っても英字のままだった。Enter・Space・BackSpace は従来どおり動いた。2026-12-12 の反映(Pi4 run 20261211-224922-0e9364)の後、キオスク8台すべてで `config1.db` が同じ内容であることを確かめた。
- 戻し方: 端末の `~/.config/mozc/config1.db` を消して mozc_server を止める。元々このファイルは無く、Mozc の既定(MS-IME 配列)に戻る。
- 注意: `#3548` の後に Pi4 と関係のない PR が先にマージされると、Pi4 の部品が main の先頭の SHA で作られず、Pi4 へ反映できない。そのときは Pi4 に配るファイルに触れる小さな PR を先頭にして届け直す(今回の #3573)。
