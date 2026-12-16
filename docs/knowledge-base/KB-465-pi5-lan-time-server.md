# KB-465: Pi5 を工場 LAN の時刻サーバーにする(chrony)

- Status: ローカル実装済み・本番反映は未
- Scope: Pi5 server ロール(`server_release_mode == 'full'`)。標準デプロイは server ロールを通らないため入らず([届かない変更の一覧](../guides/deployment.md#標準の反映で届かない変更))、専用 playbook `prepare-pi5-time-server.yml` で配る
- Date: 2026-12-11

## Context / Root Cause

Pi5・Pi4・Pi3 は systemd-timesyncd の既定で 2.debian.pool.ntp.org(インターネット)にだけ合わせていた。工場内に時刻の元が無く、インターネットが切れると Pi4 は合わせ先を失う。
Pi4 は時計(電池)を持たない。Pi5 も時計の電池が無く、停電明けは止めた時刻で起動し、NTP で直るまでずれる(2026-12-05 の例)。

## Fix / Prevention

Pi5 に chrony を入れ、上流は今までどおり pool(Debian 既定の chrony.conf のまま)にし、LAN(192.168.10.0/24)へだけ配る。
chrony は自分が上流に合っていない間は「合っていない」と返すので、Pi4 側の timesyncd はそれを使わない。電池が付くまで `local stratum` は入れない(合っていない時計を配らないため)。
Tailscale の ACL は kiosk→server が tcp:443 だけなので、Tailscale 経由では配らない。UFW も LAN からの UDP 123 だけ開ける。
systemd-timesyncd は chrony と入れ替わりで外れる。

Pi4 は `release_kiosk` の `host-timesyncd.yml` で、timesyncd の `NTP=` を「Pi5 の LAN の住所(`local_network.raspberrypi5_ip`、192.168.10.229)→ 0〜3.debian.pool.ntp.org」の順にする(`/etc/systemd/timesyncd.conf.d/50-raspi-pi5-first.conf`)。Tailscale の住所は使わない(ACL は kiosk→server が tcp:443 だけ)。`NTP=` を書くと既定の予備の一覧は使われなくなるので、pool も同じ行に並べる。Pi5 が止まっているか合っていないときは、timesyncd が次の pool へ進む。

## Delivery

Pi4 側(`host-timesyncd.yml`)は標準の反映で届く(Pi4 の play の post_tasks。失敗しても反映は戻さず、知らせるだけ)。

Pi5 側は標準デプロイでは入らない。次の順に、それぞれまず `--check --diff`、次に本適用する。

1. `harden-server-ports.yml`(監視の許可ポートに `123/udp` を足す。TCP の 123 は許可しない)
2. `prepare-pi5-time-server.yml` を `-e pi5_time_server_delivery_approved=true --limit raspberrypi5` で

`--check` では ufw の command と apt の入れ替えの結果は確かめられない。

## 戻し方

1. `/etc/chrony/conf.d/raspi-time-server.conf` を消す
2. `sudo apt install systemd-timesyncd`(chrony が外れる)
3. `sudo ufw delete allow from 192.168.10.0/24 to any port 123 proto udp`
4. Pi4 側は `/etc/systemd/timesyncd.conf.d/50-raspi-pi5-first.conf` を消して `systemctl restart systemd-timesyncd`(先に Ansible のタスクを外す)

## Validation / Open Items

- ローカル検証: `python3 -m unittest scripts/ci/tests/test_pi5_time_server.py scripts/ci/tests/test_pi5_wifi_reconnect.py` は17件成功(時刻サーバー6件、Wi-Fi 再接続11件)。YAML の読み込みも成功。
- Pi5 の本適用は 2026-12-15 08:45 JST(#3725 のあと、ok=9 changed=3 failed=0)。chrony は Stratum 3 で同期。kensaku-stonebase01(192.168.10.238)から Pi5 の 192.168.10.229 へ SNTP を1回送り、LI=0、stratum 3、ずれ -0.012 秒の答えが返った。
- 2026-12-15 の読み取りでは、Pi4 の8台とも timesyncd が動き(chrony は無い)、`NTP=` の設定は無く、0〜3.debian.pool.ntp.org の予備だけで合わせていた。
- Pi4 側の反映後は、各台で `timedatectl show-timesync -p ServerName --value` が 192.168.10.229 になることを確かめる。
- Pi4 側(#3730)は 2026-12-15 13:30 JST に8台へ反映(failed=0)。読み取りで、8台とも drop-in が入り `NTPSynchronized=yes`。7台は `ServerName` が 192.168.10.229。raspi4-assembly-02 はモバイルルーターにつながり LAN の外(192.168.100.107)なので、Pi5 に届かず 0.debian.pool.ntp.org を使っている(作りどおり)。
- 2026-12-16 09:53〜09:55 JST、#3742・#3743 の反映後に kensaku-stonebase01 から Pi5 への通信だけをふさぐ練習をした(30分後に自動で戻すタイマー付き。手で戻し、ふさぎもタイマーも残っていないことを確かめた)。開いたままの画面は1分以内に「圏外、つながっていません」の帯が出て操作を受け付けず、再読み込みしても帯だけのページになり、通信を戻すと約45秒で触らずに元の画面へ戻った。止まっている間の再起動は試していない。詳細は [power-outage-and-restart.md](../runbooks/power-outage-and-restart.md) の「2026-12-16 の練習」。

## References

- [KB-430](KB-430-pi5-wifi-no-secrets-reconnect.md)
- [デプロイ手順](../guides/deployment.md)
- [Tailscale ポリシー](../security/tailscale-policy.md)
- [Ansible タスク](../../infrastructure/ansible/roles/server/tasks/time-server.yml)
- [契約テスト](../../scripts/ci/tests/test_pi5_time_server.py)
- [Pi4 のタスク](../../infrastructure/ansible/roles/release_kiosk/tasks/host-timesyncd.yml)
