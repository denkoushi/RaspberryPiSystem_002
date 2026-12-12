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
systemd-timesyncd は chrony と入れ替わりで外れる。Pi4 側を Pi5 に向ける変更は別の PR で行う。

## Delivery

標準デプロイでは入らない。次の順に、それぞれまず `--check --diff`、次に本適用する。

1. `harden-server-ports.yml`(監視の許可ポートに `123/udp` を足す。TCP の 123 は許可しない)
2. `prepare-pi5-time-server.yml` を `-e pi5_time_server_delivery_approved=true --limit raspberrypi5` で

`--check` では ufw の command と apt の入れ替えの結果は確かめられない。

## 戻し方

1. `/etc/chrony/conf.d/raspi-time-server.conf` を消す
2. `sudo apt install systemd-timesyncd`(chrony が外れる)
3. `sudo ufw delete allow from 192.168.10.0/24 to any port 123 proto udp`

## Validation / Open Items

- ローカル検証: `python3 -m unittest scripts/ci/tests/test_pi5_time_server.py scripts/ci/tests/test_pi5_wifi_reconnect.py` は17件成功(時刻サーバー6件、Wi-Fi 再接続11件)。YAML の読み込みも成功。
- 本番反映は未。反映後に Pi5 で `chronyc -n tracking` と `chronyc -n clients` を見て、LAN の Pi4 1台から読み取りで NTP の問い合わせに答えが返ることを確かめるまで、Pi4 側の PR は出さない。

## References

- [KB-430](KB-430-pi5-wifi-no-secrets-reconnect.md)
- [デプロイ手順](../guides/deployment.md)
- [Tailscale ポリシー](../security/tailscale-policy.md)
- [Ansible タスク](../../infrastructure/ansible/roles/server/tasks/time-server.yml)
- [契約テスト](../../scripts/ci/tests/test_pi5_time_server.py)
