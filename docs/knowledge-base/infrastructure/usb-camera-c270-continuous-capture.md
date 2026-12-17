# KB-469: Logitech C270 を Pi4 キオスクで常時撮影するときの落ちない制御

- Status: active
- Scope: Pi4 キオスク(Chromium / Wayland)の USB カメラ。写真持出と、自主検査の「指で入力」(作業台を上から写す手のジェスチャー入力)
- Date: 2026-12-17

## Context

自主検査の「指で入力」で、写真持出に使っている Logitech C270(USB ID `046d:0825`)を自主検査の間ずっと開いたままにする。
これまでの写真持出は「撮るときだけカメラを開く」作りで、常時撮影は避けてきた。
常時撮影にしても落ちないよう、過去の記録、公式とコミュニティの情報、実機の状態を調べて制御を決めた。

## Symptoms Or Trigger

- 過去の記録(KB-037、KB-248、[frontend.md](../frontend.md)): カメラの映像を出しっぱなしにすると Pi4 の CPU 80%・65°C になり、「Pi4 の負荷が高くシステムが落ちた」。
- 記録上、落ちた原因は C270 の発熱ではなく、ブラウザが映像を処理し続けた Pi4 側の負荷だった。

## Investigation

1. 実機(2026-12-17、読むだけ)
   - 連絡の取れる Pi4 8台に C270 は付いていなかった(`/dev/video10-12` は Pi 内蔵のコーデック)。`raspi4-assembly-02` はオフラインで未確認。
   - 全 Pi4 のカーネル記録(全起動分、`journalctl _TRANSPORT=kernel -g 'uvcvideo|046d'`)に、C270 が USB から外れた跡は無かった。
   - `vcgencmd get_throttled` は全台 `0x0`(電圧低下なし)、温度 38〜43°C。
   - 写真持出は直近120日で1件だけ(`raspi4-robodrill01`、2026-09-24)。
   - このため、対応形式・制御項目・`bMaxPower` は実機で取れていない(Open Items)。
2. 公式
   - 仕様: 4:3 で 320x240 / 640x480 / 800x600、最大 30fps、High Speed USB 2.0。消費電力・動作温度・連続使用の注記は無い。
     https://support.logi.com/hc/en-ch/articles/360023462093-Logitech-HD-Webcam-C270-Technical-Specifications
3. コミュニティ
   - C270(`046d:0825`)が約1秒ごとに `reset high-speed USB device` を出し、`power/control` を `on` にする udev ルールで止まった報告(1件。根拠は弱い)。
     https://bbs.archlinux.org/viewtopic.php?pid=2293748
   - uvcvideo は USB autosuspend を既定で有効にしている。 https://lore.kernel.org/all/20100916184530.GB8803@kroah.com/t/
   - Pi の USB カメラが `USB disconnect` → `Failed to resubmit video URB (-19)` で戻らず、電源の入れ直しが要った例。ケーブルの接触不良が最初の疑い。
     https://discuss.bluerobotics.com/t/low-light-hd-usb-camera-random-disconnect-pi-3b/9370
   - C270 + Pi4 で数分後に映像が止まる報告(原因不明、カメラの開き直しで一時的に戻る)。 https://community.octoprint.org/t/webcam-stops-working-after-a-few-minutes/45082
   - 暗いと自動露出が露光を伸ばし fps が落ちるのは UVC の一般的な挙動。 https://bugzilla.kernel.org/show_bug.cgi?id=16077
   - カメラを抜くと Chromium は track の `ended` を出すが、出ずに映像だけ止まる例もある。
     https://bugzilla.mozilla.org/show_bug.cgi?id=1614657 、 https://mediasoup.discourse.group/t/no-error-of-any-kind-when-camera-is-unplugged/1621

## Root Cause

- 過去に落ちたのは Pi4 の負荷(記録で確認済み)。
- C270 そのものが常時撮影で USB から落ちる原因は、この環境では未確認(実機に跡が無く、カメラも今は付いていない)。

## Fix

1. Pi4 の負荷を抑える(一番効く)。指で入力の側で次を守る。
   - 320x240、fps は 30 以下。手の検出は毎フレームではなく回数を絞る。
   - 見えない video 要素を DOM に置き、使い終わりに `finally` で必ず止める(KB-038)。
   - 自主検査の画面を離れたら `track.stop()` する。
2. 映像が止まったら自動で開き直す: `apps/web/src/utils/cameraWatchdog.ts` の `keepCameraStreamAlive`。
   - track の `ended` と、フレームが一定時間進まない「止まり」を拾い、track を止めて取り直す。
   - 取り直しは 1→2→5→10→30 秒の間隔。`devicechange` が来たらすぐ試す。
   - 開いた直後は最初のフレームまで猶予を置き、画面が隠れている間は止まりと見なさない。`getUserMedia` が返ってこないときは時間切れで取り直す。
   - 写真持出の `getCameraStream` は、USB の再接続直後に出る `NotReadableError` / `AbortError` のときだけ 1 秒後に1回取り直す。
3. C270 だけ USB の省電力を切る: udev ルール `90-kiosk-usb-camera-power.rules`(`046d:0825` の `power/control=on`)。
   - uvcvideo は結び付くとき(`uvc_probe`)に自分で autosuspend を有効にするので、USB 機器の `add` ではなく、uvcvideo がインターフェースに結び付いた `bind` のあとに親の USB 機器へ書く。
   - 既に挿さっているカメラには、Ansible が同じ値をその場で書く(再起動や挿し直しを待たない)。
   - Ansible の `roles/kiosk/tasks/usb-camera-power.yml`。初回の導入と、Pi4 のリリース(`release_kiosk`)の両方で入る。失敗してもリリースは止めない。
   - 根拠は報告1件と弱いが、常時使うカメラの省電力を切る害は小さいため入れた。

## Prevention

- `scripts/deploy/tests/test_kiosk_usb_camera_power.py` が、ルールの中身と、導入・リリースの両方で入ることを固定する。
- `apps/web/src/utils/cameraWatchdog.test.ts` が、開き直しと間隔の動きを固定する。

## Validation

- 落ちた跡の確認: `journalctl _TRANSPORT=kernel -g 'uvcvideo|046d|USB disconnect'`
- 省電力が切れているか: `cat /sys/bus/usb/devices/<port>/power/control` が `on`
- 電圧低下と温度: `vcgencmd get_throttled`、`vcgencmd measure_temp`(温度は status-agent も送っている)
- 「常時撮影でも落ちない」は、テストと CI では確かめられない。カメラを付けた端末で長時間動かして確かめる。

## Open Items

- 常時撮影を使う側(自主検査の「指で入力」、別の作業)で、`keepCameraStreamAlive` をつなぎ、Fix 1 の負荷の抑え方を入れる。この PR は部品と端末の設定までで、画面からはまだ呼んでいない。

- C270 を付けた端末で、読むだけの解析を行う: `lsusb -v -d 046d:0825`(`bMaxPower`)、`v4l2-ctl --list-formats-ext`、`v4l2-ctl -L`(`exposure_dynamic_framerate` の有無)。
- 同じ端末で、指で入力を数時間動かす試験(温度、`get_throttled`、カーネル記録の切断、開き直しの回数を見る)。
- 暗い作業台で fps が落ちるなら、自動露出の固定を検討する(実機の制御項目を見てから)。

## References

- [frontend.md KB-037 / KB-038 / KB-248](../frontend.md)
- `infrastructure/ansible/roles/kiosk/files/90-kiosk-usb-camera-power.rules`
- `apps/web/src/utils/cameraWatchdog.ts`、`apps/web/src/utils/camera.ts`
