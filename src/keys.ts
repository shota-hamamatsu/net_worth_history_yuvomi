import type messages from '../modules/net-worth-history/locales/en.json';

/** Translation keys. Using a key that is not in en.json is a type error. */
export type Key = keyof typeof messages;

/** An error that is translated when shown on the page. */
export class ModuleError extends Error {
    readonly key: Key;
    constructor(key: Key) {
        super(key);
        this.key = key;
    }
}
