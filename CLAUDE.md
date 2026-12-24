# CLAUDE.md

yuvomi（家族向けの自己ホスト型アプリ）に「資産推移」画面を追加するモジュール。

## 進め方

1. 仕様を `docs/specs/<機能名>.md` に書く（対象ファイルと受け入れ条件を含める）。
2. 実装する。
3. `REVIEW.md` の観点で確認し、`npm run check` を通す。
4. `npm run build` で `modules/net-worth-history/index.js` を作り直し、ソースと一緒にコミットする。

## ルール

- `modules/net-worth-history/index.js` はビルド結果。直接編集しない（`style.css` と `module.json` は手で編集する）。
- 仕様書に無い機能を勝手に追加しない。
- 残高と差額の計算は、テストで検証してから採用する。
- `src/adjust.ts` の `ADJUSTMENT_TITLE` は変えない。過去に登録した調整取引を見分けられなくなる。
- バージョンは `package.json` と `module.json` の両方を上げる。
- 本物の家計データや認証情報を、コード・テスト・コミットに含めない。
