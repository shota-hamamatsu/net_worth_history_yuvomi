# GitHub Pages でのプレビュー公開

対象: `vite.pages.config.ts`、`.github/workflows/pages.yml`、`package.json`、`tsconfig.json`、`README.md`

- `npm run build:pages` で `dev/` を `dist/` に静的ビルドする。
- main へのプッシュごとに GitHub Actions が公開する。
- データは `dev/ledger.ts` の架空のものだけを使い、yuvomi には接続しない。

## 受け入れ条件

- `https://shota-hamamatsu.github.io/net_worth_history_yuvomi/dev/` でグラフが表示され、残高の記録を試せる。
- ルートの URL からは `dev/` に移動する。
