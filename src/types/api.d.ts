// /api.js, provided by yuvomi itself (external at build time). Only the parts we use are typed.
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
