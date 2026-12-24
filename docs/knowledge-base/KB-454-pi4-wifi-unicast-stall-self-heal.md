# KB-454: Pi4 Wi-Fi 接続中の個別宛て通信停止と自動復旧

- Status: ローカル実装済み・実機確認待ち
- Scope: Raspberry Pi 4 キオスク端末（Ansible `kiosk` グループ）
- Date: 2026-11-17

## Symptoms

`raspi4-assembly-01` が約2日間通信不能になった。NetworkManager は wlan0 を connected と表示し、IP も保持していたが、ゲートウェイ（<ゲートウェイの IP>）と Pi5（<Pi5 の LAN IP>）への個別宛て通信が止まり、再起動で回復した。

## Investigation

2026-11-15 04:05 の中継器の週次再起動で 5GHz に戻れず 2.4GHz へ移った。同日 12:23 の週次 SD バックアップ開始直後から個別宛て通信が止まったが、ブロードキャストの DHCP は通っていた。11/17 の再現試験では再現せず、原因が Pi 側か中継器側かは未確定。

[KB-430](./KB-430-pi5-wifi-no-secrets-reconnect.md) の Pi5 監視は未接続時のみ再接続するため、この症状を拾えない。[KB-432](./KB-432-fjv-wifi-stall-kernel-firmware-align.md) も参照。

## Fix

`kiosk-wifi-self-heal.timer` が起動5分後から毎分 root で確認する。Pi5 LAN 宛て経路が wlan0 の端末だけで、connected 時にゲートウェイと Pi5 を ping する。両方の失敗が uptime 基準で300秒続けば、その時点の接続名を使い `nmcli --wait 45 connection up id`（名前がなければ `device connect`）で再接続する。失敗時は `autoconnect yes` に戻す。再接続後は未接続・接続処理中でも段階を保持し、さらに300秒失敗が続けば再起動する。片方の応答、wlan0 以外の業務経路、介入前の未接続で一時状態を消し、空・不正な状態は作り直す。

再起動履歴は壁時計で `/var/lib/kiosk-wifi-self-heal/reboots` に保存し、直近1時間1回・24時間3回までとする。未来と24時間超の履歴は捨て、保存失敗時は再起動しない。直前に `/run/raspi-release/active` と `/run/lock/raspi-os-security-update.lock` の非待機ロックを確認し、デプロイ・OS 更新中は次回へ見送る。上限・見送りログは同じ抑止状態につき1回とする。service の開始上限は150秒。

標準デプロイと通常の kiosk ロールで配置し、unit 変更時は有効な timer を restart する。既定は `kiosk_wifi_self_heal_enabled: true` で全 Pi4 キオスクに有効。2026-11-17 に `raspi4-kensaku-stonebase01` と `raspi4-assembly-01` で先行導入（timer active、毎分正常終了、正常時ログなし）を確かめてから全台へ広げた。端末単位で止めるときは inventory で false を設定する。Pi5 側の既存実装は変更しない。

## 2026-12-13: 未接続のまま止まる場合と、別の登録済み Wi-Fi への切り替え

- 起きたこと: `raspi4-sessaku-01` が 06:03 から 08:36 まで未接続のまま止まり、現場で人が Wi-Fi を選び直して戻った。SD カードの異常は出ていない。
- 経過(journal): 04:05 の中継器の週次再起動で `TP-Link_D2EC_5G_EXT` が切断と再接続を繰り返した。04:07 に handshake の失敗が `WRONG_KEY` と扱われ、NetworkManager が `no-secrets` でこの接続の自動接続を止めた(パスワードは保存済み。[KB-430](./KB-430-pi5-wifi-no-secrets-reconnect.md) と同じ形)。代わりに `TP-Link_D2EC` へ移ったが、06:00 に切れ、06:03 にこちらも `no-secrets` で止まった。`TP-Link_D2EC` が接続を断った理由は未確定。
- 自己回復が動かなかった理由: wlan0 が未接続、または Pi5 への経路が無いと、状態を消して終わっていた。
- 直したこと:
  - 未接続や経路なしも通信失敗として数える。Wi-Fi が切ってある端末(`unavailable`)と、Pi5 への経路が wlan0 以外の端末には今までどおり触らない。
  - 300秒続いたら、自動接続が有効な登録済み Wi-Fi を、`autoconnect-priority` の高い順(同じなら最後に使った順)に、1回の起動で1つずつ `connection up` する。明示の接続なので `no-secrets` で止まった接続も試せる。どれかでゲートウェイか Pi5 に届けばそこで止める。
  - 全部試して300秒たっても戻らなければ再起動する。回数の上限と、デプロイ・OS 更新中の見送りは変えていない。
  - 未接続から始まった失敗では、登録済みの電波が1つも見えない間は再起動しない(中継器が止まっているときに全台が再起動を繰り返さないため)。この場合と回数の上限に達した場合は、600秒ごとに登録済み Wi-Fi を試し直す。
- 通信できている間は、優先順位の低い Wi-Fi にいても、ふだんの Wi-Fi へは戻さない。
- 端末の設定: `raspi4-sessaku-01` の `TP-Link_D2EC_5G_EXT` だけ、`nmcli` で `autoconnect-priority` を 10 にした(2026-12-13)。リポジトリの設定には無いので、SD カードを作り直したら入れ直す。

## Validation

- 2026-11-17 先行導入(main 6088d681、Pi4 run 20261117-024603-17e478): kensaku-stonebase01 と assembly-01 で timer active、service Result=success、正常時の journal は空。他の Pi4 は timer inactive。
- 実際の通信停止からの復旧は未発生のため未確認。
- 2026-12-13 の変更: `python3 -m pytest scripts/ci/tests/test_kiosk_wifi_self_heal.py -q` は36件成功。`raspi4-sessaku-01` で登録済み Wi-Fi の並び順を読み取りで確認した。実機で切断しての試験はしていない。

## Open Items

実機配備後の自動復旧と再起動上限の確認、Pi 側・中継器側の原因切り分け。

## 2026-12-14: Pi5 の確認先が古いアドレスだった件と、raspberrypi4 の停止

- 起きたこと: 07:56 ごろから 08:02 まで、`raspberrypi4` の Wi-Fi(`TP-Link_D2EC_EXT`、2.4GHz ch9)が接続したまま個別宛ての通信を止めた。Pi5 への TCP、Tailscale の中継、DNS のどれにも届かず、Pi4 の SD バックアップ(rsync)は約155秒後に SSH の生存確認で切れた(exit 255)。08:02:18 に自己回復が再接続し、08:02:40 に戻った。
- 見つけたこと: 自己回復が ping する Pi5 のアドレス `local_network.raspberrypi5_ip` が `192.168.10.230` のままで、今の Pi5(eth0)は `192.168.10.229` だった。このため Pi5 への確認は全台で常に失敗し、判定はゲートウェイの ping だけで決まっていた。`192.168.10.229` に直した。Pi5 は DHCP でアドレスを受けているので、ルーターで固定割り当てにする。
- なぜ 2.4GHz にいたか: `raspberrypi4` からは `TP-Link_D2EC_5G_EXT`(ch44、電波 72%)も見えている。登録済みの Wi-Fi はどれも `autoconnect-priority` が 0 で、NetworkManager は接続中に別の Wi-Fi へ移らない。5GHz の接続は 2026-03 から使われておらず、2.4GHz に一度移ったまま戻っていなかった。2.4GHz は近くの別の AP(ch1・6・11)と重なっている。
- 止まった理由そのもの(端末側か中継器側か)は未確定。
- 端末で行ったこと(2026-12-14、ユーザー承認): `raspberrypi4` の `TP-Link_D2EC_5G_EXT` の `autoconnect-priority` を 10 にし、09:17 に 5GHz(ch44)へ切り替えた。Pi5 への ping は平均約25ms から約7ms になった。リポジトリの設定には無いので、SD カードを作り直したら入れ直す。
- 版合わせ(同日、[KB-432](./KB-432-fjv-wifi-stall-kernel-firmware-align.md) と同じ手順): `raspberrypi4` と `raspi4-kensaku-stonebase01` だけカーネル 6.18.60・`firmware-brcm80211` rpt1 で、他の5台は 6.18.65・rpt3/rpt4 だった。2台に `linux-image-rpi-v8`・`linux-image-rpi-2712`・`firmware-brcm80211` を他と同じ版まで入れ(initramfs 作り直し済み)、22:00 JST の再起動を `systemd-run --on-calendar` で予約した。
- 再起動後の確認(2026-12-14 22:16 JST): 2台とも 22:00 に再起動し、カーネル `6.18.65+rpt-rpi-v8`、`firmware-brcm80211` `1:20260519-1~bpo13+1+rpt4`、brcmfmac ファームウェア 7.45.265 で起動した。`raspberrypi4` は `TP-Link_D2EC_5G_EXT`(ch44)、`raspi4-kensaku-stonebase01` は `IODATA-7b204c-2G`(ch4)に接続し、Pi5(192.168.10.229)への ping は届いた。`kiosk-browser` は active、`status-agent` は毎分成功している。同日 13:26 JST に #3704 で全 Pi4 の自己回復スクリプトの確認先が 192.168.10.229 になったことも確認した。週次の SD バックアップ(次回 12/20 12:00 JST)で `raspberrypi4` が途中で切れないかを見る。
- Pi5 のアドレス固定(2026-12-15): 親ルーター UD-LTA(192.168.10.1)の「IP/MACバインディング」に Pi5 の MAC `2C:CF:67:43:28:C5` → `192.168.10.229` を登録した。登録後も Pi5 は `192.168.10.229` のままで health は 200。
- 週次 SD バックアップの結果(2026-12-20、run `20261220T030001Z`): `raspberrypi4` は 12:25〜12:30 JST に boot・root とも exit 0 で取り終え(`host_done`)、`fetch_retry`・`fetch_failed` は出なかった。全7台成功(`failed_hosts` 空)、外部保存と保持整理も成功し、12:45 JST にサービスは正常終了した。
