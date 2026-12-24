// yuvomi本体が提供する /i18n.js（ビルド時は外部扱い）。使う部分だけ型を付ける。
// getLocale / getFormatLocale は MODULES.md に説明が無いため、無い場合もあるとみなす。
export declare function t(key: string, params?: Record<string, string | number>): string;
export declare const getLocale: (() => string) | undefined;
export declare const getFormatLocale: (() => string) | undefined;
