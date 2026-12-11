# role: common

用途:
  - 起動時に `terminal_release_mode` を検証し、失効した eMudhra 中間証明書の無効化と MPTCP の復元を、どのモードでも行う。
  - リポジトリ(`repo_path`)を同期する。端末の release では既存のリポジトリを必須とし、git の索引が汚れていないか検証してから、指定の不変な版へ合わせる。
  - 同期の前後の HEAD と変更ファイルの一覧から、サーバ側の Docker 再ビルドが要るか(`server_docker_build_needed`)と、NFC・バーコード・トルク各エージェントの再ビルドとコンテナ作り直しが要るかを判定する。差分が取れないときは、要ると判定する。
  - `tailscale_enabled` が true で `terminal_release_mode` が `full` のとき、Tailscale を導入して接続する。
  - `host_vars` の vault.yml の所有者を直す。

必要変数:
  - `repo_path`(デフォルト: `project_root`、なければ `/opt/RaspberryPiSystem_002`)
  - `repo_remote`, `repo_version`, `git_deploy_key`(リポジトリ同期)
  - `terminal_release_mode`(デフォルト: `full`)
  - `tailscale_enabled`(Tailscale を使うとき)
  - `ansible_user`(ディレクトリと vault.yml の所有者になる)
  - `backup_dir`, `backup_service_files`: defaults にはあるが、この role の tasks では使っていない。
