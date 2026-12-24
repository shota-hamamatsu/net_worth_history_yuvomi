# net_worth_history_yuvomi

[yuvomi](https://github.com/ulsklyc/yuvomi) に「資産推移」画面を追加するモジュールです。家計簿の口座残高と取引から、世帯総資産と口座ごとの推移を表示します。サーバー側の追加サービスは不要です。

**[プレビューを試す](https://shota-hamamatsu.github.io/net_worth_history_yuvomi/dev/)**（架空のデータで動きます。実際の家計簿にはつながりません）

## 機能

- **資産推移グラフ** — 今月（日ごと）・6か月・1年・2年・3年・5年・10年。選んだ期間は次回も使われます。
- **増減** — 世帯総資産の前月比（今月は前日比）を棒グラフで表示します。グラフに触れると、口座ごとの金額と増減が出ます。
- **口座カード** — 押すとグラフの線を表示・非表示にできます。
- **表** — グラフと同じ内容を金額で確認できます。
- **残高を記録** — 指定日の残高を入れると、帳簿との差額を確認してから通常の取引として登録します。

## インストール・更新

どの方法でも、入れた直後は無効です。管理者が yuvomi の設定 → モジュールで有効化してください。モジュールIDは v1 と同じなので、以前の版は置き換わります。

### GitHub の URL から

設定 → モジュールの「カスタムモジュールを追加」に次の URL を入れます。更新するときも同じ URL で入れ直します。

```text
https://github.com/shota-hamamatsu/net_worth_history_yuvomi/tree/main/modules/net-worth-history
```

yuvomi のサーバーに `MODULES_ALLOW_WEB_INSTALL=true` の設定が必要です。

### zip から

`npm run package` で、コミット済みの内容から `net-worth-history.zip` を作り、同じ画面からアップロードします。こちらも `MODULES_ALLOW_WEB_INSTALL=true` が必要です。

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
| `dev/` | プレビューと、テスト共用の模擬家計簿 |
| `modules/net-worth-history/` | yuvomi に入れるファイル。`index.js` はビルド結果だが、ビルドなしで導入できるようコミットする |
| `docs/specs/` | 仕様 |

## 知っておくこと

- 残高調整は通常の収入・支出として登録されるため、yuvomi の統計に含まれます。カテゴリは収入・支出それぞれの先頭が使われます（登録前に表示されます）。
- 読み込みを速くするため、口座名・残高・日ごとの増減額をブラウザの localStorage に保存します。取引名は保存しません。
- 円以外の口座は為替換算せずに合計し、画面に注意を出します。
- 家計簿が個人別モードの場合、1か月あたり2回の読み込みが必要です。10年表示の初回は yuvomi の上限（1分300回）に近づき、待ち時間が出ることがあります。
