import type messages from '../modules/net-worth-history/locales/en.json';

/** 翻訳キー。en.json に無いキーを使うと型エラーになる。 */
export type Key = keyof typeof messages;

/** 画面で翻訳して表示するエラー。 */
export class ModuleError extends Error {
    readonly key: Key;
    constructor(key: Key) {
        super(key);
        this.key = key;
    }
}
