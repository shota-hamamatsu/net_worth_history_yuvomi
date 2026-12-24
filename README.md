# net_worth_history_yuvomi

[yuvomi](https://github.com/ulsklyc/yuvomi) に「資産推移」画面を追加するモジュールです。家計簿の口座残高と取引から、世帯総資産と口座ごとの推移を表示します。サーバー側の追加サービスは不要です。

**[プレビューを試す](https://shota-hamamatsu.github.io/net_worth_history_yuvomi/dev/)**（架空のデータで動きます。実際の家計簿にはつながりません）

## 機能

- **資産推移グラフ** — 今月（日ごと）・6か月・1年・2年・3年・5年・10年。選んだ期間は次回も使われます。
- **増減** — 世帯総資産の前月比（今月は前日比）を棒グラフで表示します。グラフに触れると、口座ごとの金額と増減が出ます。
- **口座カード** — 押すとグラフの線を表示・非表示にできます。
- **表** — グラフと同じ内容を金額で確認できます。
- **残高を記録** — 指定日の残高を入れると、帳簿との差額を確認してから通常の取引として登録します。
- **27言語** — yuvomi の表示言語に合わせて、文言・日付・数値の書き方が切り替わります。

日本語と英語以外の翻訳は機械翻訳と同程度の品質です。誤りがあれば Issue で知らせてください。yuvomi 2.101.1 はモジュールの `pt-BR` と `zh-Hant` の翻訳を読み込まないため、この2言語は yuvomi が対応するまで英語で表示されます。

## インストール・更新

モジュールIDは v1 と同じなので、以前の版は置き換わります。

### コマンド一つで（おすすめ）

yuvomi の `docker-compose.yml` があるフォルダで実行します。追加も更新も同じコマンドです。

```bash
curl -fsSL https://raw.githubusercontent.com/shota-hamamatsu/net_worth_history_yuvomi/main/deploy/install.sh | sudo sh
```

`main` の最新版を取得し、`modules/net-worth-history/` に上書きします。サーバーに必要なのは `curl` と `tar` だけで、yuvomi の再起動も `MODULES_ALLOW_WEB_INSTALL` の設定も不要です。終わったらブラウザでページを再読み込みしてください。

モジュールの置き場所が `./modules` でない場合（`.env` で `MODULES_DIR` を変えているなど）は、末尾で指定します。

```bash
curl -fsSL https://raw.githubusercontent.com/shota-hamamatsu/net_worth_history_yuvomi/main/deploy/install.sh | sudo sh -s -- /path/to/modules
```

新しく追加した場合は、すぐに有効になります。更新の場合は、有効・無効の状態がそのまま残ります。

コマンドや手動コピーで追加したものは、yuvomi の画面（GitHub の URL・zip）からは更新できません。次からも同じコマンドで更新してください。

### GitHub の URL から

入れた直後は無効です（更新のときも）。管理者が設定 → モジュールで有効化してください。

設定 → モジュールの「カスタムモジュールを追加」に次の URL を入れます。更新するときも同じ URL で入れ直します。

```text
https://github.com/shota-hamamatsu/net_worth_history_yuvomi/tree/main/modules/net-worth-history
```

yuvomi のサーバーに `MODULES_ALLOW_WEB_INSTALL=true` の設定が必要です。

### zip から

`npm run package` で、コミット済みの内容から `net-worth-history.zip` を作り、同じ画面からアップロードします。こちらも `MODULES_ALLOW_WEB_INSTALL=true` と、入れた後の有効化が必要です。

### 手動でコピー

`modules/net-worth-history/` を yuvomi の `modules/` フォルダにコピーします。上の設定は不要です。

## 開発

Node.js 22.12 以降が必要です。

```bash
npm install
npm run dev      # http://localhost:5173/dev/ 架空データのプレビュー（yuvomi 不要）
npm run check    # ESLint・Prettier・型・テスト
npm run build    # modules/net-worth-history/index.js を作る
npm run build:pages  # プレビューを dist/ に作る（main へのプッシュで自動公開）
npm run package  # 配布用 zip（コミット済みの内容が対象）
```

| パス | 内容 |
| --- | --- |
| `src/logic.ts` | 日付・残高・目盛りの計算（純粋関数） |
| `src/loader.ts` | APIからの読み込みとキャッシュ |
| `src/adjust.ts` | 残高調整の計算と登録 |
| `src/index.ts` / `chart.ts` / `dialog.ts` / `dom.ts` | 画面 |
| `src/i18n.ts` / `keys.ts` | 翻訳と、日付・数値の書式 |
| `dev/` | プレビューと、テスト共用の模擬家計簿 |
| `modules/net-worth-history/` | yuvomi に入れるファイル。`index.js` はビルド結果だが、ビルドなしで導入できるようコミットする |
| `deploy/install.sh` | 追加・更新のスクリプト |
| `docs/specs/` | 仕様 |

## 知っておくこと

- 「残高を記録」で登録される取引の名前は、どの言語でも日本語です。過去の調整を見分ける目印のため、翻訳していません。
- 残高調整は通常の収入・支出として登録されるため、yuvomi の統計に含まれます。カテゴリは収入・支出それぞれの先頭が使われます（登録前に表示されます）。
- 読み込みを速くするため、口座名・残高・日ごとの増減額をブラウザの localStorage に保存します。取引名は保存しません。
- 円以外の口座は為替換算せずに合計し、画面に注意を出します。
- 家計簿が個人別モードの場合、1か月あたり2回の読み込みが必要です。10年表示の初回は yuvomi の上限（1分300回）に近づき、待ち時間が出ることがあります。
