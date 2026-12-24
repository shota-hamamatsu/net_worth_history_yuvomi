// yuvomi本体が提供する /api.js（ビルド時は外部扱い）。使う部分だけ型を付ける。
interface Options {
    signal?: AbortSignal;
    headers?: Record<string, string>;
}
export interface Api {
    get(path: string, opts?: Options): Promise<unknown>;
    post(path: string, body: unknown, opts?: Options): Promise<unknown>;
    put(path: string, body: unknown, opts?: Options): Promise<unknown>;
    delete(path: string, opts?: Options): Promise<unknown>;
}
export declare const api: Api;
