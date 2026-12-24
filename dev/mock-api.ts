// yuvomi の /api.js の代わり。main.ts が選んだ模擬データにつなぐ。
import type { Ledger } from './ledger.ts';

let ledger: Ledger;
export function useLedger(next: Ledger): void {
    ledger = next;
}
export const api: Ledger['api'] = {
    get: (...args) => ledger.api.get(...args),
    post: (...args) => ledger.api.post(...args),
    put: (...args) => ledger.api.put(...args),
    delete: (...args) => ledger.api.delete(...args),
};
