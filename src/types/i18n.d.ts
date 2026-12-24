// /i18n.js, provided by yuvomi itself (external at build time). Only the parts we use are typed.
// getLocale / getFormatLocale are not documented in MODULES.md, so assume they may be missing.
export declare function t(key: string, params?: Record<string, string | number>): string;
export declare const getLocale: (() => string) | undefined;
export declare const getFormatLocale: (() => string) | undefined;
