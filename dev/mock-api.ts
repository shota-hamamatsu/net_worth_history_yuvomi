// Stands in for yuvomi's /api.js. Connects to the mock data chosen by main.ts.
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
