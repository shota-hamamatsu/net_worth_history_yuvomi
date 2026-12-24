# 仕様: ワンコマンドでの追加・更新

サーバー上で 1 つのコマンドを実行し、モジュールを `main` の最新にする。追加も更新も同じコマンドで行う。

## 対象ファイル

- `deploy/install.sh`（新規。POSIX sh）
- `README.md`: 手順

## 前提

- yuvomi の `docker-compose.yml` があるフォルダで実行する。モジュールの置き場所は `./modules`。別の場所なら引数で渡す。
- サーバーに `curl` と `tar` がある。`git`、Node.js、このリポジトリの clone は不要。

## 動作

```bash
curl -fsSL https://raw.githubusercontent.com/shota-hamamatsu/net_worth_history_yuvomi/main/deploy/install.sh | sudo sh
```

1. モジュールの置き場所があるか調べる。無ければ何も変えずに終了コード 1 で止まる。
2. GitHub の `main.tar.gz` を一時フォルダに取得・展開する。
3. `net-worth-history/` に上書きする（無ければ作る）。既にあるほかのファイル（yuvomi の `.yuvomi-install.json` など）は消さない。
4. 入れた場所とバージョンを表示する。

yuvomi は実行中にモジュールを読み直すため、再起動しない。このモジュールはサーバーにデータを持たないため、バックアップもしない。

## 受け入れ条件

- 未導入なら追加、導入済みなら更新され、`.yuvomi-install.json` は残る。
- 置き場所が無いとき、取得に失敗したときは、何も変えずに 0 以外で終わる。
